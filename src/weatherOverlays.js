const SVG_NS = "http://www.w3.org/2000/svg";
export const WIND_THRESHOLD_MS = 8;
export const EXTREME_COLD_C = -10;
export const EXTREME_HEAT_C = 40;

const todFormatterCache = new Map();

/**
 * Classifies a local hour (0..23) into dawn (5-7), day (7-18), dusk (18-20), or night (20-5).
 */
export function classifyTimeOfDay(localHour) {
    const h = typeof localHour === "number" && Number.isFinite(localHour)
        ? ((localHour % 24) + 24) % 24
        : 12;
    if (h >= 5 && h < 7) return "dawn";
    if (h >= 7 && h < 18) return "day";
    if (h >= 18 && h < 20) return "dusk";
    return "night";
}

/**
 * Classifies a Celsius temperature into extreme ambient feedback ("frost", "heat", or "none").
 */
export function classifyExtremeTemp(tempC) {
    if (typeof tempC !== "number" || !Number.isFinite(tempC)) return "none";
    if (tempC <= EXTREME_COLD_C) return "frost";
    if (tempC >= EXTREME_HEAT_C) return "heat";
    return "none";
}

/**
 * Resolves a city's local hour (0..23) from its static IANA timezone, falling back to
 * OpenWeather's UTC offset seconds, or 12 (day) if unavailable.
 */
export function getCityLocalHour(city, weather = null, nowMs = Date.now()) {
    const tz = typeof city?.tz === "string" ? city.tz.trim() : "";
    if (tz) {
        let fmt = todFormatterCache.get(tz);
        if (fmt === undefined) {
            try {
                fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hour12: false });
            } catch {
                fmt = null;
            }
            todFormatterCache.set(tz, fmt);
        }
        if (fmt) {
            const raw = Number(fmt.format(new Date(nowMs)));
            if (Number.isFinite(raw)) return raw === 24 ? 0 : raw;
        }
    }
    if (weather && typeof weather.timezone === "number" && Number.isFinite(weather.timezone)) {
        return new Date(nowMs + weather.timezone * 1000).getUTCHours();
    }
    return 12;
}

const MAX_SPRITE_CACHE = 96;
const spriteBitmapCache = new Map();
const spritePendingCache = new Map();

function setBounded(map, key, value, maxSize) {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= maxSize) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
    }
    map.set(key, value);
}

/**
 * Deterministic small hash so each city naturally draws a consistent yet varied
 * weather alternate (zero jarring flicker on re-renders, fresh look every round).
 */
export function pickWeatherVariant(seedKey, count = 3) {
    if (!count || count <= 1) return 0;
    const str = String(seedKey || "temps");
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % count;
}

/**
 * Maps an OpenWeather condition payload to active SVG overlay layer flags.
 * Per user decision, day/night is ignored so Clear always renders realistic sun rays.
 */
export function classifyWeatherCondition(condition) {
    const empty = { sky: "none", cloudsDensity: 0, windy: false, thunder: false };
    if (!condition || typeof condition !== "object") return empty;

    const id = typeof condition.id === "number" && Number.isFinite(condition.id) ? condition.id : null;
    const main = typeof condition.main === "string" ? condition.main.trim().toLowerCase() : "";
    const cloudsPct = typeof condition.clouds === "number" && Number.isFinite(condition.clouds)
        ? Math.max(0, Math.min(100, condition.clouds))
        : 0;
    const windSpeed = typeof condition.windSpeed === "number" && Number.isFinite(condition.windSpeed)
        ? condition.windSpeed
        : 0;

    let sky = "none";
    let thunder = false;
    if ((id !== null && id >= 600 && id <= 622) || main === "snow") {
        sky = "snow";
    } else if (
        (id !== null && id >= 200 && id <= 531) ||
        main === "rain" ||
        main === "drizzle" ||
        main === "thunderstorm"
    ) {
        sky = "rain";
        thunder = (id !== null && id >= 200 && id <= 232) || main === "thunderstorm";
    } else if (id === 800 || main === "clear") {
        sky = "clear";
    } else if ((id !== null && id >= 801 && id <= 804) || main === "clouds") {
        sky = "clouds";
    }

    const windy = windSpeed >= WIND_THRESHOLD_MS;
    const cloudsDensity = sky === "clouds"
        ? Math.max(3, Math.min(7, Math.ceil((cloudsPct || 45) / 16)))
        : (sky === "rain" || sky === "snow" ? 4 : 0);

    return { sky, cloudsDensity, windy, thunder };
}

function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
    }
    return el;
}

function htmlEl(tag, className = "", styleText = "") {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (styleText) el.style.cssText = styleText;
    return el;
}

function makeStandaloneSvg(viewBox, width, height, preserveAspectRatio = "xMidYMid slice") {
    const svg = svgEl("svg", {
        xmlns: SVG_NS,
        viewBox,
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
        preserveAspectRatio
    });
    const defs = svgEl("defs");
    svg.appendChild(defs);
    return { svg, defs };
}

/**
 * Bakes any filtered/blended SVG element ONCE into a flat RGBA `<canvas>` GPU bitmap
 * via CSP-safe `data:image/svg+xml` (explicitly allowed by `img-src ... data:;`).
 * After baking, zero SVG filters (`feTurbulence`, `feDisplacementMap`, `feGaussianBlur`,
 * `feSpecularLighting`) run during animation frames — preserving 100% identical visuals
 * at locked 60–144 FPS with near-zero CPU cost.
 */
function bakeSvgIntoCanvas(cacheKey, svgNode, width, height, targetCanvas, onReady = null) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    targetCanvas.width = w;
    targetCanvas.height = h;

    const paintFrom = (source) => {
        const ctx = targetCanvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(source, 0, 0, w, h);
    };

    const cached = spriteBitmapCache.get(cacheKey);
    if (cached) {
        setBounded(spriteBitmapCache, cacheKey, cached, MAX_SPRITE_CACHE);
        paintFrom(cached);
        if (onReady) onReady(true);
        return;
    }

    if (typeof XMLSerializer === "undefined" || typeof Image === "undefined") {
        if (onReady) onReady(false);
        return;
    }

    let pending = spritePendingCache.get(cacheKey);
    if (!pending) {
        const xml = new XMLSerializer().serializeToString(svgNode);
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
        pending = new Promise((resolve) => {
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
                const off = document.createElement("canvas");
                off.width = w;
                off.height = h;
                const offCtx = off.getContext("2d");
                if (offCtx) {
                    offCtx.drawImage(img, 0, 0, w, h);
                    setBounded(spriteBitmapCache, cacheKey, off, MAX_SPRITE_CACHE);
                    resolve(off);
                } else {
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = dataUrl;
        }).finally(() => {
            spritePendingCache.delete(cacheKey);
        });
        spritePendingCache.set(cacheKey, pending);
    }

    pending.then((off) => {
        if (off) paintFrom(off);
        if (onReady) onReady(Boolean(off));
    });
}

function createBakedLayerCanvas(cacheKey, svgNode, width, height, className = "wx-layer-full", styleText = "", onReady = null) {
    const canvas = htmlEl("canvas", className, styleText);
    canvas.setAttribute("aria-hidden", "true");
    bakeSvgIntoCanvas(cacheKey, svgNode, width, height, canvas, onReady);
    return canvas;
}

function pseudoRandom(seed) {
    let x = seed | 0;
    return () => {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        return ((x >>> 0) % 10000) / 10000;
    };
}

function addLinearGrad(defs, id, x1, y1, x2, y2, stops) {
    const grad = svgEl("linearGradient", { id, x1, y1, x2, y2 });
    for (const [offset, color, opacity] of stops) {
        const attrs = { offset, "stop-color": color };
        if (opacity !== undefined) attrs["stop-opacity"] = opacity;
        grad.appendChild(svgEl("stop", attrs));
    }
    defs.appendChild(grad);
}

function addRadialGrad(defs, id, cx, cy, r, stops, fx = null, fy = null) {
    const attrs = { id, cx, cy, r };
    if (fx !== null) attrs.fx = fx;
    if (fy !== null) attrs.fy = fy;
    const grad = svgEl("radialGradient", attrs);
    for (const [offset, color, opacity] of stops) {
        const sAttrs = { offset, "stop-color": color };
        if (opacity !== undefined) sAttrs["stop-opacity"] = opacity;
        grad.appendChild(svgEl("stop", sAttrs));
    }
    defs.appendChild(grad);
}

function addBlurFilter(defs, id, stdDev) {
    const f = svgEl("filter", { id, x: "-50%", y: "-50%", width: "200%", height: "200%" });
    f.appendChild(svgEl("feGaussianBlur", { stdDeviation: stdDev }));
    defs.appendChild(f);
}

function addCloudVaporFilter(defs, id, { freq = "0.013 0.022", octaves = 4, scale = 58, blur = 2.8, seed = 7 } = {}) {
    const f = svgEl("filter", {
        id,
        x: "-38%",
        y: "-42%",
        width: "176%",
        height: "184%",
        "color-interpolation-filters": "sRGB"
    });
    f.appendChild(svgEl("feTurbulence", {
        type: "fractalNoise",
        baseFrequency: freq,
        numOctaves: octaves,
        seed,
        result: "noise"
    }));
    f.appendChild(svgEl("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "noise",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: "warped"
    }));
    f.appendChild(svgEl("feGaussianBlur", {
        in: "warped",
        stdDeviation: blur,
        result: "soft"
    }));
    f.appendChild(svgEl("feColorMatrix", {
        in: "soft",
        type: "matrix",
        values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1.08 -0.06"
    }));
    defs.appendChild(f);
}

function addWaterDropletFilter(defs, id) {
    const f = svgEl("filter", { id, x: "-40%", y: "-40%", width: "180%", height: "180%" });
    f.appendChild(svgEl("feGaussianBlur", { in: "SourceAlpha", stdDeviation: 1.6, result: "blur" }));
    f.appendChild(svgEl("feSpecularLighting", {
        in: "blur",
        surfaceScale: 4.5,
        specularConstant: 1.15,
        specularExponent: 28,
        "lighting-color": "#f4fbff",
        result: "spec"
    })).appendChild(svgEl("feDistantLight", { azimuth: 225, elevation: 52 }));
    f.appendChild(svgEl("feComposite", { in: "spec", in2: "SourceAlpha", operator: "in", result: "specMasked" }));
    const merge = svgEl("feMerge");
    merge.appendChild(svgEl("feMergeNode", { in: "SourceGraphic" }));
    merge.appendChild(svgEl("feMergeNode", { in: "specMasked" }));
    f.appendChild(merge);
    defs.appendChild(f);
}

/* ============================================================================
 * SUN — 3 distinct photographic alternates (baked to flat GPU canvases once!)
 * ==========================================================================*/
function buildSunOverlay(stage, pfx, sideIndex, variant, seed) {
    const rand = pseudoRandom(seed + variant * 53);
    const dir = sideIndex === 0 ? 1 : -1;
    const cx = variant === 1 ? (sideIndex === 0 ? 320 : 680) : (sideIndex === 0 ? 90 : 910);
    const cy = variant === 2 ? 240 : (variant === 1 ? -40 : -15);
    const coreColors = variant === 2
        ? [["0%", "#fff6d8", "0.95"], ["18%", "#ffbd6b", "0.78"], ["42%", "#ff8442", "0.40"], ["72%", "#e85d35", "0.14"], ["100%", "#d94a28", "0"]]
        : variant === 1
            ? [["0%", "#ffffff", "0.98"], ["15%", "#fff7d6", "0.84"], ["36%", "#ffd980", "0.38"], ["68%", "#ffbe59", "0.12"], ["100%", "#ffa93a", "0"]]
            : [["0%", "#fffef0", "0.95"], ["16%", "#ffeaa0", "0.78"], ["38%", "#ffbd59", "0.34"], ["68%", "#ff9c42", "0.10"], ["100%", "#ff8a2b", "0"]];

    // Layer 1: Static wash + core
    {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
        addRadialGrad(defs, `${pfx}-sun-wash`, `${(cx / 10).toFixed(0)}%`, `${Math.max(0, cy / 10).toFixed(0)}%`, "95%",
            variant === 2
                ? [["0%", "#ffd79c", "0.42"], ["38%", "#ff9854", "0.22"], ["75%", "#f06a4a", "0.08"], ["100%", "#e05545", "0"]]
                : [["0%", "#fff1c9", "0.38"], ["42%", "#ffca72", "0.15"], ["100%", "#ff9e4a", "0"]]
        );
        addRadialGrad(defs, `${pfx}-sun-core`, "50%", "50%", "50%", coreColors);
        svg.appendChild(svgEl("rect", { x: 0, y: 0, width: 1000, height: 1000, fill: `url(#${pfx}-sun-wash)` }));
        svg.appendChild(svgEl("circle", { cx, cy: cy + 20, r: 170, fill: `url(#${pfx}-sun-core)` }));
        stage.appendChild(createBakedLayerCanvas(`sun-base:${sideIndex}:${variant}`, svg, 640, 640));
    }

    // Layer 2: Volumetric god rays split into 2 softly breathing baked layers (0 blur per frame!)
    const angles = variant === 2
        ? [-8, 2, 12, 22, 34, 48]
        : variant === 1
            ? [18, 34, 50, 66, 82, 98, 114]
            : [8, 20, 33, 46, 60, 74, 86];

    [0, 1].forEach((groupParity) => {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
        addBlurFilter(defs, `${pfx}-ray-blur`, variant === 1 ? 22 : 17);
        addLinearGrad(defs, `${pfx}-ray-grad`, `${cx}`, `${cy}`, `${cx + dir * 760}`, `${variant === 2 ? 780 : 980}`, [
            ["0%", variant === 2 ? "#ffe8b0" : "#fff8d6", "0.56"],
            ["26%", variant === 2 ? "#ffad61" : "#ffe296", "0.30"],
            ["64%", variant === 2 ? "#ff7d47" : "#ffc46b", "0.10"],
            ["100%", "#ff9c4a", "0"]
        ]);
        addLinearGrad(defs, `${pfx}-ray-soft`, `${cx}`, `${cy}`, `${cx + dir * 580}`, "860", [
            ["0%", "#fffdf2", "0.42"],
            ["45%", "#ffd980", "0.16"],
            ["100%", "#ffba5c", "0"]
        ]);
        const rayGroup = svgEl("g", { filter: `url(#${pfx}-ray-blur)` });
        angles.forEach((deg, i) => {
            if (i % 2 !== groupParity) return;
            const baseAngle = sideIndex === 0 ? deg : 180 - deg;
            const spread = i % 2 === 0 ? 7.2 : 3.6;
            const len = i % 2 === 0 ? 1360 : 1120;
            const r1 = ((baseAngle - spread) * Math.PI) / 180;
            const r2 = ((baseAngle + spread) * Math.PI) / 180;
            const x1 = cx + Math.cos(r1) * 16;
            const y1 = cy + Math.sin(r1) * 16;
            const x2 = cx + Math.cos(r1) * len;
            const y2 = cy + Math.sin(r1) * len;
            const x3 = cx + Math.cos(r2) * len;
            const y3 = cy + Math.sin(r2) * len;
            const x4 = cx + Math.cos(r2) * 16;
            const y4 = cy + Math.sin(r2) * 16;
            rayGroup.appendChild(svgEl("polygon", {
                points: `${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${x3.toFixed(1)},${y3.toFixed(1)} ${x4.toFixed(1)},${y4.toFixed(1)}`,
                fill: `url(#${pfx}-${i % 2 === 0 ? "ray-grad" : "ray-soft"})`
            }));
        });
        svg.appendChild(rayGroup);
        stage.appendChild(createBakedLayerCanvas(
            `sun-rays:${sideIndex}:${variant}:${groupParity}`,
            svg, 640, 640,
            "wx-layer-full wx-sun-ray",
            `animation-duration: ${groupParity === 0 ? "6.8s" : "8.9s"}; animation-delay: ${groupParity === 0 ? "0s" : "-3.4s"};`
        ));
    });

    // Layer 3: Radiant solar corona bloom (baked)
    {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
        addBlurFilter(defs, `${pfx}-core-blur`, 32);
        addRadialGrad(defs, `${pfx}-sun-core`, "50%", "50%", "50%", coreColors);
        svg.appendChild(svgEl("circle", {
            cx, cy: cy + 32, r: variant === 1 ? 470 : 420,
            fill: `url(#${pfx}-sun-core)`,
            filter: `url(#${pfx}-core-blur)`
        }));
        stage.appendChild(createBakedLayerCanvas(`sun-corona:${sideIndex}:${variant}`, svg, 640, 640, "wx-layer-full wx-sun-corona"));
    }

    // Layer 4: Optical lens-flare orbs (baked)
    {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
        addBlurFilter(defs, `${pfx}-flare-blur`, 6);
        addRadialGrad(defs, `${pfx}-flare-warm`, "50%", "50%", "50%", [
            ["0%", "#fff4ca", "0.38"], ["60%", "#ffd074", "0.14"], ["100%", "#ffae42", "0"]
        ]);
        addRadialGrad(defs, `${pfx}-flare-cool`, "50%", "50%", "50%", [
            ["0%", "#c8f8ff", "0.24"], ["68%", "#8be8ff", "0.10"], ["100%", "#60d8ff", "0"]
        ]);
        const flareGroup = svgEl("g", { filter: `url(#${pfx}-flare-blur)` });
        [
            { t: 0.30, r: variant === 1 ? 34 : 26, cool: false },
            { t: 0.48, r: variant === 1 ? 64 : 50, cool: true },
            { t: 0.64, r: 20, cool: false },
            { t: 0.78, r: 44, cool: true }
        ].forEach((fl) => {
            const fx = cx + dir * fl.t * (variant === 1 ? 420 : 620);
            const fy = Math.max(40, cy) + fl.t * 680;
            flareGroup.appendChild(svgEl("circle", { cx: fx.toFixed(1), cy: fy.toFixed(1), r: fl.r, fill: `url(#${pfx}-${fl.cool ? "flare-cool" : "flare-warm"})` }));
            if (variant === 1 && fl.cool) {
                flareGroup.appendChild(svgEl("circle", {
                    cx: fx.toFixed(1), cy: fy.toFixed(1), r: fl.r * 1.18,
                    fill: "none", stroke: "rgba(255, 224, 150, 0.28)", "stroke-width": "3"
                }));
            }
        });
        svg.appendChild(flareGroup);
        stage.appendChild(createBakedLayerCanvas(`sun-flare:${sideIndex}:${variant}`, svg, 640, 640, "wx-layer-full wx-flare-group"));
    }

    // Layer 5: Floating warm dust/pollen motes (pure CSS radial dots — zero SVG!)
    if (variant !== 1) {
        const moteCount = variant === 2 ? 20 : 12;
        for (let i = 0; i < moteCount; i++) {
            const mx = rand() * 96;
            const my = rand() * 94;
            const sz = (0.4 + rand() * 0.9).toFixed(2);
            const dur = (7 + rand() * 7).toFixed(1);
            const delay = (-rand() * Number(dur)).toFixed(1);
            const color = variant === 2 ? "rgba(255, 220, 155, 0.48)" : "rgba(255, 248, 208, 0.42)";
            stage.appendChild(htmlEl(
                "div",
                "wx-sun-mote",
                `left:${mx.toFixed(1)}%;top:${my.toFixed(1)}%;width:${sz}%;aspect-ratio:1;border-radius:50%;background:${color};animation-duration:${dur}s;animation-delay:${delay}s;`
            ));
        }
    }
}

/* ============================================================================
 * TIME-OF-DAY ATMOSPHERIC LAYERS — Clear Night (stars + moonlight) & Dawn/Dusk amber
 * ==========================================================================*/
function buildNightSkyOverlay(stage, pfx, sideIndex, variant, seed) {
    const rand = pseudoRandom(seed + variant * 89 + 4129);
    const moonX = sideIndex === 0 ? (variant === 1 ? 26 : 18) : (variant === 1 ? 74 : 82);
    const moonY = variant === 2 ? 20 : 16;

    // 1. Subtle deep-indigo night sky veil (multiply — keeps lower photo & text fully crisp)
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-night-veil",
        "mix-blend-mode:multiply;background:linear-gradient(180deg, rgba(16, 28, 58, 0.38) 0%, rgba(16, 28, 58, 0.18) 54%, rgba(14, 22, 44, 0.04) 100%);"
    ));

    // 2. Soft ambient moonlight wash across the sky (stretching a soft wash looks natural)
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-moon-wash",
        `mix-blend-mode:screen;background:radial-gradient(65% 58% at ${moonX}% ${moonY}%, rgba(208, 228, 255, 0.22) 0%, rgba(132, 170, 224, 0.10) 42%, rgba(62, 92, 146, 0) 100%);`
    ));

    // 3. Aspect-ratio-locked square moon orb + halo (ALWAYS a crisp perfect circle at any viewport ratio!)
    const moonWrap = htmlEl(
        "div",
        "wx-moon-orb",
        `left:${moonX}%;top:${moonY}%;width:${variant === 2 ? 22 : 25}vmin;`
    );
    const moonSvg = svgEl("svg", {
        xmlns: SVG_NS,
        viewBox: "0 0 200 200",
        class: "wx-moon-svg",
        "aria-hidden": "true"
    });
    const mDefs = svgEl("defs");
    addRadialGrad(mDefs, `${pfx}-m-halo`, "50%", "50%", "50%", [
        ["0%", "#eef5ff", "0.62"],
        ["26%", "#c8ddff", "0.28"],
        ["62%", "#85abdf", "0.08"],
        ["100%", "#5c80b8", "0"]
    ]);
    addRadialGrad(mDefs, `${pfx}-m-disc`, "42%", "38%", "56%", [
        ["0%", "#ffffff", "0.94"],
        ["68%", "#e2ecff", "0.84"],
        ["100%", "#b9cff0", "0.72"]
    ]);
    moonSvg.appendChild(mDefs);
    moonSvg.appendChild(svgEl("circle", { cx: 100, cy: 100, r: 96, fill: `url(#${pfx}-m-halo)` }));
    moonSvg.appendChild(svgEl("circle", { cx: 100, cy: 100, r: variant === 2 ? 19 : 22, fill: `url(#${pfx}-m-disc)` }));
    moonWrap.appendChild(moonSvg);
    stage.appendChild(moonWrap);

    // 4. Subtle twinkling starfield in the upper 62% (pure GPU opacity animations!)
    const starCount = variant === 1 ? 26 : 20;
    for (let i = 0; i < starCount; i++) {
        const sx = 4 + rand() * 92;
        const sy = 3 + rand() * 58;
        const dx = sx - moonX;
        const dy = sy - moonY;
        if (Math.hypot(dx, dy) < 9) continue;

        const isGlint = i % 9 === 0;
        const sizePx = isGlint ? (3.8 + rand() * 1.8) : (1.5 + rand() * 1.9);
        const dur = (3.0 + rand() * 4.0).toFixed(2);
        const delay = (-rand() * Number(dur)).toFixed(2);
        const minOp = (0.14 + rand() * 0.18).toFixed(2);
        const maxOp = (0.58 + rand() * 0.28).toFixed(2);
        const tint = i % 5 === 0 ? "rgba(210, 230, 255, 0.9)" : (i % 7 === 0 ? "rgba(255, 243, 214, 0.85)" : "rgba(245, 250, 255, 0.9)");

        stage.appendChild(htmlEl(
            "div",
            `wx-night-star${isGlint ? " is-glint" : ""}`,
            `left:${sx.toFixed(1)}%;top:${sy.toFixed(1)}%;width:${sizePx.toFixed(1)}px;height:${sizePx.toFixed(1)}px;background:${tint};--star-min:${minOp};--star-max:${maxOp};animation-duration:${dur}s;animation-delay:${delay}s;`
        ));
    }
}

function appendGoldenHourTint(stage, sideIndex, timeOfDay) {
    const isDawn = timeOfDay === "dawn";
    const originX = sideIndex === 0 ? "18%" : "82%";
    // Subtle dimming twilight glaze so dawn/dusk feel noticeably softer & dimmer than midday sun!
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-golden-dim",
        `mix-blend-mode:multiply;background:linear-gradient(180deg, ${isDawn ? "rgba(46, 36, 68, 0.26)" : "rgba(58, 30, 48, 0.30)"} 0%, ${isDawn ? "rgba(110, 68, 52, 0.14)" : "rgba(128, 62, 36, 0.16)"} 56%, rgba(40, 24, 28, 0.08) 100%);`
    ));
    // Gentle warm amber tint without brightening highlights above midday
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-golden-tint",
        `mix-blend-mode:soft-light;background:radial-gradient(80% 70% at ${originX} 16%, ${isDawn ? "rgba(255, 186, 134, 0.22)" : "rgba(255, 148, 82, 0.24)"} 0%, rgba(255, 160, 96, 0.06) 52%, rgba(255, 140, 66, 0) 100%);`
    ));
}

function appendAmbientSkyTimeTint(stage, timeOfDay) {
    if (timeOfDay === "night") {
        stage.appendChild(htmlEl(
            "div",
            "wx-layer-full wx-night-ambient",
            "mix-blend-mode:multiply;background:linear-gradient(180deg, rgba(16, 26, 52, 0.22) 0%, rgba(16, 26, 52, 0.08) 72%, rgba(12, 20, 40, 0.03) 100%);"
        ));
    } else if (timeOfDay === "dawn" || timeOfDay === "dusk") {
        const dim = timeOfDay === "dawn" ? "rgba(48, 36, 62, 0.16)" : "rgba(58, 34, 48, 0.18)";
        stage.appendChild(htmlEl(
            "div",
            "wx-layer-full wx-golden-ambient",
            `mix-blend-mode:multiply;background:linear-gradient(180deg, ${dim} 0%, rgba(84, 52, 40, 0.06) 65%, rgba(60, 40, 32, 0) 100%);`
        ));
    }
}

/* ============================================================================
 * EXTREME TEMPERATURE AMBIENT FEEDBACK — Frost (≤ -20°C) & Heat Mirage (≥ +40°C)
 * ==========================================================================*/
export function ensureHeatMirageFilter() {
    if (typeof document === "undefined") return null;
    let existing = document.getElementById("wx-heat-mirage-defs");
    if (existing) return existing;

    const svg = svgEl("svg", {
        id: "wx-heat-mirage-defs",
        width: "0",
        height: "0",
        "aria-hidden": "true",
        style: "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;"
    });
    const defs = svgEl("defs");
    const filter = svgEl("filter", {
        id: "wx-heat-mirage-filter",
        x: "-4%",
        y: "-4%",
        width: "108%",
        height: "108%",
        "color-interpolation-filters": "sRGB"
    });
    const turb = svgEl("feTurbulence", {
        type: "fractalNoise",
        baseFrequency: "0.007 0.040",
        numOctaves: "2",
        seed: "7",
        result: "mirageNoise"
    });
    turb.appendChild(svgEl("animate", {
        attributeName: "baseFrequency",
        values: "0.007 0.036;0.009 0.048;0.008 0.042;0.007 0.036",
        dur: "6.8s",
        repeatCount: "indefinite"
    }));
    filter.appendChild(turb);
    filter.appendChild(svgEl("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "mirageNoise",
        scale: "4.0",
        xChannelSelector: "R",
        yChannelSelector: "G"
    }));
    defs.appendChild(filter);
    svg.appendChild(defs);
    document.body.appendChild(svg);
    return svg;
}

function appendJackFrostFern(parent, x0, y0, angleRad, length, width, depth, rand) {
    if (length < 9 || depth > 3) return;
    const x1 = x0 + Math.cos(angleRad) * length;
    const y1 = y0 + Math.sin(angleRad) * length;
    const mx = (x0 + x1) * 0.5 + (rand() - 0.5) * length * 0.14;
    const my = (y0 + y1) * 0.5 + (rand() - 0.5) * length * 0.14;
    const d = `M ${x0.toFixed(1)} ${y0.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;

    // Faint cold slate shadow underneath each ice crystal needle for real 3D glass thickness
    parent.appendChild(svgEl("path", {
        d,
        fill: "none",
        stroke: depth === 0 ? "rgba(62, 112, 152, 0.30)" : "rgba(74, 128, 170, 0.22)",
        "stroke-width": (width + 1.1).toFixed(2),
        "stroke-linecap": "round",
        transform: "translate(1.4, 1.6)"
    }));
    // Crisp frosty glacier-white crystal spine
    parent.appendChild(svgEl("path", {
        d,
        fill: "none",
        stroke: depth === 0 ? "rgba(242, 251, 255, 0.78)" : (depth === 1 ? "rgba(218, 242, 255, 0.62)" : "rgba(196, 230, 252, 0.44)"),
        "stroke-width": width.toFixed(2),
        "stroke-linecap": "round"
    }));

    // Feathered lateral frost barbs along the spine (classic Jack Frost fern geometry)
    const barbs = depth === 0 ? (6 + Math.floor(rand() * 3)) : (depth === 1 ? 4 : 2);
    for (let i = 1; i <= barbs; i++) {
        const t = i / (barbs + 0.6);
        const bx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * mx + t * t * x1;
        const by = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * my + t * t * y1;
        const taper = (1 - t * 0.68);
        [-1, 1].forEach((side) => {
            if (depth >= 1 && rand() < 0.2) return;
            const bAngle = angleRad + side * (0.68 + rand() * 0.30);
            const bLen = length * (depth === 0 ? 0.42 : 0.46) * taper * (0.72 + rand() * 0.46);
            appendJackFrostFern(parent, bx, by, bAngle, bLen, Math.max(0.55, width * 0.62), depth + 1, rand);
        });
    }
}

function appendFrostShatterCrack(parent, x0, y0, dirX, dirY, rand) {
    // Draw a branching hairline ice fracture with faint dark total-internal-reflection edge + crisp specular core
    const branches = [{ x: x0, y: y0, dx: dirX, dy: dirY, segs: 4 + Math.floor(rand() * 3), width: 1.45 }];
    while (branches.length > 0) {
        const b = branches.shift();
        let cx = b.x;
        let cy = b.y;
        let d = `M ${cx.toFixed(1)} ${cy.toFixed(1)}`;
        let dx = b.dx;
        let dy = b.dy;
        for (let s = 0; s < b.segs; s++) {
            const stepLen = (24 + rand() * 36) * (b.width / 1.45);
            dx += (rand() - 0.5) * 0.52;
            dy += (rand() - 0.5) * 0.52;
            const mag = Math.hypot(dx, dy) || 1;
            dx /= mag;
            dy /= mag;
            cx += dx * stepLen;
            cy += dy * stepLen;
            d += ` L ${cx.toFixed(1)} ${cy.toFixed(1)}`;
            if (b.width > 0.65 && s > 0 && s < b.segs - 1 && rand() > 0.32) {
                const angle = Math.atan2(dy, dx) + (rand() > 0.5 ? 1 : -1) * (0.42 + rand() * 0.58);
                branches.push({
                    x: cx,
                    y: cy,
                    dx: Math.cos(angle),
                    dy: Math.sin(angle),
                    segs: Math.max(2, b.segs - s - 1),
                    width: b.width * 0.56
                });
            }
        }
        // Dark refraction thickness shadow offset slightly
        parent.appendChild(svgEl("path", {
            d,
            fill: "none",
            stroke: "rgba(20, 52, 82, 0.46)",
            "stroke-width": (b.width + 0.85).toFixed(2),
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            transform: "translate(1.2, 1.3)"
        }));
        // Soft icy bloom halo along crack
        parent.appendChild(svgEl("path", {
            d,
            fill: "none",
            stroke: "rgba(186, 228, 255, 0.28)",
            "stroke-width": (b.width + 2.4).toFixed(2),
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
        }));
        // Razor-crisp bright frozen glass edge
        parent.appendChild(svgEl("path", {
            d,
            fill: "none",
            stroke: "rgba(244, 252, 255, 0.88)",
            "stroke-width": Math.max(0.65, b.width * 0.88).toFixed(2),
            "stroke-linecap": "round",
            "stroke-linejoin": "round"
        }));
    }
}

function appendFrostVignette(stage, pfx, sideIndex, seed) {
    const rand = pseudoRandom(seed + 1907 + sideIndex * 211);

    // 1. Arctic blue-teal depth vignette (multiply — gives real optical thickness so bright ice pops!)
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-frost-depth",
        "mix-blend-mode:multiply;background:" +
            "radial-gradient(88% 82% at 50% 50%, rgba(255,255,255,0) 58%, rgba(112, 162, 206, 0.15) 84%, rgba(44, 91, 132, 0.28) 100%);"
    ));

    // 2. Soft frosted-glass corner bloom & icy blue-white haze (screen — center stays 100% clear)
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-frost-vignette",
        "mix-blend-mode:screen;background:" +
            "radial-gradient(48% 42% at 0% 0%, rgba(232, 248, 255, 0.20) 0%, rgba(164, 214, 248, 0.09) 44%, rgba(126, 188, 238, 0) 100%)," +
            "radial-gradient(48% 42% at 100% 0%, rgba(232, 248, 255, 0.20) 0%, rgba(164, 214, 248, 0.09) 44%, rgba(126, 188, 238, 0) 100%)," +
            "radial-gradient(46% 40% at 0% 100%, rgba(224, 245, 255, 0.18) 0%, rgba(154, 206, 244, 0.08) 46%, rgba(126, 188, 238, 0) 100%)," +
            "radial-gradient(46% 40% at 100% 100%, rgba(224, 245, 255, 0.18) 0%, rgba(154, 206, 244, 0.08) 46%, rgba(126, 188, 238, 0) 100%);"
    ));

    // 3. Delicate cold color-grade wash around outer perimeter (overlay — adds genuine arctic chill!)
    stage.appendChild(htmlEl(
        "div",
        "wx-layer-full wx-frost-chill",
        "mix-blend-mode:overlay;background:" +
            "radial-gradient(84% 78% at 50% 50%, rgba(180, 224, 255, 0) 52%, rgba(176, 224, 255, 0.14) 84%, rgba(226, 246, 255, 0.24) 100%);"
    ));

    // 4. Lacy SEE-THROUGH rime ice sheet: fractalNoise alpha-erodes the frost mask into natural
    //    translucent ice islands with clear glass pockets peeking right through! (baked ONCE!)
    {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 720, 720, "none");

        // Lacy organic frost texture mask with crisp see-through holes
        const maskFilter = svgEl("filter", { id: `${pfx}-frost-lace`, x: "-10%", y: "-10%", width: "120%", height: "120%", "color-interpolation-filters": "sRGB" });
        maskFilter.appendChild(svgEl("feTurbulence", {
            type: "fractalNoise",
            baseFrequency: "0.018 0.024",
            numOctaves: "5",
            seed: 17 + (seed % 47),
            result: "n1"
        }));
        // Push noise contrast hard so parts turn crystal-clear (see-through) & parts turn dense frosty white!
        maskFilter.appendChild(svgEl("feColorMatrix", {
            in: "n1",
            type: "matrix",
            values: "0 0 0 0 0.88   0 0 0 0 0.96   0 0 0 0 1.00   0 0 0 3.2 -1.25",
            result: "laceAlpha"
        }));
        // Warped displacement pass gives lacy organic hoarfrost edges
        maskFilter.appendChild(svgEl("feTurbulence", {
            type: "fractalNoise",
            baseFrequency: "0.055 0.068",
            numOctaves: "3",
            seed: 61 + (seed % 31),
            result: "n2"
        }));
        maskFilter.appendChild(svgEl("feDisplacementMap", {
            in: "laceAlpha",
            in2: "n2",
            scale: "38",
            xChannelSelector: "R",
            yChannelSelector: "G",
            result: "laceWarped"
        }));
        // Multiply by SourceAlpha (our corner/rim frost shape) so ONLY the perimeter gets frosted!
        maskFilter.appendChild(svgEl("feComposite", { in: "laceWarped", in2: "SourceAlpha", operator: "in", result: "edgeFrost" }));
        defs.appendChild(maskFilter);

        addRadialGrad(defs, `${pfx}-rim-corner`, "50%", "50%", "50%", [
            ["0%", "#ffffff", "0.96"],
            ["28%", "#e2f3ff", "0.70"],
            ["54%", "#b6dcf7", "0.34"],
            ["78%", "#8ec2ea", "0.10"],
            ["100%", "#6eaad8", "0"]
        ]);
        addLinearGrad(defs, `${pfx}-edge-l`, "0%", "0%", "100%", "0%", [
            ["0%", "#dff2ff", "0.74"], ["32%", "#c2e3fa", "0.34"], ["68%", "#9bcbed", "0.08"], ["100%", "#88bfe8", "0"]
        ]);
        addLinearGrad(defs, `${pfx}-edge-r`, "100%", "0%", "0%", "0%", [
            ["0%", "#dff2ff", "0.74"], ["32%", "#c2e3fa", "0.34"], ["68%", "#9bcbed", "0.08"], ["100%", "#88bfe8", "0"]
        ]);
        addLinearGrad(defs, `${pfx}-edge-t`, "0%", "0%", "0%", "100%", [
            ["0%", "#dff2ff", "0.68"], ["32%", "#c2e3fa", "0.30"], ["68%", "#9bcbed", "0.07"], ["100%", "#88bfe8", "0"]
        ]);
        addLinearGrad(defs, `${pfx}-edge-b`, "0%", "100%", "0%", "0%", [
            ["0%", "#dff2ff", "0.68"], ["32%", "#c2e3fa", "0.30"], ["68%", "#9bcbed", "0.07"], ["100%", "#88bfe8", "0"]
        ]);

        // Fine grainy secondary ice sheen (super subtle frosty micro-texture)
        const grainFilter = svgEl("filter", { id: `${pfx}-frost-grain`, x: "-5%", y: "-5%", width: "110%", height: "110%", "color-interpolation-filters": "sRGB" });
        grainFilter.appendChild(svgEl("feTurbulence", {
            type: "fractalNoise",
            baseFrequency: "0.14 0.16",
            numOctaves: "3",
            seed: 109 + (seed % 23),
            result: "g1"
        }));
        grainFilter.appendChild(svgEl("feColorMatrix", {
            in: "g1",
            type: "matrix",
            values: "0 0 0 0 0.80   0 0 0 0 0.93   0 0 0 0 1.00   0 0 0 1.85 -0.82",
            result: "gAlpha"
        }));
        grainFilter.appendChild(svgEl("feComposite", { in: "gAlpha", in2: "SourceAlpha", operator: "in" }));
        defs.appendChild(grainFilter);

        const laceG = svgEl("g", { filter: `url(#${pfx}-frost-lace)` });
        [
            [0, 0, 410, 310],
            [1000, 0, 410, 310],
            [0, 1000, 395, 295],
            [1000, 1000, 395, 295]
        ].forEach(([cx, cy, rx, ry]) => {
            laceG.appendChild(svgEl("ellipse", { cx, cy, rx, ry, fill: `url(#${pfx}-rim-corner)` }));
        });
        // Smoothly feathered edge gradients (zero straight inner borders!)
        laceG.appendChild(svgEl("rect", { x: 0, y: 0, width: 210, height: 1000, fill: `url(#${pfx}-edge-l)` }));
        laceG.appendChild(svgEl("rect", { x: 790, y: 0, width: 210, height: 1000, fill: `url(#${pfx}-edge-r)` }));
        laceG.appendChild(svgEl("rect", { x: 0, y: 0, width: 1000, height: 175, fill: `url(#${pfx}-edge-t)` }));
        laceG.appendChild(svgEl("rect", { x: 0, y: 825, width: 1000, height: 175, fill: `url(#${pfx}-edge-b)` }));
        svg.appendChild(laceG);

        // Micro-crystalline ice dust grain along outer corners for tactile frosted realism
        const grainG = svgEl("g", { filter: `url(#${pfx}-frost-grain)`, opacity: "0.52" });
        [
            [0, 0, 340, 255],
            [1000, 0, 340, 255],
            [0, 1000, 330, 245],
            [1000, 1000, 330, 245]
        ].forEach(([cx, cy, rx, ry]) => {
            grainG.appendChild(svgEl("ellipse", { cx, cy, rx, ry, fill: `url(#${pfx}-rim-corner)` }));
        });
        svg.appendChild(grainG);

        stage.appendChild(createBakedLayerCanvas(
            `frost-lace:${sideIndex}`,
            svg, 720, 720,
            "wx-layer-full wx-frost-lace",
            "mix-blend-mode:screen;opacity:0.46;"
        ));
    }

    // 5. Crisp Jack Frost branching fern crystals + glass shatter fractures + specular glints (baked ONCE!)
    {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 720, 720, "none");
        const warp = svgEl("filter", { id: `${pfx}-fern-warp`, x: "-5%", y: "-5%", width: "110%", height: "110%" });
        warp.appendChild(svgEl("feTurbulence", { type: "fractalNoise", baseFrequency: "0.028", numOctaves: "3", seed: 37 + sideIndex * 19, result: "fw" }));
        warp.appendChild(svgEl("feDisplacementMap", { in: "SourceGraphic", in2: "fw", scale: "9", xChannelSelector: "R", yChannelSelector: "G" }));
        defs.appendChild(warp);

        // Delicate Jack Frost fern sprigs creeping inward from ALL 4 corners
        const fernG = svgEl("g", { filter: `url(#${pfx}-fern-warp)`, opacity: "0.86" });
        // Top-left
        appendJackFrostFern(fernG, -8, -8, 0.72, 235, 1.85, 0, rand);
        appendJackFrostFern(fernG, 18, -10, 1.12, 165, 1.4, 0, rand);
        appendJackFrostFern(fernG, -10, 48, 0.36, 155, 1.35, 0, rand);
        // Top-right
        appendJackFrostFern(fernG, 1008, -8, 2.42, 230, 1.8, 0, rand);
        appendJackFrostFern(fernG, 982, -10, 1.98, 160, 1.35, 0, rand);
        appendJackFrostFern(fernG, 1010, 52, 2.78, 150, 1.3, 0, rand);
        // Bottom-left
        appendJackFrostFern(fernG, -8, 1008, -0.74, 225, 1.75, 0, rand);
        appendJackFrostFern(fernG, 36, 1010, -1.08, 155, 1.35, 0, rand);
        // Bottom-right
        appendJackFrostFern(fernG, 1008, 1008, -2.40, 225, 1.75, 0, rand);
        appendJackFrostFern(fernG, 964, 1010, -2.06, 150, 1.35, 0, rand);
        svg.appendChild(fernG);

        // Etched branching frozen window shatter fractures
        const crackG = svgEl("g", { opacity: "0.84" });
        appendFrostShatterCrack(crackG, 0, 24, 0.86, 0.48, rand);
        appendFrostShatterCrack(crackG, 34, 0, 0.56, 0.84, rand);
        appendFrostShatterCrack(crackG, 1000, 20, -0.84, 0.54, rand);
        appendFrostShatterCrack(crackG, 14, 1000, 0.80, -0.60, rand);
        appendFrostShatterCrack(crackG, 986, 1000, -0.74, -0.68, rand);
        svg.appendChild(crackG);

        // Radial scatter near frosted corners (no rectangular box cutoff!)
        const glintG = svgEl("g");
        for (let i = 0; i < 64; i++) {
            const corner = i % 4;
            const cx0 = (corner === 0 || corner === 2) ? 0 : 1000;
            const cy0 = (corner === 0 || corner === 1) ? 0 : 1000;
            const ang = (corner === 0 ? 0 : corner === 1 ? 0.5 : corner === 2 ? 1.5 : 1.0) * Math.PI + rand() * (Math.PI * 0.5);
            const dist = Math.pow(rand(), 0.75) * 310;
            const fx = Math.max(2, Math.min(998, cx0 + Math.cos(ang) * dist));
            const fy = Math.max(2, Math.min(998, cy0 + Math.sin(ang) * dist * 0.85));
            const fade = Math.max(0.15, 1 - dist / 330);
            const r = 0.7 + rand() * 1.65;
            glintG.appendChild(svgEl("circle", {
                cx: fx.toFixed(1),
                cy: fy.toFixed(1),
                r: r.toFixed(2),
                fill: i % 3 === 0 ? `rgba(255, 255, 255, ${(0.88 * fade).toFixed(2)})` : `rgba(216, 242, 255, ${((0.38 + rand() * 0.48) * fade).toFixed(2)})`
            }));
            if (i % 11 === 0) {
                const arm = 5.5 + rand() * 4.5;
                glintG.appendChild(svgEl("path", {
                    d: `M ${(fx - arm).toFixed(1)} ${fy.toFixed(1)} L ${(fx + arm).toFixed(1)} ${fy.toFixed(1)} M ${fx.toFixed(1)} ${(fy - arm).toFixed(1)} L ${fx.toFixed(1)} ${(fy + arm).toFixed(1)}`,
                    stroke: `rgba(244, 252, 255, ${(0.82 * fade).toFixed(2)})`,
                    "stroke-width": "0.9",
                    "stroke-linecap": "round"
                }));
            }
        }
        svg.appendChild(glintG);

        stage.appendChild(createBakedLayerCanvas(
            `frost-crystals-ultra:${sideIndex}`,
            svg, 720, 720,
            "wx-layer-full wx-frost-crystals",
            "mix-blend-mode:screen;opacity:0.56;"
        ));
    }
}

function appendHeatHaze(stage) {
    // Ultra-subtle almost-colorless horizon shimmer (no orange tint!)
    ensureHeatMirageFilter();
    stage.appendChild(htmlEl(
        "div",
        "wx-heat-horizon",
        "mix-blend-mode:screen;background:linear-gradient(0deg, rgba(255, 252, 242, 0.06) 0%, rgba(255, 250, 236, 0.025) 42%, rgba(255, 250, 236, 0) 100%);"
    ));
}

/* ============================================================================
 * CLOUDS — 3 fluffy volumetric overlays × 4 subtle cluster shapes,
 * BAKED ONCE to flat RGBA canvases (ZERO live feTurbulence/feDisplacementMap per frame!)
 * ==========================================================================*/
function registerCloudPalettes(defs, pfx, palette) {
    if (palette === "rain") {
        addRadialGrad(defs, `${pfx}-rain-base`, "50%", "68%", "56%", [["0%", "#1b2430", "0.96"], ["55%", "#263344", "0.82"], ["100%", "#324154", "0"]], "45%", "32%");
        addRadialGrad(defs, `${pfx}-rain-body`, "44%", "26%", "66%", [["0%", "#8a9cb0", "0.92"], ["42%", "#4f5f73", "0.90"], ["80%", "#283444", "0.78"], ["100%", "#1d2633", "0"]], "38%", "20%");
        addRadialGrad(defs, `${pfx}-rain-shadow`, "52%", "64%", "56%", [["0%", "#141d28", "0.85"], ["65%", "#1d2836", "0.42"], ["100%", "#1d2836", "0"]]);
        addRadialGrad(defs, `${pfx}-rain-crown`, "40%", "22%", "60%", [["0%", "#e2eeff", "0.62"], ["50%", "#a8bdd4", "0.24"], ["100%", "#88a0bc", "0"]]);
    } else if (palette === "snow") {
        addRadialGrad(defs, `${pfx}-snow-base`, "50%", "66%", "56%", [["0%", "#8da5bc", "0.88"], ["60%", "#adc2d4", "0.62"], ["100%", "#c8d9e8", "0"]]);
        addRadialGrad(defs, `${pfx}-snow-body`, "44%", "26%", "66%", [["0%", "#ffffff", "0.95"], ["48%", "#d9e6f2", "0.86"], ["82%", "#a8bdd0", "0.64"], ["100%", "#95adc2", "0"]], "38%", "20%");
        addRadialGrad(defs, `${pfx}-snow-shadow`, "50%", "62%", "56%", [["0%", "#6e88a3", "0.62"], ["65%", "#8da6bf", "0.24"], ["100%", "#8da6bf", "0"]]);
        addRadialGrad(defs, `${pfx}-snow-crown`, "40%", "22%", "60%", [["0%", "#ffffff", "0.82"], ["55%", "#ebf4fc", "0.34"], ["100%", "#d8e9f8", "0"]]);
    } else if (palette === "pearl") {
        addRadialGrad(defs, `${pfx}-pearl-base`, "50%", "68%", "56%", [["0%", "#7e95ab", "0.78"], ["58%", "#a7bacd", "0.52"], ["100%", "#cad9e8", "0"]]);
        addRadialGrad(defs, `${pfx}-pearl-body`, "42%", "22%", "68%", [["0%", "#f7fbff", "0.94"], ["46%", "#dce7f2", "0.86"], ["78%", "#a4b8cc", "0.62"], ["100%", "#8ca2b8", "0"]], "36%", "18%");
        addRadialGrad(defs, `${pfx}-pearl-shadow`, "52%", "66%", "56%", [["0%", "#627a92", "0.52"], ["65%", "#849bb2", "0.22"], ["100%", "#849bb2", "0"]]);
        addRadialGrad(defs, `${pfx}-pearl-crown`, "38%", "18%", "56%", [["0%", "#ffffff", "0.92"], ["48%", "#e9f2fc", "0.42"], ["100%", "#d5e5f5", "0"]]);
    } else if (palette === "moody") {
        addRadialGrad(defs, `${pfx}-moody-base`, "50%", "68%", "56%", [["0%", "#3b4b5c", "0.92"], ["58%", "#56687b", "0.72"], ["100%", "#708396", "0"]]);
        addRadialGrad(defs, `${pfx}-moody-body`, "42%", "22%", "68%", [["0%", "#f5f8fc", "0.94"], ["36%", "#b8c7d6", "0.88"], ["72%", "#627387", "0.76"], ["100%", "#445466", "0"]], "35%", "16%");
        addRadialGrad(defs, `${pfx}-moody-shadow`, "50%", "64%", "56%", [["0%", "#2c3a4a", "0.76"], ["65%", "#465668", "0.32"], ["100%", "#465668", "0"]]);
        addRadialGrad(defs, `${pfx}-moody-crown`, "38%", "20%", "58%", [["0%", "#ffffff", "0.92"], ["48%", "#e6eff8", "0.42"], ["100%", "#ccdbe8", "0"]]);
    } else {
        addRadialGrad(defs, `${pfx}-cumulus-base`, "50%", "68%", "56%", [["0%", "#8ca1b8", "0.80"], ["58%", "#adbfd1", "0.52"], ["100%", "#c8d7e6", "0"]]);
        addRadialGrad(defs, `${pfx}-cumulus-body`, "42%", "22%", "68%", [["0%", "#fffef9", "0.96"], ["44%", "#edf2f7", "0.88"], ["76%", "#b4c5d6", "0.66"], ["100%", "#95a9bd", "0"]], "36%", "16%");
        addRadialGrad(defs, `${pfx}-cumulus-shadow`, "52%", "66%", "56%", [["0%", "#6e849c", "0.58"], ["65%", "#8da2b8", "0.24"], ["100%", "#8da2b8", "0"]]);
        addRadialGrad(defs, `${pfx}-cumulus-crown`, "36%", "18%", "56%", [["0%", "#fffdf7", "0.94"], ["46%", "#f6f9fc", "0.44"], ["100%", "#e3edf7", "0"]]);
    }
}

function createBakedCloudSprite(palette, shapeStyle, layerIdx, puffs) {
    // Generous transparent bleed padding so displacement (scale up to 68) + blur (stdDev up to 6.5)
    // never clip against the cached canvas bounds.
    const padX = 160;
    const padY = 90;
    const w = 380;
    const h = 148;
    const vbW = w + padX * 2;
    const vbH = h + padY * 2;
    const cacheKey = `cloud:${palette}:s${shapeStyle}:l${layerIdx}:p${puffs}`;
    const rand = pseudoRandom(shapeStyle * 197 + layerIdx * 53 + puffs * 13 + (palette.charCodeAt(0) * 31));

    const { svg, defs } = makeStandaloneSvg(`0 0 ${vbW} ${vbH}`, Math.round(vbW * 0.72), Math.round(vbH * 0.72), "xMidYMid meet");
    registerCloudPalettes(defs, "c", palette);

    const filterOpts = layerIdx === 0
        ? { freq: "0.009 0.018", octaves: 4, scale: 68, blur: 6.5, seed: 11 + shapeStyle * 7 }
        : (layerIdx === 1
            ? { freq: "0.014 0.025", octaves: 4, scale: 56, blur: 3.0, seed: 29 + shapeStyle * 7 }
            : { freq: "0.019 0.032", octaves: 4, scale: 48, blur: 1.8, seed: 53 + shapeStyle * 7 });
    addCloudVaporFilter(defs, "cv", filterOpts);

    const outer = svgEl("g", { filter: "url(#cv)", transform: `translate(${padX} ${padY})` });

    const baseWidthRatio = shapeStyle === 1 ? 0.48 : (shapeStyle === 3 ? 0.36 : 0.42);
    const baseY = h * (shapeStyle === 1 ? 0.78 : (shapeStyle === 2 ? 0.75 : 0.72));
    outer.appendChild(svgEl("ellipse", {
        cx: (w * 0.50).toFixed(1),
        cy: (baseY + 6).toFixed(1),
        rx: (w * baseWidthRatio).toFixed(1),
        ry: (h * (shapeStyle === 1 ? 0.19 : 0.24)).toFixed(1),
        fill: `url(#c-${palette}-base)`
    }));

    const puffCoords = [];
    for (let i = 0; i < puffs; i++) {
        const t = puffs === 1 ? 0.5 : i / (puffs - 1);
        let arch;
        if (shapeStyle === 1) {
            arch = 0.45 + 0.30 * Math.sin(t * Math.PI) + (rand() - 0.5) * 0.18;
        } else if (shapeStyle === 2) {
            arch = Math.pow(Math.sin(t * Math.PI), 0.75) * (0.4 + 0.95 * Math.pow(t, 1.1));
        } else if (shapeStyle === 3) {
            arch = Math.pow(Math.sin(t * Math.PI), 0.55) * 0.92;
        } else {
            arch = Math.sin(t * Math.PI);
        }

        const span = shapeStyle === 3 ? 0.56 : (shapeStyle === 1 ? 0.80 : 0.72);
        const startT = (1 - span) / 2;
        const cx = w * (startT + t * span) + (rand() - 0.5) * w * 0.08;
        const rx = w * (0.13 + Math.min(1, arch) * 0.11 + rand() * 0.05);
        const ry = h * (0.22 + Math.min(1.15, arch) * (shapeStyle === 2 ? 0.30 : 0.24) + rand() * 0.08);
        const cy = baseY - ry * (0.48 + Math.min(1.1, arch) * 0.36) + (rand() - 0.5) * h * 0.08;
        puffCoords.push({ cx, cy, rx, ry });

        outer.appendChild(svgEl("ellipse", {
            cx: cx.toFixed(1), cy: cy.toFixed(1), rx: rx.toFixed(1), ry: ry.toFixed(1),
            fill: `url(#c-${palette}-body)`
        }));
    }

    const shadowG = svgEl("g", {
        style: "mix-blend-mode: multiply",
        opacity: palette === "rain" ? "0.62" : (palette === "snow" ? "0.34" : "0.42")
    });
    for (let i = 1; i < puffCoords.length - 1; i++) {
        const p = puffCoords[i];
        shadowG.appendChild(svgEl("ellipse", {
            cx: (p.cx + 5).toFixed(1), cy: (baseY - p.ry * 0.08 + 6).toFixed(1),
            rx: (p.rx * 0.86).toFixed(1), ry: (p.ry * 0.42).toFixed(1),
            fill: `url(#c-${palette}-shadow)`
        }));
    }
    outer.appendChild(shadowG);

    const litG = svgEl("g", {
        style: "mix-blend-mode: screen",
        opacity: palette === "rain" ? "0.36" : (palette === "moody" ? "0.72" : "0.86")
    });
    for (let i = 0; i < puffCoords.length; i++) {
        const p = puffCoords[i];
        litG.appendChild(svgEl("ellipse", {
            cx: (p.cx - p.rx * 0.14).toFixed(1), cy: (p.cy - p.ry * 0.24).toFixed(1),
            rx: (p.rx * 0.72).toFixed(1), ry: (p.ry * 0.56).toFixed(1),
            fill: `url(#c-${palette}-crown)`
        }));
    }
    outer.appendChild(litG);
    svg.appendChild(outer);

    return { cacheKey, svg, width: Math.round(vbW * 0.72), height: Math.round(vbH * 0.72), vbW, vbH, padX, padY };
}

function appendRealisticClouds(stage, count, tone, variant, seed) {
    const rand = pseudoRandom(seed + variant * 71);
    const palette = tone === "rain"
        ? "rain"
        : (tone === "snow" ? "snow" : (variant === 2 ? "moody" : (variant === 1 ? "pearl" : "cumulus")));

    // Extra percentage margin beyond each sprite's full padded canvas width so leading/trailing
    // edges (including subpixel rounding & DPR scaling) are always strictly outside the panel.
    const EDGE_MARGIN_PCT = 4;

    if (tone === "clouds") {
        const isMoody = palette === "moody";
        const isPearl = palette === "pearl";
        const topColor = isMoody ? "rgba(86, 104, 124, 0.38)" : (isPearl ? "rgba(194, 214, 232, 0.30)" : "rgba(207, 226, 245, 0.26)");
        stage.appendChild(htmlEl(
            "div",
            "wx-layer-full",
            `background:linear-gradient(180deg, ${topColor} 0%, rgba(220,235,248,0.10) 55%, rgba(220,235,248,0) 100%);`
        ));

        const shadowAlpha = isMoody ? "0.24" : (isPearl ? "0.16" : "0.14");
        const veilWPct = 100;
        const veilStartPct = -(veilWPct + EDGE_MARGIN_PCT);
        const veilEndPct = 100 + EDGE_MARGIN_PCT;
        const veilDur = 38 * ((veilEndPct - veilStartPct) / 170);
        stage.appendChild(htmlEl(
            "div",
            "wx-cloud-lane wx-cloud",
            `top:24%;height:56%;width:100%;mix-blend-mode:multiply;--wx-start-x:${veilStartPct}%;--wx-end-x:${veilEndPct}%;animation-duration:${veilDur.toFixed(2)}s;animation-delay:${-(veilDur * 0.35).toFixed(2)}s;background:radial-gradient(46% 48% at 50% 50%, rgba(22,36,51,${shadowAlpha}) 0%, rgba(22,36,51,0) 100%);`
        ));
    }

    const total = palette === "moody" ? Math.max(6, count + 2) : (palette === "pearl" ? Math.max(5, count + 1) : count);
    // Append far -> mid -> near for true painter's depth order.
    // Negative staggered delays pre-populate the sky at round start, while --wx-start-x /
    // --wx-end-x guarantee every subsequent loop enters and exits strictly off-screen.
    for (let targetLayer = 0; targetLayer < 3; targetLayer++) {
        const layerOpacity = targetLayer === 0 ? (tone === "clouds" ? 0.78 : 0.90) : (targetLayer === 1 ? 0.94 : 0.98);
        const layerIndices = [];
        for (let i = 0; i < total; i++) {
            if (i % 3 === targetLayer) layerIndices.push(i);
        }
        const layerCount = layerIndices.length;

        layerIndices.forEach((i, slotIdx) => {
            const scaleBase = palette === "moody" ? 1.55 : (palette === "pearl" ? 1.18 : (targetLayer === 0 ? 1.50 : (targetLayer === 1 ? 1.24 : 1.04)));
            const scale = scaleBase + rand() * 0.60;
            const ySvg = tone === "rain" || tone === "snow"
                ? (-75 + targetLayer * 42 + rand() * 58)
                : palette === "moody"
                    ? (-45 + targetLayer * 66 + rand() * 88)
                    : (-15 + targetLayer * 88 + rand() * 98);
            const baseDur = (targetLayer === 0 ? 58 : (targetLayer === 1 ? 40 : 28)) + rand() * 18;
            const shapeStyle = (i + variant) % 4;
            const puffs = 7 + (i % 4);
            const spec = createBakedCloudSprite(palette, shapeStyle, targetLayer, puffs);

            const wPct = (spec.vbW * scale) / 10;
            const hPct = (spec.vbH * scale) / 10;
            const topPct = (ySvg - spec.padY * scale) / 10;

            // Exact full-width clearance: right edge starts at -EDGE_MARGIN_PCT, left edge ends at 100 + EDGE_MARGIN_PCT
            const startXPct = -(wPct + EDGE_MARGIN_PCT);
            const endXPct = 100 + EDGE_MARGIN_PCT;
            // Scale duration proportionally so drift speed feels identical to the original 170% sweep
            const dur = baseDur * ((endXPct - startXPct) / 170);
            // Spread clouds evenly across the sky on round start via negative phase offset
            const basePhase = (slotIdx + 0.35 + (targetLayer * 0.14)) / Math.max(1, layerCount);
            const jitter = (rand() - 0.5) * (0.28 / Math.max(1, layerCount));
            const phase = ((basePhase + jitter) % 1 + 1) % 1;
            const delay = -(phase * dur);

            const lane = htmlEl(
                "div",
                "wx-cloud-lane wx-cloud",
                `top:${topPct.toFixed(2)}%;height:${hPct.toFixed(2)}%;opacity:${layerOpacity};--wx-start-x:${startXPct.toFixed(2)}%;--wx-end-x:${endXPct.toFixed(2)}%;animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;animation-play-state:paused;`
            );
            const sprite = createBakedLayerCanvas(
                spec.cacheKey,
                spec.svg,
                spec.width,
                spec.height,
                "wx-cloud-sprite",
                `width:${wPct.toFixed(2)}%;height:100%;`,
                () => {
                    lane.style.animationPlayState = "running";
                }
            );
            lane.appendChild(sprite);
            stage.appendChild(lane);
        });
    }
}

/* ============================================================================
 * GLASS CONDENSATION — static mist/micro-beads baked into 1 canvas;
 * 5 droplet shapes baked into tight canvases gliding smoothly with wxGlassGlide!
 * ==========================================================================*/
const DROP_TOP_TIP = [0.56, 0.64, 0.42, 0.58, 0.46];

function dropletShapePath(variant, x, y, w, h, lean) {
    const s = lean;
    switch (variant) {
        case 1:
            return `M ${(x + s * 1.5).toFixed(1)} ${(y - h * 0.64).toFixed(1)} C ${(x + w * 0.42).toFixed(1)} ${(y - h * 0.30).toFixed(1)}, ${(x + w * 0.60).toFixed(1)} ${(y + h * 0.30).toFixed(1)}, ${x.toFixed(1)} ${(y + h * 0.56).toFixed(1)} C ${(x - w * 0.60).toFixed(1)} ${(y + h * 0.30).toFixed(1)}, ${(x - w * 0.42).toFixed(1)} ${(y - h * 0.30).toFixed(1)}, ${(x + s * 1.5).toFixed(1)} ${(y - h * 0.64).toFixed(1)} Z`;
        case 2:
            return `M ${(x - s).toFixed(1)} ${(y - h * 0.42).toFixed(1)} C ${(x + w * 0.72).toFixed(1)} ${(y - h * 0.34).toFixed(1)}, ${(x + w * 0.88).toFixed(1)} ${(y + h * 0.22).toFixed(1)}, ${x.toFixed(1)} ${(y + h * 0.48).toFixed(1)} C ${(x - w * 0.88).toFixed(1)} ${(y + h * 0.22).toFixed(1)}, ${(x - w * 0.72).toFixed(1)} ${(y - h * 0.34).toFixed(1)}, ${(x - s).toFixed(1)} ${(y - h * 0.42).toFixed(1)} Z`;
        case 3:
            return `M ${(x + s * 2.2).toFixed(1)} ${(y - h * 0.58).toFixed(1)} C ${(x + w * 0.52).toFixed(1)} ${(y - h * 0.44).toFixed(1)}, ${(x + w * 0.42).toFixed(1)} ${(y - h * 0.14).toFixed(1)}, ${(x + w * 0.72).toFixed(1)} ${(y + h * 0.04).toFixed(1)} C ${(x + w * 0.86).toFixed(1)} ${(y + h * 0.36).toFixed(1)}, ${(x + w * 0.40).toFixed(1)} ${(y + h * 0.55).toFixed(1)}, ${x.toFixed(1)} ${(y + h * 0.52).toFixed(1)} C ${(x - w * 0.74).toFixed(1)} ${(y + h * 0.30).toFixed(1)}, ${(x - w * 0.62).toFixed(1)} ${(y - h * 0.28).toFixed(1)}, ${(x + s * 2.2).toFixed(1)} ${(y - h * 0.58).toFixed(1)} Z`;
        case 4:
            return `M ${x.toFixed(1)} ${(y - h * 0.46).toFixed(1)} C ${(x + w * 0.62).toFixed(1)} ${(y - h * 0.42).toFixed(1)}, ${(x + w * 0.66).toFixed(1)} ${(y + h * 0.38).toFixed(1)}, ${x.toFixed(1)} ${(y + h * 0.46).toFixed(1)} C ${(x - w * 0.66).toFixed(1)} ${(y + h * 0.38).toFixed(1)}, ${(x - w * 0.62).toFixed(1)} ${(y - h * 0.42).toFixed(1)}, ${x.toFixed(1)} ${(y - h * 0.46).toFixed(1)} Z`;
        default:
            return `M ${(x + s).toFixed(1)} ${(y - h * 0.56).toFixed(1)} C ${(x + w * 0.54).toFixed(1)} ${(y - h * 0.24).toFixed(1)}, ${(x + w * 0.72).toFixed(1)} ${(y + h * 0.28).toFixed(1)}, ${x.toFixed(1)} ${(y + h * 0.52).toFixed(1)} C ${(x - w * 0.72).toFixed(1)} ${(y + h * 0.28).toFixed(1)}, ${(x - w * 0.54).toFixed(1)} ${(y - h * 0.24).toFixed(1)}, ${(x + s).toFixed(1)} ${(y - h * 0.56).toFixed(1)} Z`;
    }
}

function addGlassDropDefs(defs, pfx) {
    addWaterDropletFilter(defs, `${pfx}-drop-spec`);
    addBlurFilter(defs, `${pfx}-drop-shd-blur`, 2.2);
    addRadialGrad(defs, `${pfx}-drop-body-g`, "46%", "32%", "64%", [
        ["0%", "#f5fcff", "0.34"], ["38%", "#cce6f7", "0.18"], ["74%", "#3b566b", "0.32"], ["100%", "#162533", "0.52"]
    ], "36%", "22%");
    addRadialGrad(defs, `${pfx}-drop-caustic`, "50%", "66%", "46%", [
        ["0%", "#ffffff", "0.94"], ["42%", "#d8f2ff", "0.62"], ["100%", "#9dd4f5", "0"]
    ]);
    addLinearGrad(defs, `${pfx}-trail-g`, "0%", "0%", "0%", "100%", [
        ["0%", "#e8f6ff", "0"], ["52%", "#d8f0ff", "0.20"], ["88%", "#eef8ff", "0.34"], ["100%", "#ffffff", "0"]
    ]);
}

function appendDropVector(parent, pfx, { variant, bx, by, bw, bh, lean, withTrail, trailH, curveX, hasSat, satYOff, satR }) {
    if (withTrail) {
        const apexY = by - bh * DROP_TOP_TIP[variant];
        const halfEnd = Math.max(1.2, bw * 0.16);
        const trailTopX = bx + curveX * 0.6;
        parent.appendChild(svgEl("path", {
            d: `M ${(trailTopX - 0.5).toFixed(1)} ${(apexY - trailH).toFixed(1)} ` +
               `Q ${(bx + curveX - halfEnd * 0.7).toFixed(1)} ${(apexY - trailH * 0.45).toFixed(1)}, ${(bx + lean - halfEnd).toFixed(1)} ${(apexY + 1).toFixed(1)} ` +
               `Q ${(bx + lean).toFixed(1)} ${(apexY - 2.5).toFixed(1)}, ${(bx + lean + halfEnd).toFixed(1)} ${(apexY + 1).toFixed(1)} ` +
               `Q ${(bx + curveX + halfEnd * 0.7).toFixed(1)} ${(apexY - trailH * 0.45).toFixed(1)}, ${(trailTopX + 0.5).toFixed(1)} ${(apexY - trailH).toFixed(1)} Z`,
            fill: `url(#${pfx}-trail-g)`
        }));
        if (hasSat) {
            const satX = bx + curveX * 0.35;
            const satY = apexY - satYOff;
            parent.appendChild(svgEl("circle", { cx: satX.toFixed(1), cy: satY.toFixed(1), r: satR.toFixed(2), fill: `url(#${pfx}-drop-body-g)` }));
            parent.appendChild(svgEl("circle", { cx: (satX - satR * 0.3).toFixed(1), cy: (satY - satR * 0.3).toFixed(1), r: Math.max(0.5, satR * 0.28).toFixed(2), fill: "rgba(255,255,255,0.92)" }));
        }
    }

    parent.appendChild(svgEl("path", {
        d: dropletShapePath(variant, bx + 1.4, by + 3.2, bw * 1.05, bh * 1.01, lean),
        fill: "rgba(8, 16, 24, 0.44)",
        filter: `url(#${pfx}-drop-shd-blur)`,
        style: "mix-blend-mode: multiply"
    }));
    parent.appendChild(svgEl("path", {
        d: dropletShapePath(variant, bx, by, bw, bh, lean),
        fill: `url(#${pfx}-drop-body-g)`,
        stroke: "rgba(18, 30, 42, 0.38)",
        "stroke-width": "0.9",
        filter: `url(#${pfx}-drop-spec)`
    }));
    parent.appendChild(svgEl("ellipse", {
        cx: bx.toFixed(1), cy: (by + bh * (variant === 2 ? 0.20 : 0.24)).toFixed(1),
        rx: (bw * (variant === 2 ? 0.48 : 0.38)).toFixed(1), ry: (bh * (variant === 2 ? 0.14 : 0.15)).toFixed(1),
        fill: `url(#${pfx}-drop-caustic)`,
        style: "mix-blend-mode: screen"
    }));
    parent.appendChild(svgEl("ellipse", {
        cx: (bx - bw * 0.22).toFixed(1), cy: (by - bh * 0.14).toFixed(1),
        rx: (bw * 0.13).toFixed(1), ry: (bh * 0.08).toFixed(1),
        fill: "rgba(255, 255, 255, 0.96)",
        transform: `rotate(-28 ${(bx - bw * 0.22).toFixed(1)} ${(by - bh * 0.14).toFixed(1)})`
    }));
    if (variant === 3) {
        parent.appendChild(svgEl("circle", {
            cx: (bx + bw * 0.34).toFixed(1), cy: (by + bh * 0.02).toFixed(1),
            r: Math.max(1.0, bw * 0.075).toFixed(2),
            fill: "rgba(255, 255, 255, 0.86)"
        }));
    }
    parent.appendChild(svgEl("circle", {
        cx: (bx + bw * 0.22).toFixed(1), cy: (by + bh * 0.16).toFixed(1),
        r: Math.max(0.9, bw * 0.06).toFixed(1),
        fill: "rgba(255, 255, 255, 0.72)"
    }));
}

function appendRealisticGlassDroplets(stage, pfx, seed, { mistCount = 46, beadCount = 14 } = {}) {
    const rand = pseudoRandom(seed + 907);

    // 1. Soft bottom condensation mist wash (safe to stretch smoothly across full panel width)
    {
        const { svg: mistSvg, defs: mistDefs } = makeStandaloneSvg("0 0 1000 1000", 640, 640, "none");
        addBlurFilter(mistDefs, `${pfx}-mist-corner`, 28);
        addRadialGrad(mistDefs, `${pfx}-condense-edge`, "50%", "50%", "50%", [
            ["0%", "#d8ecfa", "0.22"], ["58%", "#bcd8ed", "0.08"], ["100%", "#a5c8e0", "0"]
        ]);
        const mistG = svgEl("g", { filter: `url(#${pfx}-mist-corner)` });
        mistG.appendChild(svgEl("ellipse", { cx: 140, cy: 965, rx: 360, ry: 175, fill: `url(#${pfx}-condense-edge)` }));
        mistG.appendChild(svgEl("ellipse", { cx: 880, cy: 980, rx: 330, ry: 155, fill: `url(#${pfx}-condense-edge)` }));
        mistSvg.appendChild(mistG);
        stage.appendChild(createBakedLayerCanvas(`glass-mist:${pfx}`, mistSvg, 640, 640));
    }

    // 2. Micro-droplet sprite pool (2x Retina baked, aspect-ratio-locked — ZERO horizontal stretching!)
    const microPool = [0, 1].map((v) => {
        const size = 36;
        const { svg, defs } = makeStandaloneSvg("0 0 36 36", size, size, "xMidYMid meet");
        addRadialGrad(defs, `mb-b-${v}`, "46%", "34%", "60%", [
            ["0%", "#f5fcff", "0.42"], ["42%", "#c8e4f7", "0.20"], ["78%", "#365066", "0.34"], ["100%", "#142230", "0.56"]
        ], "36%", "22%");
        addRadialGrad(defs, `mb-c-${v}`, "50%", "68%", "44%", [
            ["0%", "#ffffff", "0.95"], ["45%", "#d6f0ff", "0.58"], ["100%", "#9dd4f5", "0"]
        ]);
        const rx = v === 0 ? 11.5 : 10.2;
        const ry = v === 0 ? 12.6 : 11.8;
        // Soft drop shadow beneath glass bead
        svg.appendChild(svgEl("ellipse", { cx: 19.2, cy: 20.6, rx: rx * 1.02, ry: ry * 0.98, fill: "rgba(8, 16, 26, 0.42)" }));
        // Optical water body + crisp refraction rim
        svg.appendChild(svgEl("ellipse", { cx: 18, cy: 18, rx, ry, fill: `url(#mb-b-${v})`, stroke: "rgba(18, 34, 48, 0.42)", "stroke-width": "1.1" }));
        // Inverted sky caustic glow in bottom curve
        svg.appendChild(svgEl("ellipse", { cx: 18, cy: 18 + ry * 0.46, rx: rx * 0.56, ry: ry * 0.24, fill: `url(#mb-c-${v})` }));
        // Primary upper-left softbox specular glint
        svg.appendChild(svgEl("ellipse", { cx: 18 - rx * 0.36, cy: 18 - ry * 0.36, rx: rx * 0.22, ry: ry * 0.16, fill: "rgba(255,255,255,0.96)", transform: `rotate(-30 ${(18 - rx * 0.36).toFixed(1)} ${(18 - ry * 0.36).toFixed(1)})` }));
        // Tiny secondary bounce glint
        svg.appendChild(svgEl("circle", { cx: (18 + rx * 0.34).toFixed(1), cy: (18 + ry * 0.26).toFixed(1), r: "1.2", fill: "rgba(255,255,255,0.72)" }));
        return { cacheKey: `glass-micro:v${v}`, svg, size };
    });

    // Place crisp micro-beads with locked 1:1 aspect ratio so they're ALWAYS perfectly round
    for (let i = 0; i < mistCount; i++) {
        const cx = 2 + rand() * 96;
        const cy = 2 + rand() * 94;
        const hPct = 0.55 + rand() * 1.15;
        const spec = microPool[i % 2];
        stage.appendChild(createBakedLayerCanvas(
            spec.cacheKey,
            spec.svg, spec.size, spec.size,
            "wx-drop-sprite",
            `left:${cx.toFixed(2)}%;top:${cy.toFixed(2)}%;height:${hPct.toFixed(2)}%;width:auto;aspect-ratio:1/1;transform:translate(-50%,-50%);opacity:${(0.58 + rand() * 0.38).toFixed(2)};`
        ));
    }

    // 3. Hero static & sliding rain beads — baked at 2x resolution & LOCKED aspect ratio!
    for (let i = 0; i < beadCount; i++) {
        const variant = Math.floor(rand() * 5);
        const bx = 54 + rand() * 892;
        const by = 40 + rand() * 580;
        const sizeScale = variant === 4 ? 0.68 : (variant === 1 ? 0.92 : (variant === 2 ? 1.06 : 0.98));
        const bw = (8.5 + rand() * 9.5) * sizeScale;
        const bh = bw * (variant === 1 ? (1.58 + rand() * 0.22) : (variant === 2 ? (1.06 + rand() * 0.14) : (1.28 + rand() * 0.22)));
        const lean = (rand() - 0.5) * 1.4;
        const dur = 7.5 + rand() * 9.5;
        const delay = -rand() * dur;
        const isStatic = i % 3 === 0 || variant === 4;
        const trailH = 56 + rand() * 92;
        const curveX = (rand() - 0.5) * 10;
        const hasSat = variant === 1 || rand() > 0.58;
        const satYOff = 14 + rand() * 26;
        const satR = 1.6 + rand() * 1.5;

        if (isStatic) {
            const vbW = 56;
            const vbH = 68;
            const { svg: sSvg, defs: sDefs } = makeStandaloneSvg(`0 0 ${vbW} ${vbH}`, vbW * 2, vbH * 2, "xMidYMid meet");
            addGlassDropDefs(sDefs, "s");
            appendDropVector(sSvg, "s", {
                variant,
                bx: vbW / 2, by: vbH / 2 + 2,
                bw, bh, lean,
                withTrail: false, trailH: 0, curveX: 0, hasSat: false, satYOff: 0, satR: 0
            });
            stage.appendChild(createBakedLayerCanvas(
                `glass-static-bead:${seed}:${i}`,
                sSvg, vbW * 2, vbH * 2,
                "wx-drop-sprite",
                `left:${(bx / 10).toFixed(2)}%;top:${(by / 10).toFixed(2)}%;height:${(vbH / 10).toFixed(2)}%;width:auto;aspect-ratio:${vbW}/${vbH};transform:translate(-50%,-50%);`
            ));
        } else {
            const vbW = 72;
            const vbH = 196;
            const localBx = vbW / 2;
            const localBy = vbH - 34;
            const { svg: dSvg, defs: dDefs } = makeStandaloneSvg(`0 0 ${vbW} ${vbH}`, vbW * 2, vbH * 2, "xMidYMid meet");
            addGlassDropDefs(dDefs, "d");
            appendDropVector(dSvg, "d", {
                variant,
                bx: localBx, by: localBy,
                bw, bh, lean,
                withTrail: true,
                trailH, curveX, hasSat, satYOff, satR
            });

            const lane = htmlEl(
                "div",
                "wx-drop-lane wx-glass-drop",
                `animation-duration:${dur.toFixed(1)}s;animation-delay:${delay.toFixed(1)}s;`
            );
            lane.appendChild(createBakedLayerCanvas(
                `glass-drop:${seed}:${i}`,
                dSvg, vbW * 2, vbH * 2,
                "wx-drop-sprite",
                `left:${(bx / 10).toFixed(2)}%;top:${((by - localBy) / 10).toFixed(2)}%;height:${(vbH / 10).toFixed(2)}%;width:auto;aspect-ratio:${vbW}/${vbH};transform:translateX(-50%);`
            ));
            stage.appendChild(lane);
        }
    }
}

/* ============================================================================
 * LIGHTNING — Full-height fractal multi-arc plasma baked into 2 GPU canvases
 * ==========================================================================*/
function generateLightningPath(x1, y1, x2, y2, jitter, depth, rand) {
    if (depth <= 0) return [[x1, y1], [x2, y2]];
    const mx = (x1 + x2) / 2 + (rand() - 0.5) * jitter;
    const my = (y1 + y2) / 2 + (rand() - 0.5) * jitter * 0.22;
    const left = generateLightningPath(x1, y1, mx, my, jitter * 0.54, depth - 1, rand);
    const right = generateLightningPath(mx, my, x2, y2, jitter * 0.54, depth - 1, rand);
    return left.slice(0, -1).concat(right);
}

function pointsToPath(pts) {
    return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
}

function createBakedLightningCanvas(pfx, strikeIdx, startX, endX, seed) {
    const rand = pseudoRandom(seed + strikeIdx * 409);
    const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
    addBlurFilter(defs, `${pfx}-bolt-corona`, 16);
    addBlurFilter(defs, `${pfx}-bolt-sheath`, 4.2);
    addRadialGrad(defs, `${pfx}-flash-wash`, "50%", "20%", "85%", [
        ["0%", "#eef6ff", "0.62"], ["50%", "#a8d2ff", "0.28"], ["100%", "#6aa4e0", "0.10"]
    ]);
    addRadialGrad(defs, `${pfx}-bolt-origin`, "50%", "50%", "50%", [
        ["0%", "#ffffff", "0.95"], ["32%", "#b5dbff", "0.62"], ["70%", "#5c9ce6", "0.22"], ["100%", "#3b6eb5", "0"]
    ]);
    addRadialGrad(defs, `${pfx}-bolt-ground`, "50%", "55%", "50%", [
        ["0%", "#e8f4ff", "0.78"], ["45%", "#8ec5ff", "0.32"], ["100%", "#4e8ad0", "0"]
    ]);

    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: 1000, height: 1000, fill: `url(#${pfx}-flash-wash)` }));
    svg.appendChild(svgEl("ellipse", { cx: startX.toFixed(1), cy: 85, rx: 460, ry: 220, fill: `url(#${pfx}-bolt-origin)` }));
    svg.appendChild(svgEl("ellipse", { cx: endX.toFixed(1), cy: 990, rx: 340, ry: 170, fill: `url(#${pfx}-bolt-ground)` }));

    const trunkPts = generateLightningPath(startX, -10, endX, 1020, 185, 5, rand);
    const branchPaths = [];
    const tertiaryPaths = [];
    const branchCount = 4 + (strikeIdx % 2);
    for (let b = 0; b < branchCount; b++) {
        const idx = Math.floor((0.14 + (b / branchCount) * 0.62) * (trunkPts.length - 1));
        const [bx, by] = trunkPts[idx];
        const side = (b % 2 === 0 ? 1 : -1) * (rand() > 0.2 ? 1 : -1);
        const targetX = Math.max(20, Math.min(980, bx + side * (130 + rand() * 190)));
        const targetY = Math.min(1020, by + 180 + rand() * 340);
        const bPts = generateLightningPath(bx, by, targetX, targetY, 95, 4, rand);
        branchPaths.push(pointsToPath(bPts));
        if (bPts.length > 6) {
            const [tx, ty] = bPts[Math.floor(bPts.length * 0.42)];
            const tSide = side * (rand() > 0.4 ? 1 : -1);
            tertiaryPaths.push(pointsToPath(generateLightningPath(
                tx, ty,
                Math.max(10, Math.min(990, tx + tSide * (75 + rand() * 90))),
                Math.min(1020, ty + 100 + rand() * 160),
                48, 3, rand
            )));
        }
    }

    const trunkD = pointsToPath(trunkPts);
    const coronaG = svgEl("g", { filter: `url(#${pfx}-bolt-corona)`, fill: "none", stroke: "#6bb8ff", "stroke-linecap": "round", "stroke-linejoin": "round", opacity: "0.85" });
    coronaG.appendChild(svgEl("path", { d: trunkD, "stroke-width": "28" }));
    branchPaths.forEach((d) => coronaG.appendChild(svgEl("path", { d, "stroke-width": "13" })));
    svg.appendChild(coronaG);

    const sheathG = svgEl("g", { filter: `url(#${pfx}-bolt-sheath)`, fill: "none", stroke: "#c9e8ff", "stroke-linecap": "round", "stroke-linejoin": "round" });
    sheathG.appendChild(svgEl("path", { d: trunkD, "stroke-width": "9.5" }));
    branchPaths.forEach((d) => sheathG.appendChild(svgEl("path", { d, "stroke-width": "4.6" })));
    tertiaryPaths.forEach((d) => sheathG.appendChild(svgEl("path", { d, "stroke-width": "2.2" })));
    svg.appendChild(sheathG);

    const coreG = svgEl("g", { fill: "none", stroke: "#ffffff", "stroke-linecap": "round", "stroke-linejoin": "round" });
    coreG.appendChild(svgEl("path", { d: trunkD, "stroke-width": "2.8" }));
    branchPaths.forEach((d) => coreG.appendChild(svgEl("path", { d, "stroke-width": "1.5" })));
    tertiaryPaths.forEach((d) => coreG.appendChild(svgEl("path", { d, "stroke-width": "0.85" })));
    svg.appendChild(coreG);

    return createBakedLayerCanvas(
        `lightning:${strikeIdx}:${Math.round(startX)}:${seed}`,
        svg, 640, 640,
        `wx-layer-full ${strikeIdx === 0 ? "wx-lightning-a" : "wx-lightning-b"}`,
        "mix-blend-mode:screen;"
    );
}

/* ============================================================================
 * RAIN — 3 atmospheric alternates (zero live blur filters during animation!)
 * ==========================================================================*/
function buildRainOverlay(stage, pfx, count, thunder, variant, sideIndex, seed) {
    const rand = pseudoRandom(seed + 101 + variant * 37);

    // Pure CSS atmospheric storm wash (0 SVG!)
    const wash = variant === 2
        ? "linear-gradient(180deg, rgba(45,64,84,0.28) 0%, rgba(91,119,140,0.10) 50%, rgba(180,208,224,0.18) 100%)"
        : `linear-gradient(180deg, rgba(20,29,40,${variant === 1 ? "0.52" : "0.42"}) 0%, rgba(36,52,71,0.20) 48%, rgba(139,168,189,0.26) 100%)`;
    stage.appendChild(htmlEl("div", "wx-layer-full", `background:${wash};`));

    if (variant === 2) {
        const cx = sideIndex === 0 ? 120 : 880;
        const dir = sideIndex === 0 ? 1 : -1;
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 512, 512);
        addLinearGrad(defs, `${pfx}-shower-beam`, `${cx}`, "0", `${cx + dir * 560}`, "920", [
            ["0%", "#fff8de", "0.36"], ["50%", "#dcefff", "0.15"], ["100%", "#dcefff", "0"]
        ]);
        addBlurFilter(defs, `${pfx}-beam-blur`, 20);
        svg.appendChild(svgEl("polygon", {
            points: `${cx},0 ${cx + dir * 160},0 ${cx + dir * 740},1000 ${cx + dir * 420},1000`,
            fill: `url(#${pfx}-shower-beam)`,
            filter: `url(#${pfx}-beam-blur)`
        }));
        stage.appendChild(createBakedLayerCanvas(`shower-beam:${sideIndex}`, svg, 512, 512, "wx-layer-full wx-sun-ray", "mix-blend-mode:screen;"));
    }

    appendRealisticClouds(stage, Math.max(4, count), "rain", 0, seed);

    if (thunder) {
        const x1 = sideIndex === 0 ? 430 : 540;
        const x2 = sideIndex === 0 ? 640 : 380;
        stage.appendChild(createBakedLightningCanvas(pfx, 0, x1, Math.min(920, x1 + (rand() - 0.5) * 260), seed));
        stage.appendChild(createBakedLightningCanvas(pfx, 1, x2, Math.max(80, x2 + (rand() - 0.5) * 260), seed + 99));
    }

    // Crisp lightweight filter-free SVG rain streaks (zero blurs, zero filters — instant on GPU!)
    const rainSvg = svgEl("svg", {
        viewBox: "0 0 1000 1000",
        preserveAspectRatio: "xMidYMid slice",
        class: "wx-layer-full",
        "aria-hidden": "true"
    });
    const rDefs = svgEl("defs");
    addLinearGrad(rDefs, `${pfx}-drop-grad`, "0%", "0%", "0%", "100%", [["0%", "#d2ebff", "0"], ["52%", "#cde8ff", "0.52"], ["100%", "#ffffff", "0.92"]]);
    addLinearGrad(rDefs, `${pfx}-drop-far`, "0%", "0%", "0%", "100%", [["0%", "#c8e0f5", "0"], ["100%", "#dceeff", "0.34"]]);
    rainSvg.appendChild(rDefs);

    const slantFactor = variant === 1 ? 0.42 : (variant === 2 ? 0.10 : 0.16);
    const rainCls = variant === 1 ? "wx-raindrop-squall" : "wx-raindrop";
    const layers = variant === 2
        ? [
            { count: 32, minLen: 20, maxLen: 36, width: 1.0, minDur: 1.2, maxDur: 1.6, grad: "drop-far" },
            { count: 22, minLen: 36, maxLen: 58, width: 1.35, minDur: 0.85, maxDur: 1.15, grad: "drop-grad" }
        ]
        : [
            { count: 32, minLen: 28, maxLen: 48, width: 1.1, minDur: variant === 1 ? 0.72 : 1.08, maxDur: variant === 1 ? 0.98 : 1.48, grad: "drop-far" },
            { count: variant === 1 ? 38 : 28, minLen: 52, maxLen: 84, width: 1.7, minDur: variant === 1 ? 0.42 : 0.68, maxDur: variant === 1 ? 0.60 : 0.92, grad: "drop-grad" },
            { count: 16, minLen: 86, maxLen: 138, width: 2.35, minDur: variant === 1 ? 0.30 : 0.44, maxDur: variant === 1 ? 0.42 : 0.62, grad: "drop-grad" }
        ];

    layers.forEach((layer, li) => {
        for (let i = 0; i < layer.count; i++) {
            const x = -80 + rand() * 1240;
            const y = -180 - rand() * 360;
            const len = layer.minLen + rand() * (layer.maxLen - layer.minLen);
            const slant = len * slantFactor;
            const dur = layer.minDur + rand() * (layer.maxDur - layer.minDur);
            const delay = -rand() * dur;
            rainSvg.appendChild(svgEl("line", {
                x1: x.toFixed(1), y1: y.toFixed(1),
                x2: (x - slant).toFixed(1), y2: (y + len).toFixed(1),
                stroke: `url(#${pfx}-${layer.grad})`,
                "stroke-width": (layer.width + rand() * 0.6).toFixed(2),
                "stroke-linecap": "round",
                class: rainCls,
                style: `animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;opacity:${(0.45 + li * 0.22).toFixed(2)};`
            }));
        }
    });
    stage.appendChild(rainSvg);

    if (variant === 2) {
        appendRealisticGlassDroplets(stage, pfx, seed, { mistCount: 54, beadCount: 15 });
    } else if (variant === 0) {
        appendRealisticGlassDroplets(stage, pfx, seed + 17, { mistCount: 22, beadCount: 6 });
    }
}

/* ============================================================================
 * SNOW — Silky continuous linear vertical fall + independent horizontal sway,
 * rendered with pure CSS radial dots & 1 cached crystal sprite (ZERO live blur!)
 * ==========================================================================*/
function appendSnowNode(stage, { xPct, yPct, sizePct, fallDur, fallDelay, swayPx, swayDur, swayDelay, innerEl, isBlizzard = false }) {
    const fallWrap = htmlEl(
        "div",
        `wx-snow-lane ${isBlizzard ? "wx-snow-blizzard" : "wx-snow-fall"}`,
        `animation-duration:${fallDur.toFixed(2)}s;animation-delay:${fallDelay.toFixed(2)}s;`
    );
    if (isBlizzard) {
        innerEl.style.left = `${xPct.toFixed(2)}%`;
        innerEl.style.top = `${yPct.toFixed(2)}%`;
        innerEl.style.width = `${sizePct.toFixed(2)}%`;
        fallWrap.appendChild(innerEl);
    } else {
        const swayWrap = htmlEl(
            "div",
            "wx-snow-sway",
            `position:absolute;left:${xPct.toFixed(2)}%;top:${yPct.toFixed(2)}%;width:${sizePct.toFixed(2)}%;aspect-ratio:1;--sway-x:${swayPx.toFixed(1)}px;animation-duration:${swayDur.toFixed(2)}s;animation-delay:${swayDelay.toFixed(2)}s;`
        );
        swayWrap.appendChild(innerEl);
        fallWrap.appendChild(swayWrap);
    }
    stage.appendChild(fallWrap);
}

function buildSnowOverlay(stage, pfx, count, variant, seed) {
    const rand = pseudoRandom(seed + 211 + variant * 43);

    const wash = variant === 1
        ? "linear-gradient(180deg, rgba(200,219,237,0.34) 0%, rgba(226,239,250,0.20) 50%, rgba(237,246,252,0.32) 100%)"
        : "linear-gradient(180deg, rgba(200,219,237,0.26) 0%, rgba(220,235,248,0.08) 55%, rgba(234,244,252,0.22) 100%)";
    stage.appendChild(htmlEl("div", "wx-layer-full", `background:${wash};`));

    if (variant === 2) {
        stage.appendChild(htmlEl(
            "div",
            "wx-layer-full",
            "background:radial-gradient(72% 72% at 50% 50%, rgba(238,247,255,0) 0%, rgba(214,235,255,0.06) 72%, rgba(196,226,255,0.32) 100%);"
        ));
    }

    appendRealisticClouds(stage, Math.max(4, count), "snow", 0, seed);

    if (variant === 1) {
        for (let i = 0; i < 4; i++) {
            const topPct = 10 + i * 21;
            const dur = (4.2 + i * 0.9).toFixed(1);
            const delay = (-i * 1.4).toFixed(1);
            stage.appendChild(htmlEl(
                "div",
                "wx-cloud-lane wx-wind-streak",
                `top:${topPct}%;height:18%;animation-duration:${dur}s;animation-delay:${delay}s;background:radial-gradient(46% 48% at 50% 50%, rgba(244,250,255,0.30) 0%, rgba(244,250,255,0) 100%);`
            ));
        }
    }

    const isBlizzard = variant === 1;
    // Pure CSS radial-gradient flakes match the blurred bokeh SVG look with 0 SVG filter cost!
    const layers = [
        { count: isBlizzard ? 48 : 34, minSz: 0.40, maxSz: 0.72, minDur: isBlizzard ? 2.4 : 10.5, maxDur: isBlizzard ? 3.8 : 15.0, swayMin: 10, swayMax: 24, soft: 0 },
        { count: isBlizzard ? 34 : 24, minSz: 0.90, maxSz: 1.50, minDur: isBlizzard ? 1.8 : 7.4, maxDur: isBlizzard ? 2.8 : 10.6, swayMin: 18, swayMax: 38, soft: 1 },
        { count: isBlizzard ? 16 : 10, minSz: 2.00, maxSz: 3.20, minDur: isBlizzard ? 1.4 : 5.2, maxDur: isBlizzard ? 2.1 : 7.4, swayMin: 26, swayMax: 52, soft: 2 }
    ];

    layers.forEach((layer) => {
        const bg = layer.soft === 0
            ? "radial-gradient(circle, rgba(255,255,255,0.98) 0%, rgba(234,245,255,0.72) 55%, rgba(205,230,250,0) 100%)"
            : (layer.soft === 1
                ? "radial-gradient(circle, rgba(255,255,255,0.92) 0%, rgba(234,245,255,0.56) 44%, rgba(205,230,250,0) 100%)"
                : "radial-gradient(circle, rgba(255,255,255,0.78) 0%, rgba(234,245,255,0.34) 40%, rgba(205,230,250,0) 100%)");
        for (let i = 0; i < layer.count; i++) {
            const xPct = rand() * 110 - 5;
            const yPct = -8;
            const sizePct = layer.minSz + rand() * (layer.maxSz - layer.minSz);
            const fallDur = layer.minDur + rand() * (layer.maxDur - layer.minDur);
            const fallDelay = -rand() * fallDur;
            const swayPx = layer.swayMin + rand() * (layer.swayMax - layer.swayMin);
            const swayDur = 2.6 + rand() * 2.8;
            const swayDelay = -rand() * swayDur;

            const dot = htmlEl(
                "div",
                "",
                `${isBlizzard ? "position:absolute;aspect-ratio:1;" : "width:100%;height:100%;"}border-radius:50%;background:${bg};`
            );
            appendSnowNode(stage, { xPct, yPct, sizePct, fallDur, fallDelay, swayPx, swayDur, swayDelay, innerEl: dot, isBlizzard });
        }
    });

    // Delicate tumbling 6-point hexagonal crystal sprites baked ONCE!
    if (variant === 2) {
        const { svg: cSvg } = makeStandaloneSvg("-20 -20 40 40", 40, 40, "xMidYMid meet");
        const cg = svgEl("g", { stroke: "rgba(255,255,255,0.84)", "stroke-width": "2.2", "stroke-linecap": "round" });
        for (let a = 0; a < 3; a++) {
            const ang = (a * 60) * (Math.PI / 180);
            const dx = Math.cos(ang) * 14;
            const dy = Math.sin(ang) * 14;
            cg.appendChild(svgEl("line", { x1: (-dx).toFixed(1), y1: (-dy).toFixed(1), x2: dx.toFixed(1), y2: dy.toFixed(1) }));
        }
        cSvg.appendChild(cg);

        for (let i = 0; i < 14; i++) {
            const xPct = 4 + rand() * 92;
            const yPct = -8;
            const sizePct = 2.0 + rand() * 2.2;
            const fallDur = 7.8 + rand() * 5.8;
            const fallDelay = -rand() * fallDur;
            const swayPx = 22 + rand() * 34;
            const swayDur = 3.0 + rand() * 2.6;
            const swayDelay = -rand() * swayDur;
            const spinCanvas = createBakedLayerCanvas(
                "snow-crystal-hex",
                cSvg, 40, 40,
                "wx-snow-spin",
                `width:100%;height:100%;display:block;animation-duration:${(8 + rand() * 8).toFixed(1)}s;`
            );
            appendSnowNode(stage, { xPct, yPct, sizePct, fallDur, fallDelay, swayPx, swayDur, swayDelay, innerEl: spinCanvas });
        }
    }
}

/* ============================================================================
 * WIND — Soft ribbons baked ONCE into 2 canvases + crisp filter-free SVG
 * ==========================================================================*/
function appendWindRibbons(stage, pfx, variant, seed) {
    const rand = pseudoRandom(seed + 307 + variant * 29);

    // 1. Soft blurred wind ribbons baked into 2 staggered canvas layers
    [0, 1].forEach((parity) => {
        const { svg, defs } = makeStandaloneSvg("0 0 1000 1000", 640, 640);
        addLinearGrad(defs, `${pfx}-wind-grad`, "0%", "0%", "100%", "0%", [
            ["0%", "#ecfffb", "0"], ["26%", "#f2fffd", "0.52"], ["74%", "#e6fbf7", "0.68"], ["100%", "#ffffff", "0"]
        ]);
        addBlurFilter(defs, `${pfx}-wind-blur`, 2.2);
        const sg = svgEl("g", { filter: `url(#${pfx}-wind-blur)` });
        for (let i = 0; i < (variant === 1 ? 8 : 6); i++) {
            if (i % 2 !== parity) continue;
            const y = 90 + rand() * 820;
            const len = 180 + rand() * 260;
            const xStart = 120 + rand() * 340;
            const wave = (variant === 1 ? 26 : 14) + rand() * 22;
            const d = variant === 1 && i % 3 === 0
                ? `M ${xStart.toFixed(1)} ${y.toFixed(1)} C ${(xStart + len * 0.35).toFixed(1)} ${(y - wave * 1.4).toFixed(1)}, ${(xStart + len * 0.65).toFixed(1)} ${(y + wave).toFixed(1)}, ${(xStart + len * 0.86).toFixed(1)} ${(y - wave * 0.3).toFixed(1)} C ${(xStart + len * 0.96).toFixed(1)} ${(y - wave).toFixed(1)}, ${(xStart + len * 0.76).toFixed(1)} ${(y - wave * 1.1).toFixed(1)}, ${(xStart + len).toFixed(1)} ${(y - 8).toFixed(1)}`
                : `M ${xStart.toFixed(1)} ${y.toFixed(1)} C ${(xStart + len * 0.32).toFixed(1)} ${(y - wave).toFixed(1)}, ${(xStart + len * 0.66).toFixed(1)} ${(y + wave).toFixed(1)}, ${(xStart + len).toFixed(1)} ${(y - 10).toFixed(1)}`;
            sg.appendChild(svgEl("path", {
                d, fill: "none",
                stroke: `url(#${pfx}-wind-grad)`,
                "stroke-width": (4.0 + rand() * 4.2).toFixed(2),
                "stroke-linecap": "round"
            }));
        }
        svg.appendChild(sg);
        stage.appendChild(createBakedLayerCanvas(
            `wind-soft:${variant}:${parity}:${seed}`,
            svg, 640, 640,
            "wx-layer-full wx-wind-streak",
            `animation-duration:${parity === 0 ? "1.6s" : "2.1s"};animation-delay:${parity === 0 ? "0s" : "-0.9s"};`
        ));
    });

    // 2. Crisp unblurred ribbons + fast dust motes (filter-free SVG)
    const crispSvg = svgEl("svg", { viewBox: "0 0 1000 1000", preserveAspectRatio: "xMidYMid slice", class: "wx-layer-full", "aria-hidden": "true" });
    const cDefs = svgEl("defs");
    addLinearGrad(cDefs, `${pfx}-wind-crisp`, "0%", "0%", "100%", "0%", [
        ["0%", "#ecfffb", "0"], ["26%", "#f2fffd", "0.52"], ["74%", "#e6fbf7", "0.68"], ["100%", "#ffffff", "0"]
    ]);
    crispSvg.appendChild(cDefs);

    for (let i = 0; i < (variant === 1 ? 6 : 5); i++) {
        const y = 70 + rand() * 860;
        const len = 180 + rand() * 270;
        const wave = (variant === 1 ? 24 : 14) + rand() * 20;
        const d = `M ${(-len).toFixed(1)} ${y.toFixed(1)} C ${(-len * 0.68).toFixed(1)} ${(y - wave).toFixed(1)}, ${(-len * 0.34).toFixed(1)} ${(y + wave).toFixed(1)}, 0 ${(y - 10).toFixed(1)}`;
        const dur = (variant === 1 ? 0.92 : 1.18) + rand() * 0.85;
        const delay = -rand() * dur;
        crispSvg.appendChild(svgEl("path", {
            d, fill: "none",
            stroke: `url(#${pfx}-wind-crisp)`,
            "stroke-width": (1.6 + rand() * 1.4).toFixed(2),
            "stroke-linecap": "round",
            class: "wx-wind-svg-streak",
            style: `animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;`
        }));
    }
    for (let i = 0; i < (variant === 1 ? 16 : 10); i++) {
        const cy = 60 + rand() * 880;
        const dur = 0.82 + rand() * 0.78;
        const delay = -rand() * dur;
        crispSvg.appendChild(svgEl(variant === 1 && i % 3 === 0 ? "ellipse" : "circle",
            variant === 1 && i % 3 === 0
                ? { cx: -20, cy: cy.toFixed(1), rx: (4 + rand() * 4).toFixed(1), ry: (1.8 + rand() * 1.8).toFixed(1), fill: "rgba(225,245,232,0.50)", class: "wx-wind-svg-streak", style: `animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;` }
                : { cx: -20, cy: cy.toFixed(1), r: (1.4 + rand() * 2.2).toFixed(1), fill: "rgba(240,255,252,0.45)", class: "wx-wind-svg-streak", style: `animation-duration:${dur.toFixed(2)}s;animation-delay:${delay.toFixed(2)}s;` }
        ));
    }
    stage.appendChild(crispSvg);
}

export function createWeatherOverlays({ leftEl, rightEl, enabled = true, allowRightExtreme = false }) {
    const containers = [leftEl, rightEl];
    const lastKeys = ["", ""];
    let isEnabled = Boolean(enabled);

    function renderSide(index, condition, variantSeed = "", meta = null) {
        const container = containers[index];
        if (!container) return;

        const timeOfDay = meta?.timeOfDay && ["dawn", "day", "dusk", "night"].includes(meta.timeOfDay)
            ? meta.timeOfDay
            : "day";
        const rawExtreme = (index === 1 && !allowRightExtreme)
            ? "none"
            : (meta && typeof meta.tempC === "number" && Number.isFinite(meta.tempC)
                ? classifyExtremeTemp(meta.tempC)
                : "none");
        // No heatwave shimmering at night
        const extremeTemp = (rawExtreme === "heat" && timeOfDay === "night") ? "none" : rawExtreme;

        if (!isEnabled || (!condition && extremeTemp === "none")) {
            if (lastKeys[index] !== "off") {
                container.textContent = "";
                container.hidden = true;
                container.removeAttribute("data-wx-sky");
                container.removeAttribute("data-wx-tod");
                container.removeAttribute("data-wx-temp");
                container.parentElement?.classList.remove("is-heat-mirage");
                lastKeys[index] = "off";
            }
            return;
        }

        const cls = condition
            ? classifyWeatherCondition(condition)
            : { sky: "none", cloudsDensity: 0, windy: false, thunder: false };
        const skyVariant = pickWeatherVariant(`${variantSeed}:${cls.sky}`, 3);
        const windVariant = pickWeatherVariant(`${variantSeed}:wind`, 2);
        const key = `${cls.sky}:v${skyVariant}:${cls.cloudsDensity}:${cls.windy ? `w${windVariant}` : "0"}:${cls.thunder ? 1 : 0}:t${timeOfDay}:x${extremeTemp}`;
        if (key === lastKeys[index]) return;
        lastKeys[index] = key;

        container.textContent = "";
        if (cls.sky === "none" && !cls.windy && extremeTemp === "none") {
            container.hidden = true;
            container.removeAttribute("data-wx-sky");
            container.removeAttribute("data-wx-tod");
            container.removeAttribute("data-wx-temp");
            container.parentElement?.classList.remove("is-heat-mirage");
            return;
        }

        container.setAttribute("data-wx-sky", cls.sky);
        container.setAttribute("data-wx-tod", timeOfDay);
        container.setAttribute("data-wx-temp", extremeTemp);
        container.parentElement?.classList.toggle("is-heat-mirage", extremeTemp === "heat");

        const stage = htmlEl("div", "wx-stage");
        const pfx = `wx${index}`;
        const seed = (index === 0 ? 1337 : 7331) + skyVariant * 19;

        if (cls.sky === "clear") {
            if (timeOfDay === "night") {
                buildNightSkyOverlay(stage, pfx, index, skyVariant, seed);
            } else if (timeOfDay === "dawn" || timeOfDay === "dusk") {
                const sunWrap = htmlEl("div", "wx-layer-full", `opacity:${timeOfDay === "dawn" ? "0.58" : "0.52"};`);
                buildSunOverlay(sunWrap, pfx, index, skyVariant, seed);
                stage.appendChild(sunWrap);
                appendGoldenHourTint(stage, index, timeOfDay);
            } else {
                buildSunOverlay(stage, pfx, index, skyVariant, seed);
            }
        } else if (cls.sky === "clouds") {
            appendRealisticClouds(stage, cls.cloudsDensity, "clouds", skyVariant, seed);
            appendAmbientSkyTimeTint(stage, timeOfDay);
        } else if (cls.sky === "rain") {
            buildRainOverlay(stage, pfx, cls.cloudsDensity, cls.thunder, skyVariant, index, seed);
            appendAmbientSkyTimeTint(stage, timeOfDay);
        } else if (cls.sky === "snow") {
            buildSnowOverlay(stage, pfx, cls.cloudsDensity, skyVariant, seed);
            appendAmbientSkyTimeTint(stage, timeOfDay);
        } else if (cls.sky === "none" && timeOfDay !== "day") {
            appendAmbientSkyTimeTint(stage, timeOfDay);
        }

        if (cls.windy) {
            appendWindRibbons(stage, pfx, windVariant, seed);
        }

        if (extremeTemp === "frost") {
            appendFrostVignette(stage, pfx, index, seed);
        } else if (extremeTemp === "heat") {
            appendHeatHaze(stage);
        }

        container.appendChild(stage);
        container.hidden = false;
    }

    return {
        update(leftCondition, rightCondition, leftSeed = "", rightSeed = "", leftMeta = null, rightMeta = null) {
            renderSide(0, leftCondition, leftSeed, leftMeta);
            renderSide(1, rightCondition, rightSeed, rightMeta);
        },
        setEnabled(next) {
            isEnabled = Boolean(next);
            if (!isEnabled) {
                renderSide(0, null);
                renderSide(1, null);
            } else {
                lastKeys[0] = "";
                lastKeys[1] = "";
            }
        }
    };
}
