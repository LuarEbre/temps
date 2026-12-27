import {
    BADGES_STORAGE_KEY,
    TIE_EPSILON_DECIMALS,
    formatHourRange,
    isExactTie as isExactTieTemp,
    normalizeTerritoryKey
} from "./badges.js";

export { formatHourRange };

export const STATS_STORAGE_KEY = "temps_stats_v1";
export const STATS_SCHEMA_VERSION = 3;
export const MIN_COUNTRY_GAMES = 3;
export const MIN_HOUR_GAMES = 1;

export const STATS_CONFIG = Object.freeze({
    TIE_EPSILON_DECIMALS,
    EXACT_TIE_EXCLUDED_FROM_CLOSEST_WIN: true,
    EXACT_TIE_EXCLUDED_FROM_CLOSEST_LOSS: true,
    COUNT_CUSTOM_SEEDS_IN_STATS: true,
    COUNT_DAILY_IN_GLOBAL_STATS: true
});

export function shouldTrackMode(mode = "freeplay", config = STATS_CONFIG) {
    if (mode === "custom") return Boolean(config.COUNT_CUSTOM_SEEDS_IN_STATS);
    if (mode === "daily") return Boolean(config.COUNT_DAILY_IN_GLOBAL_STATS);
    return true;
}

/**
 * Reuses the exact normalized territory key predicate from the `same_territory`
 * (True 50/50) badge so mirror matches stay consistent across badges and stats.
 */
export function isSameTerritoryMatch(cityA, cityB) {
    const keyA = normalizeTerritoryKey(cityA);
    const keyB = normalizeTerritoryKey(cityB);
    return Boolean(keyA && keyB && keyA === keyB);
}

const UTC_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_UTC_DAY = 86_400_000;

let cachedStats = null;
const changeListeners = new Set();

function getDefaultStorage() {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}

function safeRead(storage, key) {
    if (!storage) return null;
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
}

function safeWrite(storage, key, value) {
    if (!storage) return;
    try {
        storage.setItem(key, value);
    } catch {
        // Ignore storage quota or private browsing errors
    }
}

function nonNegInt(val) {
    return typeof val === "number" && Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
}

function finiteNum(val) {
    return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function cleanStr(val, maxLen = 120) {
    return typeof val === "string" ? val.trim().slice(0, maxLen) : "";
}

function createEmptyStats() {
    return {
        version: STATS_SCHEMA_VERSION,
        schemaVersion: STATS_SCHEMA_VERSION,
        bestStreak: 0,
        bestStreakDate: null,
        correctGuesses: 0,
        incorrectGuesses: 0,
        exactTies: 0,
        higherWins: 0,
        higherLosses: 0,
        lowerWins: 0,
        lowerLosses: 0,
        runScoreSum: 0,
        totalRuns: 0,
        northCorrect: 0,
        northWrong: 0,
        southCorrect: 0,
        southWrong: 0,
        mirrorCorrect: 0,
        mirrorWrong: 0,
        closestWin: null,
        biggestWin: null,
        closestLoss: null,
        biggestLoss: null,
        coldestTemp: null,
        hottestTemp: null,
        pbRunKiller: null,
        longestSameDir: 0,
        mostCloseCallsInRun: 0,
        dailyPlayed: 0,
        lastDailyDate: null,
        dailyScoreSum: 0,
        dailyBest: null,
        dailyWorst: null,
        dailyStreakCurrent: 0,
        dailyStreakBest: 0,
        lastDailyCompletedDate: null,
        countries: {},
        hourly: Array.from({ length: 24 }, () => ({ correct: 0, wrong: 0 }))
    };
}

function sanitizeUtcDateString(val) {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    const match = UTC_DAY_RE.exec(trimmed);
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    if (
        parsed.getUTCFullYear() !== y ||
        parsed.getUTCMonth() !== m - 1 ||
        parsed.getUTCDate() !== d
    ) {
        return null;
    }
    return trimmed;
}

export function getUtcDateString(date = new Date()) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function utcDayDiff(laterDateStr, earlierDateStr) {
    const a = sanitizeUtcDateString(laterDateStr);
    const b = sanitizeUtcDateString(earlierDateStr);
    if (!a || !b) return null;
    const [ya, ma, da] = a.split("-").map(Number);
    const [yb, mb, db] = b.split("-").map(Number);
    return Math.round((Date.UTC(ya, ma - 1, da) - Date.UTC(yb, mb - 1, db)) / MS_PER_UTC_DAY);
}

function sanitizeMatchupRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    const diffC = finiteNum(raw.diffC);
    const tempAC = finiteNum(raw.tempAC);
    const tempBC = finiteNum(raw.tempBC);
    const cityA = cleanStr(raw.cityA);
    const cityB = cleanStr(raw.cityB);
    if (diffC === null || diffC < 0 || tempAC === null || tempBC === null || !cityA || !cityB) {
        return null;
    }
    return {
        diffC,
        cityA,
        countryA: cleanStr(raw.countryA),
        tempAC,
        cityB,
        countryB: cleanStr(raw.countryB),
        tempBC,
        date: cleanStr(raw.date, 32) || null
    };
}

function sanitizeTempRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    const tempC = finiteNum(raw.tempC);
    const city = cleanStr(raw.city);
    if (tempC === null || !city) return null;
    return {
        tempC,
        city,
        country: cleanStr(raw.country),
        date: cleanStr(raw.date, 32) || null
    };
}

function sanitizePbRunKiller(raw) {
    if (!raw || typeof raw !== "object") return null;
    const streak = nonNegInt(raw.streak);
    const tempAC = finiteNum(raw.tempAC);
    const tempBC = finiteNum(raw.tempBC);
    const cityA = cleanStr(raw.cityA);
    const cityB = cleanStr(raw.cityB);
    if (streak <= 0 || tempAC === null || tempBC === null || !cityA || !cityB) {
        return null;
    }
    return {
        streak,
        cityA,
        countryA: cleanStr(raw.countryA),
        iso2A: cleanStr(raw.iso2A, 8).toUpperCase(),
        tempAC,
        cityB,
        countryB: cleanStr(raw.countryB),
        iso2B: cleanStr(raw.iso2B, 8).toUpperCase(),
        tempBC,
        guess: raw.guess === "higher" || raw.guess === "lower" ? raw.guess : null,
        date: cleanStr(raw.date, 32) || null
    };
}

function sanitizeDailyBest(raw) {
    if (!raw || typeof raw !== "object") return null;
    const score = nonNegInt(raw.score);
    const date = sanitizeUtcDateString(raw.date);
    if (!date) return null;
    return { score, date };
}

function sanitizeCountries(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [key, entry] of Object.entries(raw)) {
        if (!key || typeof key !== "string" || !entry || typeof entry !== "object") continue;
        out[key] = {
            seen: nonNegInt(entry.seen),
            correct: nonNegInt(entry.correct),
            wrong: nonNegInt(entry.wrong),
            runEnders: nonNegInt(entry.runEnders)
        };
    }
    return out;
}

function sanitizeHourly(raw) {
    const out = Array.from({ length: 24 }, () => ({ correct: 0, wrong: 0 }));
    if (!Array.isArray(raw)) return out;
    for (let h = 0; h < 24; h++) {
        const entry = raw[h];
        if (!entry || typeof entry !== "object") continue;
        out[h] = {
            correct: nonNegInt(entry.correct),
            wrong: nonNegInt(entry.wrong)
        };
    }
    return out;
}

function sanitizeStats(raw) {
    const stats = createEmptyStats();
    if (!raw || typeof raw !== "object") return stats;

    stats.bestStreak = nonNegInt(raw.bestStreak);
    stats.bestStreakDate = sanitizeUtcDateString(raw.bestStreakDate);
    stats.correctGuesses = nonNegInt(raw.correctGuesses);
    stats.incorrectGuesses = nonNegInt(raw.incorrectGuesses);
    stats.exactTies = nonNegInt(raw.exactTies);
    stats.higherWins = nonNegInt(raw.higherWins);
    stats.higherLosses = nonNegInt(raw.higherLosses);
    stats.lowerWins = nonNegInt(raw.lowerWins);
    stats.lowerLosses = nonNegInt(raw.lowerLosses);
    stats.runScoreSum = nonNegInt(raw.runScoreSum);
    stats.totalRuns = nonNegInt(raw.totalRuns);
    stats.northCorrect = nonNegInt(raw.northCorrect);
    stats.northWrong = nonNegInt(raw.northWrong);
    stats.southCorrect = nonNegInt(raw.southCorrect);
    stats.southWrong = nonNegInt(raw.southWrong);
    stats.mirrorCorrect = nonNegInt(raw.mirrorCorrect);
    stats.mirrorWrong = nonNegInt(raw.mirrorWrong);
    stats.closestWin = sanitizeMatchupRecord(raw.closestWin);
    stats.biggestWin = sanitizeMatchupRecord(raw.biggestWin);
    stats.closestLoss = sanitizeMatchupRecord(raw.closestLoss);
    stats.biggestLoss = sanitizeMatchupRecord(raw.biggestLoss);
    stats.coldestTemp = sanitizeTempRecord(raw.coldestTemp);
    stats.hottestTemp = sanitizeTempRecord(raw.hottestTemp);
    stats.pbRunKiller = sanitizePbRunKiller(raw.pbRunKiller);
    stats.longestSameDir = nonNegInt(raw.longestSameDir);
    stats.mostCloseCallsInRun = nonNegInt(raw.mostCloseCallsInRun);
    stats.dailyPlayed = nonNegInt(raw.dailyPlayed);
    stats.lastDailyDate = sanitizeUtcDateString(raw.lastDailyDate);
    stats.dailyScoreSum = nonNegInt(raw.dailyScoreSum);
    stats.dailyBest = sanitizeDailyBest(raw.dailyBest);
    stats.dailyWorst = sanitizeDailyBest(raw.dailyWorst);
    stats.dailyStreakCurrent = nonNegInt(raw.dailyStreakCurrent);
    stats.dailyStreakBest = nonNegInt(raw.dailyStreakBest);
    stats.lastDailyCompletedDate = sanitizeUtcDateString(raw.lastDailyCompletedDate);
    stats.countries = sanitizeCountries(raw.countries);
    stats.hourly = sanitizeHourly(raw.hourly);

    // Backwards-compatible v1 -> v2 migration: if exactly 1 Daily was recorded, dailyWorst equals dailyBest
    if (stats.dailyWorst === null && stats.dailyPlayed === 1 && stats.dailyBest !== null) {
        stats.dailyWorst = { score: stats.dailyBest.score, date: stats.dailyBest.date };
    }
    stats.version = STATS_SCHEMA_VERSION;
    stats.schemaVersion = STATS_SCHEMA_VERSION;

    return stats;
}

function notifyChange() {
    for (const listener of changeListeners) {
        try {
            listener(cachedStats);
        } catch {
            // Keep other listeners running
        }
    }
}

export function onStatsChanged(listener) {
    if (typeof listener !== "function") return () => {};
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

export function loadStats(storage = getDefaultStorage(), { forceReload = false } = {}) {
    if (cachedStats && !forceReload) return cachedStats;

    const rawJson = safeRead(storage, STATS_STORAGE_KEY);
    let parsed = null;
    if (rawJson) {
        try {
            parsed = JSON.parse(rawJson);
        } catch {
            parsed = null;
        }
    }

    const stats = sanitizeStats(parsed);

    // Backfill bestStreak from existing freeplay / daily highscores & badge store
    const hsFree = nonNegInt(Number(safeRead(storage, "temps_highscore")));
    const hsDaily = nonNegInt(Number(safeRead(storage, "temps_daily_highscore")));
    let badgeBest = 0;
    const rawBadges = safeRead(storage, BADGES_STORAGE_KEY);
    if (rawBadges) {
        try {
            badgeBest = nonNegInt(JSON.parse(rawBadges)?.bestStreak);
        } catch {
            badgeBest = 0;
        }
    }
    const backfilled = Math.max(stats.bestStreak, hsFree, hsDaily, badgeBest);
    const changed = backfilled > stats.bestStreak;
    stats.bestStreak = backfilled;

    cachedStats = stats;
    if (changed) {
        saveStats(storage, stats);
    }
    return stats;
}

export function saveStats(storage = getDefaultStorage(), stats = cachedStats) {
    if (!stats) return;
    safeWrite(storage, STATS_STORAGE_KEY, JSON.stringify(stats));
}

function ensureCountryEntry(stats, city) {
    const key = normalizeTerritoryKey(city);
    if (!key) return null;
    if (!Object.prototype.hasOwnProperty.call(stats.countries, key)) {
        stats.countries[key] = { seen: 0, correct: 0, wrong: 0, runEnders: 0 };
    }
    return { key, entry: stats.countries[key] };
}

/**
 * Increments City A's seen counter once at run start so chained City B -> City A
 * transitions are never double-counted.
 */
export function recordRunStart({ cityA }, storage = getDefaultStorage()) {
    if (!cityA) return false;
    const stats = loadStats(storage);
    const res = ensureCountryEntry(stats, cityA);
    if (!res) return false;
    res.entry.seen += 1;
    saveStats(storage, stats);
    notifyChange();
    return true;
}

function updateTempExtreme(stats, city, tempC, dateStr) {
    if (!city || typeof tempC !== "number" || !Number.isFinite(tempC)) return;
    const rounded = +tempC.toFixed(2);
    if (!stats.coldestTemp || rounded < stats.coldestTemp.tempC) {
        stats.coldestTemp = {
            tempC: rounded,
            city: cleanStr(city.city_ascii),
            country: cleanStr(city.country),
            date: dateStr
        };
    }
    if (!stats.hottestTemp || rounded > stats.hottestTemp.tempC) {
        stats.hottestTemp = {
            tempC: rounded,
            city: cleanStr(city.city_ascii),
            country: cleanStr(city.country),
            date: dateStr
        };
    }
}

/**
 * Records a resolved guess (win, exact tie, or loss) and persists immediately.
 * Returns updated in-run button-streak state { lastDir, currentDirStreak }.
 */
export function recordResolvedRound(
    {
        cityA,
        cityB,
        tempAC,
        tempBC,
        choice,
        isWin,
        isTie,
        newScore = 0,
        lastDir = null,
        currentDirStreak = 0,
        mode = "freeplay",
        now = new Date()
    },
    storage = getDefaultStorage()
) {
    if (!shouldTrackMode(mode)) {
        return { lastDir, currentDirStreak };
    }

    const stats = loadStats(storage);
    const dateStr = getUtcDateString(now);
    const validChoice = choice === "higher" || choice === "lower" ? choice : null;
    const hasTemps =
        typeof tempAC === "number" &&
        Number.isFinite(tempAC) &&
        typeof tempBC === "number" &&
        Number.isFinite(tempBC);
    const isExactTie = Boolean(isTie) || (hasTemps && isExactTieTemp(tempAC, tempBC));

    if (isWin) {
        stats.correctGuesses += 1;
        if (validChoice === "higher") stats.higherWins += 1;
        if (validChoice === "lower") stats.lowerWins += 1;
        if (newScore > stats.bestStreak) {
            stats.bestStreak = Math.floor(newScore);
            stats.bestStreakDate = dateStr;
        }
    } else {
        stats.incorrectGuesses += 1;
        if (validChoice === "higher") stats.higherLosses += 1;
        if (validChoice === "lower") stats.lowerLosses += 1;
    }

    // Track guesses split by local clock hour (0:00-0:59 ... 23:00-23:59)
    const hour = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getHours() : new Date().getHours();
    if (hour >= 0 && hour <= 23) {
        if (!Array.isArray(stats.hourly) || stats.hourly.length !== 24) {
            stats.hourly = sanitizeHourly(stats.hourly);
        }
        if (isWin) stats.hourly[hour].correct += 1;
        else stats.hourly[hour].wrong += 1;
    }

    if (isExactTie) {
        stats.exactTies += 1;
    }

    const countryB = ensureCountryEntry(stats, cityB);
    if (countryB) {
        countryB.entry.seen += 1;
        // Per decision: exact ties do NOT add to Nemesis / Comfort win/loss counts.
        if (!isExactTie) {
            if (isWin) {
                countryB.entry.correct += 1;
            } else {
                countryB.entry.wrong += 1;
                countryB.entry.runEnders += 1;
            }
        }
    }

    // Hemisphere accuracy (target City B)
    const latB = Number(cityB?.lat);
    if (Number.isFinite(latB)) {
        if (latB >= 0) {
            if (isWin) stats.northCorrect += 1;
            else stats.northWrong += 1;
        } else {
            if (isWin) stats.southCorrect += 1;
            else stats.southWrong += 1;
        }
    }

    // Mirror Match Accuracy (exact same predicate as `same_territory` badge)
    if (isSameTerritoryMatch(cityA, cityB)) {
        if (isWin) stats.mirrorCorrect += 1;
        else stats.mirrorWrong += 1;
    }

    // Temperature extremes (both City A and City B)
    updateTempExtreme(stats, cityA, tempAC, dateStr);
    updateTempExtreme(stats, cityB, tempBC, dateStr);

    // Closest Win, Biggest Gap Won, Closest Loss, Biggest Loss
    if (hasTemps) {
        const diffC = +Math.abs(tempAC - tempBC).toFixed(2);
        const matchup = {
            diffC,
            cityA: cleanStr(cityA?.city_ascii),
            countryA: cleanStr(cityA?.country),
            tempAC: +tempAC.toFixed(2),
            cityB: cleanStr(cityB?.city_ascii),
            countryB: cleanStr(cityB?.country),
            tempBC: +tempBC.toFixed(2),
            date: dateStr
        };

        if (isWin) {
            const allowForClosestWin = !isExactTie || !STATS_CONFIG.EXACT_TIE_EXCLUDED_FROM_CLOSEST_WIN;
            if (allowForClosestWin && (!stats.closestWin || diffC < stats.closestWin.diffC)) {
                stats.closestWin = matchup;
            }
            if (!stats.biggestWin || diffC > stats.biggestWin.diffC) {
                stats.biggestWin = matchup;
            }
        } else {
            const allowForClosestLoss = !isExactTie || !STATS_CONFIG.EXACT_TIE_EXCLUDED_FROM_CLOSEST_LOSS;
            if (allowForClosestLoss && (!stats.closestLoss || diffC < stats.closestLoss.diffC)) {
                stats.closestLoss = matchup;
            }
            if (!stats.biggestLoss || diffC > stats.biggestLoss.diffC) {
                stats.biggestLoss = matchup;
            }
        }
    }

    // Longest Same-Button Streak (only counts correct guesses; excludes final miss)
    let nextLastDir = lastDir;
    let nextDirStreak = nonNegInt(currentDirStreak);
    if (isWin && validChoice) {
        if (validChoice === lastDir) {
            nextDirStreak += 1;
        } else {
            nextLastDir = validChoice;
            nextDirStreak = 1;
        }
        if (nextDirStreak > stats.longestSameDir) {
            stats.longestSameDir = nextDirStreak;
        }
    } else if (!isWin) {
        nextLastDir = null;
        nextDirStreak = 0;
    }

    saveStats(storage, stats);
    notifyChange();
    return { lastDir: nextLastDir, currentDirStreak: nextDirStreak };
}

/**
 * Returns effective UTC Daily Streak state, resetting current streak to 0 when
 * a full UTC calendar day has been missed.
 */
export function getDailyStreakState(now = new Date(), storage = getDefaultStorage()) {
    const stats = loadStats(storage);
    const today = getUtcDateString(now);
    const lastCompleted = stats.lastDailyCompletedDate;

    let current = stats.dailyStreakCurrent;
    let didReset = false;
    if (!lastCompleted) {
        current = 0;
    } else {
        const diff = utcDayDiff(today, lastCompleted);
        if (diff !== null && diff > 1 && current !== 0) {
            current = 0;
            stats.dailyStreakCurrent = 0;
            didReset = true;
        }
    }

    if (didReset) {
        saveStats(storage, stats);
    }

    return {
        current,
        best: stats.dailyStreakBest,
        lastCompletedDate: lastCompleted,
        completedToday: lastCompleted === today
    };
}

/**
 * Records run-end stats on Game Over (totalRuns, average streak, PB Run Killer,
 * dailyPlayed/Best/Average, and idempotent UTC Daily Streak).
 */
export function recordGameOver(
    {
        finalStreak = 0,
        runStartBest = 0,
        runCloseCalls = 0,
        cityA,
        cityB,
        tempAC,
        tempBC,
        choice,
        isDaily = false,
        dailyDate = null,
        now = new Date()
    },
    storage = getDefaultStorage()
) {
    const stats = loadStats(storage);
    const safeStreak = nonNegInt(finalStreak);
    const safeStartBest = nonNegInt(runStartBest);
    const todayStr = getUtcDateString(now);

    stats.totalRuns += 1;
    stats.runScoreSum += safeStreak;

    const safeRunCloseCalls = nonNegInt(runCloseCalls);
    if (safeRunCloseCalls > stats.mostCloseCallsInRun) {
        stats.mostCloseCallsInRun = safeRunCloseCalls;
    }

    if (safeStreak > stats.bestStreak) {
        stats.bestStreak = safeStreak;
        stats.bestStreakDate = todayStr;
    }

    // PB Run Killer: overwrite when player set a new PB (> runStartBest) and streak > 0
    if (
        safeStreak > 0 &&
        safeStreak > safeStartBest &&
        typeof tempAC === "number" &&
        Number.isFinite(tempAC) &&
        typeof tempBC === "number" &&
        Number.isFinite(tempBC)
    ) {
        stats.pbRunKiller = {
            streak: safeStreak,
            cityA: cleanStr(cityA?.city_ascii),
            countryA: cleanStr(cityA?.country),
            iso2A: cleanStr(cityA?.iso2, 8).toUpperCase(),
            tempAC: +tempAC.toFixed(2),
            cityB: cleanStr(cityB?.city_ascii),
            countryB: cleanStr(cityB?.country),
            iso2B: cleanStr(cityB?.iso2, 8).toUpperCase(),
            tempBC: +tempBC.toFixed(2),
            guess: choice === "higher" || choice === "lower" ? choice : null,
            date: todayStr
        };
    }

    if (isDaily) {
        const keyDate = sanitizeUtcDateString(dailyDate) || todayStr;
        if (stats.lastDailyDate !== keyDate) {
            stats.dailyPlayed += 1;
            stats.dailyScoreSum += safeStreak;
            stats.lastDailyDate = keyDate;
            if (stats.dailyWorst === null || safeStreak < stats.dailyWorst.score) {
                stats.dailyWorst = { score: safeStreak, date: keyDate };
            }
        }
        if (!stats.dailyBest || safeStreak > stats.dailyBest.score) {
            stats.dailyBest = { score: safeStreak, date: keyDate };
        }

        // Consecutive UTC calendar days Daily Streak (idempotent per UTC day)
        const prevCompleted = stats.lastDailyCompletedDate;
        if (prevCompleted !== keyDate) {
            const diff = prevCompleted ? utcDayDiff(keyDate, prevCompleted) : null;
            if (diff === 1) {
                stats.dailyStreakCurrent += 1;
            } else if (diff === null || diff > 1) {
                stats.dailyStreakCurrent = 1;
            }
            stats.lastDailyCompletedDate = keyDate;
            if (stats.dailyStreakCurrent > stats.dailyStreakBest) {
                stats.dailyStreakBest = stats.dailyStreakCurrent;
            }
        }
    }

    saveStats(storage, stats);
    notifyChange();
    return stats;
}

function formatTemp(tempC, unit) {
    if (typeof tempC !== "number" || !Number.isFinite(tempC)) return "—";
    if (unit === "F") return `${((tempC * 9) / 5 + 32).toFixed(2)}°F`;
    return `${tempC.toFixed(2)}°C`;
}

function formatDelta(diffC, unit) {
    if (typeof diffC !== "number" || !Number.isFinite(diffC)) return "—";
    if (unit === "F") return `Δ ${(diffC * 1.8).toFixed(2)}°F`;
    return `Δ ${diffC.toFixed(2)}°C`;
}

function formatPct(num, den) {
    if (!den || den <= 0) return "—";
    return `${((num / den) * 100).toFixed(1)}%`;
}

function resolveCountryName(key, nameByKey) {
    if (nameByKey && nameByKey.has(key)) return nameByKey.get(key);
    const idx = key.indexOf(":");
    if (idx !== -1) {
        const raw = key.slice(idx + 1);
        return raw.replace(/\b\w/g, (c) => c.toUpperCase());
    }
    return key;
}

/**
 * Returns formatted display data for all 20 Other Stats + UTC Daily Streak.
 */
export function getStatsSnapshot(unit = "C", territoryCatalog = [], now = new Date(), storage = getDefaultStorage()) {
    const stats = loadStats(storage);
    const dailyStreak = getDailyStreakState(now, storage);
    const nameByKey = new Map();
    if (Array.isArray(territoryCatalog)) {
        for (const item of territoryCatalog) {
            if (item && item.key && item.name) nameByKey.set(item.key, item.name);
        }
    }

    const totalGuesses = stats.correctGuesses + stats.incorrectGuesses;
    const accuracy = formatPct(stats.correctGuesses, totalGuesses);

    const higherTotal = stats.higherWins + stats.higherLosses;
    const lowerTotal = stats.lowerWins + stats.lowerLosses;

    const avgStreak = stats.totalRuns > 0 ? (stats.runScoreSum / stats.totalRuns).toFixed(1) : "—";
    const avgDaily = stats.dailyPlayed > 0 ? (stats.dailyScoreSum / stats.dailyPlayed).toFixed(1) : "—";

    const northTotal = stats.northCorrect + stats.northWrong;
    const southTotal = stats.southCorrect + stats.southWrong;
    const mirrorTotal = stats.mirrorCorrect + stats.mirrorWrong;
    const dailyCorrect = stats.dailyScoreSum;
    const dailyTotal = stats.dailyScoreSum + stats.dailyPlayed;

    const hourly = sanitizeHourly(stats.hourly);
    let mostActiveHour = null;
    let leastActiveHour = null;
    let bestHour = null;
    let worstHour = null;
    let anyNonZeroHour = false;
    let anyZeroHour = false;

    for (let h = 0; h < 24; h++) {
        const entry = hourly[h];
        const total = entry.correct + entry.wrong;
        if (total === 0) {
            anyZeroHour = true;
            continue;
        }
        anyNonZeroHour = true;
        if (!mostActiveHour || total > mostActiveHour.total) {
            mostActiveHour = { hour: h, total, correct: entry.correct, wrong: entry.wrong };
        }
        if (total >= MIN_HOUR_GAMES) {
            const rate = entry.correct / total;
            if (
                !bestHour ||
                rate > bestHour.rate + 1e-9 ||
                (Math.abs(rate - bestHour.rate) <= 1e-9 && entry.correct > bestHour.correct)
            ) {
                bestHour = { hour: h, total, correct: entry.correct, wrong: entry.wrong, rate };
            }
            if (
                !worstHour ||
                rate < worstHour.rate - 1e-9 ||
                (Math.abs(rate - worstHour.rate) <= 1e-9 && entry.wrong > worstHour.wrong)
            ) {
                worstHour = { hour: h, total, correct: entry.correct, wrong: entry.wrong, rate };
            }
        }
    }

    if (anyNonZeroHour) {
        if (anyZeroHour) {
            // First 0-guess hour immediately following a non-0 guess hour (wrapping 23 -> 0)
            for (let h = 0; h < 24; h++) {
                const curTotal = hourly[h].correct + hourly[h].wrong;
                const nextHour = (h + 1) % 24;
                const nextTotal = hourly[nextHour].correct + hourly[nextHour].wrong;
                if (curTotal > 0 && nextTotal === 0) {
                    leastActiveHour = { hour: nextHour, total: 0, correct: 0, wrong: 0 };
                    break;
                }
            }
        } else {
            for (let h = 0; h < 24; h++) {
                const entry = hourly[h];
                const total = entry.correct + entry.wrong;
                if (!leastActiveHour || total < leastActiveHour.total) {
                    leastActiveHour = { hour: h, total, correct: entry.correct, wrong: entry.wrong };
                }
            }
        }
    }

    let nemesis = null;
    let comfort = null;
    let mostSeen = null;

    for (const [key, entry] of Object.entries(stats.countries)) {
        if (!entry) continue;
        if (entry.seen > 0 && (!mostSeen || entry.seen > mostSeen.seen)) {
            mostSeen = { key, name: resolveCountryName(key, nameByKey), seen: entry.seen };
        }
        const decided = entry.correct + entry.wrong;
        if (decided < MIN_COUNTRY_GAMES) continue;
        const rate = entry.correct / decided;

        if (
            !nemesis ||
            rate < nemesis.rate - 1e-9 ||
            (Math.abs(rate - nemesis.rate) <= 1e-9 && (
                entry.wrong > nemesis.wrong ||
                (entry.wrong === nemesis.wrong && entry.runEnders > nemesis.runEnders)
            ))
        ) {
            nemesis = {
                key,
                name: resolveCountryName(key, nameByKey),
                rate,
                pct: formatPct(entry.correct, decided),
                correct: entry.correct,
                wrong: entry.wrong,
                runEnders: entry.runEnders,
                decided
            };
        }

        if (
            !comfort ||
            rate > comfort.rate + 1e-9 ||
            (Math.abs(rate - comfort.rate) <= 1e-9 && entry.correct > comfort.correct)
        ) {
            comfort = {
                key,
                name: resolveCountryName(key, nameByKey),
                rate,
                pct: formatPct(entry.correct, decided),
                correct: entry.correct,
                wrong: entry.wrong,
                decided
            };
        }
    }

    const fmtMatchupSub = (m) =>
        m
            ? `${m.cityA} (${formatTemp(m.tempAC, unit)}) vs ${m.cityB} (${formatTemp(m.tempBC, unit)})`
            : "";

    return {
        dailyStreak,
        sections: [
            {
                title: "Overview",
                rows: [
                    {
                        cols: 2,
                        items: [
                            {
                                label: "Highest Streak",
                                value: String(stats.bestStreak),
                                sub: stats.bestStreakDate || ""
                            },
                            { label: "Average Streak", value: avgStreak }
                        ]
                    },
                    {
                        cols: 2,
                        items: [
                            {
                                label: "Total Guesses",
                                value: `${totalGuesses} (${stats.correctGuesses} ✓ / ${stats.incorrectGuesses} ✗)`,
                                sub: `Accuracy: ${accuracy}`
                            },
                            { label: "Total Runs", value: String(stats.totalRuns) }
                        ]
                    },
                    {
                        cols: 3,
                        items: [
                            { label: "Most Close Calls in a Single Run", value: String(stats.mostCloseCallsInRun) },
                            { label: "Exact Ties", value: String(stats.exactTies) },
                            { label: "Longest Same-Button Streak", value: String(stats.longestSameDir) }
                        ]
                    }
                ],
                items: [
                    {
                        label: "Highest Streak",
                        value: String(stats.bestStreak),
                        sub: stats.bestStreakDate || ""
                    },
                    { label: "Average Streak", value: avgStreak },
                    {
                        label: "Total Guesses",
                        value: `${totalGuesses} (${stats.correctGuesses} ✓ / ${stats.incorrectGuesses} ✗)`,
                        sub: `Accuracy: ${accuracy}`
                    },
                    { label: "Total Runs", value: String(stats.totalRuns) },
                    { label: "Most Close Calls in a Single Run", value: String(stats.mostCloseCallsInRun) },
                    { label: "Exact Ties", value: String(stats.exactTies) },
                    { label: "Longest Same-Button Streak", value: String(stats.longestSameDir) }
                ]
            },
            {
                title: "Records & Extremes",
                items: [
                    {
                        label: "Closest Win",
                        value: stats.closestWin ? formatDelta(stats.closestWin.diffC, unit) : "—",
                        sub: ""
                    },
                    {
                        label: "Biggest Loss",
                        value: stats.biggestLoss ? formatDelta(stats.biggestLoss.diffC, unit) : "—",
                        sub: ""
                    },
                    {
                        label: "Coldest Temperature Encountered",
                        value: stats.coldestTemp ? formatTemp(stats.coldestTemp.tempC, unit) : "—",
                        sub: stats.coldestTemp ? `${stats.coldestTemp.city}${stats.coldestTemp.country ? `, ${stats.coldestTemp.country}` : ""}` : ""
                    },
                    {
                        label: "Biggest Gap Won",
                        value: stats.biggestWin ? formatDelta(stats.biggestWin.diffC, unit) : "—",
                        sub: ""
                    },
                    {
                        label: "Closest Loss",
                        value: stats.closestLoss ? formatDelta(stats.closestLoss.diffC, unit) : "—",
                        sub: ""
                    },
                    {
                        label: "Hottest Temperature Encountered",
                        value: stats.hottestTemp ? formatTemp(stats.hottestTemp.tempC, unit) : "—",
                        sub: stats.hottestTemp ? `${stats.hottestTemp.city}${stats.hottestTemp.country ? `, ${stats.hottestTemp.country}` : ""}` : ""
                    },
                    {
                        label: "Highscore Run Killer",
                        value: stats.pbRunKiller ? "" : "—",
                        matchup: stats.pbRunKiller
                            ? {
                                cityA: stats.pbRunKiller.cityA,
                                countryA: stats.pbRunKiller.countryA,
                                iso2A: stats.pbRunKiller.iso2A || "",
                                tempA: formatTemp(stats.pbRunKiller.tempAC, unit),
                                cityB: stats.pbRunKiller.cityB,
                                countryB: stats.pbRunKiller.countryB,
                                iso2B: stats.pbRunKiller.iso2B || "",
                                tempB: formatTemp(stats.pbRunKiller.tempBC, unit)
                            }
                            : null,
                        sub: stats.pbRunKiller?.date || ""
                    }
                ]
            },
            {
                title: "Guess Tendencies",
                items: [
                    {
                        label: "Higher / Lower Split",
                        value: totalGuesses > 0
                            ? `↑ ${formatPct(higherTotal, totalGuesses)} / ↓ ${formatPct(lowerTotal, totalGuesses)}`
                            : "—",
                        sub: `Win rate: ↑ ${formatPct(stats.higherWins, higherTotal)} · ↓ ${formatPct(stats.lowerWins, lowerTotal)}`,
                        split: totalGuesses > 0
                            ? {
                                higher: +(higherTotal / totalGuesses * 100).toFixed(1),
                                lower: +(lowerTotal / totalGuesses * 100).toFixed(1)
                            }
                            : null
                    }
                ]
            },
            {
                title: "Geography",
                items: [
                    {
                        label: "Nemesis Country / Territory",
                        value: nemesis ? nemesis.name : "—",
                        valueMeta: nemesis ? nemesis.pct : "",
                        sub: nemesis ? `${nemesis.correct} ✓ / ${nemesis.wrong} ✗` : `Min ${MIN_COUNTRY_GAMES} non-tie guesses`
                    },
                    {
                        label: "Comfort Country / Territory",
                        value: comfort ? comfort.name : "—",
                        valueMeta: comfort ? comfort.pct : "",
                        sub: comfort ? `${comfort.correct} ✓ / ${comfort.wrong} ✗` : `Min ${MIN_COUNTRY_GAMES} non-tie guesses`
                    },
                    {
                        label: "Most Seen Country / Territory",
                        value: mostSeen ? mostSeen.name : "—",
                        valueMeta: mostSeen ? String(mostSeen.seen) : "",
                        sub: ""
                    },
                    {
                        label: "Northern Hemisphere Accuracy",
                        value: formatPct(stats.northCorrect, northTotal),
                        sub: northTotal > 0 ? `${stats.northCorrect} / ${northTotal}` : ""
                    },
                    {
                        label: "Southern Hemisphere Accuracy",
                        value: formatPct(stats.southCorrect, southTotal),
                        sub: southTotal > 0 ? `${stats.southCorrect} / ${southTotal}` : ""
                    },
                    {
                        label: "Mirror Match Accuracy",
                        value: formatPct(stats.mirrorCorrect, mirrorTotal),
                        sub: mirrorTotal > 0 ? `${stats.mirrorCorrect} / ${mirrorTotal}` : ""
                    }
                ]
            },
            {
                title: "Daily Challenge",
                items: [
                    {
                        label: "Daily Streak",
                        value: `${dailyStreak.current} day${dailyStreak.current === 1 ? "" : "s"}`,
                        sub: `Best: ${dailyStreak.best} day${dailyStreak.best === 1 ? "" : "s"}`
                    },
                    { label: "Dailies Played", value: String(stats.dailyPlayed) },
                    {
                        label: "Best Daily Score",
                        value: stats.dailyBest ? String(stats.dailyBest.score) : "—",
                        sub: stats.dailyBest?.date || ""
                    },
                    { label: "Average Daily Score", value: avgDaily },
                    {
                        label: "Lowest Daily Score",
                        value: stats.dailyWorst ? String(stats.dailyWorst.score) : "—",
                        sub: stats.dailyWorst?.date || ""
                    },
                    {
                        label: "Daily Accuracy",
                        value: formatPct(dailyCorrect, dailyTotal),
                        sub: dailyTotal > 0 ? `${dailyCorrect} / ${dailyTotal}` : ""
                    }
                ]
            },
            {
                title: "Temporal",
                gridCols: 2,
                hourly,
                items: [
                    {
                        label: "Most Active Hour",
                        value: mostActiveHour ? formatHourRange(mostActiveHour.hour) : "—",
                        sub: mostActiveHour
                            ? `${mostActiveHour.total} guess${mostActiveHour.total === 1 ? "" : "es"}`
                            : ""
                    },
                    {
                        label: "Least Active Hour",
                        value: leastActiveHour ? formatHourRange(leastActiveHour.hour) : "—",
                        sub: leastActiveHour
                            ? `${leastActiveHour.total} guess${leastActiveHour.total === 1 ? "" : "es"}`
                            : ""
                    },
                    {
                        label: "Highest Accuracy Hour",
                        value: bestHour ? formatHourRange(bestHour.hour) : "—",
                        valueMeta: bestHour ? formatPct(bestHour.correct, bestHour.total) : "",
                        sub: bestHour ? `${bestHour.correct} ✓ / ${bestHour.wrong} ✗` : ""
                    },
                    {
                        label: "Lowest Accuracy Hour",
                        value: worstHour ? formatHourRange(worstHour.hour) : "—",
                        valueMeta: worstHour ? formatPct(worstHour.correct, worstHour.total) : "",
                        sub: worstHour ? `${worstHour.correct} ✓ / ${worstHour.wrong} ✗` : ""
                    }
                ]
            }
        ]
    };
}

export function resetAllStats(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(STATS_STORAGE_KEY);
    } catch {
        // Ignore storage errors
    }
    cachedStats = createEmptyStats();
    notifyChange();
    return cachedStats;
}

export function _resetStatsForTests() {
    cachedStats = null;
    changeListeners.clear();
}
