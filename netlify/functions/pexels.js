const PEXELS_TTL_MS = 604_800_000; // 7 days (aligned with Netlify Edge CDN cache)
const STALE_CACHE_HEADERS = {
    "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600"
};
const RATE_LIMIT_COOLDOWN_MS = 300_000; // 5-minute circuit breaker after 429
const MAX_PEXELS_CACHE = 4500; // Holds all 4,226 unique dataset queries
const MAX_WIKIMEDIA_IMAGE_CACHE = 30;
const MAX_WIKIMEDIA_IMAGE_BYTES = 4_500_000;
const WIKIMEDIA_IMAGE_CACHE_TTL_MS = 3_600_000;
const MAX_BATCH_QUERIES = 12;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const MAX_WIKIMEDIA_CONCURRENCY = 2; // Strictly honor Wikimedia <= 3 concurrent API calls guideline
const WIKIMEDIA_USER_AGENT = "temps-game/1.0 (https://temps-game.netlify.app)";
const WIKIMEDIA_BAD_TITLE_RE = /(flag|map|locator|coat[_\s]of[_\s]arms|emblem|seal|logo|diagram|orthographic|chart|globe|location|symbol|badge|stamp|signature|\.svg)/i;

const pexelsCache = new Map();
const pexelsInFlight = new Map();
const wikimediaImageCache = new Map();
const wikimediaImageInFlight = new Map();
const wikimediaWaitQueue = [];
let wikimediaActive = 0;
let rateLimitedUntil = 0;
let wikimediaLimitedUntil = 0;

function getHeader(headers, name) {
    if (!headers || typeof headers !== "object") return undefined;
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === target) return value;
    }
    return undefined;
}

function validateSameOriginRequest(event) {
    const secFetchSite = getHeader(event.headers, "sec-fetch-site");
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
        return false;
    }

    const origin = getHeader(event.headers, "origin");
    if (origin) {
        let originHost;
        try {
            originHost = new URL(origin).host.toLowerCase();
        } catch {
            return false;
        }
        const rawHost = getHeader(event.headers, "x-forwarded-host") || getHeader(event.headers, "host");
        const expectedHost = rawHost ? String(rawHost).split(",")[0].trim().toLowerCase() : "";
        if (expectedHost && originHost !== expectedHost) {
            return false;
        }
    }

    return true;
}

function safeWikimediaImageUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    try {
        const parsed = new URL(rawUrl);
        if (
            parsed.protocol === "https:" &&
            (parsed.hostname === "upload.wikimedia.org" || parsed.hostname === "thumb.wikimedia.org")
        ) {
            return parsed.href;
        }
    } catch {
        // invalid URL
    }
    return null;
}

function safeWikimediaPageUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "https://commons.wikimedia.org";
    try {
        const parsed = new URL(rawUrl);
        if (
            parsed.protocol === "https:" &&
            (parsed.hostname === "commons.wikimedia.org" ||
                parsed.hostname === "en.wikipedia.org" ||
                parsed.hostname.endsWith(".wikimedia.org"))
        ) {
            return parsed.href;
        }
    } catch {
        // invalid URL
    }
    return "https://commons.wikimedia.org";
}

function stripHtmlTags(raw) {
    if (typeof raw !== "string") return "";
    return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function cleanWikimediaArtist(extmetadata) {
    let artist = stripHtmlTags(extmetadata?.Artist?.value || "");
    artist = artist
        .replace(/No machine-readable author provided\.?/i, "")
        .replace(/assumed \(based on copyright claims?\)\.?/i, "")
        .trim();
    const license = stripHtmlTags(extmetadata?.LicenseShortName?.value || "");
    if (artist && license) {
        return `${artist.slice(0, 72)} (${license.slice(0, 24)})`;
    }
    if (artist) return artist.slice(0, 96);
    if (license) return `Wikimedia Commons (${license.slice(0, 24)})`;
    return "Wikimedia Commons";
}

function withWikimediaSlot(fn) {
    return new Promise((resolve, reject) => {
        const run = () => {
            wikimediaActive++;
            Promise.resolve()
                .then(fn)
                .then(resolve, reject)
                .finally(() => {
                    wikimediaActive--;
                    const next = wikimediaWaitQueue.shift();
                    if (next) next();
                });
        };
        if (wikimediaActive < MAX_WIKIMEDIA_CONCURRENCY) {
            run();
        } else {
            wikimediaWaitQueue.push(run);
        }
    });
}

function safePexelsImageUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "https:" && parsed.hostname === "images.pexels.com") {
            return parsed.href;
        }
    } catch {
        // invalid URL
    }
    return null;
}

function safePexelsProfileUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "https://www.pexels.com";
    try {
        const parsed = new URL(rawUrl);
        if (
            parsed.protocol === "https:" &&
            (parsed.hostname === "www.pexels.com" || parsed.hostname === "pexels.com")
        ) {
            return parsed.href;
        }
    } catch {
        // invalid URL
    }
    return "https://www.pexels.com";
}

function setBounded(map, key, value, maxSize) {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= maxSize) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
    }
    map.set(key, value);
}

function jsonResponse(statusCode, payload, extraHeaders = {}) {
    return {
        statusCode,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Vary": "Sec-Fetch-Site",
            ...extraHeaders
        },
        body: JSON.stringify(payload)
    };
}

const CACHE_HEADERS = {
    "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
    "Netlify-CDN-Cache-Control": "public, durable, max-age=604800, stale-while-revalidate=86400"
};

function sanitizeQuery(rawQuery) {
    if (typeof rawQuery !== "string") return null;
    const trimmed = rawQuery.trim();
    if (trimmed.length < 1 || trimmed.length > 120 || CONTROL_CHARS_RE.test(trimmed)) {
        return null;
    }
    return trimmed;
}

function sanitizeCount(rawCount, defaultCount = 15) {
    if (rawCount === undefined || rawCount === null || String(rawCount).trim() === "") {
        return defaultCount;
    }
    if (typeof rawCount === "number") {
        return Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 15 ? rawCount : null;
    }
    const countStr = String(rawCount).trim();
    if (!/^\d+$/.test(countStr)) return null;
    const parsed = Number(countStr);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 15 ? parsed : null;
}

async function fetchSinglePexelsUpstream(trimmedQuery, count, apiKey) {
    const now = Date.now();
    if (now < rateLimitedUntil) {
        const err = new Error("Upstream Pexels error: 429");
        err.status = 429;
        throw err;
    }

    const url = new URL("https://api.pexels.com/v1/search");
    url.searchParams.set("query", trimmedQuery);
    url.searchParams.set("per_page", String(count));
    url.searchParams.set("orientation", "landscape");
    url.searchParams.set("people_count", "0");

    const response = await fetch(url.toString(), {
        headers: { Authorization: apiKey }
    });

    const remainingHeader = response.headers?.get?.("x-ratelimit-remaining");
    if (response.status === 429 || remainingHeader === "0") {
        rateLimitedUntil = Date.now() + (response.status === 429 ? RATE_LIMIT_COOLDOWN_MS : 60_000);
    }

    if (!response.ok) {
        const err = new Error(`Upstream Pexels error: ${response.status}`);
        err.status = response.status;
        throw err;
    }

    const data = await response.json();
    const rawPhotos = Array.isArray(data?.photos) ? data.photos : [];
    return rawPhotos
        .map((photo) => {
            const urlCandidate = safePexelsImageUrl(photo?.src?.large || photo?.src?.large2x);
            const large2xCandidate = safePexelsImageUrl(photo?.src?.large2x || photo?.src?.large);
            if (!urlCandidate) return null;
            return {
                url: urlCandidate,
                large2x: large2xCandidate || urlCandidate,
                photographer: typeof photo?.photographer === "string"
                    ? photo.photographer.slice(0, 120)
                    : "Unknown",
                photographerLink: safePexelsProfileUrl(photo?.photographer_url),
                provider: "Pexels"
            };
        })
        .filter(Boolean);
}

async function wikimediaFetchJson(url) {
    const now = Date.now();
    if (now < wikimediaLimitedUntil) {
        const err = new Error("Upstream Wikimedia rate limited");
        err.status = 429;
        throw err;
    }

    return withWikimediaSlot(async () => {
        const response = await fetch(url, {
            headers: { "User-Agent": WIKIMEDIA_USER_AGENT }
        });

        if (response.status === 429) {
            const retrySec = Number(response.headers?.get?.("retry-after")) || 60;
            wikimediaLimitedUntil = Date.now() + Math.min(300, Math.max(10, retrySec)) * 1000;
            const err = new Error("Upstream Wikimedia error: 429");
            err.status = 429;
            throw err;
        }

        if (!response.ok) {
            const err = new Error(`Upstream Wikimedia error: ${response.status}`);
            err.status = response.status;
            throw err;
        }

        return response.json();
    });
}

function mapWikimediaPages(pages, count) {
    if (!pages || typeof pages !== "object") return [];
    const results = [];
    for (const page of Object.values(pages)) {
        const ii = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
        if (!ii) continue;
        const title = String(page?.title || "");
        if (WIKIMEDIA_BAD_TITLE_RE.test(title)) continue;
        if (ii.mime !== "image/jpeg" && ii.mime !== "image/webp") continue;
        if (typeof ii.width !== "number" || typeof ii.height !== "number") continue;
        if (ii.width < 600 || ii.width <= ii.height) continue;

        const thumb = safeWikimediaImageUrl(ii.thumburl || ii.url);
        if (!thumb) continue;

        results.push({
            url: thumb,
            // Never point large2x at raw full-size upload.wikimedia.org originals (triggers Wikimedia 429 w.wiki/GHai)
            large2x: thumb,
            photographer: cleanWikimediaArtist(ii.extmetadata),
            photographerLink: safeWikimediaPageUrl(ii.descriptionurl),
            provider: "Wikimedia Commons"
        });
        if (results.length >= count) break;
    }
    return results;
}

async function fetchSingleWikimediaFallback(trimmedQuery, count) {
    // 1. Direct keyword search on Wikimedia Commons File: namespace
    const commonsUrl = new URL("https://commons.wikimedia.org/w/api.php");
    commonsUrl.searchParams.set("action", "query");
    commonsUrl.searchParams.set("generator", "search");
    commonsUrl.searchParams.set("gsrnamespace", "6");
    commonsUrl.searchParams.set("gsrlimit", String(Math.min(20, Math.max(10, count * 2))));
    commonsUrl.searchParams.set("gsrsearch", trimmedQuery);
    commonsUrl.searchParams.set("prop", "imageinfo");
    commonsUrl.searchParams.set("iiprop", "url|size|mime|extmetadata");
    commonsUrl.searchParams.set("iiurlwidth", "1280");
    commonsUrl.searchParams.set("format", "json");

    const commonsData = await wikimediaFetchJson(commonsUrl.toString());
    const directPhotos = mapWikimediaPages(commonsData?.query?.pages, count);
    if (directPhotos.length > 0) {
        return directPhotos;
    }

    // 2. Fallback to curated landscape photos on the matching English Wikipedia article
    const searchUrl = new URL("https://en.wikipedia.org/w/api.php");
    searchUrl.searchParams.set("action", "query");
    searchUrl.searchParams.set("list", "search");
    searchUrl.searchParams.set("srlimit", "1");
    searchUrl.searchParams.set("srsearch", trimmedQuery);
    searchUrl.searchParams.set("format", "json");

    const searchData = await wikimediaFetchJson(searchUrl.toString());
    const articleTitle = searchData?.query?.search?.[0]?.title;
    if (!articleTitle) {
        return [];
    }

    const articleImagesUrl = new URL("https://en.wikipedia.org/w/api.php");
    articleImagesUrl.searchParams.set("action", "query");
    articleImagesUrl.searchParams.set("titles", articleTitle);
    articleImagesUrl.searchParams.set("generator", "images");
    articleImagesUrl.searchParams.set("gimlimit", "25");
    articleImagesUrl.searchParams.set("prop", "imageinfo");
    articleImagesUrl.searchParams.set("iiprop", "url|size|mime|extmetadata");
    articleImagesUrl.searchParams.set("iiurlwidth", "1280");
    articleImagesUrl.searchParams.set("format", "json");

    const articleData = await wikimediaFetchJson(articleImagesUrl.toString());
    return mapWikimediaPages(articleData?.query?.pages, count);
}

async function resolveQueryWithCache(trimmedQuery, count, apiKey) {
    const cacheKey = `${trimmedQuery.toLowerCase()}::${count}`;
    const cached = pexelsCache.get(cacheKey);
    const now = Date.now();

    if (cached && (now - cached.timestamp) < PEXELS_TTL_MS) {
        setBounded(pexelsCache, cacheKey, cached, MAX_PEXELS_CACHE);
        return { photos: cached.data.photos, stale: false };
    }

    if (pexelsInFlight.has(cacheKey)) {
        return pexelsInFlight.get(cacheKey);
    }

    const promise = (async () => {
        let primaryErr = null;
        if (apiKey) {
            try {
                const pexelsPhotos = await fetchSinglePexelsUpstream(trimmedQuery, count, apiKey);
                if (pexelsPhotos.length > 0) {
                    setBounded(pexelsCache, cacheKey, { timestamp: Date.now(), data: { photos: pexelsPhotos } }, MAX_PEXELS_CACHE);
                    return { photos: pexelsPhotos, stale: false };
                }
            } catch (err) {
                primaryErr = err;
            }
        }

        // Fall back to Wikimedia Commons whenever Pexels fails (!response.ok / 429 / dropped) or yields 0 photos
        try {
            const wikiPhotos = await fetchSingleWikimediaFallback(trimmedQuery, count);
            if (wikiPhotos.length > 0) {
                setBounded(pexelsCache, cacheKey, { timestamp: Date.now(), data: { photos: wikiPhotos } }, MAX_PEXELS_CACHE);
                return { photos: wikiPhotos, stale: false };
            }
            if (!primaryErr) {
                setBounded(pexelsCache, cacheKey, { timestamp: Date.now(), data: { photos: [] } }, MAX_PEXELS_CACHE);
            }
            return { photos: [], stale: false };
        } catch (wikiErr) {
            if (!primaryErr) primaryErr = wikiErr;
        }

        // Serve stale cached entry if both Pexels and Wikimedia are unavailable/throttled
        if (cached?.data?.photos) {
            return { photos: cached.data.photos, stale: true };
        }

        throw primaryErr || new Error("Failed fetching images");
    })().finally(() => {
        pexelsInFlight.delete(cacheKey);
    });

    pexelsInFlight.set(cacheKey, promise);
    return promise;
}

function parsePexelsBatch(rawBatch) {
    if (typeof rawBatch !== "string") return null;
    let parsed;
    try {
        parsed = JSON.parse(rawBatch);
    } catch {
        return null;
    }

    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > MAX_BATCH_QUERIES) {
        return null;
    }

    const deduped = new Map();
    for (const item of parsed) {
        if (!item || typeof item !== "object") return null;
        const query = sanitizeQuery(item.q);
        const count = Number.isInteger(item.c) && item.c >= 1 && item.c <= 15 ? item.c : null;
        if (!query || count === null) return null;

        const cacheKey = `${query.toLowerCase()}::${count}`;
        if (!deduped.has(cacheKey)) {
            deduped.set(cacheKey, { cacheKey, query, count });
        }
    }

    return Array.from(deduped.values());
}

async function fetchWikimediaImageBytes(safeUrl) {
    const cached = wikimediaImageCache.get(safeUrl);
    if (cached && (Date.now() - cached.timestamp) < WIKIMEDIA_IMAGE_CACHE_TTL_MS) {
        setBounded(wikimediaImageCache, safeUrl, cached, MAX_WIKIMEDIA_IMAGE_CACHE);
        return cached;
    }

    if (wikimediaImageInFlight.has(safeUrl)) {
        return wikimediaImageInFlight.get(safeUrl);
    }

    const promise = (async () => {
        if (Date.now() < wikimediaLimitedUntil) {
            const err = new Error("Upstream Wikimedia rate limited");
            err.status = 429;
            throw err;
        }

        return withWikimediaSlot(async () => {
            let currentUrl = safeUrl;
            let response = null;
            for (let hop = 0; hop < 3; hop++) {
                response = await fetch(currentUrl, {
                    headers: { "User-Agent": WIKIMEDIA_USER_AGENT },
                    redirect: "manual"
                });
                if (response.status >= 300 && response.status < 400) {
                    const nextLoc = response.headers?.get?.("location");
                    const safeRedirect = safeWikimediaImageUrl(nextLoc ? new URL(nextLoc, currentUrl).href : "");
                    if (!safeRedirect) {
                        const err = new Error("Unsafe Wikimedia redirect");
                        err.status = 502;
                        throw err;
                    }
                    currentUrl = safeRedirect;
                    continue;
                }
                break;
            }

            if (!response) {
                const err = new Error("Missing Wikimedia response");
                err.status = 502;
                throw err;
            }

            if (response.status === 429) {
                const retrySec = Number(response.headers?.get?.("retry-after")) || 60;
                wikimediaLimitedUntil = Date.now() + Math.min(300, Math.max(10, retrySec)) * 1000;
                const err = new Error("Upstream Wikimedia error: 429");
                err.status = 429;
                throw err;
            }

            if (!response.ok) {
                const err = new Error(`Upstream Wikimedia image error: ${response.status}`);
                err.status = response.status >= 500 ? 502 : response.status;
                throw err;
            }

            const baseType = String(response.headers?.get?.("content-type") || "")
                .split(";")[0]
                .trim()
                .toLowerCase();
            if (baseType !== "image/jpeg" && baseType !== "image/webp" && baseType !== "image/png") {
                const err = new Error("Unsupported Wikimedia image content type");
                err.status = 502;
                throw err;
            }

            const buf = Buffer.from(await response.arrayBuffer());
            if (buf.length === 0 || buf.length > MAX_WIKIMEDIA_IMAGE_BYTES) {
                const err = new Error("Wikimedia image payload out of bounds");
                err.status = 502;
                throw err;
            }

            const entry = {
                contentType: baseType,
                bodyBase64: buf.toString("base64"),
                timestamp: Date.now()
            };
            setBounded(wikimediaImageCache, safeUrl, entry, MAX_WIKIMEDIA_IMAGE_CACHE);
            return entry;
        });
    })().finally(() => {
        wikimediaImageInFlight.delete(safeUrl);
    });

    wikimediaImageInFlight.set(safeUrl, promise);
    return promise;
}

exports._clearCachesForTests = function _clearCachesForTests() {
    pexelsCache.clear();
    pexelsInFlight.clear();
    wikimediaImageCache.clear();
    wikimediaImageInFlight.clear();
    wikimediaWaitQueue.length = 0;
    wikimediaActive = 0;
    rateLimitedUntil = 0;
    wikimediaLimitedUntil = 0;
};

exports.handler = async function handler(event = {}) {
    if (event.httpMethod && event.httpMethod !== "GET") {
        return jsonResponse(405, { error: "Method not allowed" }, { "Allow": "GET" });
    }

    if (!validateSameOriginRequest(event)) {
        return jsonResponse(403, { error: "Forbidden" });
    }

    const params = event.queryStringParameters || {};

    if (params.image !== undefined) {
        const rawImage = typeof params.image === "string" ? params.image : "";
        if (rawImage.length > 1000 || CONTROL_CHARS_RE.test(rawImage)) {
            return jsonResponse(400, { error: "Invalid image URL" });
        }
        const safeUrl = safeWikimediaImageUrl(rawImage);
        if (!safeUrl) {
            return jsonResponse(400, { error: "Invalid image URL" });
        }
        try {
            const entry = await fetchWikimediaImageBytes(safeUrl);
            return {
                statusCode: 200,
                isBase64Encoded: true,
                headers: {
                    "Content-Type": entry.contentType,
                    "Cache-Control": "public, max-age=86400",
                    "Netlify-CDN-Cache-Control": "public, durable, max-age=2592000",
                    "Cross-Origin-Resource-Policy": "same-origin"
                },
                body: entry.bodyBase64
            };
        } catch (err) {
            if (err?.status === 429) {
                return jsonResponse(429, { error: "Wikimedia image temporarily rate limited" }, { "Retry-After": "60" });
            }
            return jsonResponse(502, { error: "Failed fetching Wikimedia image" });
        }
    }

    const apiKey = process.env.PEXELS_KEY;

    if (params.batch !== undefined) {
        const parsedBatch = parsePexelsBatch(params.batch);
        if (!parsedBatch) {
            return jsonResponse(400, { error: "Invalid batch" });
        }
        if (!apiKey) {
            return jsonResponse(500, { error: "Service unavailable" });
        }

        const entries = await Promise.all(
            parsedBatch.map((item) =>
                resolveQueryWithCache(item.query, item.count, apiKey)
                    .then(({ photos, stale }) => ({ item, ok: true, photos, stale }))
                    .catch(() => ({ item, ok: false, photos: [], stale: false }))
            )
        );

        const results = {};
        let successCount = 0;
        let anyStale = false;
        for (const entry of entries) {
            results[entry.item.cacheKey] = entry.photos;
            if (entry.ok) successCount++;
            if (entry.stale) anyStale = true;
        }

        if (successCount === 0) {
            return jsonResponse(500, { error: "Failed fetching Pexels" });
        }

        return jsonResponse(200, { results }, anyStale ? STALE_CACHE_HEADERS : CACHE_HEADERS);
    }

    const trimmedQuery = sanitizeQuery(params.query);
    if (!trimmedQuery) {
        return jsonResponse(400, { error: "Invalid query" });
    }

    const count = sanitizeCount(params.count, 15);
    if (count === null) {
        return jsonResponse(400, { error: "Invalid count" });
    }

    if (!apiKey) {
        return jsonResponse(500, { error: "Service unavailable" });
    }

    try {
        const { photos, stale } = await resolveQueryWithCache(trimmedQuery, count, apiKey);
        return jsonResponse(200, { photos }, stale ? STALE_CACHE_HEADERS : CACHE_HEADERS);
    } catch (err) {
        if (err?.status === 429) {
            return jsonResponse(429, { error: "Image search temporarily rate limited" }, { "Retry-After": "60" });
        }
        return jsonResponse(500, { error: "Failed fetching Pexels" });
    }
};
