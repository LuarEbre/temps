export const SETTINGS_STORAGE_KEY = "temps_settings_v1";

let cachedSettings = null;
const changeListeners = new Set();

function getDefaultStorage() {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}

function createDefaultSettings() {
    return {
        version: 1,
        soundEnabled: true,
        weatherOverlaysEnabled: true,
        hardModeEnabled: false
    };
}

function sanitizeSettings(raw) {
    const out = createDefaultSettings();
    if (!raw || typeof raw !== "object") return out;
    if (typeof raw.soundEnabled === "boolean") {
        out.soundEnabled = raw.soundEnabled;
    }
    if (typeof raw.weatherOverlaysEnabled === "boolean") {
        out.weatherOverlaysEnabled = raw.weatherOverlaysEnabled;
    }
    if (typeof raw.hardModeEnabled === "boolean") {
        out.hardModeEnabled = raw.hardModeEnabled;
    }
    return out;
}

function notify() {
    const snap = { ...cachedSettings };
    for (const listener of changeListeners) {
        try {
            listener(snap);
        } catch {
            // Keep remaining listeners running
        }
    }
}

export function loadSettings(storage = getDefaultStorage(), { forceReload = false } = {}) {
    if (cachedSettings && !forceReload) {
        return { ...cachedSettings };
    }
    let parsed = null;
    try {
        const raw = storage?.getItem(SETTINGS_STORAGE_KEY);
        if (raw) parsed = JSON.parse(raw);
    } catch {
        parsed = null;
    }
    cachedSettings = sanitizeSettings(parsed);
    return { ...cachedSettings };
}

export function updateSetting(key, value, storage = getDefaultStorage()) {
    const current = loadSettings(storage);
    if (key !== "soundEnabled" && key !== "weatherOverlaysEnabled" && key !== "hardModeEnabled") {
        return current;
    }
    cachedSettings = {
        ...current,
        [key]: Boolean(value)
    };
    try {
        storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(cachedSettings));
    } catch {
        // Ignore quota / private browsing errors
    }
    notify();
    return { ...cachedSettings };
}

export function onSettingsChanged(listener) {
    if (typeof listener !== "function") return () => {};
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

/**
 * Wires the gear buttons on Landing & Game Over screens to <dialog id="settings-dialog">
 * and syncs toggle pill states with localStorage.
 */
export function initSettingsModal({ onButtonHover } = {}) {
    const dialog = document.getElementById("settings-dialog");
    const closeBtn = document.getElementById("settings-dialog-close");
    const soundBtn = document.getElementById("setting-sound-toggle");
    const overlaysBtn = document.getElementById("setting-overlays-toggle");
    const hardModeBtn = document.getElementById("setting-hard-mode-toggle");
    const triggers = Array.from(document.querySelectorAll(".settings-button"));

    if (!dialog || triggers.length === 0) {
        return { openModal: () => {}, refresh: () => {} };
    }

    function syncToggleButtons(settings = loadSettings()) {
        if (soundBtn) {
            const on = Boolean(settings.soundEnabled);
            soundBtn.setAttribute("data-state", on ? "on" : "off");
            soundBtn.setAttribute("aria-pressed", String(on));
        }
        if (overlaysBtn) {
            const on = Boolean(settings.weatherOverlaysEnabled);
            overlaysBtn.setAttribute("data-state", on ? "on" : "off");
            overlaysBtn.setAttribute("aria-pressed", String(on));
        }
        if (hardModeBtn) {
            const on = Boolean(settings.hardModeEnabled);
            hardModeBtn.setAttribute("data-state", on ? "on" : "off");
            hardModeBtn.setAttribute("aria-pressed", String(on));
        }
    }

    function openModal() {
        syncToggleButtons();
        if (!dialog.open) {
            dialog.showModal();
        }
    }

    for (const btn of triggers) {
        btn.addEventListener("click", () => openModal());
        if (onButtonHover) {
            btn.addEventListener("pointerenter", (e) => {
                if (e.pointerType !== "touch") onButtonHover();
            });
        }
    }

    soundBtn?.addEventListener("click", () => {
        const next = !loadSettings().soundEnabled;
        updateSetting("soundEnabled", next);
    });

    overlaysBtn?.addEventListener("click", () => {
        const next = !loadSettings().weatherOverlaysEnabled;
        updateSetting("weatherOverlaysEnabled", next);
    });

    hardModeBtn?.addEventListener("click", () => {
        const next = !loadSettings().hardModeEnabled;
        updateSetting("hardModeEnabled", next);
    });

    closeBtn?.addEventListener("click", () => {
        if (dialog.open) dialog.close();
    });

    // Light-dismiss fallback for browsers lacking <dialog closedby="any">
    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const shell = dialog.querySelector(".settings-dialog-shell") || dialog;
        const isOutside = (e) => {
            const rect = shell.getBoundingClientRect();
            return (
                e.clientX < rect.left ||
                e.clientX > rect.right ||
                e.clientY < rect.top ||
                e.clientY > rect.bottom
            );
        };
        let pressedOutside = false;
        dialog.addEventListener("pointerdown", (e) => {
            pressedOutside = isOutside(e);
        });
        dialog.addEventListener("pointerup", (e) => {
            if (pressedOutside && isOutside(e)) {
                dialog.close();
            }
        });
    }

    onSettingsChanged(syncToggleButtons);
    syncToggleButtons();

    return {
        openModal,
        refresh: () => syncToggleButtons()
    };
}

export function _resetSettingsForTests() {
    cachedSettings = null;
    changeListeners.clear();
}
