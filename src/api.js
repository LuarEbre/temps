import { safeHttpsUrl } from "./security.js";
import { resolveFlagCode } from "./flags.js";

const WEATHER_TTL_MS = 1_200_000; // 20 minutes
const PEXELS_CLIENT_TTL_MS = 604_800_000; // 7 days
const PEXELS_STORAGE_KEY = "temps_pexels_cache_v1";
const FALLBACK_MANIFEST_URL = "/fallbacks.json";
const FALLBACK_IMAGES_BASE = "/Images/Fallbacks";
const MAX_PEXELS_MEMORY = 300;
const MAX_WEATHER_MEMORY = 500;
const MAX_PINNED_IMAGES = 36;
const ALLOWED_IMAGE_HOSTS = ["images.pexels.com", "upload.wikimedia.org", "thumb.wikimedia.org"];
const ALLOWED_PROFILE_HOSTS = ["pexels.com", "commons.wikimedia.org", "wikimedia.org", "en.wikipedia.org"];

const pexelsQueryCache = new Map();
const pexelsInFlight = new Map();
const pendingPexelsQueue = new Map();
const weatherCache = new Map();
const weatherInFlight = new Map();
const pendingWeatherQueue = new Map();
const pinnedImages = new Map();

let storageLoaded = false;
let weatherFlushScheduled = false;
let pexelsFlushScheduled = false;
let fallbackManifest = null;
let fallbackManifestPromise = null;
let fallbackIndexByCode = null;

export function _clearClientCachesForTests() {
    pexelsQueryCache.clear();
    pexelsInFlight.clear();
    pendingPexelsQueue.clear();
    weatherCache.clear();
    weatherInFlight.clear();
    pendingWeatherQueue.clear();
    pinnedImages.clear();
    storageLoaded = false;
    weatherFlushScheduled = false;
    pexelsFlushScheduled = false;
    fallbackManifest = null;
    fallbackManifestPromise = null;
    fallbackIndexByCode = null;
}

export function _setFallbackManifestForTests(manifest) {
    fallbackManifest = manifest && typeof manifest === "object" ? manifest : null;
    fallbackManifestPromise = null;
    fallbackIndexByCode = null;
}

function getFallbackCandidates(manifest, code) {
    if (!fallbackIndexByCode) {
        fallbackIndexByCode = new Map();
        for (const [key, entry] of Object.entries(manifest)) {
            if (!entry || typeof entry !== "object") continue;
            const variantMatch = key.match(/^(.+)_(\d+)$/);
            const baseCode = variantMatch ? variantMatch[1] : key;
            let list = fallbackIndexByCode.get(baseCode);
            if (!list) {
                list = [];
                fallbackIndexByCode.set(baseCode, list);
            }
            list.push({ key, entry });
        }
    }
    return fallbackIndexByCode.get(code) || [];
}

export async function loadFallbackManifest() {
    if (fallbackManifest) return fallbackManifest;
    if (fallbackManifestPromise) return fallbackManifestPromise;
    if (typeof fetch !== "function") return null;

    fallbackManifestPromise = fetch(FALLBACK_MANIFEST_URL)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
            if (data && typeof data === "object") {
                fallbackManifest = data;
                fallbackIndexByCode = null;
                return data;
            }
            return null;
        })
        .catch(() => null)
        .finally(() => {
            fallbackManifestPromise = null;
        });
    return fallbackManifestPromise;
}

async function getTerritoryFallbackImage(city, priority = "auto") {
    const code = resolveFlagCode(city);
    if (!code) return null;
    const manifest = await loadFallbackManifest();
    if (!manifest) return null;

    const candidates = getFallbackCandidates(manifest, code);
    if (candidates.length === 0) return null;

    // Pick randomly when multiple variants exist (e.g., DE, DE_1, DE_2, ...), rotating on decode failure
    const startIdx = candidates.length > 1 ? Math.floor(Math.random() * candidates.length) : 0;
    for (let offset = 0; offset < candidates.length; offset++) {
        const { key, entry } = candidates[(startIdx + offset) % candidates.length];
        const fileName = typeof entry.file === "string" && /^[A-Za-z0-9_.-]+$/.test(entry.file)
            ? entry.file
            : `${key}.webp`;
        const url = `${FALLBACK_IMAGES_BASE}/${encodeURIComponent(fileName)}`;

        if (typeof Image !== "undefined") {
            const loaded = await preloadImage(url, priority);
            if (!loaded) continue;
        }

        const provider = entry.source === "Wikimedia Commons" ? "Wikimedia Commons" : "Pexels";
        const defaultLink = provider === "Wikimedia Commons"
            ? "https://commons.wikimedia.org"
            : "https://www.pexels.com";

        return [{
            url,
            photographer: typeof entry.photographer === "string" && entry.photographer.trim()
                ? entry.photographer.trim()
                : provider,
            photographerLink: safeHttpsUrl(entry.pageUrl, ALLOWED_PROFILE_HOSTS) || defaultLink,
            provider
        }];
    }

    return null;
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

function getPexelsClientStorage() {
    try {
        if (typeof localStorage !== "undefined") return localStorage;
    } catch {
        // Ignore storage access errors
    }
    try {
        if (typeof sessionStorage !== "undefined") return sessionStorage;
    } catch {
        // Ignore storage access errors
    }
    return null;
}

function hydratePexelsFromStorage() {
    const storage = getPexelsClientStorage();
    if (storageLoaded || !storage) return;
    storageLoaded = true;
    try {
        const raw = storage.getItem(PEXELS_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return;
        const now = Date.now();
        for (const [key, entry] of Object.entries(parsed)) {
            const photos = Array.isArray(entry) ? entry : entry?.photos;
            const ts = Array.isArray(entry) ? now : (typeof entry?.ts === "number" ? entry.ts : now);
            if (Array.isArray(photos) && photos.length > 0 && (now - ts) < PEXELS_CLIENT_TTL_MS) {
                setBounded(pexelsQueryCache, key, photos, MAX_PEXELS_MEMORY);
            }
        }
    } catch {
        // Ignore storage read errors (e.g. private mode or corrupted cache).
    }
}

function persistPexelsToStorage() {
    const storage = getPexelsClientStorage();
    if (!storage) return;
    try {
        const now = Date.now();
        const snapshot = {};
        for (const [key, photos] of pexelsQueryCache.entries()) {
            snapshot[key] = { ts: now, photos };
        }
        storage.setItem(PEXELS_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
        // Ignore quota or storage restriction errors.
    }
}

function shouldUseLarge2x() {
    if (typeof window === "undefined") return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return (window.innerWidth * dpr) > 2800;
}

function normalizeCondition(raw) {
    if (!raw || typeof raw !== "object") return null;
    return {
        id: typeof raw.id === "number" && Number.isFinite(raw.id) ? raw.id : null,
        main: typeof raw.main === "string" && raw.main.trim() ? raw.main.trim() : null,
        clouds: typeof raw.clouds === "number" && Number.isFinite(raw.clouds) ? raw.clouds : null,
        windSpeed: typeof raw.windSpeed === "number" && Number.isFinite(raw.windSpeed) ? raw.windSpeed : null
    };
}

function normalizeWeather(data) {
    if (!data || typeof data.temperature !== "number") return null;
    return {
        temperature: data.temperature,
        timezone: typeof data.timezone === "number" ? data.timezone : null,
        elevation: typeof data.elevation === "number" ? data.elevation : null,
        condition: normalizeCondition(data.condition)
    };
}

function flushPexelsBatch() {
    pexelsFlushScheduled = false;
    const items = Array.from(pendingPexelsQueue.values());
    pendingPexelsQueue.clear();
    if (items.length === 0) return;

    // Issue parallel singular canonical URLs over HTTP/2 so Netlify's Edge CDN caches every query globally across all players.
    let anyStored = false;
    const tasks = items.map((item) => {
        const url = `/.netlify/functions/pexels?query=${encodeURIComponent(item.query)}&count=${item.count}`;
        return fetch(url)
            .then(async (response) => {
                if (!response.ok) {
                    throw new Error(`HTTP error! status: ${response.status}`);
                }
                const data = await response.json();
                const photos = Array.isArray(data?.photos) ? data.photos : [];
                if (photos.length > 0) {
                    setBounded(pexelsQueryCache, item.cacheKey, photos, MAX_PEXELS_MEMORY);
                    anyStored = true;
                }
                item.resolve(photos);
            })
            .catch((err) => {
                item.reject(err);
            })
            .finally(() => {
                pexelsInFlight.delete(item.cacheKey);
            });
    });

    Promise.allSettled(tasks).then(() => {
        if (anyStored) {
            persistPexelsToStorage();
        }
    });
}

function flushWeatherBatch() {
    weatherFlushScheduled = false;
    const items = Array.from(pendingWeatherQueue.values());
    pendingWeatherQueue.clear();
    if (items.length === 0) return;

    // Issue parallel singular canonical URLs over HTTP/2 so Netlify's Durable Edge CDN
    // caches every city globally across all concurrent players (matching Pexels caching).
    for (const item of items) {
        const elevParam = item.needsElevation ? "" : "&noElev=1";
        const url = `/.netlify/functions/openWeather?lat=${encodeURIComponent(item.latKey)}&lon=${encodeURIComponent(item.lonKey)}${elevParam}`;
        fetch(url)
            .then(async (response) => {
                if (!response.ok) {
                    throw new Error(`HTTP error! status: ${response.status}`);
                }
                const cleanData = normalizeWeather(await response.json());
                if (cleanData) {
                    setBounded(weatherCache, item.coordKey, { timestamp: Date.now(), data: cleanData }, MAX_WEATHER_MEMORY);
                }
                item.resolve(cleanData);
            })
            .catch((error) => {
                console.error("OpenWeather API error!", error);
                item.resolve(null);
            })
            .finally(() => {
                weatherInFlight.delete(item.coordKey);
            });
    }
}

/**
 * Preloads and decodes an image off-thread, pinning the decoded HTMLImageElement
 * in a bounded LRU cache so the browser retains the bitmap until rendered.
 * @param {string} url
 * @param {"high"|"low"|"auto"} [priority]
 * @returns {Promise<string|null>}
 */
export function preloadImage(url, priority = "auto") {
    if (!url || typeof Image === "undefined") {
        return Promise.resolve(null);
    }

    const existing = pinnedImages.get(url);
    if (existing && existing.complete && existing.naturalWidth > 0) {
        setBounded(pinnedImages, url, existing, MAX_PINNED_IMAGES);
        return Promise.resolve(url);
    }

    return new Promise((resolve) => {
        const img = new Image();
        img.decoding = "async";
        if ("fetchPriority" in img) {
            img.fetchPriority = priority;
        }
        img.src = url;

        const finish = (ok) => {
            const hasDimensions = typeof img.naturalWidth !== "number" || img.naturalWidth > 0;
            if (ok && hasDimensions) {
                setBounded(pinnedImages, url, img, MAX_PINNED_IMAGES);
                resolve(url);
            } else {
                resolve(null);
            }
        };

        if (img.decode) {
            img.decode().then(() => finish(true)).catch(() => finish(false));
        } else {
            img.onload = () => finish(true);
            img.onerror = () => finish(false);
        }
    });
}

function fetchPexelsPhotos(searchQuery, count) {
    hydratePexelsFromStorage();
    const cacheKey = `${searchQuery.toLowerCase()}::${count}`;

    if (pexelsQueryCache.has(cacheKey)) {
        const cached = pexelsQueryCache.get(cacheKey);
        setBounded(pexelsQueryCache, cacheKey, cached, MAX_PEXELS_MEMORY);
        return Promise.resolve(cached);
    }

    if (pexelsInFlight.has(cacheKey)) {
        return pexelsInFlight.get(cacheKey);
    }

    const promise = new Promise((resolve, reject) => {
        pendingPexelsQueue.set(cacheKey, { cacheKey, query: searchQuery, count, resolve, reject });
        if (!pexelsFlushScheduled) {
            pexelsFlushScheduled = true;
            queueMicrotask(flushPexelsBatch);
        }
    });

    pexelsInFlight.set(cacheKey, promise);
    return promise;
}

/**
 * Fetches and pre-decodes a background photo for the given city.
 * @param {object} city
 * @param {{ priority?: "high"|"low"|"auto" }} [options]
 * @returns {Promise<Array<{ url: string, photographer: string, photographerLink: string }>|null>}
 */
export async function fetchCityImage(city, { priority = "auto" } = {}) {
    const isObscure = (city.population || 0) < 100000;
    const searchQuery = isObscure
        ? String(city.country || "")
        : `${city.city_ascii}, ${city.country}`;
    const count = isObscure ? 15 : 5;

    try {
        const photos = await fetchPexelsPhotos(searchQuery, count);
        if (photos && photos.length > 0) {
            const startIdx = isObscure ? Math.floor(Math.random() * photos.length) : 0;
            const canPreloadInBrowser = typeof Image !== "undefined";
            const maxAttempts = canPreloadInBrowser ? Math.min(photos.length, 6) : 1;
            const useLarge2x = shouldUseLarge2x();

            for (let offset = 0; offset < maxAttempts; offset++) {
                const selected = photos[(startIdx + offset) % photos.length];
                const rawCandidates = useLarge2x
                    ? [selected.large2x, selected.url]
                    : [selected.url, selected.large2x];

                const seenUrls = new Set();
                for (const rawCandidate of rawCandidates) {
                    const chosenUrl = safeHttpsUrl(rawCandidate, ALLOWED_IMAGE_HOSTS);
                    if (!chosenUrl || seenUrls.has(chosenUrl)) continue;
                    seenUrls.add(chosenUrl);

                    const isWikimedia = chosenUrl.includes("wikimedia.org");
                    const resolvedUrl = (canPreloadInBrowser && isWikimedia)
                        ? `/.netlify/functions/pexels?image=${encodeURIComponent(chosenUrl)}`
                        : chosenUrl;

                    if (canPreloadInBrowser) {
                        const loadedUrl = await preloadImage(resolvedUrl, priority);
                        if (!loadedUrl) continue;
                    }

                    const provider = typeof selected.provider === "string" && selected.provider
                        ? selected.provider
                        : (isWikimedia ? "Wikimedia Commons" : "Pexels");

                    return [{
                        url: resolvedUrl,
                        photographer: typeof selected.photographer === "string" ? selected.photographer : provider,
                        photographerLink: safeHttpsUrl(
                            selected.photographerLink,
                            ALLOWED_PROFILE_HOSTS
                        ) || (provider === "Wikimedia Commons" ? "https://commons.wikimedia.org" : "https://www.pexels.com"),
                        provider
                    }];
                }
            }
        }
    } catch (error) {
        console.error(`Pexels API error: trying territory fallback for ${city.city_ascii}`, error);
    }

    // Guaranteed local 1080p WebP territory fallback with persistent attribution
    return getTerritoryFallbackImage(city, priority);
}

/**
 * Fetches live temperature, timezone, elevation (unless statically present on city),
 * and weather condition summary with in-memory caching, in-flight deduplication,
 * and parallel canonical CDN-cacheable requests.
 * @param {object} city
 * @returns {Promise<{ temperature: number, timezone: number|null, elevation: number|null, condition: object|null }|null>}
 */
export function getWeatherInCity(city) {
    const latNum = Number(city.lat);
    const lonNum = Number(city.lng);
    const latKey = latNum.toFixed(4);
    const lonKey = lonNum.toFixed(4);
    const coordKey = `${latKey},${lonKey}`;
    const hasStaticElevation = typeof city?.elevation === "number" && Number.isFinite(city.elevation);
    const now = Date.now();

    const cached = weatherCache.get(coordKey);
    if (
        cached &&
        (now - cached.timestamp) < WEATHER_TTL_MS &&
        (hasStaticElevation || typeof cached.data?.elevation === "number")
    ) {
        setBounded(weatherCache, coordKey, cached, MAX_WEATHER_MEMORY);
        return Promise.resolve(cached.data);
    }

    if (weatherInFlight.has(coordKey)) {
        const queued = pendingWeatherQueue.get(coordKey);
        if (queued && !hasStaticElevation) {
            queued.needsElevation = true;
        }
        return weatherInFlight.get(coordKey);
    }

    const promise = new Promise((resolve) => {
        pendingWeatherQueue.set(coordKey, {
            coordKey,
            latKey,
            lonKey,
            needsElevation: !hasStaticElevation,
            resolve
        });
        if (!weatherFlushScheduled) {
            weatherFlushScheduled = true;
            queueMicrotask(flushWeatherBatch);
        }
    });

    weatherInFlight.set(coordKey, promise);
    return promise;
}
