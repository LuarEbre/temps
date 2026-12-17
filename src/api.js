import { safeHttpsUrl } from "./security.js";

const WEATHER_TTL_MS = 300_000; // 5 minutes
const PEXELS_STORAGE_KEY = "temps_pexels_cache_v1";
const MAX_PEXELS_MEMORY = 300;
const MAX_WEATHER_MEMORY = 500;
const MAX_PINNED_IMAGES = 36;
const MAX_BATCH_SIZE = 12;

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

function hydratePexelsFromSessionStorage() {
    if (storageLoaded || typeof sessionStorage === "undefined") return;
    storageLoaded = true;
    try {
        const raw = sessionStorage.getItem(PEXELS_STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return;
        for (const [key, photos] of Object.entries(parsed)) {
            if (Array.isArray(photos) && photos.length > 0) {
                setBounded(pexelsQueryCache, key, photos, MAX_PEXELS_MEMORY);
            }
        }
    } catch {
        // Ignore storage read errors (e.g. private mode or corrupted cache).
    }
}

function persistPexelsToSessionStorage() {
    if (typeof sessionStorage === "undefined") return;
    try {
        const snapshot = {};
        for (const [key, photos] of pexelsQueryCache.entries()) {
            snapshot[key] = photos;
        }
        sessionStorage.setItem(PEXELS_STORAGE_KEY, JSON.stringify(snapshot));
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

    for (let i = 0; i < items.length; i += MAX_BATCH_SIZE) {
        const chunk = items.slice(i, i + MAX_BATCH_SIZE);

        if (chunk.length === 1) {
            const item = chunk[0];
            const url = `/.netlify/functions/pexels?query=${encodeURIComponent(item.query)}&count=${item.count}`;
            fetch(url)
                .then(async (response) => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    const data = await response.json();
                    const photos = Array.isArray(data?.photos) ? data.photos : [];
                    if (photos.length > 0) {
                        setBounded(pexelsQueryCache, item.cacheKey, photos, MAX_PEXELS_MEMORY);
                        persistPexelsToSessionStorage();
                    }
                    item.resolve(photos);
                })
                .catch((err) => {
                    item.reject(err);
                })
                .finally(() => {
                    pexelsInFlight.delete(item.cacheKey);
                });
        } else {
            const batchPayload = chunk.map((x) => ({ q: x.query, c: x.count }));
            const url = `/.netlify/functions/pexels?batch=${encodeURIComponent(JSON.stringify(batchPayload))}`;
            fetch(url)
                .then(async (response) => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    const data = await response.json();
                    const results = data?.results || {};
                    let anyStored = false;
                    for (const item of chunk) {
                        const photos = Array.isArray(results[item.cacheKey]) ? results[item.cacheKey] : [];
                        if (photos.length > 0) {
                            setBounded(pexelsQueryCache, item.cacheKey, photos, MAX_PEXELS_MEMORY);
                            anyStored = true;
                        }
                        item.resolve(photos);
                    }
                    if (anyStored) {
                        persistPexelsToSessionStorage();
                    }
                })
                .catch((err) => {
                    for (const item of chunk) {
                        item.reject(err);
                    }
                })
                .finally(() => {
                    for (const item of chunk) {
                        pexelsInFlight.delete(item.cacheKey);
                    }
                });
        }
    }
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
            if (ok) {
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
    hydratePexelsFromSessionStorage();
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
    const count = isObscure ? 15 : 1;

    try {
        const photos = await fetchPexelsPhotos(searchQuery, count);
        if (!photos || photos.length === 0) {
            return null;
        }

        const selected = isObscure
            ? photos[Math.floor(Math.random() * photos.length)]
            : photos[0];

        const preferredUrl = shouldUseLarge2x()
            ? (selected.large2x || selected.url)
            : (selected.url || selected.large2x);

        const chosenUrl = safeHttpsUrl(preferredUrl, ["images.pexels.com"]);
        if (!chosenUrl) return null;

        await preloadImage(chosenUrl, priority);

        return [{
            url: chosenUrl,
            photographer: typeof selected.photographer === "string" ? selected.photographer : "Pexels",
            photographerLink: safeHttpsUrl(selected.photographerLink, ["pexels.com"]) || "https://www.pexels.com"
        }];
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
