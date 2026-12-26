export const SETTINGS_STORAGE_KEY = "temps_settings_v1";

const CACHE_STORAGE_KEY_RE = /^temps_.*cache/i;

function utf8ByteLength(str) {
    if (typeof str !== "string" || !str) return 0;
    try {
        return new TextEncoder().encode(str).length;
    } catch {
        return str.length;
    }
}

export function formatByteSize(bytes) {
    const n = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function measureTempsStorage(storage = getDefaultStorage()) {
    let persistentBytes = 0;
    let cachedBytes = 0;
    if (!storage) return { persistentBytes, cachedBytes, totalBytes: 0 };

    try {
        const len = storage.length || 0;
        for (let i = 0; i < len; i++) {
            const key = storage.key(i);
            if (!key || !key.startsWith("temps_")) continue;
            const val = storage.getItem(key) || "";
            const size = utf8ByteLength(key) + utf8ByteLength(val);
            if (CACHE_STORAGE_KEY_RE.test(key)) {
                cachedBytes += size;
            } else {
                persistentBytes += size;
            }
        }
    } catch {
        // Ignore storage read errors
    }
    return { persistentBytes, cachedBytes, totalBytes: persistentBytes + cachedBytes };
}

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

export function resetSettingsToDefaults(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(SETTINGS_STORAGE_KEY);
    } catch {
        // Ignore storage errors
    }
    cachedSettings = createDefaultSettings();
    notify();
    return { ...cachedSettings };
}

/**
 * Wires the gear buttons on Landing & Game Over screens to <dialog id="settings-dialog">
 * and syncs toggle pill states with localStorage.
 */
export function initSettingsModal({ onButtonHover, onDeleteStats } = {}) {
    const dialog = document.getElementById("settings-dialog");
    const closeBtn = document.getElementById("settings-dialog-close");
    const soundBtn = document.getElementById("setting-sound-toggle");
    const overlaysBtn = document.getElementById("setting-overlays-toggle");
    const hardModeBtn = document.getElementById("setting-hard-mode-toggle");
    const storageSummary = document.getElementById("settings-storage-summary");
    const deleteBtn = document.getElementById("setting-delete-stats-btn");
    const confirmBar = document.getElementById("setting-delete-confirm");
    const confirmCancelBtn = document.getElementById("setting-delete-cancel");
    const confirmYesBtn = document.getElementById("setting-delete-yes");
    const triggers = Array.from(document.querySelectorAll(".settings-button"));

    if (!dialog || triggers.length === 0) {
        return { openModal: () => {}, refresh: () => {} };
    }

    function refreshStorageSummary() {
        if (!storageSummary) return;
        const { persistentBytes, cachedBytes } = measureTempsStorage();
        storageSummary.textContent = `${formatByteSize(persistentBytes)} stored · ${formatByteSize(cachedBytes)} cached`;
    }

    function setConfirmOpen(open) {
        if (deleteBtn) deleteBtn.hidden = Boolean(open);
        if (confirmBar) confirmBar.hidden = !open;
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
        refreshStorageSummary();
        setConfirmOpen(false);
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

    deleteBtn?.addEventListener("click", () => {
        setConfirmOpen(true);
    });

    confirmCancelBtn?.addEventListener("click", () => {
        setConfirmOpen(false);
    });

    confirmYesBtn?.addEventListener("click", () => {
        if (typeof onDeleteStats === "function") {
            onDeleteStats();
        }
        setConfirmOpen(false);
        syncToggleButtons();
        refreshStorageSummary();
    });

    dialog.addEventListener("close", () => {
        setConfirmOpen(false);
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
