import { sanitizeSeed } from "./security.js";

export const SESSION_STORAGE_KEY = "temps_session_v1";

function getStorage() {
    try {
        if (typeof localStorage !== "undefined") return localStorage;
    } catch {
        // Ignore private browsing / restricted storage errors
    }
    return null;
}

function sanitizeLossMatchup(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (
        typeof raw.leftName !== "string" ||
        typeof raw.rightName !== "string" ||
        !Number.isFinite(raw.leftTempC) ||
        !Number.isFinite(raw.rightTempC)
    ) {
        return null;
    }
    return {
        leftName: raw.leftName.slice(0, 120),
        leftTempC: raw.leftTempC,
        rightName: raw.rightName.slice(0, 120),
        rightTempC: raw.rightTempC
    };
}

function sanitizeLastDir(val) {
    return val === "higher" || val === "lower" ? val : null;
}

/**
 * Loads and validates the saved unfinished or freshly lost game session.
 * @returns {{
 *   version: 1,
 *   mode: "freeplay"|"daily",
 *   seed: string,
 *   score: number,
 *   status: "active"|"lost",
 *   lossMatchup: { leftName: string, leftTempC: number, rightName: string, rightTempC: number }|null,
 *   runStartBest: number,
 *   lastDir: "higher"|"lower"|null,
 *   currentDirStreak: number,
 *   countedRunStartCity: boolean,
 *   isCustomSeed: boolean,
 *   updatedAt: number
 * }|null}
 */
export function loadGameSession() {
    const storage = getStorage();
    if (!storage) return null;
    try {
        const raw = storage.getItem(SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || parsed.version !== 1) {
            return null;
        }
        const mode = parsed.mode === "daily" ? "daily" : (parsed.mode === "freeplay" ? "freeplay" : null);
        const seed = sanitizeSeed(parsed.seed);
        const score = Number.isInteger(parsed.score) && parsed.score >= 0 ? parsed.score : null;
        const status = parsed.status === "active" || parsed.status === "lost" ? parsed.status : null;
        if (!mode || !seed || score === null || !status) {
            return null;
        }
        return {
            version: 1,
            mode,
            seed,
            score,
            status,
            lossMatchup: status === "lost" ? sanitizeLossMatchup(parsed.lossMatchup) : null,
            runStartBest: Number.isInteger(parsed.runStartBest) && parsed.runStartBest >= 0 ? parsed.runStartBest : 0,
            lastDir: sanitizeLastDir(parsed.lastDir),
            currentDirStreak: Number.isInteger(parsed.currentDirStreak) && parsed.currentDirStreak >= 0 ? parsed.currentDirStreak : 0,
            currentRunCloseCalls: Number.isInteger(parsed.currentRunCloseCalls) && parsed.currentRunCloseCalls >= 0 ? parsed.currentRunCloseCalls : 0,
            countedRunStartCity: Boolean(parsed.countedRunStartCity),
            isCustomSeed: Boolean(parsed.isCustomSeed),
            updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : Date.now()
        };
    } catch {
        return null;
    }
}

/**
 * Persists the current game session state to localStorage.
 * @param {{
 *   mode: "freeplay"|"daily",
 *   seed: string,
 *   score: number,
 *   status: "active"|"lost",
 *   lossMatchup?: object|null,
 *   runStartBest?: number,
 *   lastDir?: "higher"|"lower"|null,
 *   currentDirStreak?: number,
 *   countedRunStartCity?: boolean,
 *   isCustomSeed?: boolean
 * }} session
 */
export function saveGameSession(session) {
    const storage = getStorage();
    if (!storage || !session || typeof session !== "object") return false;
    const mode = session.mode === "daily" ? "daily" : "freeplay";
    const seed = sanitizeSeed(session.seed);
    const score = Number.isInteger(session.score) && session.score >= 0 ? session.score : 0;
    const status = session.status === "lost" ? "lost" : "active";
    if (!seed) return false;

    const payload = {
        version: 1,
        mode,
        seed,
        score,
        status,
        lossMatchup: status === "lost" ? sanitizeLossMatchup(session.lossMatchup) : null,
        runStartBest: Number.isInteger(session.runStartBest) && session.runStartBest >= 0 ? session.runStartBest : 0,
        lastDir: sanitizeLastDir(session.lastDir),
        currentDirStreak: Number.isInteger(session.currentDirStreak) && session.currentDirStreak >= 0 ? session.currentDirStreak : 0,
        currentRunCloseCalls: Number.isInteger(session.currentRunCloseCalls) && session.currentRunCloseCalls >= 0 ? session.currentRunCloseCalls : 0,
        countedRunStartCity: Boolean(session.countedRunStartCity),
        isCustomSeed: Boolean(session.isCustomSeed),
        updatedAt: Date.now()
    };

    try {
        storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
        return true;
    } catch {
        return false;
    }
}

export function clearGameSession() {
    const storage = getStorage();
    if (!storage) return;
    try {
        storage.removeItem(SESSION_STORAGE_KEY);
    } catch {
        // Ignore storage errors
    }
}
