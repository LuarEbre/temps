import { getStatsSnapshot, onStatsChanged } from "./stats.js";
import { getFlagSvgPath } from "./flags.js";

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
