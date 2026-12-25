const DEFAULT_MANIFEST_URL = "/audio/manifest.json";

const FALLBACK_EVENTS = Object.freeze({
    buttonHover: { fallback: "click", cooldownMs: 50, volume: 0.28, pitchJitter: 0.05, volJitter: 0.08 },
    buttonClick: { fallback: "clickPress", cooldownMs: 35, volume: 0.5, pitchJitter: 0.04, volJitter: 0.07 },
    unitToggle: { fallback: "whoosh", cooldownMs: 60, volume: 0.46, pitchJitter: 0.05, volJitter: 0.06 },
    correctGuess: { fallback: "chime", cooldownMs: 0, volume: 0.4, pitchJitter: 0.025, volJitter: 0.06 },
    badgeUnlock: { fallback: "glockenspiel", cooldownMs: 0, volume: 0.46, pitchJitter: 0.015, volJitter: 0.05 },
    closeCall: { fallback: "crack", cooldownMs: 0, volume: 0.36, pitchJitter: 0.06, volJitter: 0.08 },
    failThud: { fallback: "thud", cooldownMs: 0, volume: 0.52, pitchJitter: 0.04, volJitter: 0.06 },
    failCrowd: { fallback: "crowdAww", cooldownMs: 0, volume: 0.55, pitchJitter: 0.03, volJitter: 0.08 },
    drawerHover: { fallback: "woodLight", cooldownMs: 120, volume: 0.65, pitchJitter: 0.04, volJitter: 0.08 },
    drawerClick: { fallback: "woodDeep", cooldownMs: 80, volume: 0.9, pitchJitter: 0.03, volJitter: 0.07 }
});

/**
 * Computes 3 octave-spaced Shepard-tone layers (-12, 0, +12 semitones relative
 * to `streak % 12`) weighted by a raised-cosine bell curve so pitch feels like
 * it rises endlessly with zero abrupt wrap-around drops.
 */
export function computeShepardLayers(streak = 0) {
    const s = Number.isFinite(streak) ? Math.floor(streak) : 0;
    const baseSemi = ((s % 12) + 12) % 12; // 0..11
    const offsets = [-12, 0, 12];
    const raw = offsets.map((o) => {
        const semi = baseSemi + o - 6; // centered across [-18, +18]
        const norm = Math.max(-1, Math.min(1, semi / 18));
        const weight = Math.pow(0.5 * (1 + Math.cos(Math.PI * norm)), 1.35);
        return { semitones: semi, weight };
    });
    const weightSum = raw.reduce((acc, layer) => acc + layer.weight, 0) || 1;
    return raw.map((layer) => ({
        semitones: layer.semitones,
        weight: layer.weight / weightSum
    }));
}

/**
 * Smooth asymptotic pitch rise (in semitones) helper kept for comparison/tuning.
 */
export function computeStreakPitchSemitones(streak = 0, maxSemitones = 5, curve = 12) {
    const s = Math.max(0, Number.isFinite(streak) ? streak : 0);
    return maxSemitones * (1 - Math.exp(-s / curve));
}

/**
 * Computes randomized pitch and volume multipliers within subtle jitter bounds.
 */
export function computeJitter(pitchJitter = 0.04, volJitter = 0.07, rand = Math.random) {
    const p = (rand() * 2 - 1) * Math.max(0, pitchJitter);
    const v = (rand() * 2 - 1) * Math.max(0, volJitter);
    return {
        pitchMult: Math.max(0.5, 1 + p),
        volMult: Math.max(0.1, 1 + v)
    };
}

export class AudioManager {
    constructor({ enabled = true, manifestUrl = DEFAULT_MANIFEST_URL, nowFn = () => performance.now(), randFn = Math.random } = {}) {
        this.enabled = Boolean(enabled);
        this.manifestUrl = manifestUrl;
        this.nowFn = nowFn;
        this.randFn = randFn;

        this.ctx = null;
        this.masterGain = null;
        this.manifest = { ...FALLBACK_EVENTS };
        this.buffers = new Map();
        this.activeNodes = new Set();
        this.lastPlayedAt = new Map();
        this.initPromise = null;
        this.unlocked = false;
        this.noiseBuffer = null;
        this._boundUnlock = null;
    }

    init() {
        if (this.initPromise) return this.initPromise;
        this._attachUnlockListeners();
        this.initPromise = this._loadManifest();
        return this.initPromise;
    }

    _attachUnlockListeners() {
        if (typeof window === "undefined" || this._boundUnlock) return;
        this._boundUnlock = () => {
            this.unlock();
        };
        window.addEventListener("pointerdown", this._boundUnlock, { passive: true });
        window.addEventListener("keydown", this._boundUnlock, { passive: true });
    }

    _ensureContext() {
        if (typeof window === "undefined") return null;
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        if (!this.ctx) {
            this.ctx = new AudioCtx();
            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.value = this.enabled ? 1 : 0;
            this.masterGain.connect(this.ctx.destination);
        }
        return this.ctx;
    }

    unlock() {
        const ctx = this._ensureContext();
        if (!ctx) return;
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
            ctx.resume().catch(() => {});
        }
        this.unlocked = true;
        if (this._boundUnlock && typeof window !== "undefined") {
            window.removeEventListener("pointerdown", this._boundUnlock);
            window.removeEventListener("keydown", this._boundUnlock);
            this._boundUnlock = null;
        }
        // Preload any drop-in audio files lazily after first interaction
        this._preloadBuffers();
    }

    async _loadManifest() {
        if (typeof fetch !== "function") return this.manifest;
        try {
            const res = await fetch(this.manifestUrl);
            if (!res.ok) return this.manifest;
            const data = await res.json();
            if (data?.events && typeof data.events === "object") {
                const merged = { ...FALLBACK_EVENTS };
                for (const [name, cfg] of Object.entries(data.events)) {
                    if (cfg && typeof cfg === "object") {
                        merged[name] = {
                            file: typeof cfg.file === "string" && cfg.file.startsWith("/audio/") ? cfg.file : "",
                            fallback: typeof cfg.fallback === "string" ? cfg.fallback : "none",
                            cooldownMs: typeof cfg.cooldownMs === "number" && cfg.cooldownMs >= 0 ? cfg.cooldownMs : 0,
                            volume: typeof cfg.volume === "number" && cfg.volume >= 0 ? Math.min(1, cfg.volume) : 0.4,
                            pitchJitter: typeof cfg.pitchJitter === "number" && cfg.pitchJitter >= 0 ? cfg.pitchJitter : 0.04,
                            volJitter: typeof cfg.volJitter === "number" && cfg.volJitter >= 0 ? cfg.volJitter : 0.07,
                            startOffsetMs: typeof cfg.startOffsetMs === "number" && cfg.startOffsetMs > 0 ? cfg.startOffsetMs : 0,
                            maxDurationMs: typeof cfg.maxDurationMs === "number" && cfg.maxDurationMs > 0 ? cfg.maxDurationMs : null,
                            placeholder: Boolean(cfg.placeholder)
                        };
                    }
                }
                this.manifest = merged;
            }
        } catch {
            // Fall back cleanly to synthesized defaults
        }
        return this.manifest;
    }

    async _preloadBuffers() {
        const ctx = this._ensureContext();
        if (!ctx || typeof fetch !== "function") return;
        const entries = Object.entries(this.manifest);
        await Promise.allSettled(
            entries.map(async ([name, cfg]) => {
                if (!cfg.file || this.buffers.has(name)) return;
                try {
                    const res = await fetch(cfg.file);
                    if (!res.ok) return;
                    const arrBuf = await res.arrayBuffer();
                    const decoded = await ctx.decodeAudioData(arrBuf);
                    if (decoded) {
                        this.buffers.set(name, decoded);
                    }
                } catch {
                    // Missing or unreadable drop-in file; synth fallback handles playback cleanly
                }
            })
        );
    }

    setEnabled(enabled) {
        this.enabled = Boolean(enabled);
        if (!this.enabled) {
            this.stopAll();
        } else if (this.masterGain && this.ctx) {
            this.masterGain.gain.setValueAtTime(1, this.ctx.currentTime);
        }
    }

    stopAll() {
        if (this.masterGain && this.ctx) {
            try {
                this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
                this.masterGain.gain.setValueAtTime(0, this.ctx.currentTime);
            } catch {
                // Ignore AudioParam state errors
            }
        }
        for (const node of Array.from(this.activeNodes)) {
            try {
                if (typeof node.stop === "function") node.stop();
            } catch {
                // Ignore already-stopped nodes
            }
            try {
                node.disconnect?.();
            } catch {
                // Ignore disconnect errors
            }
        }
        this.activeNodes.clear();
    }

    _trackNode(node) {
        this.activeNodes.add(node);
        node.onended = () => {
            this.activeNodes.delete(node);
            try {
                node.disconnect?.();
            } catch {
                // Ignore
            }
        };
    }

    _getNoiseBuffer(ctx) {
        if (this.noiseBuffer) return this.noiseBuffer;
        const len = Math.floor(ctx.sampleRate * 1.5);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = buf.getChannelData(0);
        // Gentle pink-ish noise gives softer whooshes, wood scrapes, and crowd breath
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < len; i++) {
            const white = Math.random() * 2 - 1;
            b0 = 0.997 * b0 + white * 0.029;
            b1 = 0.985 * b1 + white * 0.032;
            b2 = 0.950 * b2 + white * 0.048;
            ch[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.38) * 1.45));
        }
        this.noiseBuffer = buf;
        return buf;
    }

    /**
     * Checks cooldown throttle and returns true if `eventName` may play now.
     */
    canPlay(eventName) {
        if (!this.enabled) return false;
        const cfg = this.manifest[eventName];
        if (!cfg) return false;
        const now = this.nowFn();
        const last = this.lastPlayedAt.get(eventName);
        if (cfg.cooldownMs > 0 && last !== undefined && (now - last) < cfg.cooldownMs) {
            return false;
        }
        this.lastPlayedAt.set(eventName, now);
        return true;
    }

    play(eventName, opts = {}) {
        if (!this.canPlay(eventName)) return false;
        const ctx = this._ensureContext();
        if (!ctx || !this.masterGain) return false;
        if (ctx.state === "suspended") {
            ctx.resume?.().catch(() => {});
        }
        if (this.masterGain.gain.value !== 1) {
            this.masterGain.gain.setValueAtTime(1, ctx.currentTime);
        }

        const cfg = this.manifest[eventName];
        const { pitchMult, volMult } = computeJitter(cfg.pitchJitter, cfg.volJitter, this.randFn);
        const gainVal = Math.max(0.01, Math.min(1, cfg.volume * volMult));

        // 1. Prefer drop-in decoded file from /audio/
        const buffer = this.buffers.get(eventName);
        if (buffer) {
            const src = ctx.createBufferSource();
            src.buffer = buffer;
            src.playbackRate.value = pitchMult * (opts.rateScale || 1);
            if (typeof opts.detuneCents === "number" && Number.isFinite(opts.detuneCents) && src.detune) {
                src.detune.value = opts.detuneCents;
            }
            const g = ctx.createGain();
            g.gain.value = gainVal;
            src.connect(g);
            g.connect(this.masterGain);
            this._trackNode(src);
            const now = ctx.currentTime;
            const offsetSec = cfg.startOffsetMs
                ? Math.min(Math.max(0, cfg.startOffsetMs / 1000), Math.max(0, buffer.duration - 0.01))
                : 0;
            if (cfg.maxDurationMs) {
                const remainingSec = Math.max(0.01, buffer.duration - offsetSec);
                const durSec = Math.min(cfg.maxDurationMs / 1000, remainingSec);
                const fadeSec = Math.min(0.025, durSec * 0.25);
                g.gain.setValueAtTime(gainVal, now);
                g.gain.setValueAtTime(gainVal, Math.max(now, now + durSec - fadeSec));
                g.gain.linearRampToValueAtTime(0.001, now + durSec);
                src.start(now, offsetSec);
                src.stop(now + durSec + 0.005);
            } else if (offsetSec > 0) {
                src.start(now, offsetSec);
            } else {
                src.start(now);
            }
            return true;
        }

        // 2. Clean Web Audio API synthesized fallback
        switch (cfg.fallback) {
            case "click":
                this._playClick(ctx, pitchMult, gainVal);
                return true;
            case "clickPress":
                this._playClickPress(ctx, pitchMult, gainVal);
                return true;
            case "whoosh":
                this._playWhoosh(ctx, pitchMult, gainVal, opts.direction === "right" ? 1 : -1);
                return true;
            case "chime":
                this._playChime(ctx, pitchMult, gainVal, opts.streak || 0);
                return true;
            case "glockenspiel":
                this._playGlockenspiel(ctx, pitchMult, gainVal);
                return true;
            case "crack":
                this._playGlassCrack(ctx, pitchMult, gainVal);
                return true;
            case "thud":
                this._playThud(ctx, pitchMult, gainVal);
                return true;
            case "crowdAww":
                this._playCrowdAww(ctx, pitchMult, gainVal);
                return true;
            case "woodLight":
                this._playWood(ctx, pitchMult, gainVal, 390, 0.095, false);
                return true;
            case "woodDeep":
                this._playWood(ctx, pitchMult, gainVal, 165, 0.19, true);
                return true;
            default:
                return false;
        }
    }

    playCorrectGuess({ streak = 0, isCloseCall = false } = {}) {
        this._playShepardCorrectGuess(streak);
        if (isCloseCall) {
            this.play("closeCall");
        }
    }

    _playShepardCorrectGuess(streak = 0) {
        if (!this.canPlay("correctGuess")) return false;
        const ctx = this._ensureContext();
        if (!ctx || !this.masterGain) return false;
        if (ctx.state === "suspended") {
            ctx.resume?.().catch(() => {});
        }
        if (this.masterGain.gain.value !== 1) {
            this.masterGain.gain.setValueAtTime(1, ctx.currentTime);
        }

        const cfg = this.manifest.correctGuess;
        const { pitchMult, volMult } = computeJitter(cfg.pitchJitter, cfg.volJitter, this.randFn);
        const gainVal = Math.max(0.01, Math.min(1, cfg.volume * volMult));
        const layers = computeShepardLayers(streak);

        // 1. Prefer drop-in decoded MP3 buffer from /audio/
        const buffer = this.buffers.get("correctGuess");
        if (buffer) {
            const now = ctx.currentTime;
            const offsetSec = cfg.startOffsetMs
                ? Math.min(Math.max(0, cfg.startOffsetMs / 1000), Math.max(0, buffer.duration - 0.01))
                : 0;
            for (const layer of layers) {
                if (layer.weight < 0.01) continue;
                const src = ctx.createBufferSource();
                src.buffer = buffer;
                src.playbackRate.value = pitchMult;
                if (src.detune) src.detune.value = layer.semitones * 100;

                const g = ctx.createGain();
                const peak = Math.max(0.001, Math.min(1, gainVal * layer.weight * 1.15));
                g.gain.setValueAtTime(peak, now);
                src.connect(g);
                g.connect(this.masterGain);
                this._trackNode(src);

                if (cfg.maxDurationMs) {
                    const remainingSec = Math.max(0.01, buffer.duration - offsetSec);
                    const durSec = Math.min(cfg.maxDurationMs / 1000, remainingSec);
                    const fadeSec = Math.min(0.025, durSec * 0.25);
                    g.gain.setValueAtTime(peak, Math.max(now, now + durSec - fadeSec));
                    g.gain.linearRampToValueAtTime(0.001, now + durSec);
                    src.start(now, offsetSec);
                    src.stop(now + durSec + 0.005);
                } else if (offsetSec > 0) {
                    src.start(now, offsetSec);
                } else {
                    src.start(now);
                }
            }
            return true;
        }

        // 2. Synthesized Shepard-tone chime fallback
        this._playChime(ctx, pitchMult, gainVal, streak);
        return true;
    }

    playFail() {
        this.play("failThud");
        this.play("failCrowd");
    }

    _playClick(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(980 * pitchMult, now);
        osc.frequency.exponentialRampToValueAtTime(260 * pitchMult, now + 0.028);
        g.gain.setValueAtTime(vol * 0.45, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
        osc.connect(g);
        g.connect(this.masterGain);
        this._trackNode(osc);
        osc.start(now);
        osc.stop(now + 0.035);
    }

    _playChime(ctx, pitchMult, vol, streak) {
        const now = ctx.currentTime;
        const layers = computeShepardLayers(streak);

        for (const layer of layers) {
            if (layer.weight < 0.01) continue;
            const baseFreq = 523.25 * Math.pow(2, layer.semitones / 12) * pitchMult;
            const layerVol = vol * layer.weight * 1.15;

            [1, 1.25].forEach((ratio, idx) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = "sine";
                const start = now + idx * 0.055;
                osc.frequency.setValueAtTime(baseFreq * ratio, start);
                g.gain.setValueAtTime(0.001, start);
                g.gain.linearRampToValueAtTime(layerVol * (idx === 0 ? 0.6 : 0.45), start + 0.012);
                g.gain.exponentialRampToValueAtTime(0.001, start + 0.34);
                osc.connect(g);
                g.connect(this.masterGain);
                this._trackNode(osc);
                osc.start(start);
                osc.stop(start + 0.36);
            });
        }
    }

    _playGlockenspiel(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        const notes = [783.99, 987.77, 1174.66, 1567.98]; // G5 B5 D6 G6
        notes.forEach((freq, idx) => {
            const start = now + idx * 0.075;
            const osc = ctx.createOscillator();
            const overtone = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "sine";
            overtone.type = "triangle";
            osc.frequency.setValueAtTime(freq * pitchMult, start);
            overtone.frequency.setValueAtTime(freq * 2.756 * pitchMult, start);
            const overtoneGain = ctx.createGain();
            overtoneGain.gain.value = 0.14;
            g.gain.setValueAtTime(0.001, start);
            g.gain.linearRampToValueAtTime(vol * 0.42, start + 0.006);
            g.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
            osc.connect(g);
            overtone.connect(overtoneGain);
            overtoneGain.connect(g);
            g.connect(this.masterGain);
            this._trackNode(osc);
            this._trackNode(overtone);
            osc.start(start);
            overtone.start(start);
            osc.stop(start + 0.58);
            overtone.stop(start + 0.58);
        });
    }

    _playGlassCrack(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        const noiseBuf = this._getNoiseBuffer(ctx);
        // Three crisp high-passed micro-bursts mimicking a sharp glass fracture
        [0, 0.032, 0.07].forEach((offset, idx) => {
            const start = now + offset;
            const src = ctx.createBufferSource();
            src.buffer = noiseBuf;
            const filter = ctx.createBiquadFilter();
            filter.type = "highpass";
            filter.frequency.value = (2600 + idx * 900) * pitchMult;
            const g = ctx.createGain();
            g.gain.setValueAtTime(vol * (idx === 0 ? 0.55 : 0.32), start);
            g.gain.exponentialRampToValueAtTime(0.001, start + 0.035);
            src.connect(filter);
            filter.connect(g);
            g.connect(this.masterGain);
            this._trackNode(src);
            src.start(start);
            src.stop(start + 0.04);
        });
    }

    _playThud(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(145 * pitchMult, now);
        osc.frequency.exponentialRampToValueAtTime(42 * pitchMult, now + 0.24);
        g.gain.setValueAtTime(vol * 0.85, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.connect(g);
        g.connect(this.masterGain);
        this._trackNode(osc);
        osc.start(now);
        osc.stop(now + 0.34);
    }

    _playClickPress(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        // Crisp detent click transient
        const snap = ctx.createOscillator();
        const snapG = ctx.createGain();
        snap.type = "triangle";
        snap.frequency.setValueAtTime(1420 * pitchMult, now);
        snap.frequency.exponentialRampToValueAtTime(320 * pitchMult, now + 0.022);
        snapG.gain.setValueAtTime(vol * 0.58, now);
        snapG.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
        snap.connect(snapG);
        snapG.connect(this.masterGain);
        this._trackNode(snap);
        snap.start(now);
        snap.stop(now + 0.028);

        // Low tactile keycap thock body
        const body = ctx.createOscillator();
        const bodyG = ctx.createGain();
        body.type = "sine";
        body.frequency.setValueAtTime(240 * pitchMult, now);
        body.frequency.exponentialRampToValueAtTime(98 * pitchMult, now + 0.048);
        bodyG.gain.setValueAtTime(vol * 0.52, now);
        bodyG.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        body.connect(bodyG);
        bodyG.connect(this.masterGain);
        this._trackNode(body);
        body.start(now);
        body.stop(now + 0.06);
    }

    _playWhoosh(ctx, pitchMult, vol, dir = 1) {
        const now = ctx.currentTime;
        const src = ctx.createBufferSource();
        src.buffer = this._getNoiseBuffer(ctx);
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.value = 1.6;
        const startFreq = (dir > 0 ? 340 : 1080) * pitchMult;
        const endFreq = (dir > 0 ? 1140 : 320) * pitchMult;
        filter.frequency.setValueAtTime(startFreq, now);
        filter.frequency.exponentialRampToValueAtTime(endFreq, now + 0.14);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(vol * 0.72, now + 0.035);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);

        src.connect(filter);
        filter.connect(g);
        g.connect(this.masterGain);
        this._trackNode(src);
        src.start(now, Math.random() * 0.4, 0.19);
    }

    _playCrowdAww(ctx, pitchMult, vol) {
        const now = ctx.currentTime;
        // 7 staggered human-register voices descending in pitch ("ah" -> "aw" -> "oo")
        const voices = [
            { freq: 148, delay: 0.00, dur: 1.18, droop: 0.76, weight: 0.24 },
            { freq: 176, delay: 0.03, dur: 1.12, droop: 0.78, weight: 0.22 },
            { freq: 205, delay: 0.015, dur: 1.24, droop: 0.74, weight: 0.22 },
            { freq: 238, delay: 0.045, dur: 1.08, droop: 0.77, weight: 0.18 },
            { freq: 274, delay: 0.025, dur: 1.20, droop: 0.75, weight: 0.17 },
            { freq: 312, delay: 0.06, dur: 1.05, droop: 0.78, weight: 0.14 },
            { freq: 348, delay: 0.04, dur: 1.14, droop: 0.76, weight: 0.12 }
        ];

        const masterMix = ctx.createGain();
        const softLp = ctx.createBiquadFilter();
        softLp.type = "lowpass";
        softLp.frequency.setValueAtTime(1650, now);
        softLp.frequency.exponentialRampToValueAtTime(760, now + 1.2);
        masterMix.gain.setValueAtTime(vol * 0.55, now);
        masterMix.connect(softLp);
        softLp.connect(this.masterGain);

        voices.forEach((v) => {
            const start = now + v.delay;
            const osc = ctx.createOscillator();
            osc.type = "sawtooth";
            const detune = (this.randFn() * 2 - 1) * 14;
            const startF = v.freq * pitchMult;
            osc.frequency.setValueAtTime(startF, start);
            osc.frequency.exponentialRampToValueAtTime(startF * v.droop, start + v.dur);
            osc.detune.value = detune;

            // Parallel vocal formant filters transitioning "ah" -> "aw/oo"
            const f1 = ctx.createBiquadFilter();
            f1.type = "bandpass";
            f1.Q.value = 4.2;
            f1.frequency.setValueAtTime(720, start);
            f1.frequency.exponentialRampToValueAtTime(360, start + v.dur);

            const f2 = ctx.createBiquadFilter();
            f2.type = "bandpass";
            f2.Q.value = 5.0;
            f2.frequency.setValueAtTime(1080, start);
            f2.frequency.exponentialRampToValueAtTime(640, start + v.dur);

            const vg = ctx.createGain();
            vg.gain.setValueAtTime(0.001, start);
            vg.gain.linearRampToValueAtTime(v.weight, start + 0.14);
            vg.gain.setValueAtTime(v.weight * 0.88, start + 0.48);
            vg.gain.exponentialRampToValueAtTime(0.001, start + v.dur);

            osc.connect(f1);
            osc.connect(f2);
            f1.connect(vg);
            f2.connect(vg);
            vg.connect(masterMix);

            this._trackNode(osc);
            osc.start(start);
            osc.stop(start + v.dur + 0.04);
        });

        // Subtle airy crowd sigh / breath layer underneath the vowel formants
        const breath = ctx.createBufferSource();
        breath.buffer = this._getNoiseBuffer(ctx);
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(680, now);
        bp.frequency.exponentialRampToValueAtTime(340, now + 1.15);
        bp.Q.value = 1.4;
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.001, now);
        bg.gain.linearRampToValueAtTime(vol * 0.24, now + 0.16);
        bg.gain.exponentialRampToValueAtTime(0.001, now + 1.18);
        breath.connect(bp);
        bp.connect(bg);
        bg.connect(this.masterGain);
        this._trackNode(breath);
        breath.start(now, 0, 1.22);
    }

    _playWood(ctx, pitchMult, vol, baseFreq, duration, isDeep = false) {
        const now = ctx.currentTime;
        // 1. Hollow wooden box resonance (louder, warmer, clearly audible)
        const src = ctx.createBufferSource();
        src.buffer = this._getNoiseBuffer(ctx);
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(baseFreq * pitchMult * 1.18, now);
        filter.frequency.exponentialRampToValueAtTime(baseFreq * pitchMult * 0.86, now + duration);
        filter.Q.value = isDeep ? 2.4 : 2.9;

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(vol * (isDeep ? 1.0 : 0.92), now + 0.008);
        g.gain.exponentialRampToValueAtTime(0.001, now + duration);

        src.connect(filter);
        filter.connect(g);
        g.connect(this.masterGain);
        this._trackNode(src);
        src.start(now, Math.random() * 0.2, duration + 0.02);

        // 2. Tonal woody knock/rail thump so it cuts cleanly through speakers & headphones
        const body = ctx.createOscillator();
        const bodyG = ctx.createGain();
        body.type = "triangle";
        body.frequency.setValueAtTime((isDeep ? 148 : 265) * pitchMult, now);
        body.frequency.exponentialRampToValueAtTime((isDeep ? 68 : 138) * pitchMult, now + (isDeep ? 0.14 : 0.075));
        bodyG.gain.setValueAtTime(vol * (isDeep ? 0.72 : 0.50), now);
        bodyG.gain.exponentialRampToValueAtTime(0.001, now + (isDeep ? 0.16 : 0.085));
        body.connect(bodyG);
        bodyG.connect(this.masterGain);
        this._trackNode(body);
        body.start(now);
        body.stop(now + (isDeep ? 0.18 : 0.095));

        // 3. Subtle secondary slide/latch click for deep drawer open
        if (isDeep) {
            const slideStart = now + 0.032;
            const slide = ctx.createBufferSource();
            slide.buffer = this._getNoiseBuffer(ctx);
            const sFilter = ctx.createBiquadFilter();
            sFilter.type = "bandpass";
            sFilter.frequency.setValueAtTime(520 * pitchMult, slideStart);
            sFilter.frequency.exponentialRampToValueAtTime(280 * pitchMult, slideStart + 0.14);
            sFilter.Q.value = 1.9;
            const sGain = ctx.createGain();
            sGain.gain.setValueAtTime(0.001, slideStart);
            sGain.gain.linearRampToValueAtTime(vol * 0.55, slideStart + 0.02);
            sGain.gain.exponentialRampToValueAtTime(0.001, slideStart + 0.15);
            slide.connect(sFilter);
            sFilter.connect(sGain);
            sGain.connect(this.masterGain);
            this._trackNode(slide);
            slide.start(slideStart, 0.25, 0.17);
        }
    }
}

export const audioManager = new AudioManager();
