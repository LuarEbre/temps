import { formatHourRange, getStatsSnapshot, onStatsChanged } from "./stats.js";
import { prefers12HourClock } from "./badges.js";
import { getFlagSvgPath } from "./flags.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
    }
    return node;
}

function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function ringSegmentPath(cx, cy, rInner, rOuter, startDeg, endDeg) {
    const [x1, y1] = polarToCartesian(cx, cy, rOuter, startDeg);
    const [x2, y2] = polarToCartesian(cx, cy, rOuter, endDeg);
    const [x3, y3] = polarToCartesian(cx, cy, rInner, endDeg);
    const [x4, y4] = polarToCartesian(cx, cy, rInner, startDeg);
    return [
        `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
        `A ${rOuter.toFixed(2)} ${rOuter.toFixed(2)} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
        `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
        `A ${rInner.toFixed(2)} ${rInner.toFixed(2)} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
        "Z"
    ].join(" ");
}

function colorForAccuracy(acc, hasWins) {
    if (!hasWins) return "rgba(248, 62, 49, 0.58)";
    // Smooth blend from temps red (#f83e31) -> teal-mint (#1b8f82) -> temps blue (#07c1ce)
    if (acc >= 0.75) {
        const t = (acc - 0.75) / 0.25;
        const r = Math.round(27 + (7 - 27) * t);
        const g = Math.round(143 + (193 - 143) * t);
        const b = Math.round(130 + (206 - 130) * t);
        return `rgb(${r}, ${g}, ${b})`;
    }
    const t = Math.max(0, acc / 0.75);
    const r = Math.round(248 + (27 - 248) * t);
    const g = Math.round(62 + (143 - 62) * t);
    const b = Math.round(49 + (130 - 49) * t);
    return `rgb(${r}, ${g}, ${b})`;
}

function createHourlyClockCard(hourly) {
    const wrap = document.createElement("div");
    wrap.className = "stats-clock-card";

    const totals = hourly.map((h) => (h?.correct || 0) + (h?.wrong || 0));
    const maxTotal = Math.max(1, ...totals);
    const wonHours = hourly.filter((h) => (h?.correct || 0) > 0).length;

    const svg = svgEl("svg", {
        class: "stats-clock-svg",
        viewBox: "0 0 260 260",
        role: "img",
        "aria-label": `24-hour activity clock: ${wonHours} of 24 hours with a correct guess`
    });

    const cx = 130;
    const cy = 130;
    const innerR = 64;
    const baseOuterR = 82;
    const maxExtraR = 26;
    const slotDeg = 360 / 24; // 15°
    const gapDeg = 3.2;       // clean breathing room between every segment

    // Center readout updated on hover/focus
    const centerTitle = svgEl("text", { x: cx, y: cy - 6, class: "stats-clock-center-main", "text-anchor": "middle" });
    centerTitle.textContent = `${wonHours} / 24`;
    const centerSub = svgEl("text", { x: cx, y: cy + 12, class: "stats-clock-center-sub", "text-anchor": "middle" });
    centerSub.textContent = "HOURS WON";

    const resetCenter = () => {
        centerTitle.textContent = `${wonHours} / 24`;
        centerSub.textContent = "HOURS WON";
    };

    for (let h = 0; h < 24; h++) {
        const entry = hourly[h] || { correct: 0, wrong: 0 };
        const correct = entry.correct || 0;
        const wrong = entry.wrong || 0;
        const total = correct + wrong;
        const startDeg = h * slotDeg - slotDeg / 2 + gapDeg / 2;
        const endDeg = h * slotDeg + slotDeg / 2 - gapDeg / 2;
        const outerR = total === 0 ? baseOuterR : baseOuterR + (total / maxTotal) * maxExtraR;

        const seg = svgEl("path", {
            d: ringSegmentPath(cx, cy, innerR, outerR, startDeg, endDeg),
            class: `stats-clock-seg${total === 0 ? " is-empty" : ""}${total > 0 && correct === 0 ? " is-loss-only" : ""}`,
            tabindex: "0"
        });

        if (total > 0) {
            seg.setAttribute("fill", colorForAccuracy(correct / total, correct > 0));
        }

        const label = formatHourRange(h);
        const pct = total > 0 ? `${((correct / total) * 100).toFixed(0)}%` : "";
        const titleNode = svgEl("title");
        titleNode.textContent = total === 0
            ? `${label}: Unplayed (0 guesses)`
            : `${label}: ${correct} ✓ / ${wrong} ✗ (${pct})`;
        seg.appendChild(titleNode);

        const showHour = () => {
            centerTitle.textContent = label.split(" – ")[0];
            centerSub.textContent = total === 0 ? "UNPLAYED" : `${pct} · ${correct}✓ ${wrong}✗`;
        };
        seg.addEventListener("pointerenter", showHour);
        seg.addEventListener("focus", showHour);
        seg.addEventListener("pointerleave", resetCenter);
        seg.addEventListener("blur", resetCenter);

        svg.appendChild(seg);
    }

    // Subtle cardinal hour labels
    const is12h = prefers12HourClock();
    const cardinals = is12h
        ? [[0, "12a"], [6, "6a"], [12, "12p"], [18, "6p"]]
        : [[0, "0"], [6, "6"], [12, "12"], [18, "18"]];
    for (const [hour, text] of cardinals) {
        const [lx, ly] = polarToCartesian(cx, cy, 121, hour * slotDeg);
        const lbl = svgEl("text", {
            x: lx.toFixed(1),
            y: (ly + 4).toFixed(1),
            class: "stats-clock-label",
            "text-anchor": "middle"
        });
        lbl.textContent = text;
        svg.appendChild(lbl);
    }

    svg.appendChild(centerTitle);
    svg.appendChild(centerSub);
    wrap.appendChild(svg);

    return wrap;
}

function createMatchupSide(city, country, iso2, tempText) {
    const side = document.createElement("span");
    side.className = "stats-matchup-side";

    const flagUrl = iso2 ? getFlagSvgPath({ iso2, country }) : "";
    if (flagUrl) {
        const img = document.createElement("img");
        img.className = "stats-flag-icon";
        img.src = flagUrl;
        img.alt = country ? `${country} flag` : `${iso2} flag`;
        img.loading = "lazy";
        img.decoding = "async";
        side.appendChild(img);
    }

    const label = document.createElement("span");
    label.textContent = `${city} (${tempText})`;
    side.appendChild(label);
    return side;
}

/**
 * Initializes the "Other Stats" modal (<dialog id="stats-dialog">) using an
 * editorial, hairline-ruled layout faithful to temps's mint / red / blue identity.
 */
export function initStatsModal({ getTemperatureUnit, getTerritoryCatalog }) {
    const dialog = document.getElementById("stats-dialog");
    const body = document.getElementById("stats-dialog-body");
    const closeBtn = document.getElementById("stats-dialog-close");
    const triggers = Array.from(document.querySelectorAll(".other-stats-button"));

    if (!dialog || !body || triggers.length === 0) {
        return { refresh: () => {}, openModal: () => {} };
    }

    function renderStats() {
        const unit = typeof getTemperatureUnit === "function" ? getTemperatureUnit() : "C";
        const catalog = typeof getTerritoryCatalog === "function" ? getTerritoryCatalog() : [];
        const snapshot = getStatsSnapshot(unit, catalog);

        body.textContent = "";
        const frag = document.createDocumentFragment();

        for (const section of snapshot.sections) {
            const sectionEl = document.createElement("section");
            sectionEl.className = "stats-section";

            const heading = document.createElement("h2");
            heading.className = "stats-section-title";
            heading.textContent = section.title;
            sectionEl.appendChild(heading);

            const rows = Array.isArray(section.rows) && section.rows.length > 0
                ? section.rows
                : [{ cols: section.gridCols || (section.items.length === 1 ? 1 : 3), items: section.items }];

            for (const row of rows) {
                const grid = document.createElement("div");
                const cols = row.cols;
                grid.className = `stats-grid${cols === 1 ? " stats-grid-single" : cols === 2 ? " stats-grid-two" : ""}`;

                for (const item of row.items) {
                    const cell = document.createElement("div");
                    cell.className = "stats-cell";

                    if (item.label === "Highest Streak" || item.label === "Daily Streak") {
                        cell.classList.add("stats-cell-hero");
                    }

                    const labelEl = document.createElement("div");
                    labelEl.className = "stats-cell-label";
                    labelEl.textContent = item.label;
                    cell.appendChild(labelEl);

                    const contentEl = document.createElement("div");
                    contentEl.className = "stats-cell-content";

                    const valueEl = document.createElement("div");
                    valueEl.className = "stats-cell-value";

                    if (item.matchup) {
                        cell.classList.add("stats-cell-full");
                        valueEl.classList.add("stats-matchup");
                        valueEl.appendChild(
                            createMatchupSide(item.matchup.cityA, item.matchup.countryA, item.matchup.iso2A, item.matchup.tempA)
                        );
                        const vs = document.createElement("span");
                        vs.className = "stats-value-meta";
                        vs.textContent = "vs";
                        valueEl.appendChild(vs);
                        valueEl.appendChild(
                            createMatchupSide(item.matchup.cityB, item.matchup.countryB, item.matchup.iso2B, item.matchup.tempB)
                        );
                    } else {
                        valueEl.appendChild(document.createTextNode(item.value));
                        if (item.valueMeta) {
                            const dot = document.createElement("span");
                            dot.className = "stats-value-meta";
                            dot.textContent = ` · ${item.valueMeta}`;
                            valueEl.appendChild(dot);
                        }
                    }

                    contentEl.appendChild(valueEl);

                    if (item.split) {
                        const bar = document.createElement("div");
                        bar.className = "stats-split-bar";
                        bar.setAttribute("aria-hidden", "true");
                        const hi = document.createElement("div");
                        hi.className = "stats-split-higher";
                        hi.style.width = `${item.split.higher}%`;
                        const lo = document.createElement("div");
                        lo.className = "stats-split-lower";
                        lo.style.width = `${item.split.lower}%`;
                        bar.appendChild(hi);
                        bar.appendChild(lo);
                        contentEl.appendChild(bar);
                    }

                    if (item.sub) {
                        const subEl = document.createElement("div");
                        subEl.className = "stats-cell-sub";
                        subEl.textContent = item.sub;
                        contentEl.appendChild(subEl);
                    }

                    cell.appendChild(contentEl);

                    grid.appendChild(cell);
                }

                sectionEl.appendChild(grid);
            }
            if (Array.isArray(section.hourly) && section.hourly.length === 24) {
                sectionEl.appendChild(createHourlyClockCard(section.hourly));
            }
            frag.appendChild(sectionEl);
        }

        body.appendChild(frag);
    }

    function openModal() {
        if (dialog.open) return;
        renderStats();
        dialog.showModal();
        body.scrollTop = 0;
    }

    for (const btn of triggers) {
        btn.addEventListener("click", () => openModal());
    }

    closeBtn?.addEventListener("click", () => {
        if (dialog.open) dialog.close();
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const shell = dialog.querySelector(".stats-dialog-shell") || dialog;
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

    onStatsChanged(() => {
        if (dialog.open) {
            renderStats();
        }
    });

    return {
        openModal,
        refresh() {
            if (dialog.open) {
                renderStats();
            }
        }
    };
}
