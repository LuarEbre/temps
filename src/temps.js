import { sanitizeSeed, safeHttpsUrl, escapeCssUrl } from "./security.js";
import { fetchCityImage, getWeatherInCity, loadFallbackManifest, _clearClientCachesForTests } from "./api.js";
import { createPrefetchQueue } from "./prefetch.js";
import { initLegalDialog } from "./legal.js";
import { preloadFlagSvg, renderFlagToCanvas } from "./flags.js";
import { initBadgeDrawers } from "./badgeDrawer.js";
import {
    CLOSE_CALL_THRESHOLD_C,
    getTrackedBadgeDisplayState,
    isExactTie,
    loadBadgeState,
    onBadgesChanged,
    recordCorrectGuess,
    registerTerritoryCatalog,
    resetBadgeProgress
} from "./badges.js";
import { loadGameSession, saveGameSession, clearGameSession } from "./session.js";
import { initSettingsModal, loadSettings, onSettingsChanged, resetSettingsToDefaults, updateSetting } from "./settings.js";
import { formatKeysHint, initControlsModal, loadControls, matchesControl, resetControlsToDefaults } from "./controls.js";
import { audioManager } from "./audio.js";
import { classifyTimeOfDay, createWeatherOverlays, getCityLocalHour } from "./weatherOverlays.js";
import {
    getDailyStreakState,
    loadStats,
    recordGameOver,
    recordResolvedRound,
    recordRunStart,
    resetAllStats
} from "./stats.js";
import { initStatsModal } from "./statsModal.js";

/* ================================================================================================
                                       VARIABLES & CONSTANTS
=================================================================================================*/

const PLACEHOLDER_IMAGE = "Images/SVGs/placeholder.svg";

const gameStates = {
    rng: null,
    seed: 0,
    isDaily: false,
    skipLanding: false,
    score: 0,
    highscore: 0,
    cities: [],
    cumulativeWeights: null,
    totalWeight: 0,
    temperatureUnit: "C",
    heightUnit: "m",
    flashDuration: 0
};

let activeSlots = [
    { city: null, images: null, weather: null },
    { city: null, images: null, weather: null }
];

// all DOM elements which get used repeatedly throughout the gameplay
const DOM = {
    landingPage: document.querySelector(".landing"),
    freeplayButton: document.getElementById("freeplay-button"),
    seedEntryWrap: document.getElementById("seed-entry-wrap"),
    seedInput: document.getElementById("seed-input"),
    seedTickIcon: document.getElementById("seed-tick-icon"),
    homeButton: document.getElementById("home-button"),
    gameOverHomeButton: document.getElementById("gameover-home-button"),
    legalDialog: document.getElementById("legal-dialog"),
    badgeDrawerDialog: document.getElementById("badge-drawer-dialog"),
    statsDialog: document.getElementById("stats-dialog"),
    settingsDialog: document.getElementById("settings-dialog"),
    controlsDialog: document.getElementById("controls-dialog"),
    muteToast: document.getElementById("mute-toast"),
    trackedBadgeHud: document.getElementById("tracked-badge-hud"),
    trackedBadgeFill: document.getElementById("tracked-badge-fill"),
    trackedBadgeName: document.getElementById("tracked-badge-name"),
    trackedBadgeProgress: document.getElementById("tracked-badge-progress"),
    weatherOverlayLeft: document.getElementById("weather-overlay-left"),
    weatherOverlayRight: document.getElementById("weather-overlay-right"),

    guessControls: document.getElementById("guess-controls"),
    higherButton: document.getElementById("higher-button"),
    lowerButton: document.getElementById("lower-button"),
    rightTempReveal: document.getElementById("right-temp-reveal"),
    rightTempDelta: document.getElementById("right-temp-delta"),
    winTempFlyer: document.getElementById("win-temp-flyer"),

    leftTemperature: document.getElementById("left-temp"),

    leftTime: document.getElementById("local-time-left"),
    rightTime: document.getElementById("local-time-right"),
    nextDaily: document.getElementById("next-daily"),

    leftElevation: document.getElementById("elevation-left"),
    rightElevation: document.getElementById("elevation-right"),

    currentScore: document.getElementById("current-score"),
    highscore: document.getElementById("highscore"),

    leftCityString: document.getElementById("left-city"),
    rightCityString: document.getElementById("right-city"),
    leftCityStringRight: document.getElementById("left-city-2"),

    leftSide: document.querySelector(".split-left"),
    rightSide: document.querySelector(".split-right"),
    splitContainer: document.querySelector(".split-container"),
    leftSideImg: document.getElementById("split-img-left"),
    rightSideImg: document.getElementById("split-img-right"),

    leftCopyright: document.querySelector("#copyright-left a"),
    rightCopyright: document.querySelector("#copyright-right a"),
    photoCreditLeft: document.getElementById("accreditation-left"),
    photoCreditRight: document.getElementById("accreditation-right"),

    leftFlag: document.getElementById("left-flag"),
    rightFlag: document.getElementById("right-flag"),
    leftCountryTooltip: document.getElementById("left-country-tooltip"),
    rightCountryTooltip: document.getElementById("right-country-tooltip"),

    popUpLeft: document.getElementById("color-popup-left"),
    popUpRight: document.getElementById("color-popup-right"),

    seedDisplay: document.getElementById("seed"),
    seedButton: document.getElementById("seed-button"),
    seedCopyPopup: document.getElementById("seed-copy-popup"),
    shareCopyPopup: document.getElementById("copy-popup"),
    srCopyStatus: document.getElementById("sr-copy-status"),
    badgeUnlockToast: document.getElementById("badge-unlock-toast"),
    badgeUnlockToastName: document.getElementById("badge-unlock-toast-name"),

    gameOverScreen: document.querySelector(".game-over"),
    gameOverLossBlock: document.getElementById("game-over-loss-block"),
    gameOverMatchup: document.getElementById("game-over-matchup"),
    playAgainButton: document.getElementById("play-again-button"),
    shareButton: document.getElementById("share-button")
};

let clockInterval = null;
let prefetchQueue = null;
let stagedQueue = null;
let stagedSlots = null;
let stagedReady = false;
let pendingNextSeed = null;
let pendingNextRng = null;

let isRevealingLoss = false;
let winTransition = null; // { phase: "reveal"|"slide", timer, flyerAnim, leftTempC, rightTempC, isCloseCall, isTie, flashColor, shakeIntensity }
let activeDeltaGhost = null; // { el, anim, timer, leftTempC, rightTempC, isCloseCall, isTie }
let activeScreenShakeAnim = null;
let lastLossMatchup = null;
let badgeDrawerApi = null;
let statsModalApi = null;
let settingsModalApi = null;
let controlsModalApi = null;
let muteToastTimer = null;
let weatherOverlaysApi = null;
let trackedBadgeFadeTimer = null;
let lastTrackedBadgeId = null;
let territoryCatalog = [];
let runStats = {
    runStartBest: 0,
    lastDir: null,
    currentDirStreak: 0,
    currentRunCloseCalls: 0,
    countedRunStartCity: false,
    isCustomSeed: false
};
const badgeToastQueue = [];
let badgeToastActive = false;
let freeplayPrewarmed = false;
let freeplayPrewarmRequested = false;
let gameStarted = false;
let hasActiveSession = false;
let restoringLostSession = false;
let isStartingMode = false;
let cityDataPromise = null;
let gameOverHideTimer = null;
let lastTransitionTime = 0;
let currentViewTransition = null;

const copyTimers = new WeakMap();
let lastCopiedLabel = "";

/* ================================================================================================
                                           INITIALIZATION
=================================================================================================*/

function createGameQueue(rngInstance) {
    const q = createPrefetchQueue({
        drawCity: () => drawCityWithRng(rngInstance),
        fetchWeather: getWeatherInCity,
        fetchImage: (city, opts) => {
            preloadFlagSvg(city);
            return fetchCityImage(city, opts);
        },
        onSlotUpdated: (slot) => handleQueueSlotUpdated(q, slot),
        lookaheadCount: 10,
        imageLookaheadCount: 4,
        maxBackgroundConcurrency: 6
    });
    return q;
}

function getDailySeedString() {
    const now = new Date();
    const utcYear = now.getUTCFullYear();
    const utcMonth = String(now.getUTCMonth() + 1).padStart(2, "0");
    const utcDay = String(now.getUTCDate()).padStart(2, "0");
    return `${utcYear}-${utcMonth}-${utcDay}`;
}

function initializeDailyButton() {
    const dailyButton = document.getElementById("daily-button");
    dailyButton.disabled = true;

    const timerText = document.getElementById("next-daily-label");
    const todayScoreLabel = document.getElementById("today-daily-score-label");
    const todayScoreValue = document.getElementById("today-daily-score");
    const streakLabel = document.getElementById("daily-streak-label");
    const streakValue = document.getElementById("daily-streak-count");

    if (hasActiveSession && gameStates.isDaily) {
        dailyButton.textContent = "Continue Daily";
        dailyButton.disabled = false;
        timerText.style.opacity = "0";
        if (todayScoreLabel) todayScoreLabel.hidden = true;
        if (streakLabel) streakLabel.hidden = true;
        return;
    }

    dailyButton.textContent = "Daily Mode";

    if (alreadyPlayedDaily()) {
        timerText.style.opacity = "1";
        if (streakLabel) streakLabel.hidden = true;
        const savedDailyScore = localStorage.getItem("temps_daily_score");
        if (savedDailyScore !== null && todayScoreLabel && todayScoreValue) {
            todayScoreValue.textContent = savedDailyScore;
            todayScoreLabel.hidden = false;
        }
    } else {
        timerText.style.opacity = "0";
        if (todayScoreLabel) {
            todayScoreLabel.hidden = true;
        }
        if (streakLabel && streakValue) {
            const streak = getDailyStreakState();
            streakValue.textContent = `${streak.current} day${streak.current === 1 ? "" : "s"}`;
            streakLabel.hidden = false;
        }
        dailyButton.disabled = false;
    }
}

function initializeSeedDisplay() {
    if (gameStates.isDaily) {
        DOM.seedDisplay.textContent = "daily 🎲";
    } else {
        DOM.seedDisplay.textContent = `${gameStates.seed} 🎲`;
    }
}

function initializeUnits() {
    gameStates.temperatureUnit = localStorage.getItem("temps_temperature_unit") || "C";
    gameStates.heightUnit = localStorage.getItem("temps_height_unit") || "m";

    document.getElementById("temperature-button").setAttribute("data-unit", gameStates.temperatureUnit);
    document.getElementById("height-button").setAttribute("data-unit", gameStates.heightUnit);

    applyTemperature();
    applyElevation();
}

const tzFormatterCache = new Map();

function getTimeZoneFormatter(tz) {
    if (typeof tz !== "string" || !tz.trim()) return null;
    if (tzFormatterCache.has(tz)) return tzFormatterCache.get(tz);
    let formatter = null;
    try {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: tz,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
    } catch {
        formatter = null;
    }
    tzFormatterCache.set(tz, formatter);
    return formatter;
}

function formatSlotLocalTime(slot, nowMs) {
    const formatter = getTimeZoneFormatter(slot?.city?.tz);
    if (formatter) {
        return formatter.format(new Date(nowMs));
    }
    const weather = slot?.weather;
    if (weather && typeof weather.timezone === "number") {
        const localMs = nowMs + (weather.timezone * 1000);
        return new Date(localMs).toLocaleTimeString("en-US", {
            timeZone: "UTC",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
    }
    return "--:--:--";
}

function updateLiveClocks() {
    const nowMs = Date.now();
    DOM.leftTime.textContent = formatSlotLocalTime(activeSlots[0], nowMs);
    DOM.rightTime.textContent = formatSlotLocalTime(activeSlots[1], nowMs);
}

function initializeLiveClocks() {
    if (clockInterval) clearInterval(clockInterval);

    clockInterval = setInterval(() => {
        updateLiveClocks();

        if (!DOM.landingPage.classList.contains("fade-out")) {
            const now = new Date();
            const nextMidnight = new Date(now);
            nextMidnight.setUTCDate(now.getUTCDate() + 1);
            nextMidnight.setUTCHours(0, 0, 0, 0);

            const diffMs = nextMidnight - now;
            const h = String(Math.floor(diffMs / (1000 * 60 * 60))).padStart(2, "0");
            const m = String(Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60))).padStart(2, "0");
            const s = String(Math.floor((diffMs % (1000 * 60)) / 1000)).padStart(2, "0");

            DOM.nextDaily.textContent = `${h}:${m}:${s}`;
        }
    }, 1000);
}

function initializeHoverEffects() {
    const buttons = document.querySelectorAll(
        "#higher-button, #lower-button, #temperature-button, #height-button, #seed-button, #play-again-button, #share-button, #daily-button, #freeplay-button"
    );
    const rectCache = new WeakMap();

    window.addEventListener("resize", () => {
        buttons.forEach((btn) => rectCache.delete(btn));
    }, { passive: true });

    buttons.forEach((btn) => {
        let rafPending = false;
        let lastX = 0;
        let lastY = 0;
        let hasPointer = false;
        const thumb = btn.querySelector(".pill-thumb");
        const isDynamicRect = Boolean(thumb) || btn.id === "seed-button";

        const updateThumbPointerCoords = () => {
            if (!thumb || !hasPointer) return;
            const rect = thumb.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const xPercent = Math.round(((lastX - rect.left) / rect.width) * 100);
            const yPercent = Math.round(((lastY - rect.top) / rect.height) * 100);
            btn.style.setProperty("--mouse-x", `${xPercent}%`);
            btn.style.setProperty("--mouse-y", `${yPercent}%`);
        };

        if (thumb) {
            thumb.addEventListener("animationend", (e) => {
                if (e.target !== thumb) return;
                btn.removeAttribute("data-squash");
                updateThumbPointerCoords();
            });
        }

        btn.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "touch") return;
            hasPointer = true;
            lastX = e.clientX;
            lastY = e.clientY;
            if (!isDynamicRect) {
                rectCache.set(btn, btn.getBoundingClientRect());
            }
        });

        btn.addEventListener("pointerleave", () => {
            hasPointer = false;
        });

        btn.addEventListener("pointermove", (e) => {
            if (e.pointerType === "touch") return;
            lastX = e.clientX;
            lastY = e.clientY;
            if (rafPending) return;
            rafPending = true;

            requestAnimationFrame(() => {
                rafPending = false;
                let rect;
                if (thumb) {
                    rect = thumb.getBoundingClientRect();
                } else if (isDynamicRect) {
                    rect = btn.getBoundingClientRect();
                } else {
                    rect = rectCache.get(btn) || btn.getBoundingClientRect();
                    rectCache.set(btn, rect);
                }
                if (!rect.width || !rect.height) return;

                const xPercent = Math.round(((lastX - rect.left) / rect.width) * 100);
                const yPercent = Math.round(((lastY - rect.top) / rect.height) * 100);

                if (btn.id === "seed-button") {
                    const haloRadius = Math.round(Math.hypot(rect.width / 3, rect.height / 2));
                    btn.style.setProperty("--halo-r", `${haloRadius}px`);
                }

                btn.style.setProperty("--mouse-x", `${xPercent}%`);
                btn.style.setProperty("--mouse-y", `${yPercent}%`);
            });
        });
    });
}

function resetRunStats(isCustomSeed = false) {
    runStats = {
        runStartBest: loadStats().bestStreak,
        lastDir: null,
        currentDirStreak: 0,
        currentRunCloseCalls: 0,
        countedRunStartCity: false,
        isCustomSeed: Boolean(isCustomSeed)
    };
}

function ensureRunStartCityCounted() {
    if (runStats.countedRunStartCity || !hasActiveSession || restoringLostSession) return;
    const cityA = activeSlots[0]?.city;
    if (!cityA) return;
    if (recordRunStart({ cityA })) {
        runStats.countedRunStartCity = true;
        persistCurrentSession("active");
    }
}

function persistCurrentSession(status = "active", lossMatchup = null) {
    if (!gameStates.seed) return;
    saveGameSession({
        mode: gameStates.isDaily ? "daily" : "freeplay",
        seed: gameStates.seed,
        score: gameStates.score,
        status,
        lossMatchup,
        runStartBest: runStats.runStartBest,
        lastDir: runStats.lastDir,
        currentDirStreak: runStats.currentDirStreak,
        currentRunCloseCalls: runStats.currentRunCloseCalls,
        countedRunStartCity: runStats.countedRunStartCity,
        isCustomSeed: runStats.isCustomSeed
    });
}

function prewarmFreeplayCities() {
    if (freeplayPrewarmed || gameStarted || hasActiveSession || gameStates.skipLanding || !gameStates.seed) {
        return;
    }
    if (gameStates.cities.length === 0) {
        freeplayPrewarmRequested = true;
        return;
    }
    freeplayPrewarmed = true;
    freeplayPrewarmRequested = false;

    const previewRng = new Math.seedrandom(gameStates.seed);
    const city0 = drawCityWithRng(previewRng);
    let city1 = drawCityWithRng(previewRng);
    while (city0 === city1) {
        city1 = drawCityWithRng(previewRng);
    }

    getWeatherInCity(city0);
    getWeatherInCity(city1);
    preloadFlagSvg(city0);
    preloadFlagSvg(city1);
    fetchCityImage(city0, { priority: "low" });
    fetchCityImage(city1, { priority: "low" });
}

function syncLandingMenuLabels() {
    if (DOM.freeplayButton) {
        DOM.freeplayButton.textContent = (hasActiveSession && !gameStates.isDaily) ? "Continue" : "Freeplay";
    }
    if (DOM.seedEntryWrap) {
        DOM.seedEntryWrap.hidden = hasActiveSession && !gameStates.isDaily;
    }
}

function handleSeedInputChange() {
    if (!DOM.seedInput) return;
    if (DOM.seedInput.value.length > 10) {
        DOM.seedInput.value = DOM.seedInput.value.slice(0, 10);
    }
    const customSeed = sanitizeSeed(DOM.seedInput.value).slice(0, 10);
    if (customSeed) {
        gameStates.seed = customSeed;
        gameStates.rng = new Math.seedrandom(customSeed);
        freeplayPrewarmed = false;
        stagedQueue?.reset();
        stagedQueue = null;
        stagedSlots = null;
        stagedReady = false;
        pendingNextSeed = null;
        pendingNextRng = null;
        DOM.seedEntryWrap?.classList.add("has-seed");
        if (DOM.seedTickIcon) DOM.seedTickIcon.hidden = false;
    } else {
        DOM.seedEntryWrap?.classList.remove("has-seed");
        if (DOM.seedTickIcon) DOM.seedTickIcon.hidden = true;
        generateRandomSeed({ updateUrl: false });
        freeplayPrewarmed = false;
    }
}

function ensureLandingVisibleElements() {
    document.querySelector(".landing-logo")?.classList.add("fade-in");
    document.querySelector(".landing-buttons")?.classList.add("fade-in");
    document.getElementById("next-daily-label")?.classList.add("fade-in");
}

function openHomeMenu() {
    if (isRevealingLoss || DOM.gameOverScreen.classList.contains("visible")) {
        return;
    }
    if (!DOM.landingPage.classList.contains("fade-out")) {
        return;
    }
    finishWinTransitionImmediately();

    ensureLandingVisibleElements();
    initializeDailyButton();
    syncLandingMenuLabels();
    DOM.landingPage.inert = false;
    DOM.landingPage.classList.remove("fade-out");
}

function clearPendingGameOverHide() {
    if (gameOverHideTimer) {
        clearTimeout(gameOverHideTimer);
        gameOverHideTimer = null;
    }
}

function clearGameOverVisuals() {
    lastLossMatchup = null;
    DOM.gameOverLossBlock.hidden = true;
    DOM.gameOverMatchup.textContent = "";
    DOM.rightTempReveal.hidden = true;
    DOM.rightTempReveal.classList.remove("is-win-reveal", "reveal-lower", "reveal-higher", "reveal-tie");
    DOM.rightTempReveal.textContent = "";
    DOM.guessControls.hidden = false;
}

function openHomeFromGameOver() {
    hasActiveSession = false;
    restoringLostSession = false;
    gameStarted = false;
    freeplayPrewarmed = false;
    freeplayPrewarmRequested = false;

    clearGameSession();

    gameStates.score = 0;
    DOM.currentScore.textContent = "0";
    gameStates.isDaily = false;

    if (DOM.seedInput) {
        DOM.seedInput.value = "";
    }
    DOM.seedEntryWrap?.classList.remove("has-seed");
    if (DOM.seedTickIcon) {
        DOM.seedTickIcon.hidden = true;
    }

    generateRandomSeed({ updateUrl: false });
    window.history.replaceState({}, "", "/");

    ensureLandingVisibleElements();
    initializeDailyButton();
    syncLandingMenuLabels();
    DOM.landingPage.inert = false;
    DOM.landingPage.classList.remove("fade-out");

    // Keep .game-over and its Lost On / matchup UI completely intact underneath .landing
    // until .landing has finished fading in, so nothing shifts or vanishes mid-transition.
    clearPendingGameOverHide();
    const finishHide = () => {
        clearPendingGameOverHide();
        if (!DOM.landingPage.classList.contains("fade-out")) {
            DOM.gameOverScreen.classList.remove("visible");
            clearGameOverVisuals();
        }
    };
    DOM.landingPage.addEventListener(
        "transitionend",
        (e) => {
            if (e.target === DOM.landingPage && e.propertyName === "opacity") {
                finishHide();
            }
        },
        { once: true }
    );
    gameOverHideTimer = setTimeout(finishHide, 400);
}

async function resumeActiveSession() {
    clearPendingGameOverHide();
    DOM.gameOverScreen.classList.remove("visible");
    window.history.replaceState(
        {},
        "",
        gameStates.isDaily ? "/daily" : `/${encodeURIComponent(gameStates.seed)}`
    );
    initializeSeedDisplay();
    loadHighscore();
    DOM.landingPage.classList.add("fade-out");
    DOM.landingPage.inert = true;
    gameStarted = true;

    if (!prefetchQueue) {
        if (gameStates.cities.length === 0 && cityDataPromise) {
            await cityDataPromise;
        }
        if (gameStates.cities.length > 0 && !prefetchQueue) {
            drawInitialCities(gameStates.score);
        }
    }
}

async function startFreeplayMode() {
    clearPendingGameOverHide();
    DOM.gameOverScreen.classList.remove("visible");
    if (hasActiveSession && !gameStates.isDaily) {
        await resumeActiveSession();
        return;
    }
    clearGameOverVisuals();
    if (isStartingMode) return;
    isStartingMode = true;
    gameStarted = true;
    hasActiveSession = true;
    restoringLostSession = false;
    gameStates.isDaily = false;
    gameStates.score = 0;
    DOM.currentScore.textContent = "0";
    const hasCustomSeed = Boolean(DOM.seedInput && sanitizeSeed(DOM.seedInput.value));
    resetRunStats(hasCustomSeed);
    syncLandingMenuLabels();

    if (!hasCustomSeed && stagedQueue && stagedSlots && pendingNextSeed && pendingNextRng) {
        prefetchQueue?.reset();
        prefetchQueue = stagedQueue;
        activeSlots = stagedSlots;
        gameStates.seed = pendingNextSeed;
        gameStates.rng = pendingNextRng;
        stagedQueue = null;
        stagedSlots = null;
        stagedReady = false;
        pendingNextSeed = null;
        pendingNextRng = null;

        ensureRunStartCityCounted();
        persistCurrentSession("active");
        window.history.replaceState({}, "", `/${encodeURIComponent(gameStates.seed)}`);
        initializeSeedDisplay();
        loadHighscore();
        applyStyles();
        updateGuessButtonsState();
        DOM.landingPage.classList.add("fade-out");
        DOM.landingPage.inert = true;
        isStartingMode = false;
        return;
    }

    persistCurrentSession("active");
    window.history.replaceState({}, "", `/${encodeURIComponent(gameStates.seed)}`);
    initializeSeedDisplay();
    loadHighscore();
    DOM.landingPage.classList.add("fade-out");
    DOM.landingPage.inert = true;

    try {
        if (gameStates.cities.length === 0 && cityDataPromise) {
            await cityDataPromise;
        }
        if (gameStates.cities.length > 0) {
            drawInitialCities();
        }
    } finally {
        isStartingMode = false;
    }
}

async function startDailyMode() {
    clearPendingGameOverHide();
    DOM.gameOverScreen.classList.remove("visible");
    if (isStartingMode || DOM.landingPage.classList.contains("fade-out")) return;
    if (hasActiveSession && gameStates.isDaily) {
        await resumeActiveSession();
        return;
    }
    if (alreadyPlayedDaily()) {
        initializeDailyButton();
        return;
    }
    isStartingMode = true;
    gameStarted = true;
    hasActiveSession = true;
    restoringLostSession = false;

    gameStates.score = 0;
    DOM.currentScore.textContent = "0";
    resetRunStats(false);
    lastLossMatchup = null;
    DOM.rightTempReveal.hidden = true;
    DOM.rightTempReveal.classList.remove("reveal-lower", "reveal-higher");
    DOM.rightTempReveal.textContent = "";
    DOM.guessControls.hidden = false;

    const dailySeed = getDailySeedString();
    gameStates.rng = new Math.seedrandom(dailySeed);
    gameStates.seed = dailySeed;
    gameStates.isDaily = true;

    localStorage.setItem("temps_daily_date", dailySeed);
    localStorage.setItem("temps_daily_score", "0");
    persistCurrentSession("active");
    window.history.replaceState({}, "", "/daily");

    syncLandingMenuLabels();
    initializeSeedDisplay();
    loadHighscore();
    DOM.landingPage.classList.add("fade-out");
    DOM.landingPage.inert = true;

    try {
        if (gameStates.cities.length === 0 && cityDataPromise) {
            await cityDataPromise;
        }
        if (gameStates.cities.length > 0) {
            drawInitialCities();
        }
    } finally {
        isStartingMode = false;
    }
}

function initializeFlagTooltipHandlers() {
    const wrappers = document.querySelectorAll(".flag-wrapper");
    wrappers.forEach((wrapper) => {
        wrapper.addEventListener("pointerleave", () => {
            wrapper.removeAttribute("data-dismissed");
        });
        wrapper.addEventListener("blur", () => {
            wrapper.removeAttribute("data-dismissed");
        });
    });
}

function showMuteToast(soundEnabled) {
    const label = soundEnabled ? "Sound unmuted" : "Sound muted";
    if (DOM.srCopyStatus) {
        DOM.srCopyStatus.textContent = label === lastCopiedLabel ? `${label}\u00A0` : label;
        lastCopiedLabel = DOM.srCopyStatus.textContent;
    }
    if (!DOM.muteToast) return;
    clearTimeout(muteToastTimer);
    DOM.muteToast.textContent = label;
    DOM.muteToast.classList.add("show");
    muteToastTimer = setTimeout(() => {
        DOM.muteToast.classList.remove("show");
    }, 1150);
}

function syncKeybindHints(controls = loadControls()) {
    const higherHint = DOM.higherButton?.querySelector(".key-hint");
    const lowerHint = DOM.lowerButton?.querySelector(".key-hint");
    if (higherHint) higherHint.textContent = formatKeysHint("higher", controls);
    if (lowerHint) lowerHint.textContent = formatKeysHint("lower", controls);
    const tempBtn = document.getElementById("temperature-button");
    const heightBtn = document.getElementById("height-button");
    if (tempBtn) tempBtn.setAttribute("aria-label", `Toggle temperature unit (${formatKeysHint("toggleTempUnit", controls)})`);
    if (heightBtn) heightBtn.setAttribute("aria-label", `Toggle elevation unit (${formatKeysHint("toggleHeightUnit", controls)})`);
}

function initializeKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            document.querySelectorAll(".flag-wrapper").forEach((wrapper) => {
                if (wrapper.matches(":hover") || wrapper === document.activeElement) {
                    wrapper.setAttribute("data-dismissed", "");
                }
            });
            return;
        }

        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        if (
            DOM.legalDialog?.open ||
            DOM.badgeDrawerDialog?.open ||
            DOM.statsDialog?.open ||
            DOM.settingsDialog?.open ||
            DOM.controlsDialog?.open
        ) {
            return;
        }

        const target = e.target;
        if (
            target &&
            (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.tagName === "SELECT" ||
                target.isContentEditable)
        ) {
            return;
        }

        const controls = loadControls();

        // Mute works everywhere (Landing, Gameplay, Game Over) when no modal/input is active
        if (!e.shiftKey && matchesControl("mute", e.key, controls)) {
            e.preventDefault();
            const nextEnabled = !loadSettings().soundEnabled;
            updateSetting("soundEnabled", nextEnabled);
            showMuteToast(nextEnabled);
            return;
        }

        const isLandingVisible = !DOM.landingPage.classList.contains("fade-out");
        if (isLandingVisible) return;

        if (matchesControl("toggleTempUnit", e.key, controls)) {
            if (e.shiftKey) {
                toggleHeightUnits();
            } else {
                toggleTemperatureUnits();
            }
            return;
        }
        if (matchesControl("toggleHeightUnit", e.key, controls)) {
            toggleHeightUnits();
            return;
        }

        const isGameOverVisible = DOM.gameOverScreen.classList.contains("visible");
        if (isGameOverVisible) {
            if (matchesControl("playAgain", e.key, controls)) {
                const active = document.activeElement;
                if (
                    active &&
                    (active === DOM.shareButton ||
                        active.classList.contains("legal-trigger") ||
                        active.classList.contains("badge-drawer"))
                ) {
                    return;
                }
                if (!DOM.playAgainButton.disabled) {
                    e.preventDefault();
                    playAgain();
                }
            }
            return;
        }

        // During the 220ms win reveal flash, pressing the next guess key skips straight to the next round
        // without accidentally blind-guessing before the player sees the new matchup.
        if (winTransition?.phase === "reveal") {
            if (matchesControl("higher", e.key, controls) || matchesControl("lower", e.key, controls) || matchesControl("playAgain", e.key, controls)) {
                e.preventDefault();
                finishWinTransitionImmediately();
            }
            return;
        }

        if (isRevealingLoss || DOM.higherButton.disabled) return;

        if (matchesControl("higher", e.key, controls)) {
            e.preventDefault();
            if (winTransition?.phase === "slide") finishWinTransitionImmediately();
            pulseButtonPress(DOM.higherButton);
            handleClick("higher");
        } else if (matchesControl("lower", e.key, controls)) {
            e.preventDefault();
            if (winTransition?.phase === "slide") finishWinTransitionImmediately();
            pulseButtonPress(DOM.lowerButton);
            handleClick("lower");
        }
    });
}

function initializeEventListeners() {
    DOM.higherButton.addEventListener("click", () => handleClick("higher"));
    DOM.lowerButton.addEventListener("click", () => handleClick("lower"));
    DOM.rightTempReveal?.addEventListener("click", () => {
        if (winTransition?.phase === "reveal") finishWinTransitionImmediately();
    });
    document.getElementById("temperature-button").addEventListener("click", () => toggleTemperatureUnits());
    document.getElementById("height-button").addEventListener("click", () => toggleHeightUnits());
    DOM.homeButton?.addEventListener("click", () => openHomeMenu());
    DOM.gameOverHomeButton?.addEventListener("click", () => openHomeFromGameOver());
    DOM.seedInput?.addEventListener("input", () => handleSeedInputChange());
    DOM.seedInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            handleSeedInputChange();
            startFreeplayMode();
        }
    });
    DOM.playAgainButton.addEventListener("click", () => playAgain());
    DOM.shareButton.addEventListener("click", () => {
        const modeSuffix = loadSettings().hardModeEnabled ? " (Hard Mode)" : "";
        const shareText = `I just got a score of ${gameStates.score} in temps${modeSuffix}! 🌡️\nTry beating my score here: ${window.location.href}`;
        copyToClipboardWithToast(shareText, DOM.shareCopyPopup, "Invite Link copied!");
    });
    DOM.seedButton.addEventListener("click", () => {
        copyToClipboardWithToast(window.location.href, DOM.seedCopyPopup, "Seed Link copied!");
    });

    const dailyButton = document.getElementById("daily-button");
    dailyButton.addEventListener("click", () => startDailyMode());

    const freeplayButton = document.getElementById("freeplay-button");
    freeplayButton.addEventListener("pointerenter", () => prewarmFreeplayCities());
    freeplayButton.addEventListener("focus", () => prewarmFreeplayCities());
    freeplayButton.addEventListener("click", () => startFreeplayMode());

    initializeFlagTooltipHandlers();
    initializeKeyboardShortcuts();
}

function initializeCopyright() {
    const copyrightYear = document.getElementById("copyright-year");
    const gameOverYear = document.getElementById("game-over-copyright-year");
    const currentYear = new Date().getFullYear();
    const label = currentYear > 2026 ? `© 2026 - ${currentYear} temps` : `© ${currentYear} temps`;

    if (copyrightYear) copyrightYear.textContent = label;
    if (gameOverYear) gameOverYear.textContent = label;
}

function fadeIn() {
    const landingLogo = document.querySelector(".landing-logo");
    const landingButtons = document.querySelector(".landing-buttons");
    const timerLabel = document.getElementById("next-daily-label");

    setTimeout(() => {
        landingLogo.classList.add("fade-in");
        landingButtons.classList.add("fade-in");
        timerLabel.classList.add("fade-in");
    }, 100);
}

function prepareLostSessionOverlayBackdrop() {
    drawInitialCities(gameStates.score);
    DOM.higherButton.disabled = true;
    DOM.lowerButton.disabled = true;

    pendingNextSeed = Math.random().toString(36).substring(2, 12);
    pendingNextRng = new Math.seedrandom(pendingNextSeed);
    stagedReady = false;
    stagedQueue?.reset();
    stagedQueue = createGameQueue(pendingNextRng);
    stagedSlots = stagedQueue.init();
    stagedReady = Boolean(stagedSlots[0]?.weather && stagedSlots[1]?.weather);
    DOM.playAgainButton.disabled = !stagedReady;
}

async function loadCityData() {
    try {
        const response = await fetch("/worldcities_filtered.json");
        const data = await response.json();

        gameStates.cities = data;
        gameStates.totalWeight = 0;
        gameStates.cumulativeWeights = new Float64Array(data.length);

        for (let i = 0; i < data.length; i++) {
            const weight = Number(data[i].weight || 0);
            gameStates.totalWeight += weight;
            gameStates.cumulativeWeights[i] = gameStates.totalWeight;
        }

        territoryCatalog = registerTerritoryCatalog(data);

        if (restoringLostSession) {
            prepareLostSessionOverlayBackdrop();
        } else if (gameStates.skipLanding) {
            gameStarted = true;
            hasActiveSession = true;
            syncLandingMenuLabels();
            drawInitialCities(gameStates.score);
        } else if (hasActiveSession) {
            drawInitialCities(gameStates.score);
        } else if (freeplayPrewarmRequested && !gameStarted) {
            prewarmFreeplayCities();
        }
    } catch (error) {
        console.error("Error loading worldcities_filtered.json:", error);
    }
}

function readStoredHighscore(key) {
    const val = Number(localStorage.getItem(key));
    return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function syncOverallHighscore(score) {
    const overall = readStoredHighscore("temps_highscore");
    if (score > overall) {
        localStorage.setItem("temps_highscore", String(score));
        return score;
    }
    return overall;
}

function syncHardHighscore(score) {
    const hardBest = readStoredHighscore("temps_hard_highscore");
    if (score > hardBest) {
        localStorage.setItem("temps_hard_highscore", String(score));
        return score;
    }
    return hardBest;
}

function loadHighscore() {
    const headerEl = document.getElementById("highscore-header");
    if (gameStates.isDaily) {
        gameStates.highscore = readStoredHighscore("temps_daily_highscore");
        headerEl.textContent = "Daily Highscore";
    } else if (loadSettings().hardModeEnabled) {
        gameStates.highscore = readStoredHighscore("temps_hard_highscore");
        headerEl.textContent = "Hard Mode Highscore";
    } else {
        gameStates.highscore = readStoredHighscore("temps_highscore");
        headerEl.textContent = "Highscore";
    }

    DOM.highscore.textContent = String(gameStates.highscore);
}

function showNextBadgeToast() {
    if (badgeToastActive || badgeToastQueue.length === 0) return;
    if (!DOM.badgeUnlockToast || !DOM.badgeUnlockToastName) {
        badgeToastQueue.length = 0;
        return;
    }

    badgeToastActive = true;
    const badge = badgeToastQueue.shift();
    DOM.badgeUnlockToastName.textContent = badge.name;
    DOM.badgeUnlockToast.classList.add("show");

    setTimeout(() => {
        DOM.badgeUnlockToast.classList.remove("show");
        setTimeout(() => {
            badgeToastActive = false;
            showNextBadgeToast();
        }, 280);
    }, 2600);
}

function syncWeatherOverlays() {
    const leftSlot = activeSlots[0];
    const rightSlot = activeSlots[1];
    const leftTod = leftSlot?.city ? classifyTimeOfDay(getCityLocalHour(leftSlot.city, leftSlot.weather)) : "day";
    const rightTod = rightSlot?.city ? classifyTimeOfDay(getCityLocalHour(rightSlot.city, rightSlot.weather)) : "day";
    // Keep right-side tempC strictly null during guessing so extreme frost/heat never spoils the hidden temperature!
    const leftTempC = typeof leftSlot?.weather?.temperature === "number" ? leftSlot.weather.temperature : null;
    weatherOverlaysApi?.update(
        leftSlot?.weather?.condition || null,
        rightSlot?.weather?.condition || null,
        leftSlot?.city ? `${leftSlot.city.city_ascii}:${leftSlot.city.lat}` : "",
        rightSlot?.city ? `${rightSlot.city.city_ascii}:${rightSlot.city.lat}` : "",
        { timeOfDay: leftTod, tempC: leftTempC },
        { timeOfDay: rightTod, tempC: null }
    );
}

function syncTrackedBadgeHud(justUnlockedBadge = null) {
    if (!DOM.trackedBadgeHud || !DOM.trackedBadgeFill || !DOM.trackedBadgeName || !DOM.trackedBadgeProgress) {
        return;
    }

    if (justUnlockedBadge) {
        clearTimeout(trackedBadgeFadeTimer);
        DOM.trackedBadgeName.textContent = justUnlockedBadge.name;
        DOM.trackedBadgeProgress.textContent = "Unlocked!";
        DOM.trackedBadgeFill.style.height = "100%";
        DOM.trackedBadgeHud.hidden = false;
        DOM.trackedBadgeHud.classList.remove("is-unlocked-fade");
        requestAnimationFrame(() => {
            DOM.trackedBadgeHud.classList.add("is-unlocked-fade");
        });
        trackedBadgeFadeTimer = setTimeout(() => {
            DOM.trackedBadgeHud.hidden = true;
            DOM.trackedBadgeHud.classList.remove("is-unlocked-fade");
            lastTrackedBadgeId = null;
        }, 1200);
        return;
    }

    const entry = getTrackedBadgeDisplayState(gameStates.temperatureUnit);
    if (!entry) {
        if (!DOM.trackedBadgeHud.classList.contains("is-unlocked-fade")) {
            DOM.trackedBadgeHud.hidden = true;
        }
        lastTrackedBadgeId = null;
        return;
    }

    clearTimeout(trackedBadgeFadeTimer);
    lastTrackedBadgeId = entry.badge.id;
    DOM.trackedBadgeHud.classList.remove("is-unlocked-fade");
    DOM.trackedBadgeName.textContent = entry.badge.name;
    DOM.trackedBadgeProgress.textContent = entry.progressText;
    DOM.trackedBadgeFill.style.height = `${Math.round(entry.progressRatio * 100)}%`;
    DOM.trackedBadgeHud.hidden = false;
}

function initializeControlsKeyAnimation() {
    const controlsButtons = document.querySelectorAll(".controls-button");
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    controlsButtons.forEach((btn) => {
        const keys = Array.from(btn.querySelectorAll(".kbd-key"));
        if (keys.length === 0) return;

        let activeTimer = null;
        const holdTimers = new Set();
        let lastIdx = -1;
        let isActive = false;

        const clearAll = () => {
            if (activeTimer) {
                clearTimeout(activeTimer);
                activeTimer = null;
            }
            for (const t of holdTimers) clearTimeout(t);
            holdTimers.clear();
            for (const key of keys) {
                key.classList.remove("is-pressed");
            }
        };

        const tapRandomKey = () => {
            if (!isActive || reducedMotion?.matches) return;
            let idx = Math.floor(Math.random() * keys.length);
            if (keys.length > 1 && idx === lastIdx) {
                idx = (idx + 1 + Math.floor(Math.random() * (keys.length - 1))) % keys.length;
            }
            lastIdx = idx;
            const key = keys[idx];
            key.classList.add("is-pressed");
            const holdMs = 115 + Math.random() * 90;
            const ht = setTimeout(() => {
                holdTimers.delete(ht);
                key.classList.remove("is-pressed");
            }, holdMs);
            holdTimers.add(ht);

            const nextDelay = 120 + Math.random() * 140;
            activeTimer = setTimeout(tapRandomKey, nextDelay);
        };

        const start = () => {
            if (isActive || reducedMotion?.matches) return;
            isActive = true;
            tapRandomKey();
        };

        const stop = () => {
            isActive = false;
            clearAll();
        };

        btn.addEventListener("pointerenter", (e) => {
            if (e.pointerType !== "touch") start();
        });
        btn.addEventListener("pointerleave", stop);
        btn.addEventListener("click", stop);
        btn.addEventListener("focus", () => {
            if (btn.matches(":focus-visible") && !DOM.controlsDialog?.open) start();
        });
        btn.addEventListener("blur", stop);
    });

    // Smoothly settle statistics bars back to scaleY(1) from their exact mid-wave frame on leave/blur
    const statsButtons = document.querySelectorAll(".other-stats-button");
    statsButtons.forEach((btn) => {
        const bars = Array.from(btn.querySelectorAll(".stats-bar"));
        if (bars.length === 0) return;

        const activeAnims = new Map();

        const startWave = () => {
            if (reducedMotion?.matches) return;
            for (const anim of activeAnims.values()) anim.cancel();
            activeAnims.clear();
            btn.classList.add("is-wave-active");
        };

        const settleWave = () => {
            if (!btn.classList.contains("is-wave-active")) return;
            const captured = bars.map((bar) => getComputedStyle(bar).transform);
            btn.classList.remove("is-wave-active");
            if (reducedMotion?.matches) return;

            bars.forEach((bar, i) => {
                const from = captured[i];
                if (!from || from === "none") return;
                if (typeof bar.animate === "function") {
                    const anim = bar.animate(
                        [{ transform: from }, { transform: "scaleY(1)" }],
                        { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
                    );
                    activeAnims.set(bar, anim);
                    anim.onfinish = () => {
                        if (activeAnims.get(bar) === anim) activeAnims.delete(bar);
                    };
                }
            });
        };

        btn.addEventListener("pointerenter", (e) => {
            if (e.pointerType !== "touch") startWave();
        });
        btn.addEventListener("pointerleave", settleWave);
        btn.addEventListener("click", settleWave);
        btn.addEventListener("focus", () => {
            if (btn.matches(":focus-visible") && !DOM.statsDialog?.open) startWave();
        });
        btn.addEventListener("blur", settleWave);
    });
}

function initializeHoverSoundEffects() {
    const hoverTargets = document.querySelectorAll(
        "button, .github-link, .information, .controls-button, .other-stats-button, .settings-button, #higher-button, #lower-button, #daily-button, #freeplay-button, #play-again-button, #share-button, #home-button, #gameover-home-button, #seed-button, .unit-pill"
    );
    hoverTargets.forEach((el) => {
        if (el.classList.contains("badge-drawer")) return;
        el.addEventListener("pointerenter", (e) => {
            if (e.pointerType !== "touch") {
                if (el.disabled || el.getAttribute("aria-disabled") === "true") return;
                audioManager.play("buttonHover");
            }
        });
    });

    // Tactile press click on buttons (excluding higher/lower, badge drawer, and unit pills which have custom sounds)
    document.addEventListener("click", (e) => {
        const btn = e.target?.closest?.("button");
        if (!btn || btn.disabled) return;
        if (
            btn.id === "higher-button" ||
            btn.id === "lower-button" ||
            btn.classList.contains("badge-drawer") ||
            btn.classList.contains("unit-pill") ||
            btn.classList.contains("settings-toggle-pill")
        ) {
            return;
        }
        audioManager.play("buttonClick");
    });
}
function enqueueBadgeUnlockToasts(newlyUnlocked) {
    if (!Array.isArray(newlyUnlocked) || newlyUnlocked.length === 0) return;
    audioManager.play("badgeUnlock");
    badgeToastQueue.push(...newlyUnlocked);
    showNextBadgeToast();
}

function init() {
    handleRouting();
    initializeCopyright();
    initLegalDialog();
    const initialSettings = loadSettings();
    audioManager.setEnabled(initialSettings.soundEnabled);
    audioManager.init();
    document.body.classList.toggle("hard-mode", Boolean(initialSettings.hardModeEnabled));
    document.body.classList.toggle("always-show-country-names", Boolean(initialSettings.alwaysShowCountryNames));
    weatherOverlaysApi = createWeatherOverlays({
        leftEl: DOM.weatherOverlayLeft,
        rightEl: DOM.weatherOverlayRight,
        enabled: initialSettings.weatherOverlaysEnabled
    });
    settingsModalApi = initSettingsModal({
        onButtonHover: () => audioManager.play("buttonHover"),
        onToggle: (nextOn) => {
            audioManager.play("unitToggle", {
                direction: nextOn ? "right" : "left",
                detuneCents: nextOn ? 0 : -700
            });
        },
        hasActiveRun: () => hasActiveSession && !restoringLostSession,
        onConfirmHardModeChange: () => {
            finishWinTransitionImmediately();
            clearGameSession();
            hasActiveSession = false;
            restoringLostSession = false;
            gameStarted = false;
            freeplayPrewarmed = false;
            freeplayPrewarmRequested = false;
            gameStates.score = 0;
            DOM.currentScore.textContent = "0";
            gameStates.isDaily = false;
            resetRunStats(false);
            clearGameOverVisuals();
            DOM.gameOverScreen.classList.remove("visible");
            if (DOM.seedInput) DOM.seedInput.value = "";
            DOM.seedEntryWrap?.classList.remove("has-seed");
            if (DOM.seedTickIcon) DOM.seedTickIcon.hidden = true;
            generateRandomSeed({ updateUrl: false });
            window.history.replaceState({}, "", "/");
            ensureLandingVisibleElements();
            initializeDailyButton();
            syncLandingMenuLabels();
            DOM.landingPage.inert = false;
            DOM.landingPage.classList.remove("fade-out");
        },
        onDeleteStats: () => {
            finishWinTransitionImmediately();
            try {
                const toRemove = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && key.startsWith("temps_")) {
                        toRemove.push(key);
                    }
                }
                for (const key of toRemove) {
                    localStorage.removeItem(key);
                }
            } catch {
                // Ignore storage errors
            }
            resetAllStats();
            resetBadgeProgress();
            resetSettingsToDefaults();
            resetControlsToDefaults();
            _clearClientCachesForTests();
            clearGameSession();
            hasActiveSession = false;
            gameStates.highscore = 0;
            gameStates.temperatureUnit = "C";
            gameStates.heightUnit = "m";
            document.getElementById("temperature-button")?.setAttribute("data-unit", "C");
            document.getElementById("height-button")?.setAttribute("data-unit", "m");
            applyTemperature();
            applyElevation();
            resetRunStats(runStats.isCustomSeed);
            syncTrackedBadgeHud();
            syncLandingMenuLabels();
            syncKeybindHints();
            loadHighscore();
            initializeDailyButton();
            badgeDrawerApi?.refresh();
            statsModalApi?.refresh();
            controlsModalApi?.refresh();
            const finalScoreEl = document.getElementById("final-score");
            if (finalScoreEl && !DOM.gameOverScreen.classList.contains("visible")) finalScoreEl.textContent = "0";
        },
        onImportSave: () => {
            loadStats(undefined, { forceReload: true });
            loadBadgeState(undefined, { forceReload: true });
            const restoredSettings = loadSettings(undefined, { forceReload: true });
            const restoredControls = loadControls(undefined, { forceReload: true });
            audioManager.setEnabled(restoredSettings.soundEnabled);
            document.body.classList.toggle("hard-mode", Boolean(restoredSettings.hardModeEnabled));
            document.body.classList.toggle("always-show-country-names", Boolean(restoredSettings.alwaysShowCountryNames));
            weatherOverlaysApi?.setEnabled(restoredSettings.weatherOverlaysEnabled);
            initializeUnits();
            loadHighscore();
            initializeDailyButton();
            syncTrackedBadgeHud();
            syncLandingMenuLabels();
            syncKeybindHints(restoredControls);
            badgeDrawerApi?.refresh();
            statsModalApi?.refresh();
            controlsModalApi?.refresh();
        }
    });
    controlsModalApi = initControlsModal({
        onButtonHover: () => audioManager.play("buttonHover"),
        onBindingsChanged: (nextControls) => syncKeybindHints(nextControls)
    });
    syncKeybindHints();
    onSettingsChanged((nextSettings) => {
        audioManager.setEnabled(nextSettings.soundEnabled);
        document.body.classList.toggle("hard-mode", Boolean(nextSettings.hardModeEnabled));
        document.body.classList.toggle("always-show-country-names", Boolean(nextSettings.alwaysShowCountryNames));
        loadHighscore();
        weatherOverlaysApi?.setEnabled(nextSettings.weatherOverlaysEnabled);
        syncWeatherOverlays();
    });

    badgeDrawerApi = initBadgeDrawers({
        landingEl: DOM.landingPage,
        gameOverEl: DOM.gameOverScreen,
        getTemperatureUnit: () => gameStates.temperatureUnit,
        onDrawerHover: () => audioManager.play("drawerHover"),
        onDrawerClick: () => audioManager.play("drawerClick")
    });
    statsModalApi = initStatsModal({
        getTemperatureUnit: () => gameStates.temperatureUnit,
        getTerritoryCatalog: () => territoryCatalog
    });
    onBadgesChanged(() => {
        syncTrackedBadgeHud();
    });
    syncTrackedBadgeHud();

    syncLandingMenuLabels();
    DOM.currentScore.textContent = String(gameStates.score);

    if (gameStates.skipLanding) {
        DOM.landingPage.classList.add("fade-out");
        DOM.landingPage.inert = true;
    } else {
        initializeDailyButton();
        fadeIn();
    }

    gameStates.flashDuration = getTransitionLengthMS(DOM.popUpLeft);
    initializeUnits();
    initializeSeedDisplay();
    loadHighscore();

    if (restoringLostSession) {
        DOM.higherButton.disabled = true;
        DOM.lowerButton.disabled = true;
        DOM.guessControls.hidden = true;
        DOM.playAgainButton.disabled = true;
        document.getElementById("final-score").textContent = String(gameStates.score);
        renderLossMatchup();
        DOM.gameOverScreen.classList.add("visible");
    }

    cityDataPromise = loadCityData();
    scheduleAfterFirstPaint(() => {
        loadFallbackManifest();
    });
    initializeEventListeners();
    initializeHoverEffects();
    initializeHoverSoundEffects();
    initializeControlsKeyAnimation();
    initializeLiveClocks();
}

/* ================================================================================================
                                           BUTTON EVENTS
=================================================================================================*/

function pulseButtonPress(button) {
    button.classList.add("is-pressed");
    setTimeout(() => {
        button.classList.remove("is-pressed");
    }, 110);
}

function triggerTempPopAnimation(element) {
    element.classList.remove("temp-reveal-pop");
    requestAnimationFrame(() => {
        element.classList.add("temp-reveal-pop");
    });
}

function renderLossMatchup() {
    if (!lastLossMatchup) {
        DOM.gameOverMatchup.textContent = "";
        DOM.gameOverLossBlock.hidden = true;
        return;
    }
    const leftVal = `${formatTemperature(lastLossMatchup.leftTempC)}°${gameStates.temperatureUnit}`;
    const rightVal = `${formatTemperature(lastLossMatchup.rightTempC)}°${gameStates.temperatureUnit}`;
    DOM.gameOverMatchup.textContent =
        `${lastLossMatchup.leftName}: ${leftVal}  vs  ${lastLossMatchup.rightName}: ${rightVal}`;
    DOM.gameOverLossBlock.hidden = false;
}

function updateGuessButtonsState() {
    const isGameOver = DOM.gameOverScreen.classList.contains("visible");
    const weatherReady = Boolean(activeSlots[0]?.weather && activeSlots[1]?.weather);
    DOM.higherButton.disabled = isGameOver || isRevealingLoss || !weatherReady;
    DOM.lowerButton.disabled = isGameOver || isRevealingLoss || !weatherReady;
}

const WIN_REVEAL_MS = 220;
const WIN_SLIDE_MS = 380;
const DELTA_HOLD_MS = 420;
const DELTA_FADE_MS = 220;
const SHAKE_START_DELTA_C = 5.0;

function computeWinShakeIntensity(leftTempC, rightTempC, isTie) {
    if (isTie || !Number.isFinite(leftTempC) || !Number.isFinite(rightTempC)) return 0;
    const absDiff = Math.abs(rightTempC - leftTempC);
    if (absDiff >= SHAKE_START_DELTA_C) return 0;
    const linear = Math.max(0, Math.min(1, (SHAKE_START_DELTA_C - absDiff) / (SHAKE_START_DELTA_C - 0.01)));
    return Math.pow(linear, 1.85);
}

function setShakingTempContent(el, text, intensity) {
    el.textContent = "";
    if (intensity <= 0.01 || !loadSettings().screenShakeEnabled) {
        el.textContent = text;
        return;
    }
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reducedMotion) {
        el.textContent = text;
        return;
    }
    const ampX = (0.4 + intensity * 3.1).toFixed(2);
    const ampY = (0.5 + intensity * 3.6).toFixed(2);
    const ampRot = (0.6 + intensity * 5.2).toFixed(2);
    const durMs = Math.round(92 - intensity * 36);
    for (let i = 0; i < text.length; i++) {
        const span = document.createElement("span");
        span.className = "win-shake-char";
        span.textContent = text[i];
        span.style.setProperty("--char-x", `${ampX}px`);
        span.style.setProperty("--char-y", `${ampY}px`);
        span.style.setProperty("--char-rot", `${ampRot}deg`);
        span.style.setProperty("--char-dur", `${durMs}ms`);
        span.style.setProperty("--char-delay", `${-((i * 37) % durMs)}ms`);
        el.appendChild(span);
    }
}

function triggerScreenShake(intensity, scale = 1) {
    if (!DOM.splitContainer || typeof DOM.splitContainer.animate !== "function") return;
    if (intensity <= 0.01 || !loadSettings().screenShakeEnabled) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reducedMotion) return;

    if (activeScreenShakeAnim) {
        try { activeScreenShakeAnim.cancel(); } catch {}
        activeScreenShakeAnim = null;
    }

    const p = intensity * scale;
    const maxX = 11 * p;
    const maxY = 7.5 * p;
    const maxRot = 0.6 * p;
    const peakScale = 1 + 0.045 * p;
    const duration = Math.round((220 + intensity * 240) * Math.max(0.65, scale));
    const steps = 10;
    const frames = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const decay = (1 - t) * (1 - t);
        if (i === steps) {
            frames.push({ transform: "translate3d(0px, 0px, 0) rotate(0deg) scale(1)", offset: 1 });
        } else {
            const x = ((i % 2 === 0 ? 1 : -1) * (0.65 + (Math.sin(i * 2.3) * 0.35)) * maxX * decay).toFixed(2);
            const y = (Math.cos(i * 3.1) * maxY * decay).toFixed(2);
            const r = ((i % 2 === 0 ? -1 : 1) * maxRot * decay).toFixed(3);
            const s = (1 + (peakScale - 1) * Math.max(decay, 0.35 * (1 - t))).toFixed(4);
            frames.push({ transform: `translate3d(${x}px, ${y}px, 0) rotate(${r}deg) scale(${s})`, offset: t });
        }
    }
    const anim = DOM.splitContainer.animate(frames, { duration, easing: "linear" });
    activeScreenShakeAnim = anim;
    anim.onfinish = () => {
        if (activeScreenShakeAnim === anim) activeScreenShakeAnim = null;
    };
}

function clearActiveDeltaGhost() {
    if (!activeDeltaGhost) return;
    const g = activeDeltaGhost;
    activeDeltaGhost = null;
    if (g.timer) clearTimeout(g.timer);
    if (g.anim) {
        try { g.anim.cancel(); } catch {}
    }
    g.el?.remove();
}

function formatSignedDelta(leftTempC, rightTempC, isCloseCall, isTie) {
    const unit = gameStates.temperatureUnit;
    if (isTie) return `= 0.00°${unit}`;
    const diffC = rightTempC - leftTempC;
    const diffVal = unit === "F" ? diffC * (9 / 5) : diffC;
    const sign = diffVal >= 0 ? "+" : "-";
    const decimals = isCloseCall ? 2 : 1;
    return `${sign}${Math.abs(diffVal).toFixed(decimals)}°${unit}`;
}

function clearWinRevealClasses() {
    DOM.rightTempReveal.classList.remove("is-win-reveal", "reveal-higher", "reveal-lower", "reveal-tie");
    if (DOM.rightTempDelta) {
        DOM.rightTempDelta.classList.remove("is-higher", "is-lower", "is-tie", "is-close-call");
        DOM.rightTempDelta.hidden = true;
        DOM.rightTempDelta.textContent = "";
    }
}

function finishWinTransitionImmediately({ clearDelta = true } = {}) {
    if (clearDelta) clearActiveDeltaGhost();
    if (!winTransition) return;
    const state = winTransition;
    winTransition = null;

    if (state.timer) clearTimeout(state.timer);
    if (state.flyerAnim) {
        try { state.flyerAnim.cancel(); } catch {}
    }
    if (DOM.winTempFlyer) {
        DOM.winTempFlyer.hidden = true;
        DOM.winTempFlyer.classList.remove("is-close-call", "is-tie");
        DOM.winTempFlyer.style.transform = "";
        DOM.winTempFlyer.textContent = "";
    }
    DOM.leftTemperature.style.visibility = "";

    if (state.phase === "reveal") {
        clearWinRevealClasses();
        DOM.rightTempReveal.hidden = true;
        DOM.rightTempReveal.textContent = "";
        DOM.guessControls.hidden = false;
        cycleCities({ skipViewTransition: true });
        triggerTempPopAnimation(DOM.leftTemperature);
    }
}

function startWinSlidePhase() {
    const state = winTransition;
    if (!state || state.phase !== "reveal") return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reducedMotion || !DOM.winTempFlyer || typeof DOM.winTempFlyer.animate !== "function") {
        finishWinTransitionImmediately();
        return;
    }

    // Measure exact visual start centers on the right panel before advancing the round
    const fromRect = DOM.rightTempReveal.getBoundingClientRect();
    const fromCx = fromRect.left + fromRect.width / 2;
    const fromCy = fromRect.top + fromRect.height / 2;
    const tempText = `${formatTemperature(state.rightTempC)}°${gameStates.temperatureUnit}`;

    // Clone the delta pill before clearing the right-side reveal so it can ride all the way to the left
    let deltaSnapshot = null;
    if (DOM.rightTempDelta && !DOM.rightTempDelta.hidden) {
        const dRect = DOM.rightTempDelta.getBoundingClientRect();
        const deltaEl = DOM.rightTempDelta.cloneNode(true);
        deltaEl.removeAttribute("id");
        deltaSnapshot = {
            el: deltaEl,
            cx: dRect.left + dRect.width / 2,
            cy: dRect.top + dRect.height / 2
        };
    }

    // Clear right-side reveal & immediately advance to the next matchup underneath
    clearWinRevealClasses();
    DOM.rightTempReveal.hidden = true;
    DOM.rightTempReveal.textContent = "";
    DOM.guessControls.hidden = false;

    DOM.leftTemperature.style.visibility = "hidden";
    cycleCities({ skipViewTransition: true });

    // Measure exact landing slot on the left panel now that the new left text is laid out
    const toRect = DOM.leftTemperature.getBoundingClientRect();
    const toCx = toRect.left + toRect.width / 2;
    const toCy = toRect.top + toRect.height / 2;
    const dx = toCx - fromCx;
    const dy = toCy - fromCy;

    const flyer = DOM.winTempFlyer;
    setShakingTempContent(flyer, tempText, state.shakeIntensity);
    flyer.classList.toggle("is-close-call", state.isCloseCall);
    flyer.classList.toggle("is-tie", state.isTie);
    flyer.hidden = false;

    // Position flyer at its exact launch center using translate(-50%, -50%) base
    flyer.style.left = `${fromCx}px`;
    flyer.style.top = `${fromCy}px`;

    state.phase = "slide";
    state.timer = null;

    // Physical slide keyframes shared by both temperature flyer and delta pill
    const slideKeyframes = [
        {
            transform: "translate(-50%, -50%) translate3d(0px, 0px, 0) scale(1.03, 1.03) skewX(0deg)",
            offset: 0
        },
        {
            transform: "translate(-50%, -50%) translate3d(10px, -2px, 0) scale(1.04, 0.97) skewX(4deg)",
            offset: 0.09
        },
        {
            transform: `translate(-50%, -50%) translate3d(${(dx - 28).toFixed(1)}px, ${(dy - 3).toFixed(1)}px, 0) scale(1.06, 0.96) skewX(-9deg)`,
            offset: 0.62
        },
        {
            transform: `translate(-50%, -50%) translate3d(${(dx + 10).toFixed(1)}px, ${(dy + 1).toFixed(1)}px, 0) scale(0.985, 1.02) skewX(3.5deg)`,
            offset: 0.81
        },
        {
            transform: `translate(-50%, -50%) translate3d(${(dx - 3).toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.01, 0.995) skewX(-1deg)`,
            offset: 0.92
        },
        {
            transform: `translate(-50%, -50%) translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1, 1) skewX(0deg)`,
            offset: 1
        }
    ];

    const anim = flyer.animate(slideKeyframes, {
        duration: WIN_SLIDE_MS,
        easing: "linear",
        fill: "forwards"
    });
    state.flyerAnim = anim;

    // Launch delta pill all the way to the left with matching overshoot & bounce, then hold and fade out
    clearActiveDeltaGhost();
    if (deltaSnapshot) {
        const deltaEl = deltaSnapshot.el;
        deltaEl.style.position = "fixed";
        deltaEl.style.left = `${deltaSnapshot.cx}px`;
        deltaEl.style.top = `${deltaSnapshot.cy}px`;
        deltaEl.style.margin = "0";
        deltaEl.style.zIndex = "44";
        deltaEl.style.animation = "none";
        deltaEl.style.transform = "translate(-50%, -50%)";
        document.body.appendChild(deltaEl);

        const ghost = {
            el: deltaEl,
            anim: null,
            timer: null,
            leftTempC: state.leftTempC,
            rightTempC: state.rightTempC,
            isCloseCall: state.isCloseCall,
            isTie: state.isTie
        };
        activeDeltaGhost = ghost;
        const deltaAnim = deltaEl.animate(slideKeyframes, {
            duration: WIN_SLIDE_MS,
            easing: "linear",
            fill: "forwards"
        });
        ghost.anim = deltaAnim;
        deltaAnim.onfinish = () => {
            if (activeDeltaGhost !== ghost) return;
            ghost.timer = setTimeout(() => {
                if (activeDeltaGhost !== ghost) return;
                const fadeAnim = deltaEl.animate(
                    [
                        { transform: `translate(-50%, -50%) translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1)`, opacity: 1 },
                        { transform: `translate(-50%, -50%) translate3d(${dx.toFixed(1)}px, ${(dy - 6).toFixed(1)}px, 0) scale(0.95)`, opacity: 0 }
                    ],
                    { duration: DELTA_FADE_MS, easing: "ease-out", fill: "forwards" }
                );
                ghost.anim = fadeAnim;
                fadeAnim.onfinish = () => {
                    if (activeDeltaGhost === ghost) clearActiveDeltaGhost();
                };
            }, DELTA_HOLD_MS);
        };
    }

    anim.onfinish = () => {
        if (winTransition !== state) return;
        winTransition = null;
        flyer.hidden = true;
        flyer.classList.remove("is-close-call", "is-tie");
        flyer.style.transform = "";
        flyer.textContent = "";
        DOM.leftTemperature.style.visibility = "";
        DOM.leftTemperature.classList.remove("temp-land-pop");
        void DOM.leftTemperature.offsetWidth;
        DOM.leftTemperature.classList.add("temp-land-pop");
        triggerScreenShake(state.shakeIntensity, 1);
    };
}

function handleWinningRound(flashColor, leftSlot, rightSlot, choice, isTie = false) {
    finishWinTransitionImmediately();
    flashFilter(flashColor);
    gameStates.score++;
    const isHardMode = Boolean(loadSettings().hardModeEnabled);
    if (gameStates.isDaily) {
        localStorage.setItem("temps_daily_score", String(gameStates.score));
        const dailyBest = Math.max(gameStates.score, readStoredHighscore("temps_daily_highscore"));
        gameStates.highscore = dailyBest;
        localStorage.setItem("temps_daily_highscore", String(dailyBest));
        if (isHardMode) syncHardHighscore(gameStates.score);
        syncOverallHighscore(gameStates.score);
    } else if (isHardMode) {
        gameStates.highscore = syncHardHighscore(gameStates.score);
        syncOverallHighscore(gameStates.score);
    } else {
        gameStates.highscore = syncOverallHighscore(gameStates.score);
    }

    const leftTempC = leftSlot.weather.temperature;
    const rightTempC = rightSlot.weather.temperature;

    const dirState = recordResolvedRound({
        cityA: leftSlot.city,
        cityB: rightSlot.city,
        tempAC: leftTempC,
        tempBC: rightTempC,
        choice,
        isWin: true,
        isTie,
        newScore: gameStates.score,
        lastDir: runStats.lastDir,
        currentDirStreak: runStats.currentDirStreak,
        mode: gameStates.isDaily ? "daily" : (runStats.isCustomSeed ? "custom" : "freeplay")
    });
    const isCloseCall = !isTie && !isExactTie(leftTempC, rightTempC) &&
        Math.abs(leftTempC - rightTempC) <= CLOSE_CALL_THRESHOLD_C + 1e-9;
    if (isCloseCall) {
        runStats.currentRunCloseCalls += 1;
    }
    runStats.lastDir = dirState.lastDir;
    runStats.currentDirStreak = dirState.currentDirStreak;
    persistCurrentSession("active");

    audioManager.playCorrectGuess({ streak: gameStates.score, isCloseCall });

    const prevTrackedId = lastTrackedBadgeId;
    const newlyUnlocked = recordCorrectGuess({
        leftCity: leftSlot.city,
        rightCity: rightSlot.city,
        leftTempC,
        rightTempC,
        score: gameStates.score
    });
    const unlockedTracked = prevTrackedId
        ? newlyUnlocked.find((b) => b.id === prevTrackedId) || null
        : null;
    if (unlockedTracked) {
        syncTrackedBadgeHud(unlockedTracked);
    }
    enqueueBadgeUnlockToasts(newlyUnlocked);

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reducedMotion) {
        cycleCities();
        triggerTempPopAnimation(DOM.leftTemperature);
        return;
    }

    // Flash revealed right-side temperature + signed delta pill for ~220ms before sliding it physically left
    const isHigher = rightTempC > leftTempC;
    const moodClass = isTie ? "reveal-tie" : (isHigher ? "reveal-higher" : "reveal-lower");
    const deltaClass = isTie ? "is-tie" : (isHigher ? "is-higher" : "is-lower");
    const shakeIntensity = computeWinShakeIntensity(leftTempC, rightTempC, isTie);

    DOM.guessControls.hidden = true;
    clearWinRevealClasses();
    setShakingTempContent(
        DOM.rightTempReveal,
        `${formatTemperature(rightTempC)}°${gameStates.temperatureUnit}`,
        shakeIntensity
    );
    DOM.rightTempReveal.classList.add("is-win-reveal", moodClass);
    DOM.rightTempReveal.hidden = false;

    if (shakeIntensity > 0.35) {
        triggerScreenShake(shakeIntensity, 0.45);
    }

    if (DOM.rightTempDelta) {
        DOM.rightTempDelta.textContent = formatSignedDelta(leftTempC, rightTempC, isCloseCall, isTie);
        DOM.rightTempDelta.classList.add(deltaClass);
        if (isCloseCall) DOM.rightTempDelta.classList.add("is-close-call");
        DOM.rightTempDelta.hidden = false;
    }

    winTransition = {
        phase: "reveal",
        timer: setTimeout(startWinSlidePhase, WIN_REVEAL_MS),
        flyerAnim: null,
        leftTempC,
        rightTempC,
        isCloseCall,
        isTie,
        flashColor,
        shakeIntensity
    };
}

function handleClick(choice) {
    if (winTransition?.phase === "reveal") {
        finishWinTransitionImmediately();
        return;
    }
    if (winTransition?.phase === "slide") {
        finishWinTransitionImmediately();
    }
    if (isRevealingLoss || !activeSlots[0]?.weather || !activeSlots[1]?.weather) {
        return;
    }

    const leftSlot = activeSlots[0];
    const rightSlot = activeSlots[1];
    const leftTemp = leftSlot.weather.temperature;
    const rightTemp = rightSlot.weather.temperature;

    // If both temperatures match at 2-decimal display precision, both buttons advance the game.
    if (isExactTie(leftTemp, rightTemp)) {
        handleWinningRound("grey", leftSlot, rightSlot, choice, true);
        return;
    }

    const isHigher = leftTemp < rightTemp;

    if (isHigher && choice === "higher") {
        handleWinningRound("red", leftSlot, rightSlot, choice, false);
    } else if (!isHigher && choice === "lower") {
        handleWinningRound("blue", leftSlot, rightSlot, choice, false);
    } else {
        isRevealingLoss = true;
        hasActiveSession = false;
        audioManager.playFail();
        syncLandingMenuLabels();
        DOM.higherButton.disabled = true;
        DOM.lowerButton.disabled = true;

        const isHardMode = Boolean(loadSettings().hardModeEnabled);
        if (gameStates.isDaily) {
            localStorage.setItem("temps_daily_score", String(gameStates.score));
            const dailyBest = Math.max(gameStates.score, readStoredHighscore("temps_daily_highscore"));
            gameStates.highscore = dailyBest;
            localStorage.setItem("temps_daily_highscore", String(dailyBest));
            if (isHardMode) syncHardHighscore(gameStates.score);
            syncOverallHighscore(gameStates.score);
        } else if (isHardMode) {
            gameStates.highscore = syncHardHighscore(gameStates.score);
            syncOverallHighscore(gameStates.score);
        } else {
            gameStates.highscore = syncOverallHighscore(gameStates.score);
        }

        recordResolvedRound({
            cityA: leftSlot.city,
            cityB: rightSlot.city,
            tempAC: leftTemp,
            tempBC: rightTemp,
            choice,
            isWin: false,
            isTie: false,
            newScore: gameStates.score,
            lastDir: runStats.lastDir,
            currentDirStreak: runStats.currentDirStreak,
            mode: gameStates.isDaily ? "daily" : (runStats.isCustomSeed ? "custom" : "freeplay")
        });
        const runStartBest = runStats.runStartBest;
        const runCloseCalls = runStats.currentRunCloseCalls;
        runStats.lastDir = null;
        runStats.currentDirStreak = 0;
        runStats.currentRunCloseCalls = 0;
        recordGameOver({
            finalStreak: gameStates.score,
            runStartBest,
            runCloseCalls,
            cityA: leftSlot.city,
            cityB: rightSlot.city,
            tempAC: leftTemp,
            tempBC: rightTemp,
            choice,
            isDaily: gameStates.isDaily,
            dailyDate: gameStates.isDaily ? gameStates.seed : null
        });

        lastLossMatchup = {
            leftName: activeSlots[0].city.city_ascii,
            leftTempC: leftTemp,
            rightName: activeSlots[1].city.city_ascii,
            rightTempC: rightTemp
        };
        persistCurrentSession("lost", lastLossMatchup);

        const LOSS_REVEAL_MS = 650;

        DOM.guessControls.hidden = true;
        clearWinRevealClasses();
        DOM.rightTempReveal.classList.remove("reveal-lower", "reveal-higher");
        DOM.rightTempReveal.classList.add(isHigher ? "reveal-higher" : "reveal-lower");
        DOM.rightTempReveal.textContent = `${formatTemperature(rightTemp)}°${gameStates.temperatureUnit}`;
        DOM.rightTempReveal.hidden = false;

        // Pre-warm the next Freeplay game immediately at t = 0ms while keeping current URL intact for Share.
        pendingNextSeed = Math.random().toString(36).substring(2, 12);
        pendingNextRng = new Math.seedrandom(pendingNextSeed);
        stagedReady = false;
        stagedQueue?.reset();
        stagedQueue = createGameQueue(pendingNextRng);
        stagedSlots = stagedQueue.init();
        stagedReady = Boolean(stagedSlots[0]?.weather && stagedSlots[1]?.weather);

        setTimeout(() => {
            isRevealingLoss = false;
            renderLossMatchup();
            document.getElementById("final-score").textContent = String(gameStates.score);
            DOM.playAgainButton.disabled = !stagedReady;
            DOM.gameOverScreen.classList.add("visible");
        }, LOSS_REVEAL_MS);
    }
}

function flashFilter(color) {
    if (color !== "red" && color !== "blue" && color !== "grey") return;
    DOM.popUpLeft.classList.add(`${color}-filter`);
    DOM.popUpRight.classList.add(`${color}-filter`);

    setTimeout(() => {
        DOM.popUpLeft.classList.remove(`${color}-filter`);
        DOM.popUpRight.classList.remove(`${color}-filter`);
    }, gameStates.flashDuration);
}

function triggerUnitPillSquash(buttonEl, toRight) {
    buttonEl.setAttribute("data-squash", toRight ? "right" : "left");
}

let tempToggleParity = 0;
let heightToggleParity = 0;

function toggleTemperatureUnits() {
    if (gameStates.temperatureUnit === "C") gameStates.temperatureUnit = "F";
    else if (gameStates.temperatureUnit === "F") gameStates.temperatureUnit = "C";

    applyTemperature();
    if (winTransition) {
        const formatted = `${formatTemperature(winTransition.rightTempC)}°${gameStates.temperatureUnit}`;
        if (winTransition.phase === "reveal") {
            setShakingTempContent(DOM.rightTempReveal, formatted, winTransition.shakeIntensity || 0);
            if (DOM.rightTempDelta) {
                DOM.rightTempDelta.textContent = formatSignedDelta(
                    winTransition.leftTempC,
                    winTransition.rightTempC,
                    winTransition.isCloseCall,
                    winTransition.isTie
                );
            }
        } else if (DOM.winTempFlyer && !DOM.winTempFlyer.hidden) {
            setShakingTempContent(DOM.winTempFlyer, formatted, winTransition.shakeIntensity || 0);
        }
    }
    if (activeDeltaGhost?.el) {
        activeDeltaGhost.el.textContent = formatSignedDelta(
            activeDeltaGhost.leftTempC,
            activeDeltaGhost.rightTempC,
            activeDeltaGhost.isCloseCall,
            activeDeltaGhost.isTie
        );
    }
    if (lastLossMatchup) {
        if (!DOM.rightTempReveal.hidden) {
            DOM.rightTempReveal.textContent =
                `${formatTemperature(lastLossMatchup.rightTempC)}°${gameStates.temperatureUnit}`;
        }
        renderLossMatchup();
    }

    const tempButton = document.getElementById("temperature-button");
    tempButton.setAttribute("data-unit", gameStates.temperatureUnit);
    triggerUnitPillSquash(tempButton, gameStates.temperatureUnit === "F");
    audioManager.play("unitToggle", {
        direction: gameStates.temperatureUnit === "F" ? "right" : "left",
        detuneCents: tempToggleParity % 2 === 0 ? 0 : -700
    });
    tempToggleParity++;
    localStorage.setItem("temps_temperature_unit", gameStates.temperatureUnit);
    badgeDrawerApi?.refresh();
    statsModalApi?.refresh();
    syncTrackedBadgeHud();
}

function toggleHeightUnits() {
    if (gameStates.heightUnit === "m") gameStates.heightUnit = "ft";
    else if (gameStates.heightUnit === "ft") gameStates.heightUnit = "m";

    applyElevation();
    const heightButton = document.getElementById("height-button");
    heightButton.setAttribute("data-unit", gameStates.heightUnit);
    triggerUnitPillSquash(heightButton, gameStates.heightUnit === "ft");
    audioManager.play("unitToggle", {
        direction: gameStates.heightUnit === "ft" ? "right" : "left",
        detuneCents: heightToggleParity % 2 === 0 ? 0 : -700
    });
    heightToggleParity++;
    localStorage.setItem("temps_height_unit", gameStates.heightUnit);
}

function playAgain() {
    DOM.playAgainButton.disabled = true;

    hasActiveSession = true;
    restoringLostSession = false;
    gameStarted = true;
    syncLandingMenuLabels();
    gameStates.score = 0;
    DOM.currentScore.textContent = "0";
    gameStates.isDaily = false;
    resetRunStats(false);
    lastLossMatchup = null;
    DOM.gameOverLossBlock.hidden = true;
    DOM.gameOverMatchup.textContent = "";
    DOM.rightTempReveal.hidden = true;
    DOM.rightTempReveal.classList.remove("reveal-lower", "reveal-higher");
    DOM.rightTempReveal.textContent = "";
    DOM.guessControls.hidden = false;

    if (stagedQueue && stagedSlots && pendingNextSeed && pendingNextRng) {
        prefetchQueue?.reset();
        prefetchQueue = stagedQueue;
        activeSlots = stagedSlots;
        gameStates.seed = pendingNextSeed;
        gameStates.rng = pendingNextRng;
        window.history.replaceState({}, "", `/${pendingNextSeed}`);

        stagedQueue = null;
        stagedSlots = null;
        stagedReady = false;
        pendingNextSeed = null;
        pendingNextRng = null;
    } else {
        generateRandomSeed();
        drawInitialCities();
    }

    ensureRunStartCityCounted();
    persistCurrentSession("active");
    initializeSeedDisplay();
    loadHighscore();
    applyStyles();

    DOM.gameOverScreen.classList.remove("visible");
    updateGuessButtonsState();
}

function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement("textarea"), { value: text });
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
    document.body.append(field);
    field.select();
    try {
        return document.execCommand("copy");
    } finally {
        field.remove();
        previousFocus?.focus?.({ preventScroll: true });
    }
}

async function copyToClipboardWithToast(text, popupEl, baseMessage) {
    let copied = false;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
        } else {
            copied = legacyCopy(text);
        }
    } catch {
        try {
            copied = legacyCopy(text);
        } catch {
            copied = false;
        }
    }

    if (!copied) return;

    clearTimeout(copyTimers.get(popupEl));
    popupEl.textContent = baseMessage;
    popupEl.classList.add("show");

    if (DOM.srCopyStatus) {
        let announcement = baseMessage;
        if (announcement === lastCopiedLabel) {
            announcement += "\u00A0";
        }
        lastCopiedLabel = announcement;
        DOM.srCopyStatus.textContent = announcement;
    }

    copyTimers.set(
        popupEl,
        setTimeout(() => {
            popupEl.classList.remove("show");
        }, 1750)
    );
}

/* ================================================================================================
                                          HELPER FUNCTIONS
=================================================================================================*/

function generateRandomSeed({ updateUrl = true } = {}) {
    const randomSeedString = Math.random().toString(36).substring(2, 12);
    gameStates.rng = new Math.seedrandom(randomSeedString);
    gameStates.seed = randomSeedString;
    if (updateUrl) {
        window.history.replaceState({}, "", `/${randomSeedString}`);
    }
}

function alreadyPlayedDaily() {
    const dailySeed = getDailySeedString();
    const lastDaily = localStorage.getItem("temps_daily_date");
    return dailySeed === lastDaily;
}

function handleRouting() {
    const rawPath = window.location.pathname.replace(/\//g, "");
    const dailySeed = getDailySeedString();
    let savedSession = loadGameSession();

    if (savedSession && savedSession.mode === "daily" && savedSession.seed !== dailySeed) {
        clearGameSession();
        savedSession = null;
    }

    if (rawPath === "") {
        if (savedSession && savedSession.status === "active") {
            hasActiveSession = true;
            gameStates.isDaily = savedSession.mode === "daily";
            gameStates.seed = savedSession.seed;
            gameStates.rng = new Math.seedrandom(savedSession.seed);
            gameStates.score = savedSession.score;
            gameStates.skipLanding = false;
            runStats = {
                runStartBest: savedSession.runStartBest || 0,
                lastDir: savedSession.lastDir || null,
                currentDirStreak: savedSession.currentDirStreak || 0,
                currentRunCloseCalls: savedSession.currentRunCloseCalls || 0,
                countedRunStartCity: Boolean(savedSession.countedRunStartCity),
                isCustomSeed: Boolean(savedSession.isCustomSeed)
            };
        } else {
            generateRandomSeed({ updateUrl: false });
        }
    } else if (rawPath.toLowerCase() === "daily") {
        if (savedSession && savedSession.mode === "daily" && savedSession.seed === dailySeed) {
            gameStates.rng = new Math.seedrandom(dailySeed);
            gameStates.seed = dailySeed;
            gameStates.score = savedSession.score;
            gameStates.isDaily = true;
            gameStates.skipLanding = true;
            runStats = {
                runStartBest: savedSession.runStartBest || 0,
                lastDir: savedSession.lastDir || null,
                currentDirStreak: savedSession.currentDirStreak || 0,
                currentRunCloseCalls: savedSession.currentRunCloseCalls || 0,
                countedRunStartCity: Boolean(savedSession.countedRunStartCity),
                isCustomSeed: false
            };

            if (savedSession.status === "lost") {
                hasActiveSession = false;
                restoringLostSession = true;
                lastLossMatchup = savedSession.lossMatchup;
            } else {
                hasActiveSession = true;
            }
        } else if (alreadyPlayedDaily()) {
            generateRandomSeed({ updateUrl: false });
            window.history.replaceState({}, "", "/");
        } else {
            gameStates.rng = new Math.seedrandom(dailySeed);
            gameStates.seed = dailySeed;
            gameStates.score = 0;
            resetRunStats(false);
            localStorage.setItem("temps_daily_date", dailySeed);
            localStorage.setItem("temps_daily_score", "0");

            gameStates.isDaily = true;
            gameStates.skipLanding = true;
            hasActiveSession = true;
            persistCurrentSession("active");
        }
    } else {
        const seed = sanitizeSeed(rawPath) || "play";
        if (savedSession && savedSession.mode === "freeplay" && savedSession.seed === seed) {
            gameStates.rng = new Math.seedrandom(seed);
            gameStates.seed = seed;
            gameStates.score = savedSession.score;
            gameStates.isDaily = false;
            gameStates.skipLanding = true;
            window.history.replaceState({}, "", `/${encodeURIComponent(seed)}`);
            runStats = {
                runStartBest: savedSession.runStartBest || 0,
                lastDir: savedSession.lastDir || null,
                currentDirStreak: savedSession.currentDirStreak || 0,
                currentRunCloseCalls: savedSession.currentRunCloseCalls || 0,
                countedRunStartCity: Boolean(savedSession.countedRunStartCity),
                isCustomSeed: Boolean(savedSession.isCustomSeed)
            };

            if (savedSession.status === "lost") {
                hasActiveSession = false;
                restoringLostSession = true;
                lastLossMatchup = savedSession.lossMatchup;
            } else {
                hasActiveSession = true;
            }
        } else {
            gameStates.rng = new Math.seedrandom(seed);
            gameStates.seed = seed;
            gameStates.score = 0;
            gameStates.isDaily = false;
            resetRunStats(true);
            window.history.replaceState({}, "", `/${encodeURIComponent(seed)}`);

            gameStates.skipLanding = true;
            hasActiveSession = true;
            persistCurrentSession("active");
        }
    }
}

function getTransitionLengthMS(element) {
    const rawTime = getComputedStyle(element).getPropertyValue("--transition-length").trim();
    if (rawTime !== "") return parseFloat(rawTime);
    return 0;
}

function formatTemperature(celsiusTemp) {
    if (gameStates.temperatureUnit === "C") {
        return celsiusTemp.toFixed(2);
    }
    return (celsiusTemp * (9 / 5) + 32).toFixed(2);
}

function formatElevation(meterHeight) {
    if (gameStates.heightUnit === "m") {
        return Math.floor(meterHeight);
    }
    return Math.floor(meterHeight * 3.281);
}

function applyFlag(canvasEl, city) {
    renderFlagToCanvas(canvasEl, city);
}

/* ================================================================================================
                                               LOGIC
=================================================================================================*/

function handleQueueSlotUpdated(queueInstance, slot) {
    if (queueInstance === prefetchQueue) {
        if (slot === activeSlots[0] || slot === activeSlots[1]) {
            applyStyles();
            updateGuessButtonsState();
        }
        return;
    }

    if (queueInstance === stagedQueue && stagedSlots) {
        if (slot === stagedSlots[0] || slot === stagedSlots[1]) {
            if (stagedSlots[0]?.weather && stagedSlots[1]?.weather) {
                stagedReady = true;
                if (DOM.gameOverScreen.classList.contains("visible")) {
                    DOM.playAgainButton.disabled = false;
                }
            }
        }
    }
}

function drawInitialCities(startStep = 0) {
    DOM.higherButton.disabled = true;
    DOM.lowerButton.disabled = true;

    prefetchQueue?.reset();
    prefetchQueue = createGameQueue(gameStates.rng);
    activeSlots = prefetchQueue.init(startStep);
    ensureRunStartCityCounted();
    applyStyles();
    updateGuessButtonsState();
}

function cycleCities({ skipViewTransition = false } = {}) {
    activeSlots = prefetchQueue.shift();

    const now = performance.now();
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    if (
        !skipViewTransition &&
        document.startViewTransition &&
        (now - lastTransitionTime) > 180 &&
        !currentViewTransition &&
        !reducedMotion
    ) {
        lastTransitionTime = now;
        currentViewTransition = document.startViewTransition(() => {
            applyStyles();
        });
        currentViewTransition.finished.finally(() => {
            currentViewTransition = null;
        });
    } else {
        applyStyles();
    }

    updateGuessButtonsState();
}

function drawCityWithRng(rngInstance) {
    const target = rngInstance.quick() * gameStates.totalWeight;
    const weights = gameStates.cumulativeWeights;
    let low = 0;
    let high = weights.length - 1;

    while (low < high) {
        const mid = (low + high) >>> 1;
        if (weights[mid] < target) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return gameStates.cities[low];
}

/* ================================================================================================
                                                 UI
=================================================================================================*/

function setUnknownUnit(element, unit) {
    element.textContent = "";
    const italic = document.createElement("i");
    italic.textContent = "?";
    element.appendChild(italic);
    element.appendChild(document.createTextNode(` ${unit}`));
}

function setPhotoProviderAttribution(element, provider) {
    element.textContent = "";
    if (!provider) return;
    const italic = document.createElement("i");
    italic.textContent = `provided by ${provider}`;
    element.appendChild(italic);
}

function applyTemperature() {
    const leftWeather = activeSlots[0]?.weather;
    if (leftWeather && typeof leftWeather.temperature === "number") {
        DOM.leftTemperature.textContent = `${formatTemperature(leftWeather.temperature)}°${gameStates.temperatureUnit}`;
    } else {
        DOM.leftTemperature.textContent = `--.--°${gameStates.temperatureUnit}`;
    }
}

function getSlotElevation(slot) {
    if (typeof slot?.city?.elevation === "number" && Number.isFinite(slot.city.elevation)) {
        return slot.city.elevation;
    }
    if (typeof slot?.weather?.elevation === "number" && Number.isFinite(slot.weather.elevation)) {
        return slot.weather.elevation;
    }
    return null;
}

function applyElevation() {
    const leftElev = getSlotElevation(activeSlots[0]);
    const rightElev = getSlotElevation(activeSlots[1]);

    if (leftElev !== null) {
        DOM.leftElevation.textContent = `${formatElevation(leftElev)}${gameStates.heightUnit}`;
    } else {
        setUnknownUnit(DOM.leftElevation, gameStates.heightUnit);
    }

    if (rightElev !== null) {
        DOM.rightElevation.textContent = `${formatElevation(rightElev)}${gameStates.heightUnit}`;
    } else {
        setUnknownUnit(DOM.rightElevation, gameStates.heightUnit);
    }
}

let initialImagesBoosted = { left: false, right: false };

function scheduleAfterFirstPaint(fn) {
    const run = () => {
        if (typeof window.requestIdleCallback === "function") {
            window.requestIdleCallback(fn, { timeout: 1500 });
        } else {
            setTimeout(fn, 180);
        }
    };
    if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => window.requestAnimationFrame(run));
    } else {
        run();
    }
}

function applySideMedia(sideEl, imgEl, sideKey, copyrightAnchor, creditEl, images) {
    const photo = images && images.length > 0 ? images[0] : null;
    const safeBgUrl = photo ? escapeCssUrl(photo.url) : "";
    const targetSrc = (photo && safeBgUrl) ? photo.url : `/${PLACEHOLDER_IMAGE}`;

    if (imgEl) {
        if (photo && safeBgUrl && !initialImagesBoosted[sideKey]) {
            imgEl.setAttribute("fetchpriority", "high");
            initialImagesBoosted[sideKey] = true;
        } else if (photo && safeBgUrl && initialImagesBoosted[sideKey] && imgEl.getAttribute("src") !== targetSrc) {
            imgEl.removeAttribute("fetchpriority");
        }
        if (imgEl.getAttribute("src") !== targetSrc) {
            imgEl.src = targetSrc;
        }
    } else {
        sideEl.style.backgroundImage = `url('${safeBgUrl || PLACEHOLDER_IMAGE}')`;
    }

    if (photo && safeBgUrl) {
        const provider = photo.provider || (safeBgUrl.includes("wikimedia.org") ? "Wikimedia Commons" : "Pexels");
        const safeLink = safeHttpsUrl(
            photo.photographerLink,
            ["pexels.com", "commons.wikimedia.org", "wikimedia.org", "en.wikipedia.org"]
        );
        if (safeLink) {
            copyrightAnchor.href = safeLink;
        } else {
            copyrightAnchor.removeAttribute("href");
        }
        const fullCredit = photo.photographer || provider;
        copyrightAnchor.textContent = fullCredit;
        copyrightAnchor.title = fullCredit;
        setPhotoProviderAttribution(creditEl, provider);
    } else {
        copyrightAnchor.removeAttribute("href");
        copyrightAnchor.removeAttribute("title");
        copyrightAnchor.textContent = "";
        setPhotoProviderAttribution(creditEl, "");
    }
}

function setCityHeading(element, cityName) {
    element.textContent = "";
    const nameSpan = document.createElement("span");
    nameSpan.className = "city-name";
    nameSpan.textContent = cityName;

    const possessiveSpan = document.createElement("span");
    possessiveSpan.className = "city-possessive";
    possessiveSpan.textContent = "'s";

    element.appendChild(nameSpan);
    element.appendChild(possessiveSpan);
}

function applyStyles() {
    const leftCity = activeSlots[0]?.city;
    const rightCity = activeSlots[1]?.city;
    if (!leftCity || !rightCity) return;

    DOM.currentScore.textContent = String(gameStates.score);
    DOM.highscore.textContent = String(gameStates.highscore);

    setCityHeading(DOM.leftCityString, leftCity.city_ascii);
    setCityHeading(DOM.rightCityString, rightCity.city_ascii);
    DOM.leftCityStringRight.textContent = `than ${leftCity.city_ascii}'s current temperature`;

    applySideMedia(DOM.leftSide, DOM.leftSideImg, "left", DOM.leftCopyright, DOM.photoCreditLeft, activeSlots[0].images);
    applySideMedia(DOM.rightSide, DOM.rightSideImg, "right", DOM.rightCopyright, DOM.photoCreditRight, activeSlots[1].images);

    applyTemperature();
    applyElevation();
    updateLiveClocks();
    syncWeatherOverlays();

    applyFlag(DOM.leftFlag, leftCity);
    applyFlag(DOM.rightFlag, rightCity);
    DOM.leftCountryTooltip.textContent = leftCity.country || "";
    DOM.rightCountryTooltip.textContent = rightCity.country || "";
    document.querySelectorAll(".flag-wrapper[data-dismissed]").forEach((el) => {
        el.removeAttribute("data-dismissed");
    });
}

// start game
init();
