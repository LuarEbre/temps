import {
    getBadgeDisplayStates,
    getUnseenBadgeCount,
    loadBadgesManifest,
    markBadgesSeen,
    onBadgesChanged,
    setTrackedBadge,
    syncBadgesOnStartup
} from "./badges.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const BADGE_EMPTY_SVG = "/Images/SVGs/Badge/badge-empty.svg";
const BADGE_LOCK_SVG = "/Images/SVGs/Badge/lock.svg";
const BADGE_STAR_SVG = "/Images/SVGs/Badge/star.svg";

/* ============================================================================
 * BADGE DRAWER TUNING CONSTANTS — adjust these to change shake & slide feel
 * ==========================================================================*/

// Distance & ramp-up (where shaking begins and how steeply it intensifies)
const SHAKE_MIN_START_DISTANCE_PX = 800; // minimum distance from drawer edge (px)
const SHAKE_START_DISTANCE_VIEWPORT_RATIO = 0.28; // fraction of min(viewport width, height)
const SHAKE_FALLOFF_EXPONENT = 2; // higher = gentler far away, ramps up closer to drawer

// Shake speed / aggressiveness (radians per second; ~6.28 rad/s = 1 cycle/sec)
const SHAKE_BASE_SPEED = 14; // calm wiggle speed when cursor first enters range
const SHAKE_MAX_EXTRA_SPEED = 30; // added speed right next to drawer (peak = base + extra)
const SHAKE_RAMP_RESPONSIVENESS = 10; // how quickly shake intensifies/fades as cursor moves
const SHAKE_STOP_RESPONSIVENESS = 18; // how quickly shake settles when hovered/opened

// Organic burst / pulsing envelope (keeps shaking from feeling robotic)
const SHAKE_BURST_FLOOR_BASE = 0.45; // minimum tremor strength between swells (0..1)
const SHAKE_BURST_FLOOR_GAIN = 0.25; // extra floor added as cursor gets closer
const SHAKE_BURST_SPEED = 3.2; // main swell frequency
const SHAKE_BURST_MOD_SPEED = 1.6; // secondary irregular swell frequency
const SHAKE_BURST_MOD_DEPTH = 1.1; // secondary swell irregularity strength

// Maximum shake amplitudes (actual peak values when cursor touches the drawer edge)
const SHAKE_MAX_ROTATION_DEG = 1.8; // peak tilt angle in degrees
const SHAKE_MAX_HORIZONTAL_PX = 1.6; // peak side-to-side shift in pixels
const SHAKE_MAX_HOP_PX = 1.2; // peak upward micro-bounce in pixels
const SHAKE_APPROACH_LIFT_PX = 0.8; // steady upward lift right beside the drawer in pixels

// Hover open / close spring animation
const DRAWER_OPEN_STIFFNESS = 215;
const DRAWER_OPEN_DAMPING = 23;
const DRAWER_CLOSE_STIFFNESS = 195;
const DRAWER_CLOSE_DAMPING = 26;
const DRAWER_OPEN_LIFT_PX = 5.5;
const DRAWER_OPEN_SCALE_BONUS = 0.055;
const MOBILE_TAP_OPEN_DELAY_MS = 320; // pause on mobile so drawer slide-open animation plays before modal appears

// Overscroll rubber-band bounce when scrolling past top or bottom of badge drawer
const OVERSCROLL_MAX_PX = 40; // soft maximum rubber-band stretch distance (px)
const OVERSCROLL_RESISTANCE = 0.24; // fraction of overshoot impulse converted to stretch
const OVERSCROLL_SPRING_STIFFNESS = 220; // bounce-back spring pull strength
const OVERSCROLL_SPRING_DAMPING = 24; // bounce-back damping (lower = bouncier, higher = softer settle)

const COMPARTMENT_SPECS = Object.freeze([
    // Back row (3 compartments)
    {
        floor: "M 63.8 35.6 L 151.0 35.6 L 148.9 72.6 L 58.0 72.6 Z",
        grooveDark: [64.8, 56.8, 149.8, 56.8],
        grooveLight: [64.6, 57.9, 149.7, 57.9],
        leftWall: "M 63.8 35.6 L 66.8 44.1 L 62.4 72.6 L 58.0 72.6 Z",
        rightWall: null,
        backWall: "M 63.8 35.6 L 151.0 35.6 L 150.5 44.1 L 66.8 44.1 Z",
        frontHighlight: [58.0, 72.6, 148.9, 72.6]
    },
    {
        floor: "M 156.2 35.6 L 243.8 35.6 L 245.6 72.6 L 154.4 72.6 Z",
        grooveDark: [156.6, 56.8, 243.4, 56.8],
        grooveLight: [156.5, 57.9, 243.5, 57.9],
        leftWall: "M 156.2 35.6 L 157.2 44.1 L 155.8 72.6 L 154.4 72.6 Z",
        rightWall: "M 243.8 35.6 L 245.6 72.6 L 244.2 72.6 L 242.8 44.1 Z",
        backWall: "M 156.2 35.6 L 243.8 35.6 L 242.8 44.1 L 157.2 44.1 Z",
        frontHighlight: [154.4, 72.6, 245.6, 72.6]
    },
    {
        floor: "M 249.0 35.6 L 336.2 35.6 L 342.0 72.6 L 251.1 72.6 Z",
        grooveDark: [250.2, 56.8, 335.2, 56.8],
        grooveLight: [250.3, 57.9, 335.4, 57.9],
        leftWall: null,
        rightWall: "M 336.2 35.6 L 342.0 72.6 L 337.6 72.6 L 333.2 44.1 Z",
        backWall: "M 249.0 35.6 L 336.2 35.6 L 333.2 44.1 L 249.5 44.1 Z",
        frontHighlight: [251.1, 72.6, 342.0, 72.6]
    },
    // Front row (3 compartments)
    {
        floor: "M 57.1 78.4 L 148.6 78.4 L 146.3 119.1 L 50.7 119.1 Z",
        grooveDark: [58.1, 101.7, 147.3, 101.7],
        grooveLight: [57.9, 102.8, 147.2, 102.8],
        leftWall: "M 57.1 78.4 L 60.2 87.7 L 55.4 119.1 L 50.7 119.1 Z",
        rightWall: null,
        backWall: "M 57.1 78.4 L 148.6 78.4 L 148.1 87.7 L 60.2 87.7 Z",
        frontHighlight: [50.7, 119.1, 146.3, 119.1]
    },
    {
        floor: "M 154.1 78.4 L 245.9 78.4 L 248.0 119.1 L 152.0 119.1 Z",
        grooveDark: [154.4, 101.7, 245.6, 101.7],
        grooveLight: [154.3, 102.8, 245.7, 102.8],
        leftWall: "M 154.1 78.4 L 155.1 87.7 L 153.6 119.1 L 152.0 119.1 Z",
        rightWall: "M 245.9 78.4 L 248.0 119.1 L 246.4 119.1 L 244.9 87.7 Z",
        backWall: "M 154.1 78.4 L 245.9 78.4 L 244.9 87.7 L 155.1 87.7 Z",
        frontHighlight: [152.0, 119.1, 248.0, 119.1]
    },
    {
        floor: "M 251.4 78.4 L 342.9 78.4 L 349.3 119.1 L 253.7 119.1 Z",
        grooveDark: [252.7, 101.7, 341.9, 101.7],
        grooveLight: [252.8, 102.8, 342.1, 102.8],
        leftWall: null,
        rightWall: "M 342.9 78.4 L 349.3 119.1 L 344.6 119.1 L 339.8 87.7 Z",
        backWall: "M 251.4 78.4 L 342.9 78.4 L 339.8 87.7 L 251.9 87.7 Z",
        frontHighlight: [253.7, 119.1, 349.3, 119.1]
    }
]);

function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
    }
    return el;
}

function createLinearGradient(id, stops) {
    const grad = svgEl("linearGradient", { id, x1: "0%", y1: "0%", x2: "0%", y2: "100%" });
    for (const [offset, color, opacity] of stops) {
        const stopAttrs = { offset, "stop-color": color };
        if (opacity !== undefined) {
            stopAttrs["stop-opacity"] = opacity;
        }
        grad.appendChild(svgEl("stop", stopAttrs));
    }
    return grad;
}

/**
 * Builds an interactive 3D-perspective mint badge drawer SVG inside `container`
 * using pure DOM APIs (zero innerHTML sinks) and returns a `setProgress(p)` controller.
 */
function mountBadgeDrawerSvg(container, prefix) {
    const svg = svgEl("svg", {
        viewBox: "0 0 400 180",
        width: "400",
        height: "180",
        class: "badge-drawer-svg",
        "aria-hidden": "true",
        focusable: "false"
    });

    const defs = svgEl("defs");
    defs.appendChild(createLinearGradient(`${prefix}-rim-top`, [["0%", "#DDFDF2"], ["100%", "#BCE9D8"]]));
    defs.appendChild(createLinearGradient(`${prefix}-lid-top`, [["0%", "#E2FEF4"], ["100%", "#C2ECDC"]]));
    defs.appendChild(createLinearGradient(`${prefix}-floor`, [["0%", "#DCFCF1"], ["100%", "#C5EFE0"]]));
    defs.appendChild(createLinearGradient(`${prefix}-front-upper`, [["0%", "#9ED5C3"], ["100%", "#88C3B0"]]));
    defs.appendChild(createLinearGradient(`${prefix}-front-lower`, [["0%", "#7BB8A5"], ["100%", "#66A28F"]]));
    defs.appendChild(
        createLinearGradient(`${prefix}-lid-shadow`, [
            ["0%", "#1D332B", "0.38"],
            ["100%", "#1D332B", "0"]
        ])
    );

    const clipPath = svgEl("clipPath", { id: `${prefix}-cavity-clip` });
    clipPath.appendChild(svgEl("path", { d: "M 62.2 34.8 L 337.8 34.8 L 351.2 120.2 L 48.8 120.2 Z" }));
    defs.appendChild(clipPath);
    svg.appendChild(defs);

    // Base drawer shell & front handle groove
    svg.appendChild(
        svgEl("path", {
            d: "M 40.4 140.5 L 359.6 140.5 L 359.6 145.5 Q 359.6 148 357.1 148 L 42.9 148 Q 40.4 148 40.4 145.5 Z",
            fill: `url(#${prefix}-front-lower)`
        })
    );
    svg.appendChild(svgEl("rect", { x: "41.4", y: "134", width: "317.2", height: "6.5", fill: "#334C43" }));
    svg.appendChild(svgEl("rect", { x: "41.4", y: "134", width: "317.2", height: "1.5", fill: "#21352E" }));
    svg.appendChild(
        svgEl("path", {
            d: "M 40.4 123.5 L 359.6 123.5 L 359.6 132.5 Q 359.6 134 358.1 134 L 41.9 134 Q 40.4 134 40.4 132.5 Z",
            fill: `url(#${prefix}-front-upper)`
        })
    );
    svg.appendChild(
        svgEl("path", {
            d: "M 58.5 30 L 341.5 30 Q 344 30 344.4 32.5 L 359.6 123.5 Q 360 126 357.5 126 L 42.5 126 Q 40 126 40.4 123.5 L 55.6 32.5 Q 56 30 58.5 30 Z",
            fill: `url(#${prefix}-rim-top)`
        })
    );
    svg.appendChild(
        svgEl("line", {
            x1: "42.5",
            y1: "126",
            x2: "357.5",
            y2: "126",
            stroke: "#E8FEF7",
            "stroke-width": "0.8"
        })
    );

    // Clipped 6-compartment inner badge tray + cast lid shadow
    const cavityGroup = svgEl("g", { "clip-path": `url(#${prefix}-cavity-clip)` });
    const trayGroup = svgEl("g");
    for (const spec of COMPARTMENT_SPECS) {
        trayGroup.appendChild(svgEl("path", { d: spec.floor, fill: `url(#${prefix}-floor)` }));
        trayGroup.appendChild(
            svgEl("line", {
                x1: spec.grooveDark[0],
                y1: spec.grooveDark[1],
                x2: spec.grooveDark[2],
                y2: spec.grooveDark[3],
                stroke: "#8DC7B4",
                "stroke-width": "1.2"
            })
        );
        trayGroup.appendChild(
            svgEl("line", {
                x1: spec.grooveLight[0],
                y1: spec.grooveLight[1],
                x2: spec.grooveLight[2],
                y2: spec.grooveLight[3],
                stroke: "#EEFFF9",
                "stroke-width": "0.7"
            })
        );
        if (spec.leftWall) {
            trayGroup.appendChild(svgEl("path", { d: spec.leftWall, fill: "#82BDA9" }));
        }
        if (spec.rightWall) {
            trayGroup.appendChild(svgEl("path", { d: spec.rightWall, fill: "#95CEBC" }));
        }
        trayGroup.appendChild(svgEl("path", { d: spec.backWall, fill: "#6DA995" }));
        trayGroup.appendChild(
            svgEl("line", {
                x1: spec.frontHighlight[0],
                y1: spec.frontHighlight[1],
                x2: spec.frontHighlight[2],
                y2: spec.frontHighlight[3],
                stroke: "#E6FDF5",
                "stroke-width": "0.6"
            })
        );
    }
    cavityGroup.appendChild(trayGroup);

    const shadowRect = svgEl("rect", {
        x: "40",
        y: "126",
        width: "320",
        height: "0",
        fill: `url(#${prefix}-lid-shadow)`
    });
    cavityGroup.appendChild(shadowRect);
    svg.appendChild(cavityGroup);

    // Retracting 3D perspective top sliding lid
    const lidGroup = svgEl("g");
    const lidPath = svgEl("path", { fill: `url(#${prefix}-rim-top)` });
    const lipGroup = svgEl("g");
    const lipDarkLine = svgEl("line", {
        stroke: "#4E8573",
        "stroke-width": "1.8",
        "stroke-linecap": "round"
    });
    const lipLightLine = svgEl("line", {
        stroke: "#EEFFF9",
        "stroke-width": "0.9",
        "stroke-linecap": "round"
    });
    lipGroup.appendChild(lipDarkLine);
    lipGroup.appendChild(lipLightLine);
    lidGroup.appendChild(lidPath);
    lidGroup.appendChild(lipGroup);
    svg.appendChild(lidGroup);

    container.appendChild(svg);

    function setOpenProgress(rawP) {
        const p = rawP < 0 ? 0 : (rawP > 1 ? 1 : rawP);

        if (p <= 0.001) {
            cavityGroup.style.display = "none";
            lidGroup.style.display = "";
            lipGroup.style.display = "none";
            lidPath.setAttribute("fill", `url(#${prefix}-rim-top)`);
            lidPath.setAttribute(
                "d",
                "M 58.5 30 L 341.5 30 Q 344 30 344.4 32.5 L 359.6 123.5 Q 360 126 357.5 126 L 42.5 126 Q 40 126 40.4 123.5 L 55.6 32.5 Q 56 30 58.5 30 Z"
            );
            return;
        }

        cavityGroup.style.display = "";
        const trayScale = 0.968 + 0.032 * p;
        trayGroup.setAttribute(
            "transform",
            `translate(200 -825) scale(${trayScale.toFixed(4)}) translate(-200 825)`
        );

        if (p >= 0.999) {
            lidGroup.style.display = "none";
            shadowRect.style.display = "none";
            return;
        }

        lidGroup.style.display = "";
        lipGroup.style.display = "";
        shadowRect.style.display = "";
        lidPath.setAttribute("fill", `url(#${prefix}-lid-top)`);

        const yFront = 123.5 - 90.0 * p;
        const yBottom = yFront + 2.5;
        const t = (yFront - 32.5) / 91.0;
        const xL = 55.6 - 15.2 * t;
        const xR = 344.4 + 15.2 * t;

        lidPath.setAttribute(
            "d",
            `M 58.5 30 L 341.5 30 Q 344 30 344.4 32.5 L ${xR.toFixed(2)} ${yFront.toFixed(2)} Q ${(xR + 0.4).toFixed(2)} ${yBottom.toFixed(2)} ${(xR - 2.1).toFixed(2)} ${yBottom.toFixed(2)} L ${(xL + 2.1).toFixed(2)} ${yBottom.toFixed(2)} Q ${(xL - 0.4).toFixed(2)} ${yBottom.toFixed(2)} ${xL.toFixed(2)} ${yFront.toFixed(2)} L 55.6 32.5 Q 56 30 58.5 30 Z`
        );

        const lipOpacity = p > 0.92 ? Math.max(0, (1 - p) / 0.08) : 1;
        lipGroup.setAttribute("opacity", lipOpacity.toFixed(3));
        lipDarkLine.setAttribute("x1", (xL + 1.2).toFixed(2));
        lipDarkLine.setAttribute("y1", yBottom.toFixed(2));
        lipDarkLine.setAttribute("x2", (xR - 1.2).toFixed(2));
        lipDarkLine.setAttribute("y2", yBottom.toFixed(2));

        lipLightLine.setAttribute("x1", (xL + 1.2).toFixed(2));
        lipLightLine.setAttribute("y1", (yBottom - 1.1).toFixed(2));
        lipLightLine.setAttribute("x2", (xR - 1.2).toFixed(2));
        lipLightLine.setAttribute("y2", (yBottom - 1.1).toFixed(2));

        const shadowH = Math.max(0, Math.min(121, yBottom + 14) - yBottom);
        shadowRect.setAttribute("y", yBottom.toFixed(2));
        shadowRect.setAttribute("height", shadowH.toFixed(2));
        shadowRect.setAttribute("opacity", lipOpacity.toFixed(3));
    }

    setOpenProgress(0);
    return { setOpenProgress };
}

function edgeDistanceToRect(x, y, rect) {
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    return Math.hypot(dx, dy);
}

let supportsDisplayTransition;
function canTransitionDisplay() {
    if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
    if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
        return false;
    }
    const probe = document.createElement("div");
    probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
    document.body.appendChild(probe);
    getComputedStyle(probe).display;
    probe.style.display = "none";
    supportsDisplayTransition = getComputedStyle(probe).display === "block";
    probe.remove();
    return supportsDisplayTransition;
}

function supportsTopLayerExit() {
    return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
}

async function closeDialogAnimated(dialog) {
    if (!dialog || !dialog.open) return;
    if (!supportsTopLayerExit()) {
        if (dialog.hasAttribute("data-closing")) return;
        dialog.setAttribute("data-closing", "");
        const animations = dialog.getAnimations ? dialog.getAnimations({ subtree: true }) : [];
        if (animations.length > 0) {
            await Promise.race([
                Promise.allSettled(animations.map((a) => a.finished)),
                new Promise((r) => setTimeout(r, 400))
            ]);
        }
        if (!dialog.hasAttribute("data-closing")) return;
        dialog.removeAttribute("data-closing");
    }
    dialog.close();
}

/**
 * Dynamically renders the 3D mint HTML badge segments from badges.json
 * and wires modal open/close, light-dismiss fallback, and overscroll bounce.
 */
function initBadgeDrawerModal(reducedMotionQuery, getTemperatureUnit, onModalClose) {
    const dialog = document.getElementById("badge-drawer-dialog");
    const grid = document.getElementById("badge-drawer-grid");
    const viewport = document.getElementById("badge-drawer-viewport");
    const closeBtn = document.getElementById("badge-drawer-close");
    const countEl = document.getElementById("badge-drawer-count");
    const missingPopover = document.getElementById("badge-missing-popover");
    if (!dialog || !grid || !viewport) return null;

    let missingHideTimer = null;
    let activeMissingTrigger = null;
    let missingPopoverPinned = false;
    let missingOpenScrollTop = 0;
    let openedNewIds = new Set();

    function clearMissingHideTimer() {
        if (missingHideTimer) {
            clearTimeout(missingHideTimer);
            missingHideTimer = null;
        }
    }

    function hideMissingPopover() {
        clearMissingHideTimer();
        activeMissingTrigger = null;
        missingPopoverPinned = false;
        if (missingPopover) {
            missingPopover.hidden = true;
            missingPopover.textContent = "";
        }
    }

    function scheduleHideMissingPopover() {
        if (missingPopoverPinned) return;
        clearMissingHideTimer();
        missingHideTimer = setTimeout(() => {
            if (!missingPopoverPinned) {
                hideMissingPopover();
            }
        }, 180);
    }

    function showMissingPopover(triggerEl, missingCountries, { pinned = false } = {}) {
        if (!missingPopover || !Array.isArray(missingCountries) || missingCountries.length === 0) {
            return;
        }
        clearMissingHideTimer();
        activeMissingTrigger = triggerEl;
        missingPopoverPinned = pinned;
        missingOpenScrollTop = viewport.scrollTop;

        missingPopover.textContent = "";
        const header = document.createElement("div");
        header.className = "badge-missing-popover-header";
        header.textContent = `Missing Countries & Territories (${missingCountries.length})`;

        const list = document.createElement("div");
        list.className = "badge-missing-popover-list";
        const frag = document.createDocumentFragment();
        for (const countryName of missingCountries) {
            const item = document.createElement("span");
            item.className = "badge-missing-item";
            item.textContent = countryName;
            frag.appendChild(item);
        }
        list.appendChild(frag);
        missingPopover.appendChild(header);
        missingPopover.appendChild(list);

        // Measure the popover's actual containing-block origin (works whether <dialog> is transformed or not)
        missingPopover.style.left = "0px";
        missingPopover.style.top = "0px";
        missingPopover.hidden = false;

        const baseRect = missingPopover.getBoundingClientRect();
        const triggerRect = triggerEl.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const pad = 12;

        const desiredLeft = triggerRect.left + (triggerRect.width / 2) - (baseRect.width / 2);
        const clampedLeft = Math.max(pad, Math.min(vw - baseRect.width - pad, desiredLeft));

        const spaceAbove = triggerRect.top - pad;
        const spaceBelow = vh - triggerRect.bottom - pad;
        let desiredTop;
        if (spaceAbove >= baseRect.height + 8 || spaceAbove >= spaceBelow) {
            desiredTop = Math.max(pad, triggerRect.top - baseRect.height - 8);
        } else {
            desiredTop = Math.min(vh - baseRect.height - pad, triggerRect.bottom + 8);
        }

        missingPopover.style.left = `${Math.round(clampedLeft - baseRect.left)}px`;
        missingPopover.style.top = `${Math.round(desiredTop - baseRect.top)}px`;
    }

    if (missingPopover) {
        missingPopover.addEventListener("pointerenter", () => clearMissingHideTimer());
        missingPopover.addEventListener("pointerleave", () => scheduleHideMissingPopover());
        missingPopover.addEventListener("click", (e) => e.stopPropagation());
        missingPopover.addEventListener(
            "wheel",
            (e) => {
                e.stopPropagation();
            },
            { passive: true }
        );
    }

    dialog.addEventListener("pointerdown", (e) => {
        if (!missingPopover || missingPopover.hidden) return;
        const target = e.target;
        if (target && (missingPopover.contains(target) || activeMissingTrigger?.contains(target))) {
            return;
        }
        hideMissingPopover();
    });

    function renderBadgeSegments() {
        hideMissingPopover();
        const unit = typeof getTemperatureUnit === "function" ? getTemperatureUnit() : "C";
        const entries = getBadgeDisplayStates(unit);

        if (countEl) {
            const unlockedCount = entries.reduce((acc, item) => acc + (item.unlocked ? 1 : 0), 0);
            countEl.textContent = `${unlockedCount} / ${entries.length}`;
        }

        grid.textContent = "";
        const fragment = document.createDocumentFragment();

        entries.forEach((entry, idx) => {
            const { badge, description, unlocked, unlockDate, isTracked, progressRatio, progressText, missingCountries } = entry;
            const isNew = Boolean(entry.new || openedNewIds.has(badge.id));
            const segment = document.createElement("div");
            segment.className = `badge-segment ${unlocked ? "is-unlocked" : "is-locked"}`;
            segment.dataset.badgeId = badge.id;
            segment.dataset.badgeSlot = String(idx);
            segment.dataset.tier = String(badge.tier);
            if (isNew) {
                segment.dataset.new = "true";
            }
            const statusLabel = unlocked
                ? (unlockDate ? `Unlocked on ${unlockDate}` : "Unlocked")
                : progressText;
            segment.setAttribute(
                "aria-label",
                `${badge.name}: ${description} (${isNew ? "New, " : ""}${statusLabel})`
            );

            const nameEl = document.createElement("div");
            nameEl.className = "badge-segment-name";
            nameEl.textContent = badge.name;

            const stage = document.createElement("div");
            stage.className = "badge-segment-stage";
            stage.setAttribute("aria-hidden", "true");

            if (unlocked) {
                const rosette = document.createElement("div");
                rosette.className = "badge-rosette";

                const baseImg = document.createElement("img");
                baseImg.className = "badge-rosette-base";
                baseImg.src = BADGE_EMPTY_SVG;
                baseImg.alt = "";
                baseImg.decoding = "async";
                baseImg.draggable = false;

                const emblemImg = document.createElement("img");
                emblemImg.className = "badge-rosette-emblem";
                emblemImg.alt = "";
                emblemImg.decoding = "async";
                emblemImg.draggable = false;

                if (badge.svg) {
                    emblemImg.addEventListener(
                        "error",
                        () => {
                            if (emblemImg.dataset.fallbackApplied) return;
                            emblemImg.dataset.fallbackApplied = "1";
                            emblemImg.src = BADGE_STAR_SVG;
                        },
                        { once: true }
                    );
                    emblemImg.src = badge.svg;
                } else {
                    emblemImg.src = BADGE_STAR_SVG;
                }

                rosette.appendChild(baseImg);
                rosette.appendChild(emblemImg);
                stage.appendChild(rosette);
            } else {
                const socket = document.createElement("div");
                socket.className = "badge-segment-socket";

                const lockImg = document.createElement("img");
                lockImg.className = "badge-lock-icon";
                lockImg.src = BADGE_LOCK_SVG;
                lockImg.alt = "";
                lockImg.decoding = "async";
                lockImg.draggable = false;

                socket.appendChild(lockImg);
                stage.appendChild(socket);
            }

            const descEl = document.createElement("div");
            descEl.className = "badge-segment-desc";
            descEl.textContent = description;

            const footer = document.createElement("div");
            footer.className = "badge-segment-footer";

            if (unlocked) {
                const unlockedTag = document.createElement("span");
                unlockedTag.className = "badge-unlocked-pill";
                unlockedTag.textContent = "Unlocked";
                footer.appendChild(unlockedTag);

                if (unlockDate) {
                    const dateEl = document.createElement("span");
                    dateEl.className = "badge-unlock-date";
                    dateEl.textContent = unlockDate;
                    footer.appendChild(dateEl);
                }
            } else {
                const barTrack = document.createElement("div");
                barTrack.className = "badge-progress-track";
                barTrack.setAttribute("aria-hidden", "true");

                const barFill = document.createElement("div");
                barFill.className = "badge-progress-fill";
                barFill.style.width = `${Math.round(progressRatio * 100)}%`;
                barTrack.appendChild(barFill);

                const progressLabel = document.createElement("span");
                progressLabel.className = "badge-progress-text";
                progressLabel.textContent = progressText;

                footer.appendChild(barTrack);
                footer.appendChild(progressLabel);

                const trackBtn = document.createElement("button");
                trackBtn.type = "button";
                trackBtn.className = `badge-track-btn${isTracked ? " is-tracking" : ""}`;
                trackBtn.textContent = isTracked ? "Tracking" : "Track";
                trackBtn.setAttribute("aria-pressed", String(Boolean(isTracked)));
                trackBtn.setAttribute(
                    "aria-label",
                    isTracked ? `Stop tracking ${badge.name}` : `Track ${badge.name} during gameplay`
                );
                trackBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    setTrackedBadge(isTracked ? null : badge.id);
                    renderBadgeSegments();
                });
                footer.appendChild(trackBtn);
            }

            if (Array.isArray(missingCountries) && missingCountries.length > 0) {
                const missingBtn = document.createElement("button");
                missingBtn.type = "button";
                missingBtn.className = "badge-missing-trigger";
                missingBtn.textContent = "Missing countries";
                missingBtn.setAttribute(
                    "aria-label",
                    `Show ${missingCountries.length} missing countries and territories`
                );

                missingBtn.addEventListener("pointerenter", (e) => {
                    if (e.pointerType === "touch") return;
                    showMissingPopover(missingBtn, missingCountries, {
                        pinned: missingPopoverPinned && activeMissingTrigger === missingBtn
                    });
                });
                missingBtn.addEventListener("pointerleave", (e) => {
                    if (e.pointerType === "touch") return;
                    scheduleHideMissingPopover();
                });
                missingBtn.addEventListener("focus", () => {
                    if (!missingBtn.matches(":focus-visible")) return;
                    showMissingPopover(missingBtn, missingCountries, {
                        pinned: missingPopoverPinned && activeMissingTrigger === missingBtn
                    });
                });
                missingBtn.addEventListener("blur", () => {
                    if (!missingPopoverPinned) {
                        scheduleHideMissingPopover();
                    }
                });
                missingBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (missingPopoverPinned && activeMissingTrigger === missingBtn && missingPopover && !missingPopover.hidden) {
                        hideMissingPopover();
                    } else {
                        showMissingPopover(missingBtn, missingCountries, { pinned: true });
                    }
                });

                footer.appendChild(missingBtn);
            }

            if (isNew) {
                const newDot = document.createElement("span");
                newDot.className = "badge-new-dot";
                newDot.setAttribute("aria-hidden", "true");
                segment.appendChild(newDot);
            }
            segment.appendChild(nameEl);
            segment.appendChild(stage);
            segment.appendChild(descEl);
            segment.appendChild(footer);
            fragment.appendChild(segment);
        });

        grid.appendChild(fragment);
    }

    // Regular native scrolling inside [0, maxScroll] + elastic rubber-band bounce on top/bottom overshoot
    let overscrollOffset = 0; // > 0 when pulled past bottom, < 0 when pulled past top
    let overscrollVelocity = 0;
    let bounceRafId = 0;
    let lastBounceTime = 0;
    let touchDraggingBoundary = false;
    let lastTouchY = 0;

    function applyOverscrollTransform() {
        if (Math.abs(overscrollOffset) < 0.15) {
            grid.style.transform = "";
        } else {
            grid.style.transform = `translate3d(0, ${(-overscrollOffset).toFixed(2)}px, 0)`;
        }
    }

    function stopBounceLoop() {
        if (bounceRafId) {
            cancelAnimationFrame(bounceRafId);
            bounceRafId = 0;
        }
    }

    function resetOverscroll() {
        stopBounceLoop();
        overscrollOffset = 0;
        overscrollVelocity = 0;
        touchDraggingBoundary = false;
        grid.style.transform = "";
    }

    function ensureBounceLoop() {
        if (!bounceRafId) {
            lastBounceTime = 0;
            bounceRafId = requestAnimationFrame(stepOverscrollSpring);
        }
    }

    function stepOverscrollSpring(now) {
        bounceRafId = 0;
        const dt = lastBounceTime ? Math.min(0.05, (now - lastBounceTime) / 1000) : 1 / 60;
        lastBounceTime = now;

        if (touchDraggingBoundary) {
            applyOverscrollTransform();
            return;
        }

        const accel = -OVERSCROLL_SPRING_STIFFNESS * overscrollOffset - OVERSCROLL_SPRING_DAMPING * overscrollVelocity;
        overscrollVelocity += accel * dt;
        overscrollOffset += overscrollVelocity * dt;

        if (Math.abs(overscrollOffset) < 0.15 && Math.abs(overscrollVelocity) < 1.5) {
            overscrollOffset = 0;
            overscrollVelocity = 0;
            grid.style.transform = "";
            return;
        }

        applyOverscrollTransform();
        bounceRafId = requestAnimationFrame(stepOverscrollSpring);
    }

    function pushOverscroll(excessDelta) {
        const resistanceFalloff = 1 / (1 + Math.abs(overscrollOffset) / (OVERSCROLL_MAX_PX * 0.65));
        const deltaStretch = excessDelta * OVERSCROLL_RESISTANCE * resistanceFalloff;
        overscrollOffset = Math.max(
            -OVERSCROLL_MAX_PX,
            Math.min(OVERSCROLL_MAX_PX, overscrollOffset + deltaStretch)
        );
        applyOverscrollTransform();
    }

    viewport.addEventListener(
        "wheel",
        (e) => {
            if (e.ctrlKey || reducedMotionQuery?.matches) return;
            const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
            const scale = e.deltaMode === 1 ? 36 : (e.deltaMode === 2 ? viewport.clientHeight : 1);
            const delta = e.deltaY * scale;
            if (delta === 0) return;

            // If currently stretched past an edge and user scrolls back the other way, unwind stretch first
            if ((overscrollOffset > 0.5 && delta < 0) || (overscrollOffset < -0.5 && delta > 0)) {
                e.preventDefault();
                const next = overscrollOffset + delta * 0.5;
                overscrollOffset = overscrollOffset > 0 ? Math.max(0, next) : Math.min(0, next);
                overscrollVelocity = 0;
                applyOverscrollTransform();
                if (Math.abs(overscrollOffset) > 0.15) {
                    ensureBounceLoop();
                }
                return;
            }

            // Let regular native browser scrolling run at full speed; only absorb excess past 0 or maxScroll
            const projected = viewport.scrollTop + delta;
            if (projected < 0) {
                pushOverscroll(projected);
                ensureBounceLoop();
            } else if (projected > maxScroll) {
                pushOverscroll(projected - maxScroll);
                ensureBounceLoop();
            }
        },
        { passive: false }
    );

    viewport.addEventListener(
        "touchstart",
        (e) => {
            if (reducedMotionQuery?.matches || e.touches.length !== 1) return;
            lastTouchY = e.touches[0].clientY;
            touchDraggingBoundary = false;
        },
        { passive: true }
    );

    viewport.addEventListener(
        "touchmove",
        (e) => {
            if (reducedMotionQuery?.matches || e.touches.length !== 1) return;
            const y = e.touches[0].clientY;
            const delta = lastTouchY - y; // > 0 when dragging content up (scrolling down)
            lastTouchY = y;

            const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
            const atTopPullingDown = viewport.scrollTop <= 0.5 && (delta < 0 || overscrollOffset < -0.2);
            const atBottomPullingUp = viewport.scrollTop >= maxScroll - 0.5 && (delta > 0 || overscrollOffset > 0.2);

            if (atTopPullingDown || atBottomPullingUp) {
                e.preventDefault();
                touchDraggingBoundary = true;
                stopBounceLoop();
                overscrollVelocity = 0;
                pushOverscroll(delta * 1.4);
                if (
                    (atTopPullingDown && overscrollOffset > 0) ||
                    (atBottomPullingUp && overscrollOffset < 0)
                ) {
                    overscrollOffset = 0;
                    touchDraggingBoundary = false;
                    grid.style.transform = "";
                }
            } else if (touchDraggingBoundary) {
                touchDraggingBoundary = false;
                ensureBounceLoop();
            }
        },
        { passive: false }
    );

    const endTouchOverscroll = () => {
        if (touchDraggingBoundary || Math.abs(overscrollOffset) > 0.15) {
            touchDraggingBoundary = false;
            ensureBounceLoop();
        }
    };
    viewport.addEventListener("touchend", endTouchOverscroll, { passive: true });
    viewport.addEventListener("touchcancel", endTouchOverscroll, { passive: true });

    viewport.addEventListener("scroll", () => {
        if (missingPopover && !missingPopover.hidden && Math.abs(viewport.scrollTop - missingOpenScrollTop) > 6) {
            hideMissingPopover();
        }
    }, { passive: true });

    closeBtn?.addEventListener("click", () => {
        hideMissingPopover();
        closeDialogAnimated(dialog);
    });

    dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        hideMissingPopover();
        closeDialogAnimated(dialog);
    });

    dialog.addEventListener("close", () => {
        openedNewIds.clear();
        hideMissingPopover();
        resetOverscroll();
        dialog.removeAttribute("data-closing");
        dialog.returnValue = "";
        onModalClose?.();
    });

    // Fallback for browsers without native <dialog closedby="any">
    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const shell = dialog.querySelector(".badge-drawer-shell") || dialog;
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
                closeDialogAnimated(dialog);
            }
        });
    }

    function openModal() {
        if (dialog.open) return;
        resetOverscroll();
        const unit = typeof getTemperatureUnit === "function" ? getTemperatureUnit() : "C";
        openedNewIds = new Set(getBadgeDisplayStates(unit).filter((item) => item.new).map((item) => item.badge.id));
        renderBadgeSegments();
        markBadgesSeen();
        dialog.removeAttribute("data-closing");
        dialog.showModal();
        viewport.scrollTop = 0;
    }

    return { dialog, openModal, renderBadgeSegments };
}

/**
 * Initializes all `.badge-drawer` instances (Landing & Game Over screens)
 * with organic cursor-proximity excitement shaking and smooth 3D hover slide-open.
 */
export function initBadgeDrawers({ landingEl, gameOverEl, getTemperatureUnit, onDrawerHover, onDrawerClick }) {
    const buttons = Array.from(document.querySelectorAll(".badge-drawer"));
    if (buttons.length === 0) return { refresh: () => {} };

    const reducedMotionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let pointerX = -9999;
    let pointerY = -9999;
    let pointerActive = false;
    let rafId = 0;
    let lastTimestamp = 0;

    const modalCtrl = initBadgeDrawerModal(reducedMotionQuery, getTemperatureUnit, () => {
        for (const inst of instances) {
            inst.isModalOwner = false;
            if (!inst.isHovered && !inst.isFocused && !inst.isTouchOpen) {
                inst.btn.setAttribute("aria-expanded", "false");
            }
        }
        ensureLoop();
    });

    function syncUnseenBadgesIndicator() {
        const unseen = getUnseenBadgeCount();
        for (const btn of buttons) {
            if (unseen > 0) {
                btn.setAttribute("data-unseen-count", String(unseen));
            } else {
                btn.removeAttribute("data-unseen-count");
            }
        }
    }

    onBadgesChanged(() => {
        syncUnseenBadgesIndicator();
        if (modalCtrl?.dialog?.open) {
            modalCtrl.renderBadgeSegments();
        }
    });

    let manifestLoadStarted = false;
    const ensureManifestLoaded = () => {
        if (manifestLoadStarted) return;
        manifestLoadStarted = true;
        loadBadgesManifest().then(() => {
            syncBadgesOnStartup();
            syncUnseenBadgesIndicator();
            modalCtrl?.renderBadgeSegments();
        });
    };

    const scheduleAfterFirstPaint = (fn) => {
        const run = () => {
            if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
                window.requestIdleCallback(fn, { timeout: 1500 });
            } else {
                setTimeout(fn, 180);
            }
        };
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(() => window.requestAnimationFrame(run));
        } else {
            run();
        }
    };
    scheduleAfterFirstPaint(ensureManifestLoaded);

    const instances = buttons.map((btn, idx) => {
        const screenType = btn.closest(".game-over") ? "gameover" : "landing";
        const { setOpenProgress } = mountBadgeDrawerSvg(btn, `bd${idx}`);
        return {
            btn,
            screenType,
            setOpenProgress,
            isHovered: false,
            isFocused: false,
            isTouchOpen: false,
            isModalOwner: false,
            tapOpenTimer: null,
            lastPointerType: "",
            shakeIntensity: 0,
            shakePhase: idx * 1.7,
            burstClock: idx * 2.3,
            openProgress: 0,
            openVelocity: 0
        };
    });

    function isInstanceScreenVisible(inst) {
        if (inst.screenType === "landing") {
            return Boolean(landingEl && !landingEl.classList.contains("fade-out"));
        }
        return Boolean(gameOverEl && gameOverEl.classList.contains("visible"));
    }

    function ensureLoop() {
        if (!rafId) {
            lastTimestamp = 0;
            rafId = requestAnimationFrame(tick);
        }
    }

    function tick(now) {
        rafId = 0;
        const dt = lastTimestamp ? Math.min(0.05, (now - lastTimestamp) / 1000) : 1 / 60;
        lastTimestamp = now;

        const reducedMotion = Boolean(reducedMotionQuery?.matches);
        const proximityRadius = Math.max(
            SHAKE_MIN_START_DISTANCE_PX,
            Math.min(window.innerWidth || 1280, window.innerHeight || 800) * SHAKE_START_DISTANCE_VIEWPORT_RATIO
        );
        let keepRunning = false;

        for (const inst of instances) {
            const visible = isInstanceScreenVisible(inst);
            if (!visible) {
                if (inst.openProgress > 0.001 || inst.shakeIntensity > 0.001 || inst.isHovered || inst.isTouchOpen || inst.tapOpenTimer) {
                    if (inst.tapOpenTimer) {
                        clearTimeout(inst.tapOpenTimer);
                        inst.tapOpenTimer = null;
                    }
                    inst.isHovered = false;
                    inst.isTouchOpen = false;
                    inst.isModalOwner = false;
                    inst.openProgress = 0;
                    inst.openVelocity = 0;
                    inst.shakeIntensity = 0;
                    inst.setOpenProgress(0);
                    inst.btn.style.transform = "";
                    inst.btn.setAttribute("aria-expanded", "false");
                }
                continue;
            }

            const heldOpenByModal = inst.isModalOwner && Boolean(modalCtrl?.dialog?.open);
            const wantsOpen = inst.isHovered || inst.isFocused || inst.isTouchOpen || heldOpenByModal;
            const targetOpen = wantsOpen ? 1 : 0;

            if (heldOpenByModal) {
                inst.openProgress = 1;
                inst.openVelocity = 0;
                inst.shakeIntensity = 0;
                inst.setOpenProgress(1);
                inst.btn.style.transform =
                    reducedMotion
                        ? ""
                        : `translate3d(0px, ${(-DRAWER_OPEN_LIFT_PX).toFixed(2)}px, 0) rotate(0deg) scale(${(1 + DRAWER_OPEN_SCALE_BONUS).toFixed(4)})`;
                continue;
            }

            // Compute proximity excitement target (0 when open/hovered, modal open, or reduced-motion)
            let targetShake = 0;
            if (!wantsOpen && !modalCtrl?.dialog?.open && !reducedMotion && pointerActive) {
                const rect = inst.btn.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    const dist = edgeDistanceToRect(pointerX, pointerY, rect);
                    if (dist < proximityRadius) {
                        const proximity = 1 - dist / proximityRadius;
                        targetShake = Math.pow(proximity, SHAKE_FALLOFF_EXPONENT);
                    }
                }
            }

            // Smooth exponential damping on shake excitement
            const shakeLerp = 1 - Math.exp(-dt * (wantsOpen ? SHAKE_STOP_RESPONSIVENESS : SHAKE_RAMP_RESPONSIVENESS));
            inst.shakeIntensity += (targetShake - inst.shakeIntensity) * shakeLerp;
            if (inst.shakeIntensity < 0.001 && targetShake === 0) {
                inst.shakeIntensity = 0;
            }

            // Spring-damped 3D drawer slide open / close
            if (reducedMotion) {
                const step = dt * 6.5;
                if (inst.openProgress < targetOpen) {
                    inst.openProgress = Math.min(targetOpen, inst.openProgress + step);
                } else if (inst.openProgress > targetOpen) {
                    inst.openProgress = Math.max(targetOpen, inst.openProgress - step);
                }
                inst.openVelocity = 0;
            } else {
                const stiffness = wantsOpen ? DRAWER_OPEN_STIFFNESS : DRAWER_CLOSE_STIFFNESS;
                const damping = wantsOpen ? DRAWER_OPEN_DAMPING : DRAWER_CLOSE_DAMPING;
                const accel = stiffness * (targetOpen - inst.openProgress) - damping * inst.openVelocity;
                inst.openVelocity += accel * dt;
                inst.openProgress += inst.openVelocity * dt;
                if (Math.abs(targetOpen - inst.openProgress) < 0.0015 && Math.abs(inst.openVelocity) < 0.005) {
                    inst.openProgress = targetOpen;
                    inst.openVelocity = 0;
                }
            }

            const clampedOpen = inst.openProgress < 0 ? 0 : (inst.openProgress > 1 ? 1.015 : inst.openProgress);
            inst.setOpenProgress(Math.min(1, clampedOpen));

            // Synthesize non-periodic natural excitement tremor (irrational harmonic ratios + upward micro-hops)
            let tx = 0;
            let ty = 0;
            let rot = 0;
            const e = inst.shakeIntensity;
            if (e > 0.001 && !reducedMotion) {
                inst.shakePhase += (SHAKE_BASE_SPEED + SHAKE_MAX_EXTRA_SPEED * e) * dt;
                inst.burstClock += dt;
                const p = inst.shakePhase;
                const bt = inst.burstClock;
                const minFloor = SHAKE_BURST_FLOOR_BASE + SHAKE_BURST_FLOOR_GAIN * e;
                const burst =
                    minFloor +
                    (1 - minFloor) *
                        (0.5 + 0.5 * Math.sin(SHAKE_BURST_SPEED * bt + SHAKE_BURST_MOD_DEPTH * Math.sin(SHAKE_BURST_MOD_SPEED * bt)));
                const amp = e * burst;

                // Normalized harmonic blends so max constants above map directly to peak degrees/px
                const rotWave =
                    0.52 * Math.sin(p) +
                    0.31 * Math.sin(1.618034 * p + 1.1) +
                    0.17 * Math.sin(2.414214 * p + 2.7);
                const xWave =
                    0.65 * Math.sin(1.324718 * p + 0.4) +
                    0.35 * Math.cos(2.236068 * p + 1.9);
                const hopWave = Math.abs(0.68 * Math.sin(0.94 * p + 0.8) + 0.32 * Math.sin(1.89 * p));

                rot = amp * SHAKE_MAX_ROTATION_DEG * rotWave;
                tx = amp * SHAKE_MAX_HORIZONTAL_PX * xWave;
                ty = -amp * SHAKE_MAX_HOP_PX * hopWave - SHAKE_APPROACH_LIFT_PX * e;
            }

            const liftY = reducedMotion ? 0 : -DRAWER_OPEN_LIFT_PX * Math.min(1, Math.max(0, inst.openProgress));
            const openScale = reducedMotion ? 1 : 1 + DRAWER_OPEN_SCALE_BONUS * Math.max(0, inst.openProgress);

            if (e === 0 && inst.openProgress === 0) {
                inst.btn.style.transform = "";
            } else {
                inst.btn.style.transform =
                    `translate3d(${tx.toFixed(2)}px, ${(ty + liftY).toFixed(2)}px, 0) ` +
                    `rotate(${rot.toFixed(2)}deg) scale(${openScale.toFixed(4)})`;
            }

            if (
                inst.shakeIntensity > 0.001 ||
                targetShake > 0.001 ||
                Math.abs(targetOpen - inst.openProgress) > 0.0015 ||
                Math.abs(inst.openVelocity) > 0.005
            ) {
                keepRunning = true;
            }
        }

        if (keepRunning) {
            rafId = requestAnimationFrame(tick);
        }
    }

    window.addEventListener(
        "pointermove",
        (e) => {
            if (e.pointerType === "touch") return;
            pointerX = e.clientX;
            pointerY = e.clientY;
            pointerActive = true;
            if (instances.some(isInstanceScreenVisible)) {
                ensureLoop();
            }
        },
        { passive: true }
    );

    document.addEventListener("pointerleave", () => {
        pointerActive = false;
        ensureLoop();
    });

    for (const inst of instances) {
        inst.btn.addEventListener("pointerenter", (e) => {
            if (e.pointerType === "touch") return;
            ensureManifestLoaded();
            inst.isHovered = true;
            inst.btn.setAttribute("aria-expanded", "true");
            onDrawerHover?.();
            ensureLoop();
        });

        inst.btn.addEventListener("pointerleave", (e) => {
            if (e.pointerType === "touch") return;
            inst.isHovered = false;
            if (!inst.isFocused && !inst.isTouchOpen && !(inst.isModalOwner && modalCtrl?.dialog?.open)) {
                inst.btn.setAttribute("aria-expanded", "false");
            }
            ensureLoop();
        });

        inst.btn.addEventListener("focus", () => {
            if (inst.btn.matches(":focus-visible")) {
                inst.isFocused = true;
                inst.btn.setAttribute("aria-expanded", "true");
                ensureLoop();
            }
        });

        inst.btn.addEventListener("blur", () => {
            inst.isFocused = false;
            if (!inst.isHovered && !inst.isTouchOpen && !(inst.isModalOwner && modalCtrl?.dialog?.open)) {
                inst.btn.setAttribute("aria-expanded", "false");
            }
            ensureLoop();
        });

        inst.btn.addEventListener("pointerdown", (e) => {
            inst.lastPointerType = e.pointerType || "";
        });

        inst.btn.addEventListener("click", (e) => {
            ensureManifestLoaded();
            onDrawerClick?.();
            const pType = e.pointerType || inst.lastPointerType;
            inst.lastPointerType = "";
            const isMobileTap =
                pType === "touch" ||
                window.matchMedia?.("(hover: none)")?.matches ||
                window.matchMedia?.("(max-aspect-ratio: 4/5)")?.matches;

            if (isMobileTap && !reducedMotionQuery?.matches) {
                if (inst.tapOpenTimer || modalCtrl?.dialog?.open) return;
                inst.isTouchOpen = true;
                inst.btn.setAttribute("aria-expanded", "true");
                ensureLoop();
                inst.tapOpenTimer = setTimeout(() => {
                    inst.tapOpenTimer = null;
                    if (isInstanceScreenVisible(inst)) {
                        inst.isModalOwner = true;
                        modalCtrl?.openModal();
                        inst.btn.setAttribute("aria-expanded", "true");
                    } else {
                        inst.btn.setAttribute("aria-expanded", "false");
                    }
                    inst.isTouchOpen = false;
                    ensureLoop();
                }, MOBILE_TAP_OPEN_DELAY_MS);
                return;
            }

            inst.isTouchOpen = false;
            inst.isModalOwner = true;
            inst.btn.setAttribute("aria-expanded", "true");
            modalCtrl?.openModal();
            ensureLoop();
        });
    }

    return {
        refresh() {
            syncUnseenBadgesIndicator();
            modalCtrl?.renderBadgeSegments();
        }
    };
}
