import type { StatBeatVelocity } from '../../data/trackCatalog';
import type { SynthNoteOptions } from './pianoSynth';

/**
 * 零依赖物理建模钢琴引擎合集（A/B/C/D 四套独立音色算法，共用隔离总线与确定性立体声木质小厅 IR）
 * - feltGrand（D · 近场毛毡钢琴，《Merry Christmas Mr. Lawrence》默认音色）：羊毛毡宽带触键噪 + 温暖箱体 + 立体声木质卷积 IR
 * - modalPiano（A · 模态三角钢琴）：刚性弦非谐性 + 双阶段衰减（Prompt/Aftersound）+ 5 段云杉音板共振峰
 * - waveguidePiano（B · 波导钢弦钢琴）：分数延迟 Karplus-Strong 波导环 + 双阶 1-order 全通刚性色散 + 三弦耦合
 * - sympatheticPiano（C · 交感共振钢琴）：Hunt-Crossley 非线性毛毡压缩力包络 + 抬起制音踏板后的开放泛音共振总线
 */

export type PhysicalPianoTimbre = 'feltGrand' | 'modalPiano' | 'waveguidePiano' | 'sympatheticPiano';

interface PhysicalPianoBusState {
    dryBus: GainNode;
    sympBus: GainNode;
    masterGain: GainNode;
    bufferCache: Map<string, AudioBuffer>;
    activeVoices: number;
}

const VELOCITY_LEVEL: Record<StatBeatVelocity, number> = {
    soft: 0.46,
    mid: 0.74,
    accent: 0.94,
};

const MAX_ACTIVE_VOICES = 52;
const TWO_PI = Math.PI * 2;
const HALL_DURATION_SEC = 1.85;
const physicalBusMap = new WeakMap<AudioContext, PhysicalPianoBusState>();

const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

const hzToMidi = (freq: number): number =>
    clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);

const midiToHz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

const createSeededRandom = (seed: number): (() => number) => {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0xffffffff;
    };
};

/** 确定性立体声木质音板 + 小型音乐厅脉冲响应 */
const createSoundboardHallIr = (ctx: AudioContext): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sr = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * HALL_DURATION_SEC));
    const buf = ctx.createBuffer(2, len, sr);
    const early: readonly [number, number][] = [
        [0.008, 0.34],
        [0.015, -0.26],
        [0.024, 0.21],
        [0.036, -0.15],
        [0.052, 0.12],
        [0.074, -0.09],
        [0.098, 0.06],
    ];
    for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        const rng = createSeededRandom(ch === 0 ? 0x1983aa : 0x198355);
        let lp1 = 0;
        let lp2 = 0;
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            const n = i / len;
            const fade = Math.min(1, t / 0.014);
            const env = fade * Math.pow(1 - n, 2.2) * Math.exp(-t * 2.5);
            const damp = 0.56 + n * 0.30;
            const w = rng() * 2 - 1;
            lp1 = lp1 * damp + w * (1 - damp);
            lp2 = lp2 * (damp * 0.9) + lp1 * (1 - damp * 0.9);
            d[i] = lp2 * env * 0.9;
        }
        for (const [sec, amp] of early) {
            const off = ch === 0 ? 0 : Math.floor(0.0028 * sr);
            const idx = Math.floor(sec * sr) + off;
            if (idx >= 0 && idx < len) d[idx] += amp * (ch === 0 ? 1 : 0.95);
        }
    }
    return buf;
};

const normalizeAndTanh = (out: Float32Array, drive: number): void => {
    let peak = 0;
    for (let i = 0; i < out.length; i++) {
        const y = Math.tanh(out[i] * drive) / drive;
        out[i] = y;
        const abs = Math.abs(y);
        if (abs > peak) peak = abs;
    }
    if (peak > 1e-4) {
        const g = 0.72 / peak;
        for (let i = 0; i < out.length; i++) out[i] *= g;
    }
};

/** A · 模态泛音 + 双阶段衰减 + 5 段云杉音板共振峰 */
const renderModalBuffer = (ctx: AudioContext, midi: number): AudioBuffer => {
    const sr = ctx.sampleRate || 44100;
    const f0 = midiToHz(midi);
    const decayBase = clamp(2.8 * Math.pow(2, -(midi - 60) / 19.5), 0.75, 5.2);
    const len = Math.max(1, Math.floor(sr * clamp(decayBase * 2.1, 1.25, 5.4)));
    const buf = ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);

    const B = clamp(0.000038 * Math.pow(2, (midi - 28) / 16.0), 0.000038, 0.0011);
    const detCents = clamp(1.05 - (midi - 36) * 0.013, 0.28, 1.15);
    const up = Math.pow(2, detCents / 1200);
    const dn = Math.pow(2, (-detCents * 0.7) / 1200);
    const triple = midi >= 48;
    const maxHz = Math.min(sr * 0.44, 10200);
    const maxK = midi >= 88 ? 6 : midi >= 74 ? 9 : midi >= 54 ? 12 : 14;
    const rolloff = clamp(1.24 + (midi - 48) * 0.016, 1.20, 1.85);

    const pts: Array<{
        wA: number; wB: number; wC: number; amp: number;
        dP: number; dT: number; eP: number; eT: number;
        pA: number; pB: number; pC: number;
    }> = [];
    for (let k = 1; k <= maxK; k++) {
        const fk = f0 * k * Math.sqrt(1 + B * k * k);
        if (fk >= maxHz) break;
        const strike = Math.max(0.20, Math.abs(Math.sin(k * Math.PI * 0.122)));
        const formant =
            1.0
            + 0.34 * Math.exp(-Math.pow((fk - 215) / 110, 2))
            + 0.26 * Math.exp(-Math.pow((fk - 460) / 180, 2))
            + 0.22 * Math.exp(-Math.pow((fk - 1150) / 380, 2))
            + 0.14 * Math.exp(-Math.pow((fk - 2850) / 900, 2));
        const amp = (Math.pow(k, -rolloff) * strike * formant) / (k === 1 ? 0.35 : 0.48);
        const tau = decayBase / (1 + 0.32 * Math.pow(k - 1, 1.44));
        const wA = (TWO_PI * fk) / sr;
        pts.push({
            wA, wB: wA * (k <= 2 ? up : 1 / up), wC: wA * (k <= 2 ? dn : 1 / dn),
            amp,
            dP: Math.exp(-1 / Math.max(1, sr * tau * 0.38)),
            dT: Math.exp(-1 / Math.max(1, sr * tau * 1.28)),
            eP: 0.65, eT: 0.35,
            pA: (k * 1.13) % TWO_PI, pB: (k * 0.71) % TWO_PI, pC: (k * 1.57) % TWO_PI,
        });
    }

    const rng = createSeededRandom(0xa000 + midi * 97);
    const atkN = Math.max(1, Math.floor(sr * clamp(0.0055 - (midi - 48) * 0.00007, 0.0024, 0.0075)));
    const hLen = Math.floor(sr * 0.022);
    const kW = (TWO_PI * clamp(142 + (midi - 40) * 1.9, 130, 235)) / sr;
    const kDec = Math.exp(-1 / Math.max(1, sr * 0.0085));
    let lp1 = 0;
    let lp2 = 0;
    let kEnv = 1;

    for (let i = 0; i < len; i++) {
        const bend = 1 + 0.0011 * Math.exp(-i / (sr * 0.009));
        let s = 0;
        for (let j = 0; j < pts.length; j++) {
            const p = pts[j];
            const w = triple
                ? 0.50 * Math.sin(p.pA) + 0.28 * Math.sin(p.pB) + 0.22 * Math.sin(p.pC)
                : 0.64 * Math.sin(p.pA) + 0.36 * Math.sin(p.pB);
            s += p.amp * (p.eP + p.eT) * w;
            p.pA += p.wA * bend;
            p.pB += p.wB * bend;
            if (triple) p.pC += p.wC * bend;
            p.eP *= p.dP;
            p.eT *= p.dT;
        }
        if (i < hLen) {
            const pr = i / hLen;
            const env = Math.sin(Math.min(1, pr * 7) * Math.PI * 0.5) * Math.pow(1 - pr, 2.4);
            lp1 = lp1 * 0.62 + (rng() * 2 - 1) * 0.38;
            lp2 = lp2 * 0.62 + lp1 * 0.38;
            s += lp2 * env * 0.16 + Math.sin(kW * i) * kEnv * 0.055;
            kEnv *= kDec;
        }
        const atk = i < atkN ? Math.sin((i / atkN) * Math.PI * 0.5) : 1;
        const tail = i > len - 600 ? (len - i) / 600 : 1;
        out[i] = s * atk * tail;
    }
    normalizeAndTanh(out, 0.38);
    return buf;
};

/** B · 分数延迟数字波导 + 双阶 1-order 全通刚性色散 + 三弦耦合 */
const renderWaveguideBuffer = (ctx: AudioContext, midi: number): AudioBuffer => {
    const sr = ctx.sampleRate || 44100;
    const f0 = midiToHz(midi);
    const decaySec = clamp(3.2 * Math.pow(2, -(midi - 60) / 18.5), 0.9, 5.6);
    const len = Math.max(1, Math.floor(sr * decaySec));
    const buf = ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);

    const runString = (detuneRatio: number, seed: number, dampBase: number): Float32Array => {
        const freq = f0 * detuneRatio;
        const apCoeff = clamp(-0.18 - (midi - 36) * 0.0085, -0.58, -0.10);
        const w0 = (TWO_PI * freq) / sr;
        const singlePhase = (a: number, w: number) =>
            -Math.atan2((1 - a * a) * Math.sin(w), 2 * a + (1 + a * a) * Math.cos(w));
        const apPhaseDelay = 2 * (-singlePhase(apCoeff, w0) / Math.max(1e-5, w0));
        const exactDelay = Math.max(4, sr / freq - apPhaseDelay - 0.5);
        const size = Math.max(8, Math.ceil(exactDelay) + 8);
        const line = new Float32Array(size);

        const rng = createSeededRandom(seed);
        const excLen = Math.min(size - 2, Math.max(6, Math.floor(sr / (freq * 1.15))));
        let exLp = 0;
        for (let i = 0; i < excLen; i++) {
            const u = i / excLen;
            const pulse = Math.pow(Math.sin(Math.PI * u), 2.1);
            exLp = exLp * 0.52 + (rng() * 2 - 1) * 0.48;
            line[i] = pulse * 0.72 + exLp * 0.28 * pulse;
        }

        const loopGain = Math.pow(0.001, 1 / Math.max(1, decaySec * freq));
        const res = new Float32Array(len);
        let idx = 0;
        let lpState = 0;
        let ap1z = 0;
        let ap2z = 0;
        for (let i = 0; i < len; i++) {
            const rPos = idx - exactDelay;
            const r0 = ((Math.floor(rPos) % size) + size) % size;
            const r1 = (r0 + 1) % size;
            const frac = rPos - Math.floor(rPos);
            const x = line[r0] * (1 - frac) + line[r1] * frac;
            lpState = lpState * dampBase + x * (1 - dampBase);

            const v1 = lpState - apCoeff * ap1z;
            const y1 = apCoeff * v1 + ap1z;
            ap1z = v1;

            const v2 = y1 - apCoeff * ap2z;
            const y2 = apCoeff * v2 + ap2z;
            ap2z = v2;

            line[idx] = clamp(y2 * loopGain, -1.2, 1.2);
            res[i] = x;
            idx = (idx + 1) % size;
        }
        return res;
    };

    const damp = clamp(0.18 + (midi - 36) * 0.0045, 0.14, 0.46);
    const det = clamp(0.00055 - (midi - 36) * 0.000005, 0.00018, 0.00065);
    const sA = runString(1.0, 0xb100 + midi, damp);
    const sB = runString(1.0 + det, 0xb200 + midi, damp + 0.03);
    const sC = midi >= 48 ? runString(1.0 - det * 0.72, 0xb300 + midi, damp + 0.015) : null;

    const rng = createSeededRandom(0xb900 + midi);
    const hLen = Math.floor(sr * 0.018);
    let lp1 = 0;
    let bodyA = 0;
    let bodyB = 0;
    for (let i = 0; i < len; i++) {
        let y = sC ? 0.46 * sA[i] + 0.30 * sB[i] + 0.24 * sC[i] : 0.62 * sA[i] + 0.38 * sB[i];
        if (i < hLen) {
            lp1 = lp1 * 0.65 + (rng() * 2 - 1) * 0.35;
            y += lp1 * Math.pow(1 - i / hLen, 2.5) * 0.12;
        }
        bodyA = bodyA * 0.88 + y * 0.12;
        bodyB = bodyB * 0.96 + y * 0.04;
        const fade = i > len - 800 ? (len - i) / 800 : 1;
        out[i] = (y * 0.76 + (bodyA - bodyB) * 0.55) * fade;
    }
    normalizeAndTanh(out, 1.15);
    return buf;
};

/** C · Hunt-Crossley 非线性琴槌压缩力 + 开放泛音交感核心 */
const renderSympatheticBuffer = (ctx: AudioContext, midi: number): AudioBuffer => {
    const sr = ctx.sampleRate || 44100;
    const f0 = midiToHz(midi);
    const decayBase = clamp(3.0 * Math.pow(2, -(midi - 60) / 21), 0.95, 5.5);
    const len = Math.max(1, Math.floor(sr * clamp(decayBase * 2.0, 1.4, 5.5)));
    const buf = ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);

    const B = clamp(0.000032 * Math.pow(2, (midi - 28) / 17.5), 0.000032, 0.00088);
    const up = Math.pow(2, 0.65 / 1200);
    const dn = Math.pow(2, -0.52 / 1200);
    const maxK = midi >= 88 ? 6 : midi >= 72 ? 9 : 12;
    const maxHz = Math.min(sr * 0.44, 9600);

    const pts: Array<{
        wA: number; wB: number; wC: number; amp: number;
        dP: number; dT: number; eP: number; eT: number;
        pA: number; pB: number; pC: number;
    }> = [];
    for (let k = 1; k <= maxK; k++) {
        const fk = f0 * k * Math.sqrt(1 + B * k * k);
        if (fk >= maxHz) break;
        const amp = Math.pow(k, -1.30) * Math.max(0.18, Math.abs(Math.sin(k * Math.PI * 0.132)));
        const tau = decayBase / (1 + 0.25 * Math.pow(k - 1, 1.38));
        pts.push({
            wA: (TWO_PI * fk) / sr,
            wB: (TWO_PI * fk * up) / sr,
            wC: (TWO_PI * fk * dn) / sr,
            amp,
            dP: Math.exp(-1 / Math.max(1, sr * tau * 0.42)),
            dT: Math.exp(-1 / Math.max(1, sr * tau * 1.35)),
            eP: 0.58, eT: 0.42,
            pA: k * 0.9, pB: k * 1.4, pC: k * 0.4,
        });
    }

    const contactN = Math.max(8, Math.floor(sr * clamp(0.0042 - (midi - 48) * 0.00004, 0.0018, 0.0048)));
    const rng = createSeededRandom(0xc000 + midi * 73);
    let lp1 = 0;

    for (let i = 0; i < len; i++) {
        const contact = i < contactN ? Math.pow(Math.sin(Math.PI * (i / contactN)), 2.3) : 0;
        const pmIndex = contact * 0.85 + 0.12 * Math.exp(-i / (sr * 0.018));
        let s = 0;
        for (let j = 0; j < pts.length; j++) {
            const p = pts[j];
            const w = 0.5 * Math.sin(p.pA + pmIndex * 0.25) + 0.28 * Math.sin(p.pB) + 0.22 * Math.sin(p.pC);
            s += p.amp * (p.eP + p.eT) * w;
            p.pA += p.wA;
            p.pB += p.wB;
            p.pC += p.wC;
            p.eP *= p.dP;
            p.eT *= p.dT;
        }
        if (midi < 82) {
            const symEnv = Math.min(1, i / (sr * 0.09)) * Math.exp(-i / (sr * decayBase * 0.85));
            s += 0.045 * symEnv * Math.sin((TWO_PI * f0 * 1.498 * i) / sr);
        }
        if (i < contactN * 3) {
            lp1 = lp1 * 0.58 + (rng() * 2 - 1) * 0.42;
            s += lp1 * Math.pow(1 - i / (contactN * 3), 2.2) * 0.14;
        }
        const atk = i < 160 ? Math.sin((i / 160) * Math.PI * 0.5) : 1;
        const tail = i > len - 700 ? (len - i) / 700 : 1;
        out[i] = s * atk * tail;
    }
    normalizeAndTanh(out, 0.42);
    return buf;
};

/** D · 近场毛毡三角钢琴（《Merry Christmas Mr. Lawrence》默认音色） */
const renderFeltGrandBuffer = (ctx: AudioContext, midi: number): AudioBuffer => {
    const sr = ctx.sampleRate || 44100;
    const f0 = midiToHz(midi);
    const decayBase = clamp(2.45 * Math.pow(2, -(midi - 60) / 18.0), 0.75, 4.6);
    const len = Math.max(1, Math.floor(sr * clamp(decayBase * 2.1, 1.2, 4.8)));
    const buf = ctx.createBuffer(1, len, sr);
    const out = buf.getChannelData(0);

    const B = clamp(0.000035 * Math.pow(2, (midi - 28) / 16.5), 0.000035, 0.0009);
    const up = Math.pow(2, 1.15 / 1200);
    const dn = Math.pow(2, -0.82 / 1200);
    const maxK = midi >= 84 ? 6 : midi >= 70 ? 8 : 11;
    const maxHz = Math.min(sr * 0.40, 7200);
    const rolloff = clamp(1.52 + (midi - 48) * 0.024, 1.44, 2.35);

    const pts: Array<{
        wA: number; wB: number; wC: number; amp: number;
        dP: number; dT: number; eP: number; eT: number;
        pA: number; pB: number; pC: number;
    }> = [];
    for (let k = 1; k <= maxK; k++) {
        const fk = f0 * k * Math.sqrt(1 + B * k * k);
        if (fk >= maxHz) break;
        const amp = Math.pow(k, -rolloff) * Math.max(0.22, Math.abs(Math.sin(k * Math.PI * 0.145)));
        const tau = decayBase / (1 + 0.42 * Math.pow(k - 1, 1.5));
        pts.push({
            wA: (TWO_PI * fk) / sr,
            wB: (TWO_PI * fk * up) / sr,
            wC: (TWO_PI * fk * dn) / sr,
            amp,
            dP: Math.exp(-1 / Math.max(1, sr * tau * 0.45)),
            dT: Math.exp(-1 / Math.max(1, sr * tau * 1.15)),
            eP: 0.68, eT: 0.32,
            pA: k * 1.17, pB: k * 0.63, pC: k * 1.37,
        });
    }

    const rng = createSeededRandom(0xd000 + midi * 113);
    const atkN = Math.max(1, Math.floor(sr * clamp(0.0115 - (midi - 48) * 0.00012, 0.0055, 0.014)));
    const fLen = Math.floor(sr * 0.032);
    const kW = (TWO_PI * clamp(118 + (midi - 40) * 1.5, 110, 190)) / sr;
    const kDec = Math.exp(-1 / Math.max(1, sr * 0.011));
    let lp1 = 0;
    let lp2 = 0;
    let kEnv = 1;

    for (let i = 0; i < len; i++) {
        let s = 0;
        for (let j = 0; j < pts.length; j++) {
            const p = pts[j];
            s += p.amp * (p.eP + p.eT) * (0.50 * Math.sin(p.pA) + 0.28 * Math.sin(p.pB) + 0.22 * Math.sin(p.pC));
            p.pA += p.wA;
            p.pB += p.wB;
            p.pC += p.wC;
            p.eP *= p.dP;
            p.eT *= p.dT;
        }
        if (i < fLen) {
            const pr = i / fLen;
            const fe = Math.sin(Math.min(1, pr * 5) * Math.PI * 0.5) * Math.pow(1 - pr, 2.1);
            lp1 = lp1 * 0.78 + (rng() * 2 - 1) * 0.22;
            lp2 = lp2 * 0.78 + lp1 * 0.22;
            s += lp2 * fe * 0.28 + Math.sin(kW * i) * kEnv * 0.085;
            kEnv *= kDec;
        }
        const atk = i < atkN ? Math.sin((i / atkN) * Math.PI * 0.5) : 1;
        const tail = i > len - 700 ? (len - i) / 700 : 1;
        out[i] = s * atk * tail;
    }
    normalizeAndTanh(out, 0.45);
    return buf;
};

const getOrRenderBuffer = (
    ctx: AudioContext,
    bus: PhysicalPianoBusState,
    timbre: PhysicalPianoTimbre,
    midi: number,
): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const key = `${timbre}:${midi}`;
    const cached = bus.bufferCache.get(key);
    if (cached) return cached;
    const buf =
        timbre === 'modalPiano'
            ? renderModalBuffer(ctx, midi)
            : timbre === 'waveguidePiano'
              ? renderWaveguideBuffer(ctx, midi)
              : timbre === 'sympatheticPiano'
                ? renderSympatheticBuffer(ctx, midi)
                : renderFeltGrandBuffer(ctx, midi);
    bus.bufferCache.set(key, buf);
    return buf;
};

const ensurePhysicalBus = (ctx: AudioContext): PhysicalPianoBusState => {
    const existing = physicalBusMap.get(ctx);
    if (existing) return existing;

    const now = ctx.currentTime;
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, now);
    masterGain.connect(ctx.destination);

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-15, now);
    comp.knee.setValueAtTime(18, now);
    comp.ratio.setValueAtTime(2.2, now);
    comp.attack.setValueAtTime(0.012, now);
    comp.release.setValueAtTime(0.24, now);
    comp.connect(masterGain);

    const dryGain = ctx.createGain();
    dryGain.gain.setValueAtTime(0.92, now);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.19, now);
    const wetLp = ctx.createBiquadFilter();
    wetLp.type = 'lowpass';
    wetLp.frequency.setValueAtTime(3400, now);

    const hallIr = createSoundboardHallIr(ctx);
    const convolver = hallIr && typeof ctx.createConvolver === 'function' ? ctx.createConvolver() : null;
    if (convolver && hallIr) {
        convolver.normalize = true;
        convolver.buffer = hallIr;
        dryBus.connect(dryGain);
        dryBus.connect(convolver);
        convolver.connect(wetLp);
        wetLp.connect(wetGain);
    } else {
        dryBus.connect(dryGain);
        const fb = ctx.createGain();
        fb.gain.setValueAtTime(0.15, now);
        const dl = ctx.createDelay(0.2);
        dl.delayTime.setValueAtTime(0.09, now);
        dryBus.connect(dl);
        dl.connect(wetLp);
        wetLp.connect(fb);
        fb.connect(dl);
        wetLp.connect(wetGain);
    }
    dryGain.connect(comp);
    wetGain.connect(comp);

    // 交感共振反馈梳状线（Engine C sympatheticPiano 专用）
    const sympBus = ctx.createGain();
    sympBus.gain.setValueAtTime(0.16, now);
    const sympDelay = ctx.createDelay(0.2);
    sympDelay.delayTime.setValueAtTime(0.041, now);
    const sympLp = ctx.createBiquadFilter();
    sympLp.type = 'lowpass';
    sympLp.frequency.setValueAtTime(1900, now);
    const sympFb = ctx.createGain();
    sympFb.gain.setValueAtTime(0.36, now);
    sympBus.connect(sympDelay);
    sympDelay.connect(sympLp);
    sympLp.connect(sympFb);
    sympFb.connect(sympDelay);
    if (convolver) sympLp.connect(convolver);
    else sympLp.connect(wetLp);

    const state: PhysicalPianoBusState = {
        dryBus,
        sympBus,
        masterGain,
        bufferCache: new Map<string, AudioBuffer>(),
        activeVoices: 0,
    };
    physicalBusMap.set(ctx, state);
    return state;
};

export function mutePhysicalPianoSynths(ctx: AudioContext | null | undefined, muted: boolean): void {
    if (!ctx) return;
    const bus = physicalBusMap.get(ctx);
    if (!bus) return;
    const now = ctx.currentTime;
    const target = muted ? 0.0001 : 1;
    try {
        bus.masterGain.gain.cancelScheduledValues?.(now);
        bus.masterGain.gain.setValueAtTime(Math.max(0.0001, bus.masterGain.gain.value || target), now);
        bus.masterGain.gain.linearRampToValueAtTime(target, now + 0.02);
    } catch {
        // 忽略已关闭上下文
    }
}

export function cutPhysicalPianoSynthsTail(ctx: AudioContext | null | undefined): void {
    if (!ctx) return;
    const bus = physicalBusMap.get(ctx);
    if (!bus) return;
    const now = ctx.currentTime;
    try {
        bus.masterGain.gain.cancelScheduledValues?.(now);
        bus.masterGain.gain.setValueAtTime(Math.max(0.0001, bus.masterGain.gain.value || 1), now);
        bus.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
        bus.masterGain.gain.linearRampToValueAtTime(1, now + 0.045);
    } catch {
        // 忽略已关闭上下文
    }
}

export function playPhysicalPianoNote(
    ctx: AudioContext,
    timbre: PhysicalPianoTimbre,
    freq: number,
    velocity: StatBeatVelocity = 'mid',
    opts?: SynthNoteOptions,
): void {
    if (ctx.state !== 'running') return;
    const bus = ensurePhysicalBus(ctx);
    if (bus.activeVoices >= MAX_ACTIVE_VOICES) return;
    bus.activeVoices += 1;

    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const scale = opts?.gainScale ?? 1;
    const midi = hzToMidi(freq);
    const vel = clamp((opts?.isBass ? 0.62 : VELOCITY_LEVEL[velocity]) * Math.sqrt(Math.max(0.1, scale)), 0.16, 1.0);
    const sustain = clamp((opts?.durationSec ?? (opts?.isBass ? 1.6 : 1.3)) * 1.45, 0.34, 4.6);
    const stopAt = now + sustain + 0.38;

    const master = ctx.createGain();
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
        panner.pan.setValueAtTime(clamp(Math.log2(Math.max(60, freq) / 261.63) * 0.14, -0.38, 0.42), now);
        master.connect(panner);
        panner.connect(bus.dryBus);
    } else {
        master.connect(bus.dryBus);
    }
    if (timbre === 'sympatheticPiano') {
        master.connect(bus.sympBus);
    }

    const buf = getOrRenderBuffer(ctx, bus, timbre, midi);
    if (buf && typeof ctx.createBufferSource === 'function') {
        const src = ctx.createBufferSource();
        src.buffer = buf;

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        const bScale = timbre === 'feltGrand' ? 1.02 : timbre === 'modalPiano' ? 1.24 : 1.18;
        const startCut = clamp(freq * (2.6 + vel * 5.2) * bScale, 900, 11000);
        const endCut = Math.min(startCut, clamp(freq * (1.7 + vel * 1.4), 520, 4400));
        filter.frequency.setValueAtTime(startCut, now);
        filter.frequency.exponentialRampToValueAtTime(Math.max(240, endCut), now + Math.max(0.18, sustain * 0.72));
        filter.Q.setValueAtTime(0.5, now);

        const peak = clamp(0.18 * vel * scale, 0.008, 0.34);
        master.gain.setValueAtTime(peak, now);
        master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.78), now + sustain);
        master.gain.exponentialRampToValueAtTime(0.0003, now + sustain + 0.32);

        src.connect(filter);
        filter.connect(master);
        src.onended = () => {
            bus.activeVoices = Math.max(0, bus.activeVoices - 1);
            try {
                filter.disconnect();
                panner?.disconnect();
                master.disconnect();
            } catch {
                // 忽略已关闭上下文
            }
        };
        src.start(now);
        src.stop(Math.min(stopAt, now + buf.duration));
        return;
    }

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    master.gain.setValueAtTime(0.0006, now);
    master.gain.linearRampToValueAtTime(0.10 * vel * scale, now + 0.01);
    master.gain.exponentialRampToValueAtTime(0.0004, now + sustain + 0.25);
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
