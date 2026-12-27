export const SETTINGS_STORAGE_KEY = "temps_settings_v1";
export const EXPORT_FORMAT_VERSION = 1;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

const CACHE_STORAGE_KEY_RE = /^temps_.*cache/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const JSON_STATE_KEYS = new Set([
    "temps_stats_v1",
    "temps_badges_v1",
    "temps_settings_v1",
    "temps_session_v1",
    "temps_controls_v1"
]);

export function formatBackupFilename(date = new Date()) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `temps-backup-${y}-${m}-${day}.json`;
}

export function buildSaveExportPayload(storage = getDefaultStorage(), now = new Date()) {
    const data = Object.create(null);
    let keyCount = 0;
    if (storage) {
        try {
            const len = storage.length || 0;
            const keys = [];
            for (let i = 0; i < len; i++) {
                const key = storage.key(i);
                if (!key || !key.startsWith("temps_") || CACHE_STORAGE_KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
                    continue;
                }
                keys.push(key);
            }
            keys.sort();
            for (const key of keys) {
                const val = storage.getItem(key);
                if (typeof val === "string") {
                    data[key] = val;
                    keyCount++;
                }
            }
        } catch {
            // Ignore storage read errors
        }
    }
    const plainData = { ...data };
    return {
        payload: {
            app: "temps",
            formatVersion: EXPORT_FORMAT_VERSION,
            exportedAt: (now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()).toISOString(),
            data: plainData
        },
        keyCount
    };
}

export function validateAndParseSaveImport(rawText) {
    if (typeof rawText !== "string" || !rawText.trim()) {
        return { ok: false, error: "File is empty." };
    }
    if (utf8ByteLength(rawText) > MAX_IMPORT_BYTES) {
        return { ok: false, error: "Backup file is too large." };
    }
    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        return { ok: false, error: "Invalid JSON file." };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "Invalid backup format." };
    }
    if (parsed.app !== "temps") {
        return { ok: false, error: "Not a temps backup file." };
    }
    if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
        return { ok: false, error: "Backup data is missing." };
    }

    const entries = [];
    for (const key of Object.keys(parsed.data)) {
        if (FORBIDDEN_KEYS.has(key) || !key.startsWith("temps_") || CACHE_STORAGE_KEY_RE.test(key)) {
            return { ok: false, error: "Backup contains invalid keys." };
        }
        const val = parsed.data[key];
        if (typeof val !== "string") {
            return { ok: false, error: "Backup contains invalid values." };
        }
        if (JSON_STATE_KEYS.has(key)) {
            try {
                const sub = JSON.parse(val);
                if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
                    return { ok: false, error: `Corrupted data in ${key}.` };
                }
            } catch {
                return { ok: false, error: `Corrupted data in ${key}.` };
            }
        }
        entries.push([key, val]);
    }

    return { ok: true, entries };
}

export function applyImportedSave(entries, storage = getDefaultStorage()) {
    if (!storage || !Array.isArray(entries)) return 0;
    const toRemove = [];
    try {
        const len = storage.length || 0;
        for (let i = 0; i < len; i++) {
            const key = storage.key(i);
            if (key && key.startsWith("temps_") && !CACHE_STORAGE_KEY_RE.test(key)) {
                toRemove.push(key);
            }
        }
        for (const key of toRemove) {
            storage.removeItem(key);
        }
        for (const [key, val] of entries) {
            storage.setItem(key, val);
        }
    } catch {
        return 0;
    }
    cachedSettings = null;
    loadSettings(storage, { forceReload: true });
    notify();
    return entries.length;
}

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
        hardModeEnabled: false,
        alwaysShowCountryNames: false,
        previousAlwaysShowCountryNames: false,
        screenShakeEnabled: true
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
    if (typeof raw.alwaysShowCountryNames === "boolean") {
        out.alwaysShowCountryNames = raw.alwaysShowCountryNames;
    }
    if (typeof raw.previousAlwaysShowCountryNames === "boolean") {
        out.previousAlwaysShowCountryNames = raw.previousAlwaysShowCountryNames;
    }
    if (typeof raw.screenShakeEnabled === "boolean") {
        out.screenShakeEnabled = raw.screenShakeEnabled;
    }
    if (out.hardModeEnabled) {
        if (out.alwaysShowCountryNames) {
            out.previousAlwaysShowCountryNames = true;
        }
        out.alwaysShowCountryNames = false;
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
    if (
        key !== "soundEnabled" &&
        key !== "weatherOverlaysEnabled" &&
        key !== "hardModeEnabled" &&
        key !== "alwaysShowCountryNames" &&
        key !== "screenShakeEnabled"
    ) {
        return current;
    }
    const nextValue = Boolean(value);
    if (key === "alwaysShowCountryNames" && current.hardModeEnabled) {
        return current;
    }
    cachedSettings = {
        ...current,
        [key]: nextValue
    };
    if (key === "hardModeEnabled") {
        if (nextValue && !current.hardModeEnabled) {
            cachedSettings.previousAlwaysShowCountryNames = Boolean(current.alwaysShowCountryNames);
            cachedSettings.alwaysShowCountryNames = false;
        } else if (!nextValue && current.hardModeEnabled) {
            cachedSettings.alwaysShowCountryNames = Boolean(current.previousAlwaysShowCountryNames);
            cachedSettings.previousAlwaysShowCountryNames = false;
        }
    }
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
export function initSettingsModal({
    onButtonHover,
    onDeleteStats,
    onImportSave,
    onToggle,
    hasActiveRun,
    onConfirmHardModeChange
} = {}) {
    const dialog = document.getElementById("settings-dialog");
    const closeBtn = document.getElementById("settings-dialog-close");
    const soundBtn = document.getElementById("setting-sound-toggle");
    const overlaysBtn = document.getElementById("setting-overlays-toggle");
    const hardModeBtn = document.getElementById("setting-hard-mode-toggle");
    const hardModeConfirmBar = document.getElementById("setting-hard-mode-confirm-bar");
    const hardModeCancelBtn = document.getElementById("setting-hard-mode-cancel");
    const hardModeConfirmBtn = document.getElementById("setting-hard-mode-confirm");
    const countryNamesBtn = document.getElementById("setting-country-names-toggle");
    const screenShakeBtn = document.getElementById("setting-screen-shake-toggle");
    const storageSummary = document.getElementById("settings-storage-summary");
    const deleteBtn = document.getElementById("setting-delete-stats-btn");
    const confirmBar = document.getElementById("setting-delete-confirm");
    const confirmCancelBtn = document.getElementById("setting-delete-cancel");
    const confirmYesBtn = document.getElementById("setting-delete-yes");
    const exportBtn = document.getElementById("setting-export-save-btn");
    const importBtn = document.getElementById("setting-import-save-btn");
    const importFileInput = document.getElementById("setting-import-save-file");
    const backupStatus = document.getElementById("settings-backup-status");
    const triggers = Array.from(document.querySelectorAll(".settings-button"));

    if (!dialog || triggers.length === 0) {
        return { openModal: () => {}, refresh: () => {} };
    }

    const DEFAULT_BACKUP_SUB = "Export or restore your progress as JSON";
    let backupStatusTimer = null;
    function setBackupStatus(text, isError = false) {
        if (!backupStatus) return;
        clearTimeout(backupStatusTimer);
        if (!text) {
            backupStatus.textContent = DEFAULT_BACKUP_SUB;
            backupStatus.classList.remove("is-error", "is-success");
            return;
        }
        backupStatus.textContent = text;
        backupStatus.classList.toggle("is-error", Boolean(isError));
        backupStatus.classList.toggle("is-success", !isError);
        backupStatusTimer = setTimeout(() => {
            backupStatus.textContent = DEFAULT_BACKUP_SUB;
            backupStatus.classList.remove("is-error", "is-success");
        }, 3500);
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
        if (countryNamesBtn) {
            const lockedByHardMode = Boolean(settings.hardModeEnabled);
            const on = !lockedByHardMode && Boolean(settings.alwaysShowCountryNames);
            countryNamesBtn.setAttribute("data-state", on ? "on" : "off");
            countryNamesBtn.setAttribute("aria-pressed", String(on));
            countryNamesBtn.disabled = lockedByHardMode;
            countryNamesBtn.setAttribute("aria-disabled", String(lockedByHardMode));
        }
        if (screenShakeBtn) {
            const on = Boolean(settings.screenShakeEnabled);
            screenShakeBtn.setAttribute("data-state", on ? "on" : "off");
            screenShakeBtn.setAttribute("aria-pressed", String(on));
        }
    }

    let pendingHardModeNext = null;

    function setHardModeConfirmOpen(open, nextValue = null) {
        pendingHardModeNext = open ? Boolean(nextValue) : null;
        if (hardModeConfirmBar) hardModeConfirmBar.hidden = !open;
    }

    function openModal() {
        syncToggleButtons();
        refreshStorageSummary();
        setConfirmOpen(false);
        setHardModeConfirmOpen(false);
        setBackupStatus("");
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
        onToggle?.(next);
    });

    overlaysBtn?.addEventListener("click", () => {
        const next = !loadSettings().weatherOverlaysEnabled;
        updateSetting("weatherOverlaysEnabled", next);
        onToggle?.(next);
    });

    hardModeBtn?.addEventListener("click", () => {
        const next = !loadSettings().hardModeEnabled;
        if (typeof hasActiveRun === "function" && hasActiveRun()) {
            setHardModeConfirmOpen(true, next);
            return;
        }
        updateSetting("hardModeEnabled", next);
        onToggle?.(next);
    });

    hardModeCancelBtn?.addEventListener("click", () => {
        setHardModeConfirmOpen(false);
    });

    hardModeConfirmBtn?.addEventListener("click", () => {
        if (pendingHardModeNext === null) return;
        const next = pendingHardModeNext;
        setHardModeConfirmOpen(false);
        if (typeof onConfirmHardModeChange === "function") {
            onConfirmHardModeChange(next);
        }
        updateSetting("hardModeEnabled", next);
        onToggle?.(next);
        refreshStorageSummary();
    });

    countryNamesBtn?.addEventListener("click", () => {
        const current = loadSettings();
        if (current.hardModeEnabled) return;
        const next = !current.alwaysShowCountryNames;
        updateSetting("alwaysShowCountryNames", next);
        onToggle?.(next);
    });

    screenShakeBtn?.addEventListener("click", () => {
        const next = !loadSettings().screenShakeEnabled;
        updateSetting("screenShakeEnabled", next);
        onToggle?.(next);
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
        setBackupStatus("All data deleted");
    });

    exportBtn?.addEventListener("click", () => {
        const { payload, keyCount } = buildSaveExportPayload();
        const json = JSON.stringify(payload, null, 2);
        const blob = new Blob([json], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = formatBackupFilename();
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setBackupStatus(`Exported ${keyCount} item${keyCount === 1 ? "" : "s"}`);
    });

    importBtn?.addEventListener("click", () => {
        if (importFileInput) {
            importFileInput.value = "";
            importFileInput.click();
        }
    });

    importFileInput?.addEventListener("change", async () => {
        const file = importFileInput.files?.[0];
        if (!file) return;
        if (file.size > MAX_IMPORT_BYTES) {
            setBackupStatus("File too large (max 2 MB)", true);
            importFileInput.value = "";
            return;
        }
        let text = "";
        try {
            text = await file.text();
        } catch {
            setBackupStatus("Could not read file", true);
            importFileInput.value = "";
            return;
        }
        const parsed = validateAndParseSaveImport(text);
        importFileInput.value = "";
        if (!parsed.ok) {
            setBackupStatus(parsed.error, true);
            return;
        }
        const count = applyImportedSave(parsed.entries);
        if (typeof onImportSave === "function") {
            onImportSave(parsed.entries);
        }
        syncToggleButtons();
        refreshStorageSummary();
        setBackupStatus(`Imported ${count} item${count === 1 ? "" : "s"}`);
    });

    dialog.addEventListener("close", () => {
        setConfirmOpen(false);
        setHardModeConfirmOpen(false);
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
