const WEATHER_TTL_MS = 300_000; // 5 minutes
const MAX_WEATHER_CACHE = 2000;
const MAX_ELEVATION_CACHE = 5000;
const MAX_BATCH_COORDS = 12;

const weatherCache = new Map();
const elevationCache = new Map();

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

function parseCoordinate(rawValue, min, max) {
    if (rawValue === undefined || rawValue === null) return null;
    const str = String(rawValue).trim();
    if (str === "") return null;
    const num = Number(str);
    if (!Number.isFinite(num) || num < min || num > max) return null;
    return num;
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
    "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=60",
    "Netlify-CDN-Cache-Control": "public, durable, max-age=300, stale-while-revalidate=60"
};

async function fetchElevationsBatch(items) {
    const elevMap = new Map();
    const missing = [];

    for (const item of items) {
        if (elevationCache.has(item.coordKey)) {
            elevMap.set(item.coordKey, elevationCache.get(item.coordKey));
        } else {
            missing.push(item);
        }
    }

    if (missing.length === 0) {
        return elevMap;
    }

    const elevationUrl = new URL("https://api.open-meteo.com/v1/elevation");
    elevationUrl.searchParams.set("latitude", missing.map((x) => x.latKey).join(","));
    elevationUrl.searchParams.set("longitude", missing.map((x) => x.lonKey).join(","));

    try {
        const res = await fetch(elevationUrl.toString(), { signal: AbortSignal.timeout(2500) });
        if (res.ok) {
            const data = await res.json();
            const arr = Array.isArray(data?.elevation) ? data.elevation : [];
            for (let i = 0; i < missing.length; i++) {
                const val = typeof arr[i] === "number" ? arr[i] : null;
                if (val !== null) {
                    setBounded(elevationCache, missing[i].coordKey, val, MAX_ELEVATION_CACHE);
                }
                elevMap.set(missing[i].coordKey, val);
            }
            return elevMap;
        }
    } catch {
        // Gracefully degrade elevation to null so weather delivery never stalls.
    }

    for (const item of missing) {
        elevMap.set(item.coordKey, null);
    }
    return elevMap;
}

async function fetchWeatherSingle(latKey, lonKey, apiKey) {
    const weatherUrl = new URL("https://pro.openweathermap.org/data/2.5/weather");
    weatherUrl.searchParams.set("lat", latKey);
    weatherUrl.searchParams.set("lon", lonKey);
    weatherUrl.searchParams.set("appid", apiKey);
    weatherUrl.searchParams.set("units", "metric");

    const weatherResponse = await fetch(weatherUrl.toString());
    if (!weatherResponse.ok) {
        throw new Error(`Upstream weather error: ${weatherResponse.status}`);
    }

    const weatherData = await weatherResponse.json();
    const temperature = typeof weatherData?.main?.temp === "number" ? weatherData.main.temp : null;
    const timezone = typeof weatherData?.timezone === "number" ? weatherData.timezone : null;
    return { temperature, timezone };
}

function parseCoordsBatch(rawCoords) {
    if (typeof rawCoords !== "string" || rawCoords.trim() === "") {
        return null;
    }

    const pairs = rawCoords.split("|");
    if (pairs.length < 1 || pairs.length > MAX_BATCH_COORDS) {
        return null;
    }

    const deduped = new Map();
    for (const pair of pairs) {
        const parts = pair.split(",");
        if (parts.length !== 2) return null;

        const latNum = parseCoordinate(parts[0], -90, 90);
        const lonNum = parseCoordinate(parts[1], -180, 180);
        if (latNum === null || lonNum === null) return null;

        const latKey = latNum.toFixed(4);
        const lonKey = lonNum.toFixed(4);
        const coordKey = `${latKey},${lonKey}`;
        if (!deduped.has(coordKey)) {
            deduped.set(coordKey, { coordKey, latKey, lonKey });
        }
    }

    return Array.from(deduped.values());
}

exports._clearCachesForTests = function _clearCachesForTests() {
    weatherCache.clear();
    elevationCache.clear();
};

exports.handler = async function handler(event = {}) {
    if (event.httpMethod && event.httpMethod !== "GET") {
        return jsonResponse(405, { error: "Method not allowed" }, { "Allow": "GET" });
    }

    if (!validateSameOriginRequest(event)) {
        return jsonResponse(403, { error: "Forbidden" });
    }

    const params = event.queryStringParameters || {};
    const apiKey = process.env.OPEN_WEATHER_KEY;
    const now = Date.now();

    if (params.coords !== undefined) {
        const parsedBatch = parseCoordsBatch(params.coords);
        if (!parsedBatch) {
            return jsonResponse(400, { error: "Invalid coordinates" });
        }
        if (!apiKey) {
            return jsonResponse(500, { error: "Service unavailable" });
        }

        const results = {};
        const missing = [];

        for (const item of parsedBatch) {
            const cached = weatherCache.get(item.coordKey);
            if (cached && (now - cached.timestamp) < WEATHER_TTL_MS) {
                results[item.coordKey] = cached.data;
            } else {
                missing.push(item);
            }
        }

        if (missing.length === 0) {
            return jsonResponse(200, { results }, CACHE_HEADERS);
        }

        const elevPromise = fetchElevationsBatch(missing);
        const weatherPromises = missing.map((item) =>
            fetchWeatherSingle(item.latKey, item.lonKey, apiKey)
                .then((data) => ({ item, ok: true, data }))
                .catch(() => ({ item, ok: false, data: null }))
        );

        const [elevMap, weatherEntries] = await Promise.all([
            elevPromise,
            Promise.all(weatherPromises)
        ]);

        let successCount = Object.keys(results).length;
        for (const entry of weatherEntries) {
            if (!entry.ok || !entry.data || typeof entry.data.temperature !== "number") {
                results[entry.item.coordKey] = null;
                continue;
            }
            const cleanData = {
                temperature: entry.data.temperature,
                timezone: entry.data.timezone,
                elevation: elevMap.get(entry.item.coordKey) ?? null
            };
            setBounded(weatherCache, entry.item.coordKey, { timestamp: Date.now(), data: cleanData }, MAX_WEATHER_CACHE);
            results[entry.item.coordKey] = cleanData;
            successCount++;
        }

        if (successCount === 0) {
            return jsonResponse(500, { error: "Failed fetching data" });
        }

        return jsonResponse(200, { results }, CACHE_HEADERS);
    }

    const latNum = parseCoordinate(params.lat, -90, 90);
    const lonNum = parseCoordinate(params.lon, -180, 180);

    if (latNum === null || lonNum === null) {
        return jsonResponse(400, { error: "Invalid coordinates" });
    }

    if (!apiKey) {
        return jsonResponse(500, { error: "Service unavailable" });
    }

    const latKey = latNum.toFixed(4);
    const lonKey = lonNum.toFixed(4);
    const coordKey = `${latKey},${lonKey}`;

    const cachedWeather = weatherCache.get(coordKey);
    if (cachedWeather && (now - cachedWeather.timestamp) < WEATHER_TTL_MS) {
        return jsonResponse(200, cachedWeather.data, CACHE_HEADERS);
    }

    try {
        const [weatherData, elevMap] = await Promise.all([
            fetchWeatherSingle(latKey, lonKey, apiKey),
            fetchElevationsBatch([{ coordKey, latKey, lonKey }])
        ]);

        const cleanData = {
            temperature: weatherData.temperature,
            timezone: weatherData.timezone,
            elevation: elevMap.get(coordKey) ?? null
        };

        setBounded(weatherCache, coordKey, { timestamp: now, data: cleanData }, MAX_WEATHER_CACHE);

        return jsonResponse(200, cleanData, CACHE_HEADERS);
    } catch {
        return jsonResponse(500, { error: "Failed fetching data" });
    }
};
