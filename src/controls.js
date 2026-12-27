export const CONTROLS_STORAGE_KEY = "temps_controls_v1";

export const CONTROL_ACTIONS = Object.freeze([
    { id: "higher", label: "Guess Higher", defaults: ["ArrowUp", "w"], slots: 2 },
    { id: "lower", label: "Guess Lower", defaults: ["ArrowDown", "s"], slots: 2 },
    { id: "toggleTempUnit", label: "Toggle °C / °F", defaults: ["u"], slots: 1 },
    { id: "toggleHeightUnit", label: "Toggle m / ft", defaults: ["e"], slots: 1 },
    { id: "mute", label: "Toggle Mute", defaults: ["m"], slots: 1 },
    { id: "playAgain", label: "Play Again", defaults: ["Enter", " "], slots: 2 }
]);

const ACTION_MAP = new Map(CONTROL_ACTIONS.map((a) => [a.id, a]));
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "ScrollLock"]);
const RESERVED_KEYS = new Set(["Escape", "Dead", "Unidentified", "Process"]);

let cachedControls = null;
const changeListeners = new Set();

function getDefaultStorage() {
    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}

export function normalizeKey(rawKey) {
    if (typeof rawKey !== "string") return "";
    if (rawKey === " " || rawKey === "Spacebar") return " ";
    if (MODIFIER_KEYS.has(rawKey) || RESERVED_KEYS.has(rawKey)) return "";
    if (rawKey.length === 1) return rawKey.toLowerCase();
    return rawKey;
}

export function formatKeyLabel(key) {
    if (!key) return "—";
    if (key === " ") return "Space";
    if (key === "ArrowUp") return "↑";
    if (key === "ArrowDown") return "↓";
    if (key === "ArrowLeft") return "←";
    if (key === "ArrowRight") return "→";
    if (key === "Backspace") return "⌫";
    if (key === "Escape") return "Esc";
    if (key.length === 1) return key.toUpperCase();
    return key;
}

export function formatKeysHint(actionId, controls = loadControls()) {
    const keys = getActionKeys(actionId, controls);
    if (keys.length === 0) return "—";
    return keys.map(formatKeyLabel).join(" / ");
}

function createDefaultControls() {
    const bindings = {};
    for (const action of CONTROL_ACTIONS) {
        const arr = new Array(action.slots).fill("");
        for (let i = 0; i < Math.min(action.slots, action.defaults.length); i++) {
            arr[i] = action.defaults[i];
        }
        bindings[action.id] = arr;
    }
    return {
        version: 1,
        bindings
    };
}

function sanitizeControls(raw) {
    const out = createDefaultControls();
    if (!raw || typeof raw !== "object") return out;
    const rawBindings = raw.bindings;
    if (!rawBindings || typeof rawBindings !== "object" || Array.isArray(rawBindings)) {
        return out;
    }
    for (const action of CONTROL_ACTIONS) {
        const candidate = rawBindings[action.id];
        if (!Array.isArray(candidate)) continue;
        const arr = new Array(action.slots).fill("");
        for (let i = 0; i < action.slots; i++) {
            const val = candidate[i];
            if (typeof val === "string") {
                arr[i] = val === "" ? "" : normalizeKey(val);
            }
        }
        out.bindings[action.id] = arr;
    }
    return out;
}

function cloneControls(src) {
    const bindings = {};
    for (const action of CONTROL_ACTIONS) {
        bindings[action.id] = [...(src.bindings[action.id] || [])];
    }
    return { version: 1, bindings };
}

function notify() {
    const snap = cloneControls(cachedControls);
    for (const listener of changeListeners) {
        try {
            listener(snap);
        } catch {
            // Keep remaining listeners running
        }
    }
}

export function loadControls(storage = getDefaultStorage(), { forceReload = false } = {}) {
    if (cachedControls && !forceReload) {
        return cloneControls(cachedControls);
    }
    let parsed = null;
    try {
        const raw = storage?.getItem(CONTROLS_STORAGE_KEY);
        if (raw) parsed = JSON.parse(raw);
    } catch {
        parsed = null;
    }
    cachedControls = sanitizeControls(parsed);
    return cloneControls(cachedControls);
}

export function getActionKeys(actionId, controls = loadControls()) {
    const list = controls?.bindings?.[actionId];
    if (!Array.isArray(list)) return [];
    return list.filter((k) => typeof k === "string" && k.length > 0);
}

export function matchesControl(actionId, eventKey, controls = loadControls()) {
    const norm = normalizeKey(eventKey);
    if (!norm) return false;
    const list = controls?.bindings?.[actionId];
    if (!Array.isArray(list)) return false;
    return list.includes(norm);
}

export function setControlBinding(actionId, slotIndex, rawKey, storage = getDefaultStorage()) {
    const action = ACTION_MAP.get(actionId);
    if (!action || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= action.slots) {
        return { ok: false, error: "Invalid control slot." };
    }
    const norm = normalizeKey(rawKey);
    if (!norm) {
        return { ok: false, error: "Key cannot be bound." };
    }

    const current = loadControls(storage);
    let movedFrom = null;

    for (const other of CONTROL_ACTIONS) {
        const arr = current.bindings[other.id];
        for (let i = 0; i < arr.length; i++) {
            if (other.id === actionId && i === slotIndex) continue;
            if (arr[i] === norm) {
                arr[i] = "";
                movedFrom = other.label;
            }
        }
    }

    current.bindings[actionId][slotIndex] = norm;
    cachedControls = current;

    try {
        storage?.setItem(CONTROLS_STORAGE_KEY, JSON.stringify(cachedControls));
    } catch {
        // Ignore storage errors
    }
    notify();
    return { ok: true, key: norm, movedFrom, controls: cloneControls(cachedControls) };
}

export function resetControlsToDefaults(storage = getDefaultStorage()) {
    try {
        storage?.removeItem(CONTROLS_STORAGE_KEY);
    } catch {
        // Ignore storage errors
    }
    cachedControls = createDefaultControls();
    notify();
    return cloneControls(cachedControls);
}

export function onControlsChanged(listener) {
    if (typeof listener !== "function") return () => {};
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

export function initControlsModal({ onButtonHover, onBindingsChanged } = {}) {
    const dialog = document.getElementById("controls-dialog");
    const closeBtn = document.getElementById("controls-dialog-close");
    const listEl = document.getElementById("controls-dialog-list");
    const statusEl = document.getElementById("controls-dialog-status");
    const resetBtn = document.getElementById("controls-reset-btn");
    const triggers = Array.from(document.querySelectorAll(".controls-button"));

    if (!dialog || !listEl || triggers.length === 0) {
        return { openModal: () => {}, refresh: () => {} };
    }

    let listening = null; // { actionId, slotIndex, btn }
    let statusTimer = null;

    function setStatus(text) {
        if (!statusEl) return;
        clearTimeout(statusTimer);
        statusEl.textContent = text;
        if (text) {
            statusTimer = setTimeout(() => {
                if (!listening) statusEl.textContent = "";
            }, 2800);
        }
    }

    function cancelListening(msg = "") {
        if (!listening) return;
        listening.btn.classList.remove("is-listening");
        listening = null;
        renderRows();
        setStatus(msg);
    }

    function renderRows() {
        const controls = loadControls();
        listEl.textContent = "";

        for (const action of CONTROL_ACTIONS) {
            const row = document.createElement("div");
            row.className = "controls-row";

            const label = document.createElement("span");
            label.className = "controls-row-label";
            label.textContent = action.label;
            row.appendChild(label);

            const slotsWrap = document.createElement("div");
            slotsWrap.className = "controls-slots";

            const arr = controls.bindings[action.id] || [];
            for (let i = 0; i < action.slots; i++) {
                const key = arr[i] || "";
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "controls-key-btn";
                btn.setAttribute("data-control-action", action.id);
                btn.setAttribute("data-control-slot", String(i));
                if (!key) btn.classList.add("is-empty");
                const isThisListening = listening && listening.actionId === action.id && listening.slotIndex === i;
                if (isThisListening) {
                    btn.classList.add("is-listening");
                    btn.textContent = "Press key…";
                    btn.setAttribute("aria-label", `Listening for ${action.label} key`);
                    listening.btn = btn;
                } else {
                    btn.textContent = formatKeyLabel(key);
                    const slotLabel = action.slots > 1 ? ` (slot ${i + 1})` : "";
                    btn.setAttribute("aria-label", `Rebind ${action.label}${slotLabel}, currently ${formatKeyLabel(key)}`);
                }
                btn.addEventListener("click", () => {
                    if (listening && listening.actionId === action.id && listening.slotIndex === i) {
                        cancelListening("Rebind cancelled");
                        return;
                    }
                    listening = { actionId: action.id, slotIndex: i, btn };
                    renderRows();
                    listening.btn?.focus?.({ preventScroll: true });
                    setStatus(`Press a key for ${action.label} (Esc to cancel)`);
                });
                slotsWrap.appendChild(btn);
            }

            row.appendChild(slotsWrap);
            listEl.appendChild(row);
        }

        // Fixed read-only row for Escape tooltip dismissal
        const escRow = document.createElement("div");
        escRow.className = "controls-row controls-row-fixed";
        const escLabel = document.createElement("span");
        escLabel.className = "controls-row-label";
        escLabel.textContent = "Dismiss Flag Tooltip / Close";
        escRow.appendChild(escLabel);
        const escBadge = document.createElement("kbd");
        escBadge.className = "controls-key-static";
        escBadge.textContent = "Esc";
        escRow.appendChild(escBadge);
        listEl.appendChild(escRow);
    }

    // Intercept keys on window in capture phase while listening so rebinding works
    // even if focus leaves the detached button, and Esc cancels without closing the modal.
    window.addEventListener("keydown", (e) => {
        if (!dialog.open || !listening) return;
        e.preventDefault();
        e.stopPropagation();

        if (e.key === "Escape") {
            cancelListening("Rebind cancelled");
            return;
        }
        if (MODIFIER_KEYS.has(e.key)) {
            return;
        }
        const { actionId, slotIndex } = listening;
        const res = setControlBinding(actionId, slotIndex, e.key);
        if (!res.ok) {
            setStatus(res.error);
            return;
        }
        listening = null;
        renderRows();
        const updatedBtn = listEl.querySelector(`[data-control-action="${actionId}"][data-control-slot="${slotIndex}"]`);
        updatedBtn?.focus?.({ preventScroll: true });
        if (res.movedFrom) {
            setStatus(`Moved ${formatKeyLabel(res.key)} from ${res.movedFrom}`);
        } else {
            setStatus(`Bound to ${formatKeyLabel(res.key)}`);
        }
    }, true);

    dialog.addEventListener("cancel", (e) => {
        if (listening) {
            e.preventDefault();
            cancelListening("Rebind cancelled");
        }
    });

    dialog.addEventListener("close", () => {
        listening = null;
        setStatus("");
    });

    function openModal() {
        listening = null;
        setStatus("");
        renderRows();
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

    resetBtn?.addEventListener("click", () => {
        listening = null;
        resetControlsToDefaults();
        renderRows();
        setStatus("Controls reset to defaults");
    });

    closeBtn?.addEventListener("click", () => {
        if (dialog.open) dialog.close();
    });

    // Light-dismiss fallback for browsers lacking <dialog closedby="any">
    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const shell = dialog.querySelector(".controls-dialog-shell") || dialog;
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

    onControlsChanged(() => {
        if (dialog.open && !listening) {
            renderRows();
        }
        onBindingsChanged?.(loadControls());
    });

    return {
        openModal,
        refresh: () => {
            if (dialog.open && !listening) renderRows();
        }
    };
}

export function _resetControlsForTests() {
    cachedControls = null;
    changeListeners.clear();
}
