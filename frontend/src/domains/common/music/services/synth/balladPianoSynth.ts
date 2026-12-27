import type { StatBeatVelocity } from '../../data/trackCatalog';

export interface BalladSynthNoteOptions {
    durationSec?: number;
    isBass?: boolean;
    startAt?: number;
    gainScale?: number;
}

interface BalladBusState {
    dryBus: GainNode;
    masterGain: GainNode;
    bufferCache: Map<string, AudioBuffer>;
    activeVoices: number;
}

const MAX_BALLAD_VOICES = 36;
const ROOM_DURATION_SEC = 1.95;
const ROOM_PREDELAY_SEC = 0.022;
const TWO_PI = Math.PI * 2;
const BALLAD_VELOCITY_GAIN: Record<StatBeatVelocity, number> = {
    soft: 0.140,
    mid: 0.215,
    accent: 0.275,
};

const balladBusMap = new WeakMap<AudioContext, BalladBusState>();

const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0xffffffff;
    };
};

/** 抒情钢琴适度弦刚性：保留真钢琴金属弦张力感，同时避免高频八音盒铃声偏移 */
const balladInharmonicFreq = (baseFreq: number, harmonic: number, midi: number): number => {
    const stiffness = clamp(0.000032 * Math.pow(2, (midi - 28) / 17.5), 0.000032, 0.00046);
    return baseFreq * harmonic * Math.sqrt(1 + stiffness * harmonic * harmonic);
};

/** 生成温暖亲密的小型音乐厅立体声卷积脉冲响应（《我好想你》专用） */
const createWarmRoomIr = (ctx: AudioContext): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * ROOM_DURATION_SEC));
    const buffer = ctx.createBuffer(2, length, sampleRate);
    const earlyRefs: readonly [number, number][] = [
        [0.011, 0.26],
        [0.019, -0.20],
        [0.031, 0.16],
        [0.044, -0.12],
        [0.064, 0.09],
    ];

    for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        const rand = createSeededRandom(ch === 0 ? 0x4b7e13 : 0x89d2a5);
        let lp1 = 0;
        let lp2 = 0;
        for (let i = 0; i < length; i++) {
            const t = i / sampleRate;
            const norm = i / length;
            const fadeIn = Math.min(1, t / 0.018);
            const env = fadeIn * Math.pow(1 - norm, 2.3) * Math.exp(-t * 2.40);
            const white = rand() * 2 - 1;
            const damp = 0.68 + norm * 0.24;
            lp1 = lp1 * damp + white * (1 - damp);
            lp2 = lp2 * (damp * 0.93) + lp1 * (1 - damp * 0.93);
            data[i] = lp2 * env * 0.9;
        }
        for (const [delaySec, amp] of earlyRefs) {
            const offset = ch === 0 ? 0 : Math.floor(0.0032 * sampleRate);
            const idx = Math.floor(delaySec * sampleRate) + offset;
            if (idx >= 0 && idx < length) data[idx] += amp * (ch === 0 ? 1 : 0.94);
        }
    }
    return buffer;
};

/** 离屏渲染温暖木质抒情钢琴单音缓冲（《我好想你》专用，独立缓存不与他曲共享） */
const getOrRenderBalladBuffer = (
    ctx: AudioContext,
    bus: BalladBusState,
    freq: number,
): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
    const cacheKey = String(midi);
    const cached = bus.bufferCache.get(cacheKey);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate || 44100;
    const exactFreq = 440 * Math.pow(2, (midi - 69) / 12);
    // 经典三角钢琴中间甜区衰减：圆润歌唱而不闷成风琴、也不碎成吉他
    const decayBase = clamp(2.10 * Math.pow(2, -(midi - 60) / 17.0), 0.50, 3.8);
    const renderSec = clamp(decayBase * 2.1, 1.05, 4.4);
    const length = Math.max(1, Math.floor(sampleRate * renderSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    const detuneCents = clamp(0.76 - (midi - 40) * 0.009, 0.32, 0.80);
    const detuneUp = Math.pow(2, detuneCents / 1200);
    const detuneDown = Math.pow(2, (-detuneCents * 0.70) / 1200);
    const useTriple = midi >= 48;
    const strikePos = 0.125;
    const rolloffExp = clamp(1.48 + (midi - 48) * 0.024, 1.44, 2.35);
    const maxHz = Math.min(sampleRate * 0.42, 5800);
    const maxHarmonics = midi >= 78 ? 6 : midi >= 64 ? 8 : 11;

    const partials: Array<{
        omegaA: number;
        omegaB: number;
        omegaC: number;
        amp: number;
        dPrompt: number;
        dTail: number;
        phase: number;
    }> = [];

    for (let k = 1; k <= maxHarmonics; k++) {
        const fK = balladInharmonicFreq(exactFreq, k, midi);
        if (fK >= maxHz) break;
        const strikeFactor = Math.max(0.18, Math.abs(Math.sin(k * Math.PI * strikePos)));
        const warmTilt = Math.pow(0.89, k - 1);
        const amp = (Math.pow(k, -rolloffExp) * strikeFactor * warmTilt) / (k === 1 ? 0.37 : 0.51);
        const tauK = decayBase / (1 + 0.40 * Math.pow(k - 1, 1.50));
        const omegaA = (TWO_PI * fK) / sampleRate;
        partials.push({
            omegaA,
            omegaB: omegaA * (k <= 2 ? detuneUp : 1 / detuneUp),
            omegaC: omegaA * (k <= 2 ? detuneDown : 1 / detuneDown),
            amp,
            dPrompt: Math.exp(-1 / Math.max(1, sampleRate * tauK * 0.42)),
            dTail: Math.exp(-1 / Math.max(1, sampleRate * tauK * 1.15)),
            phase: (k * 1.23) % TWO_PI,
        });
    }

    // 圆润毛毡击弦起音（5.0–7.8ms），消除拨片尖刺与管风琴慢吹气
    const attackSamples = Math.max(
        1,
        Math.floor(sampleRate * clamp(0.0074 - (midi - 48) * 0.00007, 0.0050, 0.0078)),
    );
    const fadeOutSamples = Math.max(1, Math.floor(sampleRate * 0.020));
    const rand = createSeededRandom(0x201306 + midi * 83);
    const feltLen = Math.floor(sampleRate * 0.024);
    const feltDamp = clamp(0.76 + (midi - 48) * 0.003, 0.72, 0.86);
    const feltAmp = clamp(0.14 - (midi - 48) * 0.0014, 0.10, 0.15);
    const knockFreq = clamp(142 + (midi - 40) * 1.6, 130, 215);
    const knockOmega = (TWO_PI * knockFreq) / sampleRate;
    const knockDecay = Math.exp(-1 / Math.max(1, sampleRate * 0.009));
    const knockAmp = clamp(0.025 - (midi - 48) * 0.0003, 0.016, 0.026);
    // 极微弱击弦音偏（消除吉他拨弦滑音感）
    const pitchBendAmp = clamp(0.00046 - (midi - 40) * 0.000008, 0.00025, 0.00048);
    const pitchDropTau = Math.max(1, sampleRate * 0.010);

    const pCount = partials.length;
    const envPrompt = new Float64Array(pCount);
    const envTail = new Float64Array(pCount);
    const phaseA = new Float64Array(pCount);
    const phaseB = new Float64Array(pCount);
    const phaseC = new Float64Array(pCount);
    for (let p = 0; p < pCount; p++) {
        envPrompt[p] = 0.68;
        envTail[p] = 0.32;
        phaseA[p] = partials[p].phase;
        phaseB[p] = partials[p].phase * 0.61;
        phaseC[p] = partials[p].phase * 1.39;
    }

    let feltLp1 = 0;
    let feltLp2 = 0;
    let knockEnv = 1;
    let peak = 0;
    for (let i = 0; i < length; i++) {
        const pitchBend = 1 + pitchBendAmp * Math.exp(-i / pitchDropTau);
        let sample = 0;
        for (let p = 0; p < pCount; p++) {
            const pt = partials[p];
            const env = envPrompt[p] + envTail[p];
            const wave = useTriple
                ? 0.52 * Math.sin(phaseA[p]) + 0.26 * Math.sin(phaseB[p]) + 0.22 * Math.sin(phaseC[p])
                : 0.64 * Math.sin(phaseA[p]) + 0.36 * Math.sin(phaseB[p]);
            sample += pt.amp * env * wave;
            phaseA[p] += pt.omegaA * pitchBend;
            phaseB[p] += pt.omegaB * pitchBend;
            if (useTriple) phaseC[p] += pt.omegaC * pitchBend;
            envPrompt[p] *= pt.dPrompt;
            envTail[p] *= pt.dTail;
        }
        if (i < feltLen) {
            const progress = i / feltLen;
            const fEnv = Math.sin(Math.min(1, progress * 5.5) * (Math.PI * 0.5)) * Math.pow(1 - progress, 2.2);
            const w = rand() * 2 - 1;
            feltLp1 = feltLp1 * feltDamp + w * (1 - feltDamp);
            feltLp2 = feltLp2 * feltDamp + feltLp1 * (1 - feltDamp);
            sample += feltLp2 * fEnv * feltAmp;
            sample += Math.sin(knockOmega * i) * knockEnv * knockAmp;
            knockEnv *= knockDecay;
        }
        const atk = i < attackSamples ? Math.sin((i / attackSamples) * (Math.PI * 0.5)) : 1;
        const tailFade = i > length - fadeOutSamples ? (length - i) / fadeOutSamples : 1;
        const warm = Math.tanh(sample * atk * tailFade * 0.46) / 0.46;
        data[i] = warm;
        const abs = Math.abs(warm);
        if (abs > peak) peak = abs;
    }

    if (peak > 0.0001) {
        const norm = 0.70 / peak;
        for (let i = 0; i < length; i++) data[i] *= norm;
    }
    bus.bufferCache.set(cacheKey, buffer);
    return buffer;
};

const ensureBalladBus = (ctx: AudioContext): BalladBusState => {
    const existing = balladBusMap.get(ctx);
    if (existing) return existing;

    const now = ctx.currentTime;
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, now);
    masterGain.connect(ctx.destination);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, now);
    compressor.knee.setValueAtTime(22, now);
    compressor.ratio.setValueAtTime(2.2, now);
    compressor.attack.setValueAtTime(0.018, now);
    compressor.release.setValueAtTime(0.28, now);
    compressor.connect(masterGain);

    // 平衡温润三角钢琴总线（中间甜区）
    const bodyShelf = ctx.createBiquadFilter();
    bodyShelf.type = 'lowshelf';
    bodyShelf.frequency.setValueAtTime(170, now);
    bodyShelf.gain.setValueAtTime(1.4, now);

    const mudTrim = ctx.createBiquadFilter();
    mudTrim.type = 'peaking';
    mudTrim.frequency.setValueAtTime(310, now);
    mudTrim.Q.setValueAtTime(1.0, now);
    mudTrim.gain.setValueAtTime(-2.4, now);

    const bellCut = ctx.createBiquadFilter();
    bellCut.type = 'peaking';
    bellCut.frequency.setValueAtTime(2500, now);
    bellCut.Q.setValueAtTime(1.1, now);
    bellCut.gain.setValueAtTime(-1.6, now);

    const topSilk = ctx.createBiquadFilter();
    topSilk.type = 'lowpass';
    topSilk.frequency.setValueAtTime(5400, now);
    topSilk.Q.setValueAtTime(0.55, now);

    dryBus.connect(bodyShelf);
    bodyShelf.connect(mudTrim);
    mudTrim.connect(bellCut);
    bellCut.connect(topSilk);
    topSilk.connect(compressor);

    const preDelay = ctx.createDelay(0.1);
    preDelay.delayTime.setValueAtTime(ROOM_PREDELAY_SEC, now);
    const wetFilter = ctx.createBiquadFilter();
    wetFilter.type = 'lowpass';
    wetFilter.frequency.setValueAtTime(2400, now);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.25, now);

    const roomIr = createWarmRoomIr(ctx);
    if (roomIr && typeof ctx.createConvolver === 'function') {
        const convolver = ctx.createConvolver();
        convolver.normalize = true;
        convolver.buffer = roomIr;
        dryBus.connect(preDelay);
        preDelay.connect(convolver);
        convolver.connect(wetFilter);
        wetFilter.connect(wetGain);
        wetGain.connect(compressor);
    } else {
        dryBus.connect(preDelay);
        preDelay.connect(wetFilter);
        wetFilter.connect(wetGain);
        wetGain.connect(compressor);
    }

    const state: BalladBusState = { dryBus, masterGain, bufferCache: new Map(), activeVoices: 0 };
    balladBusMap.set(ctx, state);
    return state;
};

export function muteHeroBalladSynth(ctx: AudioContext | null | undefined, muted: boolean): void {
    if (!ctx) return;
    const bus = balladBusMap.get(ctx);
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

export function cutHeroBalladSynthTail(ctx: AudioContext | null | undefined): void {
    if (!ctx) return;
    const bus = balladBusMap.get(ctx);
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

export function playBalladPianoNote(
    ctx: AudioContext,
    freq: number,
    velocity: StatBeatVelocity = 'mid',
    opts?: BalladSynthNoteOptions,
): void {
    if (ctx.state !== 'running') return;
    const bus = ensureBalladBus(ctx);
    if (bus.activeVoices >= MAX_BALLAD_VOICES + 14) return;
    bus.activeVoices += 1;

    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const scale = opts?.gainScale ?? 1;
    const baseGain = opts?.isBass ? 0.21 : BALLAD_VELOCITY_GAIN[velocity];
    const hiTrim = freq <= 392 ? 1 : clamp(1 - Math.log2(freq / 392) * 0.24, 0.56, 1);
    const peak = Math.max(0.0008, baseGain * scale * hiTrim);
    const holdSec = clamp(opts?.durationSec ?? (opts?.isBass ? 1.8 : 1.25), 0.28, 4.6);
    const releaseSec = 0.28;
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

    const buf = getOrRenderBalladBuffer(ctx, bus, freq);
    if (buf && typeof ctx.createBufferSource === 'function') {
        const source = ctx.createBufferSource();
        source.buffer = buf;

        const voiceFilter = ctx.createBiquadFilter();
        voiceFilter.type = 'lowpass';
        const isMelodyVoice = !opts?.isBass && velocity !== 'soft';
        const startMult = opts?.isBass
            ? 4.4
            : isMelodyVoice
              ? clamp(3.8 + scale * 3.2, 4.0, 6.8)
              : clamp(3.2 + scale * 2.2, 3.4, 4.8);
        const startCut = clamp(
            freq * startMult,
            opts?.isBass ? 440 : isMelodyVoice ? 1800 : 1200,
            opts?.isBass ? 1800 : isMelodyVoice ? 5400 : 3600,
        );
        const endCut = Math.max(
            240,
            Math.min(
                startCut,
                clamp(freq * (opts?.isBass ? 2.0 : isMelodyVoice ? 2.1 : 1.85), opts?.isBass ? 260 : 680, isMelodyVoice ? 2600 : 1800),
            ),
        );
        voiceFilter.frequency.setValueAtTime(startCut, now);
        voiceFilter.frequency.exponentialRampToValueAtTime(endCut, now + clamp(holdSec * 0.68, 0.50, 0.85));
        voiceFilter.Q.setValueAtTime(0.55, now);

        // 平缓自然衰减（主衰减交给物理缓冲本身，避免吉他式骤断或风琴式平直）
        master.gain.setValueAtTime(peak, now);
        master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.80), now + Math.max(0.08, holdSec));
        master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);

        source.connect(voiceFilter);
        voiceFilter.connect(master);
        source.onended = () => {
            bus.activeVoices = Math.max(0, bus.activeVoices - 1);
            try {
                voiceFilter.disconnect();
                panner?.disconnect();
                master.disconnect();
            } catch {
                // 忽略已关闭上下文
            }
        };
        source.start(now);
        source.stop(Math.min(stopAt, now + buf.duration));
        return;
    }

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    master.gain.setValueAtTime(0.0006, now);
    master.gain.linearRampToValueAtTime(peak * 0.6, now + 0.014);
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
