export const BADGES_STORAGE_KEY = "temps_badges_v1";
export const CLOSE_CALL_THRESHOLD_C = 0.5;
export const TIE_EPSILON_DECIMALS = 2;

export function isExactTie(tempAC, tempBC) {
    if (
        typeof tempAC !== "number" ||
        !Number.isFinite(tempAC) ||
        typeof tempBC !== "number" ||
        !Number.isFinite(tempBC)
    ) {
        return false;
    }
    const scale = 10 ** TIE_EPSILON_DECIMALS;
    return Math.round(tempAC * scale) === Math.round(tempBC * scale);
}

const SAFE_SVG_PATH_RE = /^\/Images\/SVGs\/[A-Za-z0-9/_\-.]+\.svg$/;

let badgeManifest = [];
let badgeManifestPromise = null;
let cachedState = null;
let territoryCatalog = [];
const changeListeners = new Set();

function createEmptyState() {
    return {
        version: 1,
        bestStreak: 0,
        closeCalls: 0,
        countries: [],
        maxTempC: null,
        minTempC: null,
        maxTempDiffC: null,
        sameTerritoryWins: 0,
        twinCityWins: 0,
        identityCrisisWins: 0,
        nameInsideWins: 0,
        newVsOldWins: 0,
        saintOffWins: 0,
        aToZWins: 0,
        playedHours: [],
        unlocked: {},
        unseen: [],
        trackedBadgeId: null
    };
}

function safeReadStorage(storage, key) {
    if (!storage) return null;
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
}

function safeWriteStorage(storage, key, value) {
    if (!storage) return;
    try {
        storage.setItem(key, value);
    } catch {
        // Ignore private browsing or storage quota errors
    }
}

function getDefaultStorage() {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}

/**
 * Normalizes a city into its canonical country/territory key so shared ISO2
 * territories (BQ, SH) stay distinct while casing variants (GS) collapse cleanly
 * into the exact 245 unique territories in worldcities_filtered.json.
 */
export function normalizeTerritoryKey(city) {
    if (!city || typeof city.iso2 !== "string" || typeof city.country !== "string") {
        return "";
    }
    const iso = city.iso2.trim().toUpperCase();
    const country = city.country.trim().toLowerCase();
    if (!iso || !country) return "";
    return `${iso}:${country}`;
}

function foldAscii(str) {
    return str
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[łŁ]/g, "l")
        .replace(/[øØ]/g, "o")
        .replace(/[đĐðÐ]/g, "d")
        .replace(/ß/g, "ss")
        .replace(/[æÆ]/g, "ae")
        .replace(/ı/g, "i")
        .replace(/İ/g, "I")
        .replace(/[əƏ]/g, "e")
        .replace(/[ʻ‘’ʼ`´]/g, "'");
}

export function normalizeCityName(city) {
    if (!city || typeof city.city_ascii !== "string") {
        return "";
    }
    return foldAscii(city.city_ascii).trim().replace(/\s+/g, " ").toLowerCase();
}

const NEW_PREFIX_RE = /^(?:new|nova|novo|nuevo|nueva|neu|nouvelle|nouveau)\s+(.+)$/i;
const SAINT_PREFIX_RE = /^(?:san|santa|santo|saint|sainte|st\.?|sao|sankt)[\s-]+/i;

function normalizeCountryName(city) {
    if (!city || typeof city.country !== "string") {
        return "";
    }
    return foldAscii(city.country).trim().replace(/\s+/g, " ").toLowerCase();
}

function getFirstAsciiLetter(name) {
    const m = foldAscii(name).match(/[a-z]/i);
    return m ? m[0].toLowerCase() : "";
}

export function isIdentityCrisisMatch(leftCity, rightCity) {
    const leftKey = normalizeTerritoryKey(leftCity);
    const rightKey = normalizeTerritoryKey(rightCity);
    if (!leftKey || !rightKey || leftKey === rightKey) return false;
    const leftName = normalizeCityName(leftCity);
    const rightName = normalizeCityName(rightCity);
    const leftCountry = normalizeCountryName(leftCity);
    const rightCountry = normalizeCountryName(rightCity);
    return Boolean(
        (leftName && rightCountry && leftName === rightCountry) ||
        (rightName && leftCountry && rightName === leftCountry)
    );
}

export function isNameInsideMatch(leftCity, rightCity) {
    const leftName = normalizeCityName(leftCity);
    const rightName = normalizeCityName(rightCity);
    if (!leftName || !rightName || leftName === rightName) return false;
    const shorter = leftName.length < rightName.length ? leftName : rightName;
    const longer = leftName.length < rightName.length ? rightName : leftName;
    if (shorter.length < 3) return false;
    return longer.includes(shorter);
}

export function isNewVsOldMatch(leftCity, rightCity) {
    const leftName = normalizeCityName(leftCity);
    const rightName = normalizeCityName(rightCity);
    if (!leftName || !rightName || leftName === rightName) return false;
    const leftMatch = leftName.match(NEW_PREFIX_RE);
    const rightMatch = rightName.match(NEW_PREFIX_RE);
    return Boolean(
        (leftMatch && leftMatch[1].trim() === rightName) ||
        (rightMatch && rightMatch[1].trim() === leftName)
    );
}

export function isSaintCity(city) {
    const name = normalizeCityName(city);
    return Boolean(name && SAINT_PREFIX_RE.test(name));
}

export function isSaintOffMatch(leftCity, rightCity) {
    return isSaintCity(leftCity) && isSaintCity(rightCity);
}

export function isAToZMatch(leftCity, rightCity) {
    const firstA = getFirstAsciiLetter(normalizeCityName(leftCity));
    const firstB = getFirstAsciiLetter(normalizeCityName(rightCity));
    return (firstA === "a" && firstB === "z") || (firstA === "z" && firstB === "a");
}

/**
 * Registers the full list of reachable countries & territories from worldcities_filtered.json
 * so Explorer badges can compute the exact alphabetical list of missing countries/territories.
 */
export function registerTerritoryCatalog(cities) {
    if (!Array.isArray(cities)) return territoryCatalog;
    const byKey = new Map();
    for (const city of cities) {
        const key = normalizeTerritoryKey(city);
        if (!key || byKey.has(key)) continue;
        byKey.set(key, city.country.trim());
    }
    territoryCatalog = Array.from(byKey.entries())
        .map(([key, name]) => ({ key, name }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    notifyChange([]);
    return territoryCatalog;
}

export function getMissingCountries(storage = getDefaultStorage()) {
    if (territoryCatalog.length === 0) return [];
    const state = loadBadgeState(storage);
    const guessedSet = new Set(state.countries);
    const missing = [];
    for (const item of territoryCatalog) {
        if (!guessedSet.has(item.key)) {
            missing.push(item.name);
        }
    }
    return missing;
}

export function sanitizeBadgeSvgPath(rawPath) {
    if (typeof rawPath !== "string") return "";
    const trimmed = rawPath.trim();
    if (trimmed.includes("..") || !SAFE_SVG_PATH_RE.test(trimmed)) {
        return "";
    }
    return trimmed;
}

function sanitizeManifestEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.id !== "string" || !raw.id.trim()) return null;
    if (typeof raw.name !== "string") return null;
    if (typeof raw.description !== "string") return null;
    if (typeof raw.metric !== "string" || typeof raw.target !== "number" || !Number.isFinite(raw.target)) {
        return null;
    }

    return {
        id: raw.id.trim(),
        name: raw.name.trim(),
        description: raw.description.trim(),
        descriptionF: typeof raw.descriptionF === "string" ? raw.descriptionF.trim() : "",
        unlockedDescription: typeof raw.unlockedDescription === "string" ? raw.unlockedDescription.trim() : "",
        unlockedDescriptionF: typeof raw.unlockedDescriptionF === "string" ? raw.unlockedDescriptionF.trim() : "",
        category: typeof raw.category === "string" ? raw.category.trim() : "general",
        tier: Number.isInteger(raw.tier) && raw.tier >= 1 && raw.tier <= 4 ? raw.tier : 1,
        svg: sanitizeBadgeSvgPath(raw.svg),
        metric: raw.metric.trim(),
        comparator: raw.comparator === "lte" ? "lte" : "gte",
        target: raw.target
    };
}

export function setBadgesManifest(entries) {
    badgeManifest = Array.isArray(entries)
        ? entries.map(sanitizeManifestEntry).filter(Boolean)
        : [];
    return badgeManifest;
}

export function getBadgesManifest() {
    return badgeManifest;
}

export async function loadBadgesManifest(url = "/badges.json") {
    if (badgeManifest.length > 0) return badgeManifest;
    if (badgeManifestPromise) return badgeManifestPromise;

    badgeManifestPromise = fetch(url)
        .then(async (res) => {
            if (!res.ok) throw new Error(`Failed loading badges.json (${res.status})`);
            const raw = await res.json();
            return setBadgesManifest(raw);
        })
        .catch((err) => {
            console.error("Failed loading badges manifest:", err);
            badgeManifestPromise = null;
            return [];
        });

    return badgeManifestPromise;
}

function sanitizeLoadedState(raw) {
    const state = createEmptyState();
    if (!raw || typeof raw !== "object") return state;

    if (typeof raw.bestStreak === "number" && Number.isFinite(raw.bestStreak) && raw.bestStreak >= 0) {
        state.bestStreak = Math.floor(raw.bestStreak);
    }
    if (typeof raw.closeCalls === "number" && Number.isFinite(raw.closeCalls) && raw.closeCalls >= 0) {
        state.closeCalls = Math.floor(raw.closeCalls);
    }
    if (Array.isArray(raw.countries)) {
        const seen = new Set();
        for (const item of raw.countries) {
            if (typeof item === "string" && item.trim()) {
                seen.add(item.trim());
            }
        }
        state.countries = Array.from(seen);
    }
    if (typeof raw.maxTempC === "number" && Number.isFinite(raw.maxTempC)) {
        state.maxTempC = raw.maxTempC;
    }
    if (typeof raw.minTempC === "number" && Number.isFinite(raw.minTempC)) {
        state.minTempC = raw.minTempC;
    }
    if (typeof raw.maxTempDiffC === "number" && Number.isFinite(raw.maxTempDiffC) && raw.maxTempDiffC >= 0) {
        state.maxTempDiffC = raw.maxTempDiffC;
    }
    if (typeof raw.sameTerritoryWins === "number" && Number.isFinite(raw.sameTerritoryWins) && raw.sameTerritoryWins >= 0) {
        state.sameTerritoryWins = Math.floor(raw.sameTerritoryWins);
    }
    if (typeof raw.twinCityWins === "number" && Number.isFinite(raw.twinCityWins) && raw.twinCityWins >= 0) {
        state.twinCityWins = Math.floor(raw.twinCityWins);
    }
    if (typeof raw.identityCrisisWins === "number" && Number.isFinite(raw.identityCrisisWins) && raw.identityCrisisWins >= 0) {
        state.identityCrisisWins = Math.floor(raw.identityCrisisWins);
    }
    if (typeof raw.nameInsideWins === "number" && Number.isFinite(raw.nameInsideWins) && raw.nameInsideWins >= 0) {
        state.nameInsideWins = Math.floor(raw.nameInsideWins);
    }
    if (typeof raw.newVsOldWins === "number" && Number.isFinite(raw.newVsOldWins) && raw.newVsOldWins >= 0) {
        state.newVsOldWins = Math.floor(raw.newVsOldWins);
    }
    if (typeof raw.saintOffWins === "number" && Number.isFinite(raw.saintOffWins) && raw.saintOffWins >= 0) {
        state.saintOffWins = Math.floor(raw.saintOffWins);
    }
    if (typeof raw.aToZWins === "number" && Number.isFinite(raw.aToZWins) && raw.aToZWins >= 0) {
        state.aToZWins = Math.floor(raw.aToZWins);
    }
    if (Array.isArray(raw.playedHours)) {
        const hourSet = new Set();
        for (const h of raw.playedHours) {
            if (Number.isInteger(h) && h >= 0 && h <= 23) {
                hourSet.add(h);
            }
        }
        state.playedHours = Array.from(hourSet).sort((a, b) => a - b);
    }
    if (raw.unlocked && typeof raw.unlocked === "object" && !Array.isArray(raw.unlocked)) {
        for (const [id, ts] of Object.entries(raw.unlocked)) {
            if (typeof id === "string" && typeof ts === "number" && Number.isFinite(ts)) {
                state.unlocked[id] = ts;
            }
        }
    }
    if (Array.isArray(raw.unseen)) {
        const unseenSet = new Set();
        for (const id of raw.unseen) {
            if (typeof id === "string" && Object.prototype.hasOwnProperty.call(state.unlocked, id)) {
                unseenSet.add(id);
            }
        }
        state.unseen = Array.from(unseenSet);
    }
    if (
        typeof raw.trackedBadgeId === "string" &&
        raw.trackedBadgeId.trim() &&
        !Object.prototype.hasOwnProperty.call(state.unlocked, raw.trackedBadgeId.trim())
    ) {
        state.trackedBadgeId = raw.trackedBadgeId.trim();
    }

    return state;
}

function notifyChange(newlyUnlocked = []) {
    for (const listener of changeListeners) {
        try {
            listener({ state: cachedState, newlyUnlocked });
        } catch {
            // Keep other listeners running
        }
    }
}

export function onBadgesChanged(listener) {
    if (typeof listener !== "function") return () => {};
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

export function loadBadgeState(storage = getDefaultStorage(), { forceReload = false } = {}) {
    if (cachedState && !forceReload) {
        return cachedState;
    }

    const rawJson = safeReadStorage(storage, BADGES_STORAGE_KEY);
    let parsed = null;
    if (rawJson) {
        try {
            parsed = JSON.parse(rawJson);
        } catch {
            parsed = null;
        }
    }

    const state = sanitizeLoadedState(parsed);

    // Backfill bestStreak from existing freeplay / daily highscores for returning players
    const hsFree = Number(safeReadStorage(storage, "temps_highscore")) || 0;
    const hsDaily = Number(safeReadStorage(storage, "temps_daily_highscore")) || 0;
    const backfillStreak = Math.max(
        state.bestStreak,
        Number.isFinite(hsFree) ? Math.floor(hsFree) : 0,
        Number.isFinite(hsDaily) ? Math.floor(hsDaily) : 0
    );
    const hadBackfill = backfillStreak > state.bestStreak;
    state.bestStreak = backfillStreak;

    // Backfill playedHours from temps_stats_v1 hourly correct guesses (no circular import)
    let hadHourBackfill = false;
    const rawStatsJson = safeReadStorage(storage, "temps_stats_v1");
    if (rawStatsJson) {
        try {
            const parsedStats = JSON.parse(rawStatsJson);
            if (Array.isArray(parsedStats?.hourly)) {
                const hourSet = new Set(state.playedHours);
                const beforeSize = hourSet.size;
                for (let h = 0; h < Math.min(24, parsedStats.hourly.length); h++) {
                    const correct = Number(parsedStats.hourly[h]?.correct) || 0;
                    if (correct > 0) hourSet.add(h);
                }
                if (hourSet.size > beforeSize) {
                    state.playedHours = Array.from(hourSet).sort((a, b) => a - b);
                    hadHourBackfill = true;
                }
            }
        } catch {
            // Ignore malformed stats payload
        }
    }

    cachedState = state;

    if (hadBackfill || hadHourBackfill || !rawJson) {
        const unlockedNow = evaluateAndUnlock(state, { markUnseen: false });
        if (hadBackfill || hadHourBackfill || unlockedNow.length > 0) {
            saveBadgeState(storage, state);
        }
    }

    return state;
}

export function saveBadgeState(storage = getDefaultStorage(), state = cachedState) {
    if (!state) return;
    safeWriteStorage(storage, BADGES_STORAGE_KEY, JSON.stringify(state));
}

export function evaluateBadgeProgress(badge, state) {
    switch (badge.metric) {
        case "bestStreak": {
            const current = state.bestStreak || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "closeCalls": {
            const current = state.closeCalls || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "uniqueCountries": {
            const current = Array.isArray(state.countries) ? state.countries.length : 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "maxTempC": {
            const current = state.maxTempC;
            const isMet = current !== null && current >= badge.target;
            const ratio = current === null
                ? 0
                : Math.max(0, Math.min(1, current / badge.target));
            return { current, target: badge.target, ratio, isMet };
        }
        case "minTempC": {
            const current = state.minTempC;
            const isMet = current !== null && current <= badge.target;
            const baseline = 20;
            const span = Math.max(1, baseline - badge.target);
            const ratio = current === null
                ? 0
                : Math.max(0, Math.min(1, (baseline - current) / span));
            return { current, target: badge.target, ratio, isMet };
        }
        case "maxTempDiffC": {
            const current = state.maxTempDiffC;
            const isMet = current !== null && current >= badge.target - 1e-9;
            const ratio = current === null || badge.target <= 0
                ? 0
                : Math.max(0, Math.min(1, current / badge.target));
            return { current, target: badge.target, ratio, isMet };
        }
        case "sameTerritoryWins": {
            const current = state.sameTerritoryWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "twinCityWins": {
            const current = state.twinCityWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "identityCrisisWins": {
            const current = state.identityCrisisWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "nameInsideWins": {
            const current = state.nameInsideWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "newVsOldWins": {
            const current = state.newVsOldWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "saintOffWins": {
            const current = state.saintOffWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "aToZWins": {
            const current = state.aToZWins || 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        case "playedHoursCount": {
            const current = Array.isArray(state.playedHours) ? state.playedHours.length : 0;
            return {
                current,
                target: badge.target,
                ratio: badge.target > 0 ? Math.min(1, current / badge.target) : 1,
                isMet: current >= badge.target
            };
        }
        default:
            return { current: 0, target: badge.target, ratio: 0, isMet: false };
    }
}

function evaluateAndUnlock(state, { markUnseen = true, now = Date.now() } = {}) {
    const newlyUnlocked = [];
    for (const badge of badgeManifest) {
        if (Object.prototype.hasOwnProperty.call(state.unlocked, badge.id)) continue;
        const progress = evaluateBadgeProgress(badge, state);
        if (progress.isMet) {
            state.unlocked[badge.id] = now;
            if (markUnseen && !state.unseen.includes(badge.id)) {
                state.unseen.push(badge.id);
            }
            if (state.trackedBadgeId === badge.id) {
                state.trackedBadgeId = null;
            }
            newlyUnlocked.push(badge);
        }
    }
    return newlyUnlocked;
}

/**
 * Call after loading badges.json on startup so any backfilled streak milestones
 * (from pre-existing highscores) unlock immediately without triggering toast spam.
 */
export function syncBadgesOnStartup(storage = getDefaultStorage()) {
    const state = loadBadgeState(storage);
    const unlockedNow = evaluateAndUnlock(state, { markUnseen: false });
    if (unlockedNow.length > 0) {
        saveBadgeState(storage, state);
    }
    notifyChange([]);
    return state;
}

/**
 * Records stats from a winning round and persists immediately to localStorage.
 * Returns the array of newly unlocked badge definitions (if any).
 */
export function recordCorrectGuess(
    { leftCity, rightCity, leftTempC, rightTempC, score, now = new Date() },
    storage = getDefaultStorage()
) {
    const state = loadBadgeState(storage);

    if (typeof score === "number" && Number.isFinite(score) && score > state.bestStreak) {
        state.bestStreak = Math.floor(score);
    }

    if (
        typeof leftTempC === "number" &&
        Number.isFinite(leftTempC) &&
        typeof rightTempC === "number" &&
        Number.isFinite(rightTempC)
    ) {
        const diff = Math.abs(leftTempC - rightTempC);
        const exactTie = isExactTie(leftTempC, rightTempC);
        if (!exactTie && diff <= CLOSE_CALL_THRESHOLD_C + 1e-9) {
            state.closeCalls += 1;
        }

        const roundMax = Math.max(leftTempC, rightTempC);
        const roundMin = Math.min(leftTempC, rightTempC);
        if (state.maxTempC === null || roundMax > state.maxTempC) {
            state.maxTempC = +roundMax.toFixed(2);
        }
        if (state.minTempC === null || roundMin < state.minTempC) {
            state.minTempC = +roundMin.toFixed(2);
        }
        if (state.maxTempDiffC === null || diff > state.maxTempDiffC) {
            state.maxTempDiffC = +diff.toFixed(2);
        }
    }

    const countrySet = new Set(state.countries);
    const leftKey = normalizeTerritoryKey(leftCity);
    const rightKey = normalizeTerritoryKey(rightCity);
    if (leftKey) countrySet.add(leftKey);
    if (rightKey) countrySet.add(rightKey);
    state.countries = Array.from(countrySet);

    if (leftKey && rightKey && leftKey === rightKey) {
        state.sameTerritoryWins += 1;
    }

    const leftName = normalizeCityName(leftCity);
    const rightName = normalizeCityName(rightCity);
    if (leftName && rightName && leftName === rightName && leftKey && rightKey && leftKey !== rightKey) {
        state.twinCityWins += 1;
    }

    if (isIdentityCrisisMatch(leftCity, rightCity)) {
        state.identityCrisisWins += 1;
    }
    if (isNameInsideMatch(leftCity, rightCity)) {
        state.nameInsideWins += 1;
    }
    if (isNewVsOldMatch(leftCity, rightCity)) {
        state.newVsOldWins += 1;
    }
    if (isSaintOffMatch(leftCity, rightCity)) {
        state.saintOffWins += 1;
    }
    if (isAToZMatch(leftCity, rightCity)) {
        state.aToZWins += 1;
    }

    const hour = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getHours() : new Date().getHours();
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && !state.playedHours.includes(hour)) {
        state.playedHours = [...state.playedHours, hour].sort((a, b) => a - b);
    }

    const newlyUnlocked = evaluateAndUnlock(state, { markUnseen: true });
    saveBadgeState(storage, state);
    notifyChange(newlyUnlocked);
    return newlyUnlocked;
}

export function markBadgesSeen(storage = getDefaultStorage()) {
    const state = loadBadgeState(storage);
    if (state.unseen.length === 0) return;
    state.unseen = [];
    saveBadgeState(storage, state);
    notifyChange([]);
}

export function getUnseenBadgeCount(storage = getDefaultStorage()) {
    const state = loadBadgeState(storage);
    return state.unseen.length;
}

export function getTrackedBadgeId(storage = getDefaultStorage()) {
    const state = loadBadgeState(storage);
    if (!state.trackedBadgeId) return null;
    if (Object.prototype.hasOwnProperty.call(state.unlocked, state.trackedBadgeId)) {
        return null;
    }
    return state.trackedBadgeId;
}

export function setTrackedBadge(badgeId, storage = getDefaultStorage()) {
    const state = loadBadgeState(storage);
    if (badgeId === null || badgeId === "") {
        if (state.trackedBadgeId === null) return null;
        state.trackedBadgeId = null;
        saveBadgeState(storage, state);
        notifyChange([]);
        return null;
    }
    if (typeof badgeId !== "string") return state.trackedBadgeId;
    const cleanId = badgeId.trim();
    if (!cleanId) return state.trackedBadgeId;
    if (Object.prototype.hasOwnProperty.call(state.unlocked, cleanId)) {
        return state.trackedBadgeId;
    }
    if (badgeManifest.length > 0 && !badgeManifest.some((b) => b.id === cleanId)) {
        return state.trackedBadgeId;
    }
    state.trackedBadgeId = cleanId;
    saveBadgeState(storage, state);
    notifyChange([]);
    return cleanId;
}

export function getTrackedBadgeDisplayState(unit, storage = getDefaultStorage()) {
    const trackedId = getTrackedBadgeId(storage);
    if (!trackedId) return null;
    const all = getBadgeDisplayStates(unit, storage);
    return all.find((entry) => entry.badge.id === trackedId && !entry.unlocked) || null;
}

export function prefers12HourClock(locale = undefined) {
    try {
        const fmt = new Intl.DateTimeFormat(locale, { hour: "numeric" });
        const opts = fmt.resolvedOptions();
        if (typeof opts.hour12 === "boolean") return opts.hour12;
        if (opts.hourCycle === "h11" || opts.hourCycle === "h12") return true;
        if (opts.hourCycle === "h23" || opts.hourCycle === "h24") return false;
        return fmt.formatToParts(new Date(2026, 0, 1, 15, 0)).some((p) => p.type === "dayPeriod");
    } catch {
        return false;
    }
}

export function formatHourRange(hour, locale = undefined) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return "—";
    if (prefers12HourClock(locale)) {
        const period = hour < 12 ? "AM" : "PM";
        const h12 = hour % 12 === 0 ? 12 : hour % 12;
        return `${h12}:00 – ${h12}:59 ${period}`;
    }
    return `${hour}:00 – ${hour}:59`;
}

export function formatFullDayRange(locale = undefined) {
    return prefers12HourClock(locale) ? "12:00 AM – 11:59 PM" : "0:00 – 23:59";
}

export function formatUnlockDate(unlockedAt, locale = undefined) {
    if (typeof unlockedAt !== "number" || !Number.isFinite(unlockedAt)) return "";
    const date = new Date(unlockedAt);
    if (Number.isNaN(date.getTime())) return "";
    try {
        return new Intl.DateTimeFormat(locale, {
            year: "numeric",
            month: "short",
            day: "numeric"
        }).format(date);
    } catch {
        return date.toISOString().slice(0, 10);
    }
}

export function getStoredTemperatureUnit(storage = getDefaultStorage()) {
    const raw = safeReadStorage(storage, "temps_temperature_unit");
    return raw === "F" ? "F" : "C";
}

function formatTempForUnit(tempC, unit) {
    if (unit === "F") {
        return `${((tempC * 9) / 5 + 32).toFixed(2)}°F`;
    }
    return `${tempC.toFixed(2)}°C`;
}

function formatTempDeltaForUnit(diffC, unit) {
    if (unit === "F") {
        return `${((diffC * 9) / 5).toFixed(2)}°F`;
    }
    return `${diffC.toFixed(2)}°C`;
}

export function getBadgeDisplayStates(unit, storage = getDefaultStorage()) {
    const resolvedUnit = unit === "F" || unit === "C" ? unit : getStoredTemperatureUnit(storage);
    const state = loadBadgeState(storage);
    const unseenSet = new Set(state.unseen);
    const missingCountries = territoryCatalog.length > 0 ? getMissingCountries(storage) : null;

    return badgeManifest.map((badge) => {
        const unlockedAt = state.unlocked[badge.id] || null;
        const unlocked = Boolean(unlockedAt);
        const unlockDate = unlocked ? formatUnlockDate(unlockedAt) : null;
        const progress = evaluateBadgeProgress(badge, state);
        const lockedDescription =
            resolvedUnit === "F" && badge.descriptionF ? badge.descriptionF : badge.description;
        const unlockedDescription =
            resolvedUnit === "F" && badge.unlockedDescriptionF
                ? badge.unlockedDescriptionF
                : (badge.unlockedDescription || lockedDescription);
        const rawDescription = unlocked ? unlockedDescription : lockedDescription;
        const description = badge.metric === "playedHoursCount"
            ? rawDescription.replace("0:00 – 23:59", formatFullDayRange())
            : rawDescription;

        let progressText = "";
        if (unlocked) {
            progressText = "Unlocked";
        } else if (badge.metric === "maxTempC") {
            progressText =
                progress.current === null
                    ? `Best: -- / ${formatTempForUnit(badge.target, resolvedUnit)}`
                    : `Best: ${formatTempForUnit(progress.current, resolvedUnit)}`;
        } else if (badge.metric === "minTempC") {
            progressText =
                progress.current === null
                    ? `Best: -- / ${formatTempForUnit(badge.target, resolvedUnit)}`
                    : `Best: ${formatTempForUnit(progress.current, resolvedUnit)}`;
        } else if (badge.metric === "maxTempDiffC") {
            progressText =
                progress.current === null
                    ? `Best: -- / ${formatTempDeltaForUnit(badge.target, resolvedUnit)}`
                    : `Best: ${formatTempDeltaForUnit(progress.current, resolvedUnit)}`;
        } else {
            progressText = `${Math.min(progress.current, badge.target)} / ${badge.target}`;
        }

        const isFullWorldBadge =
            badge.metric === "uniqueCountries" &&
            territoryCatalog.length > 0 &&
            badge.target === territoryCatalog.length;
        const isNew = unseenSet.has(badge.id);
        const isTracked = !unlocked && state.trackedBadgeId === badge.id;

        return {
            badge,
            description,
            unlocked,
            unlockedAt,
            unlockDate,
            new: isNew,
            isUnseen: isNew,
            isTracked,
            progressRatio: unlocked ? 1 : progress.ratio,
            progressText,
            missingCountries: isFullWorldBadge ? missingCountries : null
        };
    });
}

export function resetBadgeProgress(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(BADGES_STORAGE_KEY);
    } catch {
        // Ignore storage errors
    }
    cachedState = createEmptyState();
    notifyChange([]);
    return cachedState;
}

export function _resetBadgeStateForTests() {
    badgeManifest = [];
    badgeManifestPromise = null;
    cachedState = null;
    territoryCatalog = [];
    changeListeners.clear();
}
