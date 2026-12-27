import type { StatBeatVelocity } from '../../data/trackCatalog';

export type CharacterTimbre = 'musicBox' | 'organ' | 'guitar';

export interface CharacterSynthNoteOptions {
    durationSec?: number;
    isBass?: boolean;
    startAt?: number;
    gainScale?: number;
}

interface BusEntry {
    dryBus: GainNode;
    masterGain: GainNode;
    bufferCache: Map<string, AudioBuffer>;
    activeVoices: number;
}

interface CharacterBuses {
    musicBox: BusEntry;
    organ: BusEntry;
    guitar: BusEntry;
}

const MAX_CHARACTER_VOICES = 36;
const TWO_PI = Math.PI * 2;
const busMap = new WeakMap<AudioContext, CharacterBuses>();

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0xffffffff;
    };
};

const createRoomIr = (
    ctx: AudioContext,
    durationSec: number,
    decayRate: number,
    dampBase: number,
    seed: number,
): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sr = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * durationSec));
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        const rand = createSeededRandom(seed + ch * 0x3f1b);
        let lp = 0;
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            const norm = i / len;
            const fadeIn = Math.min(1, t / 0.018);
            const env = fadeIn * Math.pow(1 - norm, 2.2) * Math.exp(-t * decayRate);
            const damp = clamp(dampBase + norm * 0.2, 0.3, 0.92);
            lp = lp * damp + (rand() * 2 - 1) * (1 - damp);
            data[i] = lp * env * 0.88;
        }
    }
    return buf;
};

const createReverbBus = (
    ctx: AudioContext,
    cfg: {
        irSec: number;
        irDecay: number;
        irDamp: number;
        irSeed: number;
        preDelay: number;
        wetLpf: number;
        wetGain: number;
        eq: Array<{ type: BiquadFilterType; freq: number; gain?: number; Q?: number }>;
    },
): BusEntry => {
    const now = ctx.currentTime;
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, now);
    masterGain.connect(ctx.destination);

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-15, now);
    comp.knee.setValueAtTime(18, now);
    comp.ratio.setValueAtTime(2.4, now);
    comp.attack.setValueAtTime(0.012, now);
    comp.release.setValueAtTime(0.22, now);
    comp.connect(masterGain);

    let tail: AudioNode = dryBus;
    for (const f of cfg.eq) {
        const node = ctx.createBiquadFilter();
        node.type = f.type;
        node.frequency.setValueAtTime(f.freq, now);
        if (f.Q !== undefined) node.Q.setValueAtTime(f.Q, now);
        if (f.gain !== undefined) node.gain.setValueAtTime(f.gain, now);
        tail.connect(node);
        tail = node;
    }
    tail.connect(comp);

    const pre = ctx.createDelay(0.1);
    pre.delayTime.setValueAtTime(cfg.preDelay, now);
    const wetLpf = ctx.createBiquadFilter();
    wetLpf.type = 'lowpass';
    wetLpf.frequency.setValueAtTime(cfg.wetLpf, now);
    const wet = ctx.createGain();
    wet.gain.setValueAtTime(cfg.wetGain, now);
    const ir = createRoomIr(ctx, cfg.irSec, cfg.irDecay, cfg.irDamp, cfg.irSeed);
    dryBus.connect(pre);
    if (ir && typeof ctx.createConvolver === 'function') {
        const conv = ctx.createConvolver();
        conv.normalize = true;
        conv.buffer = ir;
        pre.connect(conv);
        conv.connect(wetLpf);
    } else {
        pre.connect(wetLpf);
    }
    wetLpf.connect(wet);
    wet.connect(comp);

    return { dryBus, masterGain, bufferCache: new Map(), activeVoices: 0 };
};

const ensureBuses = (ctx: AudioContext): CharacterBuses => {
    const existing = busMap.get(ctx);
    if (existing) return existing;
    const buses: CharacterBuses = {
        musicBox: createReverbBus(ctx, {
            irSec: 1.8,
            irDecay: 2.3,
            irDamp: 0.42,
            irSeed: 0x51a7c3,
            preDelay: 0.018,
            wetLpf: 4800,
            wetGain: 0.26,
            eq: [
                { type: 'highpass', freq: 180, Q: 0.6 },
                { type: 'peaking', freq: 2900, Q: 1.1, gain: -1.8 },
                { type: 'lowpass', freq: 7200, Q: 0.55 },
            ],
        }),
        organ: createReverbBus(ctx, {
            irSec: 2.2,
            irDecay: 1.8,
            irDamp: 0.66,
            irSeed: 0x9c21d4,
            preDelay: 0.028,
            wetLpf: 3200,
            wetGain: 0.28,
            eq: [
                { type: 'lowshelf', freq: 180, gain: 1.5 },
                { type: 'peaking', freq: 340, Q: 1.0, gain: -2.2 },
                { type: 'lowpass', freq: 4400, Q: 0.55 },
            ],
        }),
        guitar: createReverbBus(ctx, {
            irSec: 1.25,
            irDecay: 3.1,
            irDamp: 0.58,
            irSeed: 0x74e8a1,
            preDelay: 0.016,
            wetLpf: 2900,
            wetGain: 0.19,
            eq: [
                { type: 'lowshelf', freq: 185, gain: 2.0 },
                { type: 'peaking', freq: 320, Q: 1.1, gain: -2.4 },
                { type: 'peaking', freq: 2600, Q: 1.0, gain: -1.4 },
                { type: 'lowpass', freq: 5600, Q: 0.55 },
            ],
        }),
    };
    busMap.set(ctx, buses);
    return buses;
};

/** 离屏渲染八音盒金属音梳缓冲（清脆钟片泛音 + 极短金属拨击） */
const getMusicBoxBuffer = (ctx: AudioContext, bus: BusEntry, midi: number): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const key = String(midi);
    const cached = bus.bufferCache.get(key);
    if (cached) return cached;

    const sr = ctx.sampleRate || 44100;
    const baseFreq = 440 * Math.pow(2, (midi - 69) / 12);
    const decayBase = clamp(1.35 * Math.pow(2, -(midi - 72) / 14), 0.35, 2.6);
    const len = Math.max(1, Math.floor(sr * clamp(decayBase * 2.1, 0.75, 3.2)));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);

    const ratios: ReadonlyArray<readonly [ratio: number, amp: number, dampMult: number]> = [
        [1, 1.0, 1.0],
        [2, 0.16, 2.1],
        [2.756, 0.14, 3.8],
        [5.404, 0.06, 6.5],
    ];
    const atk = Math.max(1, Math.floor(sr * 0.0016));
    const maxHz = sr * 0.42;
    let peak = 0;

    for (let i = 0; i < len; i++) {
        const t = i / sr;
        let s = 0;
        for (const [r, amp, dm] of ratios) {
            const f = baseFreq * r;
            if (f >= maxHz) continue;
            s += amp * Math.sin(TWO_PI * f * t) * Math.exp(-t / Math.max(0.03, decayBase / dm));
        }
        const aEnv = i < atk ? Math.sin((i / atk) * Math.PI * 0.5) : 1;
        const val = s * aEnv;
        data[i] = val;
        const abs = Math.abs(val);
        if (abs > peak) peak = abs;
    }
    if (peak > 0.0001) {
        const n = 0.65 / peak;
        for (let i = 0; i < len; i++) data[i] *= n;
    }
    bus.bufferCache.set(key, buf);
    return buf;
};

/** 离屏渲染温润木吉他拨弦缓冲（拨片瞬态 + 轻微向下滑音 + 高频快衰） */
const getGuitarBuffer = (ctx: AudioContext, bus: BusEntry, midi: number): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const key = String(midi);
    const cached = bus.bufferCache.get(key);
    if (cached) return cached;

    const sr = ctx.sampleRate || 44100;
    const baseFreq = 440 * Math.pow(2, (midi - 69) / 12);
    const decayBase = clamp(1.55 * Math.pow(2, -(midi - 56) / 16), 0.36, 3.0);
    const len = Math.max(1, Math.floor(sr * clamp(decayBase * 2.0, 0.8, 3.6)));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);

    const maxH = midi >= 74 ? 6 : 10;
    const rolloff = clamp(1.22 + (midi - 48) * 0.018, 1.18, 1.85);
    const phases = new Float64Array(maxH);
    const omegas = new Float64Array(maxH);
    const envs = new Float64Array(maxH);
    const decays = new Float64Array(maxH);
    const amps = new Float64Array(maxH);
    for (let k = 1; k <= maxH; k++) {
        const f = baseFreq * k;
        if (f >= Math.min(sr * 0.42, 6800)) break;
        const idx = k - 1;
        omegas[idx] = (TWO_PI * f) / sr;
        phases[idx] = k * 0.9;
        envs[idx] = 1;
        const tauK = decayBase / (1 + 0.65 * Math.pow(k - 1, 1.35));
        decays[idx] = Math.exp(-1 / Math.max(1, sr * tauK));
        amps[idx] = Math.pow(k, -rolloff) * Math.max(0.22, Math.abs(Math.sin(k * Math.PI * 0.17)));
    }
    const atk = Math.max(1, Math.floor(sr * 0.0022));
    const pickLen = Math.floor(sr * 0.014);
    const rand = createSeededRandom(0x61a023 + midi * 59);
    const bendTau = Math.max(1, sr * 0.009);
    let lp = 0;
    let peak = 0;

    for (let i = 0; i < len; i++) {
        const bend = 1 + 0.0016 * Math.exp(-i / bendTau);
        let s = 0;
        for (let idx = 0; idx < maxH; idx++) {
            if (amps[idx] === 0) break;
            s += amps[idx] * envs[idx] * Math.sin(phases[idx]);
            phases[idx] += omegas[idx] * bend;
            envs[idx] *= decays[idx];
        }
        if (i < pickLen) {
            const p = i / pickLen;
            lp = lp * 0.52 + (rand() * 2 - 1) * 0.48;
            s += lp * Math.pow(1 - p, 2.0) * 0.24;
        }
        const aEnv = i < atk ? Math.sin((i / atk) * Math.PI * 0.5) : 1;
        const val = Math.tanh(s * aEnv * 0.52) / 0.52;
        data[i] = val;
        const abs = Math.abs(val);
        if (abs > peak) peak = abs;
    }
    if (peak > 0.0001) {
        const n = 0.68 / peak;
        for (let i = 0; i < len; i++) data[i] *= n;
    }
    bus.bufferCache.set(key, buf);
    return buf;
};

/** 离屏渲染温暖管风琴/拉栓风琴缓冲（无敲击、稳定谐波管组持续发声） */
const getOrganBuffer = (ctx: AudioContext, bus: BusEntry, midi: number): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const key = String(midi);
    const cached = bus.bufferCache.get(key);
    if (cached) return cached;

    const sr = ctx.sampleRate || 44100;
    const baseFreq = 440 * Math.pow(2, (midi - 69) / 12);
    const len = Math.max(1, Math.floor(sr * 2.4));
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);

    const drawbars: ReadonlyArray<readonly [ratio: number, amp: number]> =
        midi >= 72
            ? [[0.5, 0.28], [1, 1.0], [2, 0.44], [3, 0.18], [4, 0.10]]
            : [[0.5, 0.24], [1, 1.0], [2, 0.58], [3, 0.28], [4, 0.22], [8, 0.05]];
    const detune = Math.pow(2, 1.1 / 1200);
    const maxHz = sr * 0.42;
    // 每个泛音量化到缓冲长度上的整数周期，保证 loop=true 首尾相位连续（避免长音循环点爆音）
    const oscillators: Array<{ omega: number; amp: number }> = [];
    for (const [r, amp] of drawbars) {
        const f = baseFreq * r;
        if (f >= maxHz) continue;
        const cycles = Math.max(1, Math.round(f * (len / sr)));
        const detuneCycles = Math.max(1, Math.round(f * detune * (len / sr)));
        oscillators.push({ omega: (TWO_PI * cycles) / len, amp: amp * 0.68 });
        oscillators.push({ omega: (TWO_PI * detuneCycles) / len, amp: amp * 0.32 });
    }
    let peak = 0;

    for (let i = 0; i < len; i++) {
        let s = 0;
        for (const osc of oscillators) {
            s += osc.amp * Math.sin(osc.omega * i);
        }
        const val = Math.tanh(s * 0.45) / 0.45;
        data[i] = val;
        const abs = Math.abs(val);
        if (abs > peak) peak = abs;
    }
    if (peak > 0.0001) {
        const n = 0.62 / peak;
        for (let i = 0; i < len; i++) data[i] *= n;
    }
    bus.bufferCache.set(key, buf);
    return buf;
};

const applyGainAction = (
    ctx: AudioContext | null | undefined,
    action: (bus: BusEntry, now: number) => void,
): void => {
    if (!ctx) return;
    const buses = busMap.get(ctx);
    if (!buses) return;
    const now = ctx.currentTime;
    try {
        action(buses.musicBox, now);
        action(buses.organ, now);
        action(buses.guitar, now);
    } catch {
        // 忽略已关闭上下文
    }
};

export function muteCharacterSynths(ctx: AudioContext | null | undefined, muted: boolean): void {
    const target = muted ? 0.0001 : 1;
    applyGainAction(ctx, (bus, now) => {
        bus.masterGain.gain.cancelScheduledValues?.(now);
        bus.masterGain.gain.setValueAtTime(Math.max(0.0001, bus.masterGain.gain.value || target), now);
        bus.masterGain.gain.linearRampToValueAtTime(target, now + 0.02);
    });
}

export function cutCharacterSynthsTail(ctx: AudioContext | null | undefined): void {
    applyGainAction(ctx, (bus, now) => {
        bus.masterGain.gain.cancelScheduledValues?.(now);
        bus.masterGain.gain.setValueAtTime(Math.max(0.0001, bus.masterGain.gain.value || 1), now);
        bus.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
        bus.masterGain.gain.linearRampToValueAtTime(1, now + 0.045);
    });
}

export function playCharacterSynthNote(
    ctx: AudioContext,
    timbre: CharacterTimbre,
    freq: number,
    velocity: StatBeatVelocity = 'mid',
    opts?: CharacterSynthNoteOptions,
): void {
    if (ctx.state !== 'running') return;
    const buses = ensureBuses(ctx);
    const bus = buses[timbre];
    if (bus.activeVoices >= MAX_CHARACTER_VOICES + 14) return;
    bus.activeVoices += 1;

    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const scale = opts?.gainScale ?? 1;
    let midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
    // 八音盒低音自动温和升八度，保持精致灵动的音乐盒质感
    if (timbre === 'musicBox' && midi < 57) midi = Math.min(84, midi + 12);

    const velGain = velocity === 'accent' ? 1.0 : velocity === 'mid' ? 0.80 : 0.56;
    const basePeak = timbre === 'organ' ? 0.14 : timbre === 'musicBox' ? 0.17 : 0.21;
    const hiTrim = timbre === 'musicBox' ? (midi > 88 ? 0.68 : 0.88) : midi > 80 ? 0.72 : 1;
    const peak = Math.max(0.0008, basePeak * velGain * scale * hiTrim * (opts?.isBass ? 0.86 : 1));
    const holdSec = clamp(opts?.durationSec ?? 0.9, 0.22, timbre === 'organ' ? 3.2 : 2.6);
    const releaseSec = timbre === 'organ' ? 0.065 : timbre === 'musicBox' ? 0.35 : 0.22;
    const stopAt = now + holdSec + releaseSec + 0.03;

    const master = ctx.createGain();
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
        panner.pan.setValueAtTime(clamp(Math.log2(Math.max(60, freq) / 261.63) * 0.14, -0.34, 0.36), now);
        master.connect(panner);
        panner.connect(bus.dryBus);
    } else {
        master.connect(bus.dryBus);
    }

    const buf =
        timbre === 'musicBox'
            ? getMusicBoxBuffer(ctx, bus, midi)
            : timbre === 'guitar'
              ? getGuitarBuffer(ctx, bus, midi)
              : getOrganBuffer(ctx, bus, midi);

    if (buf && typeof ctx.createBufferSource === 'function') {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        if (timbre === 'organ') {
            src.loop = true;
            master.gain.setValueAtTime(0.0006, now);
            master.gain.linearRampToValueAtTime(peak, now + 0.026);
            master.gain.setValueAtTime(peak, now + holdSec);
            master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);
        } else if (timbre === 'guitar') {
            master.gain.setValueAtTime(peak, now);
            master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.52), now + holdSec);
            master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);
        } else {
            master.gain.setValueAtTime(peak, now);
            master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.78), now + holdSec);
            master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);
        }
        src.connect(master);
        src.onended = () => {
            bus.activeVoices = Math.max(0, bus.activeVoices - 1);
            try {
                panner?.disconnect();
                master.disconnect();
            } catch {
                // 忽略已关闭上下文
            }
        };
        src.start(now);
        src.stop(timbre === 'organ' ? stopAt : Math.min(stopAt, now + buf.duration));
        return;
    }

    const osc = ctx.createOscillator();
    osc.type = timbre === 'organ' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(440 * Math.pow(2, (midi - 69) / 12), now);
    master.gain.setValueAtTime(0.0006, now);
    master.gain.linearRampToValueAtTime(peak * 0.7, now + 0.015);
    master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);
    osc.connect(master);
    osc.onended = () => {
        bus.activeVoices = Math.max(0, bus.activeVoices - 1);
        try {
            panner?.disconnect();
            master.disconnect();
        } catch {
            // 忽略已关闭上下文
        }
    };
    osc.start(now);
    osc.stop(stopAt);
}
