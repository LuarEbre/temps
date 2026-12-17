const PEXELS_TTL_MS = 86_400_000; // 24 hours
const MAX_PEXELS_CACHE = 1000;
const MAX_BATCH_QUERIES = 12;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const pexelsCache = new Map();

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

async function fetchSinglePexels(trimmedQuery, count, apiKey) {
    const url = new URL("https://api.pexels.com/v1/search");
    url.searchParams.set("query", trimmedQuery);
    url.searchParams.set("per_page", String(count));
    url.searchParams.set("orientation", "landscape");
    url.searchParams.set("people_count", "0");

    const response = await fetch(url.toString(), {
        headers: { Authorization: apiKey }
    });

    if (!response.ok) {
        throw new Error(`Upstream Pexels error: ${response.status}`);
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
                photographerLink: safePexelsProfileUrl(photo?.photographer_url)
            };
        })
        .filter(Boolean);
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

exports._clearCachesForTests = function _clearCachesForTests() {
    pexelsCache.clear();
};

exports.handler = async function handler(event = {}) {
    if (event.httpMethod && event.httpMethod !== "GET") {
        return jsonResponse(405, { error: "Method not allowed" }, { "Allow": "GET" });
    }

    if (!validateSameOriginRequest(event)) {
        return jsonResponse(403, { error: "Forbidden" });
    }

    const params = event.queryStringParameters || {};
    const apiKey = process.env.PEXELS_KEY;
    const now = Date.now();

    if (params.batch !== undefined) {
        const parsedBatch = parsePexelsBatch(params.batch);
        if (!parsedBatch) {
            return jsonResponse(400, { error: "Invalid batch" });
        }
        if (!apiKey) {
            return jsonResponse(500, { error: "Service unavailable" });
        }

        const results = {};
        const missing = [];

        for (const item of parsedBatch) {
            const cached = pexelsCache.get(item.cacheKey);
            if (cached && (now - cached.timestamp) < PEXELS_TTL_MS) {
                results[item.cacheKey] = cached.data.photos;
            } else {
                missing.push(item);
            }
        }

        if (missing.length === 0) {
            return jsonResponse(200, { results }, CACHE_HEADERS);
        }

        const entries = await Promise.all(
            missing.map((item) =>
                fetchSinglePexels(item.query, item.count, apiKey)
                    .then((photos) => ({ item, ok: true, photos }))
                    .catch(() => ({ item, ok: false, photos: [] }))
            )
        );

        let successCount = Object.keys(results).length;
        for (const entry of entries) {
            if (!entry.ok) {
                results[entry.item.cacheKey] = [];
                continue;
            }
            const payload = { photos: entry.photos };
            setBounded(pexelsCache, entry.item.cacheKey, { timestamp: Date.now(), data: payload }, MAX_PEXELS_CACHE);
            results[entry.item.cacheKey] = entry.photos;
            successCount++;
        }

        if (successCount === 0) {
            return jsonResponse(500, { error: "Failed fetching Pexels" });
        }

        return jsonResponse(200, { results }, CACHE_HEADERS);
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

    const cacheKey = `${trimmedQuery.toLowerCase()}::${count}`;
    const cached = pexelsCache.get(cacheKey);
    if (cached && (now - cached.timestamp) < PEXELS_TTL_MS) {
        return jsonResponse(200, cached.data, CACHE_HEADERS);
    }

    try {
        const photos = await fetchSinglePexels(trimmedQuery, count, apiKey);
        const payload = { photos };
        setBounded(pexelsCache, cacheKey, { timestamp: now, data: payload }, MAX_PEXELS_CACHE);

        return jsonResponse(200, payload, CACHE_HEADERS);
    } catch {
        return jsonResponse(500, { error: "Failed fetching Pexels" });
    }
};
