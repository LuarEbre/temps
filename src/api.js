import { safeHttpsUrl } from "./security.js";

const WEATHER_TTL_MS = 300_000; // 5 minutes
const PEXELS_CLIENT_TTL_MS = 604_800_000; // 7 days
const PEXELS_STORAGE_KEY = "temps_pexels_cache_v1";
const MAX_PEXELS_MEMORY = 300;
const MAX_WEATHER_MEMORY = 500;
const MAX_PINNED_IMAGES = 36;
const MAX_BATCH_SIZE = 12;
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

function normalizeWeather(data) {
    if (!data || typeof data.temperature !== "number") return null;
    return {
        temperature: data.temperature,
        timezone: typeof data.timezone === "number" ? data.timezone : null,
        elevation: typeof data.elevation === "number" ? data.elevation : null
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

    for (let i = 0; i < items.length; i += MAX_BATCH_SIZE) {
        const chunk = items.slice(i, i + MAX_BATCH_SIZE);

        if (chunk.length === 1) {
            const item = chunk[0];
            const url = `/.netlify/functions/openWeather?lat=${encodeURIComponent(item.latKey)}&lon=${encodeURIComponent(item.lonKey)}`;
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
        } else {
            const coordsParam = chunk.map((x) => x.coordKey).join("|");
            const url = `/.netlify/functions/openWeather?coords=${encodeURIComponent(coordsParam)}`;
            fetch(url)
                .then(async (response) => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    const data = await response.json();
                    const results = data?.results || {};
                    const now = Date.now();
                    for (const item of chunk) {
                        const cleanData = normalizeWeather(results[item.coordKey]);
                        if (cleanData) {
                            setBounded(weatherCache, item.coordKey, { timestamp: now, data: cleanData }, MAX_WEATHER_MEMORY);
                        }
                        item.resolve(cleanData);
                    }
                })
                .catch((error) => {
                    console.error("OpenWeather API error!", error);
                    for (const item of chunk) {
                        item.resolve(null);
                    }
                })
                .finally(() => {
                    for (const item of chunk) {
                        weatherInFlight.delete(item.coordKey);
                    }
                });
        }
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
        if (!photos || photos.length === 0) {
            return null;
        }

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

        return null;
    } catch (error) {
        console.error(`Pexels API error: displaying placeholder image for ${city.city_ascii}`, error);
        return null;
    }
}

/**
 * Fetches live temperature, timezone, and elevation for a city with in-memory caching,
 * in-flight deduplication, and automatic microtask batch coalescing.
 * @param {object} city
 * @returns {Promise<{ temperature: number, timezone: number|null, elevation: number|null }|null>}
 */
export function getWeatherInCity(city) {
    const latNum = Number(city.lat);
    const lonNum = Number(city.lng);
    const latKey = latNum.toFixed(4);
    const lonKey = lonNum.toFixed(4);
    const coordKey = `${latKey},${lonKey}`;
    const now = Date.now();

    const cached = weatherCache.get(coordKey);
    if (cached && (now - cached.timestamp) < WEATHER_TTL_MS) {
        setBounded(weatherCache, coordKey, cached, MAX_WEATHER_MEMORY);
        return Promise.resolve(cached.data);
    }

    if (weatherInFlight.has(coordKey)) {
        return weatherInFlight.get(coordKey);
    }

    const promise = new Promise((resolve) => {
        pendingWeatherQueue.set(coordKey, { coordKey, latKey, lonKey, resolve });
        if (!weatherFlushScheduled) {
            weatherFlushScheduled = true;
            queueMicrotask(flushWeatherBatch);
        }
    });

    weatherInFlight.set(coordKey, promise);
    return promise;
}
