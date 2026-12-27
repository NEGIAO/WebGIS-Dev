import type { StatBeatVelocity } from '../../data/trackCatalog';
import type { SynthNoteOptions } from './pianoSynth';

/**
 * 坂本龙一《Merry Christmas Mr. Lawrence》专属「银色清透音乐会三角钢琴」物理建模引擎
 * 与《Are You Lost》（feltBus）及《我好想你》（balladPianoSynth）完全独立总线与缓冲区：
 * - 更清脆的击弦瞬态与明亮高次泛音（rolloffExp 1.22 / brightTilt 0.955 / 轻薄毛毡噪声）
 * - 柔和保留 F6–Db7 超高音歌唱透明度（绝不发闷，也绝非八音盒三角波振荡器）
 * - 轻盈空灵 1.65s 立体声音乐厅卷积残响 + 去浑浊空气感 EQ（lowpass 8600 Hz / highshelf +1.8 dB @ 4200 Hz）
 */

const LAWRENCE_VELOCITY_GAIN: Record<StatBeatVelocity, number> = {
    soft: 0.125,
    mid: 0.215,
    accent: 0.275,
};

interface LawrenceBusState {
    dryBus: GainNode;
    masterGain: GainNode;
    bufferCache: Map<string, AudioBuffer>;
    activeVoices: number;
}

const MAX_LAWRENCE_VOICES = 56;
const HALL_DURATION_SEC = 1.65;
const HALL_PREDELAY_SEC = 0.026;
const TWO_PI = Math.PI * 2;
const lawrenceBusMap = new WeakMap<AudioContext, LawrenceBusState>();

const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0xffffffff;
    };
};

/** 音乐会三角钢琴弦刚性非谐性（略清亮，保留银色光泽） */
const inharmonicFreq = (baseFreq: number, harmonic: number, midi: number): number => {
    const stiffness = clamp(0.000038 * Math.pow(2, (midi - 28) / 16.0), 0.000038, 0.00105);
    return baseFreq * harmonic * Math.sqrt(1 + stiffness * harmonic * harmonic);
};

/** 略宽的钢琴键盘立体声声像（低音偏左、超高音清透偏右） */
const computeStereoPan = (freq: number): number =>
    clamp(Math.log2(Math.max(55, freq) / 261.63) * 0.16, -0.44, 0.48);

/** 专为 F6–Db7（1397–2217 Hz）校准的银色高音等响度曲线：清亮通透但不刺耳 */
const lawrenceTrebleTrim = (freq: number): number => {
    if (freq <= 520) return 1;
    if (freq <= 1046) {
        return 1 - Math.log2(freq / 520) * 0.08;
    }
    if (freq <= 2093) {
        return clamp(0.92 - Math.log2(freq / 1046) * 0.22, 0.68, 0.92);
    }
    return clamp(0.68 - Math.log2(freq / 2093) * 0.20, 0.56, 0.68);
};

/** 生成轻盈空灵的 1.65s 立体声音乐厅脉冲响应 */
const createSilverHallIr = (ctx: AudioContext): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * HALL_DURATION_SEC));
    const buffer = ctx.createBuffer(2, length, sampleRate);
    const earlyRefs: readonly [number, number][] = [
        [0.011, 0.26],
        [0.019, -0.20],
        [0.029, 0.17],
        [0.043, -0.13],
        [0.062, 0.10],
        [0.084, -0.07],
    ];

    for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        const rand = createSeededRandom(ch === 0 ? 0x1983a1 : 0x1983f7);
        let lp1 = 0;
        let lp2 = 0;

        for (let i = 0; i < length; i++) {
            const t = i / sampleRate;
            const norm = i / length;
            const fadeIn = Math.min(1, t / 0.014);
            const env = fadeIn * Math.pow(1 - norm, 2.35) * Math.exp(-t * 2.85);
            const white = rand() * 2 - 1;
            const damp = 0.48 + norm * 0.30;
            lp1 = lp1 * damp + white * (1 - damp);
            lp2 = lp2 * (damp * 0.88) + lp1 * (1 - damp * 0.88);
            data[i] = lp2 * env * 0.90;
        }

        for (const [delaySec, amp] of earlyRefs) {
            const chOffset = ch === 0 ? 0 : Math.floor(0.0024 * sampleRate);
            const idx = Math.floor(delaySec * sampleRate) + chOffset;
            if (idx >= 0 && idx < length) {
                data[idx] += amp * (ch === 0 ? 1 : 0.95);
            }
        }
    }
    return buffer;
};

/** 离屏物理建模生成单音「银色清透音乐会三角钢琴」AudioBuffer */
const getOrRenderLawrenceBuffer = (
    ctx: AudioContext,
    bus: LawrenceBusState,
    freq: number,
): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
    const cacheKey = String(midi);
    const cached = bus.bufferCache.get(cacheKey);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate || 44100;
    const exactFreq = 440 * Math.pow(2, (midi - 69) / 12);
    // 高音区保持充沛自然延音（下限 0.92s），消除“叮”一下就断的八音盒断层
    const decayBase = clamp(2.55 * Math.pow(2, -(midi - 60) / 21.5), 0.92, 4.5);
    const renderSec = clamp(decayBase * 2.2, 1.35, 4.8);
    const length = Math.max(1, Math.floor(sampleRate * renderSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    // 更紧密的三弦同度调音：保留银色光泽，消除颤抖跑音感
    const detuneCents = clamp(0.85 - (midi - 36) * 0.011, 0.25, 0.95);
    const detuneUp = Math.pow(2, detuneCents / 1200);
    const detuneDown = Math.pow(2, (-detuneCents * 0.68) / 1200);
    const useTripleString = midi >= 48;
    const strikePos = 0.118;
    // 高音区适度收敛滚降斜率，保证前奏与主歌泛音密度连贯一致
    const rolloffExp = clamp(1.26 + (midi - 48) * 0.015, 1.22, 1.78);
    const maxHz = Math.min(sampleRate * 0.44, 10400);
    const maxHarmonics = midi >= 90 ? 6 : midi >= 78 ? 8 : midi >= 56 ? 11 : 13;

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
        const fK = inharmonicFreq(exactFreq, k, midi);
        if (fK >= maxHz) break;
        const strikeFactor = Math.max(0.20, Math.abs(Math.sin(k * Math.PI * strikePos)));
        const brightTilt = Math.pow(0.955, k - 1);
        const amp = (Math.pow(k, -rolloffExp) * strikeFactor * brightTilt) / (k === 1 ? 0.36 : 0.47);
        const tauK = decayBase / (1 + 0.30 * Math.pow(k - 1, 1.42));
        const omegaA = (TWO_PI * fK) / sampleRate;
        const omegaB = omegaA * (k <= 2 ? detuneUp : 1 / detuneUp);
        const omegaC = omegaA * (k <= 2 ? detuneDown : 1 / detuneDown);
        partials.push({
            omegaA,
            omegaB,
            omegaC,
            amp,
            dPrompt: Math.exp(-1 / Math.max(1, sampleRate * tauK * 0.48)),
            dTail: Math.exp(-1 / Math.max(1, sampleRate * tauK * 1.24)),
            phase: (k * 1.13) % TWO_PI,
        });
    }

    // 利落清脆的钢琴击弦起音（比毛毡钢琴更快，无爆音）
    const attackSamples = Math.max(
        1,
        Math.floor(sampleRate * clamp(0.0062 - (midi - 48) * 0.00008, 0.0028, 0.0078)),
    );
    const fadeOutSamples = Math.max(1, Math.floor(sampleRate * 0.018));
    const rand = createSeededRandom(0x198312 + midi * 131);

    // 保留高音区击槌触键与木腔厚度，让前奏与主歌听起来像同一架三角钢琴
    const feltLen = Math.floor(sampleRate * 0.020);
    const feltDamp = clamp(0.60 + (midi - 48) * 0.0025, 0.56, 0.74);
    const feltAmp = clamp(0.13 - (midi - 48) * 0.0009, 0.085, 0.14);
    const knockFreq = clamp(148 + (midi - 40) * 1.9, 140, 240);
    const knockOmega = (TWO_PI * knockFreq) / sampleRate;
    const knockDecay = Math.exp(-1 / Math.max(1, sampleRate * 0.0085));
    const knockAmp = clamp(0.040 - (midi - 48) * 0.00032, 0.026, 0.044);
    let feltLp1 = 0;
    let feltLp2 = 0;
    let knockEnv = 1;

    const pitchBendAmp = clamp(0.0010 - (midi - 40) * 0.000018, 0.00028, 0.0011);
    const pitchDropTau = Math.max(1, sampleRate * 0.0085);
    const pCount = partials.length;
    const envPrompt = new Float64Array(pCount);
    const envTail = new Float64Array(pCount);
    const phaseA = new Float64Array(pCount);
    const phaseB = new Float64Array(pCount);
    const phaseC = new Float64Array(pCount);
    for (let p = 0; p < pCount; p++) {
        envPrompt[p] = 0.62;
        envTail[p] = 0.38;
        phaseA[p] = partials[p].phase;
        phaseB[p] = partials[p].phase * 0.61;
        phaseC[p] = partials[p].phase * 1.39;
    }

    let peak = 0;
    for (let i = 0; i < length; i++) {
        const pitchBend = 1 + pitchBendAmp * Math.exp(-i / pitchDropTau);
        let sample = 0;
        for (let p = 0; p < pCount; p++) {
            const pt = partials[p];
            const env = envPrompt[p] + envTail[p];
            const wave = useTripleString
                ? 0.50 * Math.sin(phaseA[p]) + 0.28 * Math.sin(phaseB[p]) + 0.22 * Math.sin(phaseC[p])
                : 0.64 * Math.sin(phaseA[p]) + 0.36 * Math.sin(phaseB[p]);
            sample += pt.amp * env * wave;
            phaseA[p] += pt.omegaA * pitchBend;
            phaseB[p] += pt.omegaB * pitchBend;
            if (useTripleString) phaseC[p] += pt.omegaC * pitchBend;
            envPrompt[p] *= pt.dPrompt;
            envTail[p] *= pt.dTail;
        }

        if (i < feltLen) {
            const progress = i / feltLen;
            const fEnv = Math.sin(Math.min(1, progress * 7) * (Math.PI * 0.5)) * Math.pow(1 - progress, 2.5);
            const w = rand() * 2 - 1;
            feltLp1 = feltLp1 * feltDamp + w * (1 - feltDamp);
            feltLp2 = feltLp2 * feltDamp + feltLp1 * (1 - feltDamp);
            sample += feltLp2 * fEnv * feltAmp;
            sample += Math.sin(knockOmega * i) * knockEnv * knockAmp;
            knockEnv *= knockDecay;
        }

        const atk = i < attackSamples ? Math.sin((i / attackSamples) * (Math.PI * 0.5)) : 1;
        const tailFade = i > length - fadeOutSamples ? (length - i) / fadeOutSamples : 1;
        const shaped = sample * atk * tailFade;
        const silver = Math.tanh(shaped * 0.36) / 0.36;
        data[i] = silver;
        const abs = Math.abs(silver);
        if (abs > peak) peak = abs;
    }

    if (peak > 0.0001) {
        const norm = 0.70 / peak;
        for (let i = 0; i < length; i++) {
            data[i] *= norm;
        }
    }

    bus.bufferCache.set(cacheKey, buffer);
    return buffer;
};

const ensureLawrenceBus = (ctx: AudioContext): LawrenceBusState => {
    const existing = lawrenceBusMap.get(ctx);
    if (existing) return existing;

    const now = ctx.currentTime;
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, now);
    masterGain.connect(ctx.destination);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, now);
    compressor.knee.setValueAtTime(16, now);
    compressor.ratio.setValueAtTime(2.0, now);
    compressor.attack.setValueAtTime(0.012, now);
    compressor.release.setValueAtTime(0.22, now);
    compressor.connect(masterGain);

    // 专属银色通透 EQ：低音紧致不浑浊、高频轻盈带空气感
    const bassAnchor = ctx.createBiquadFilter();
    bassAnchor.type = 'lowshelf';
    bassAnchor.frequency.setValueAtTime(140, now);
    bassAnchor.gain.setValueAtTime(0.8, now);

    const mudTrim = ctx.createBiquadFilter();
    mudTrim.type = 'peaking';
    mudTrim.frequency.setValueAtTime(320, now);
    mudTrim.Q.setValueAtTime(1.1, now);
    mudTrim.gain.setValueAtTime(-3.0, now);

    const airShelf = ctx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.setValueAtTime(4200, now);
    airShelf.gain.setValueAtTime(1.8, now);

    const silverRollOff = ctx.createBiquadFilter();
    silverRollOff.type = 'lowpass';
    silverRollOff.frequency.setValueAtTime(8600, now);
    silverRollOff.Q.setValueAtTime(0.5, now);

    dryBus.connect(bassAnchor);
    bassAnchor.connect(mudTrim);
    mudTrim.connect(airShelf);
    airShelf.connect(silverRollOff);
    silverRollOff.connect(compressor);

    const preDelay = ctx.createDelay(0.1);
    preDelay.delayTime.setValueAtTime(HALL_PREDELAY_SEC, now);
    const wetFilter = ctx.createBiquadFilter();
    wetFilter.type = 'lowpass';
    wetFilter.frequency.setValueAtTime(3800, now);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.20, now);

    const hallIr = createSilverHallIr(ctx);
    if (hallIr && typeof ctx.createConvolver === 'function') {
        const convolver = ctx.createConvolver();
        convolver.normalize = true;
        convolver.buffer = hallIr;
        dryBus.connect(preDelay);
        preDelay.connect(convolver);
        convolver.connect(wetFilter);
        wetFilter.connect(wetGain);
        wetGain.connect(compressor);
    } else {
        const fallbackFeedback = ctx.createGain();
        fallbackFeedback.gain.setValueAtTime(0.14, now);
        dryBus.connect(preDelay);
        preDelay.connect(wetFilter);
        wetFilter.connect(fallbackFeedback);
        fallbackFeedback.connect(preDelay);
        wetFilter.connect(wetGain);
        wetGain.connect(compressor);
    }

    const state: LawrenceBusState = {
        dryBus,
        masterGain,
        bufferCache: new Map<string, AudioBuffer>(),
        activeVoices: 0,
    };
    lawrenceBusMap.set(ctx, state);
    return state;
};

export function muteLawrencePianoSynth(ctx: AudioContext | null | undefined, muted: boolean): void {
    if (!ctx) return;
    const bus = lawrenceBusMap.get(ctx);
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

export function cutLawrencePianoSynthTail(ctx: AudioContext | null | undefined): void {
    if (!ctx) return;
    const bus = lawrenceBusMap.get(ctx);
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

export function playLawrencePianoNote(
    ctx: AudioContext,
    freq: number,
    velocity: StatBeatVelocity = 'mid',
    opts?: SynthNoteOptions,
): void {
    if (ctx.state !== 'running') return;
    const bus = ensureLawrenceBus(ctx);
    if (bus.activeVoices >= MAX_LAWRENCE_VOICES) return;
    bus.activeVoices += 1;

    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const scale = opts?.gainScale ?? 1;
    const midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
    const hiTrim = lawrenceTrebleTrim(freq);
    const baseGain = opts?.isBass ? 0.175 : LAWRENCE_VELOCITY_GAIN[velocity];
    const peak = Math.max(0.0008, baseGain * scale * hiTrim);
    const regDecayCap = midi >= 92 ? 1.45 : midi >= 80 ? 2.15 : 4.5;
    const holdSec = clamp(opts?.durationSec ?? (opts?.isBass ? 1.55 : 1.25), 0.26, regDecayCap);
    const releaseSec = midi >= 88 ? 0.24 : 0.26;
    const stopAt = now + holdSec + releaseSec + 0.03;

    const master = ctx.createGain();
    const panner =
        typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
        panner.pan.setValueAtTime(computeStereoPan(freq), now);
        master.connect(panner);
        panner.connect(bus.dryBus);
    } else {
        master.connect(bus.dryBus);
    }

    const pianoBuf = getOrRenderLawrenceBuffer(ctx, bus, freq);
    if (pianoBuf && typeof ctx.createBufferSource === 'function') {
        const source = ctx.createBufferSource();
        source.buffer = pianoBuf;

        const voiceFilter = ctx.createBiquadFilter();
        voiceFilter.type = 'lowpass';
        const startMult = opts?.isBass
            ? clamp(3.4 + scale * 2.2, 3.6, 5.2)
            : clamp(4.2 + scale * 4.5, 4.4, 9.5);
        const endMult = opts?.isBass ? 2.0 : clamp(2.2 + scale * 1.4, 2.3, 3.8);
        const startCutoff = clamp(freq * startMult, opts?.isBass ? 420 : 1800, opts?.isBass ? 2400 : 9600);
        const endCutoff = Math.max(
            220,
            Math.min(startCutoff, clamp(freq * endMult, opts?.isBass ? 300 : 1100, opts?.isBass ? 1300 : 4800)),
        );
        voiceFilter.frequency.setValueAtTime(startCutoff, now);
        voiceFilter.frequency.exponentialRampToValueAtTime(endCutoff, now + Math.max(0.18, holdSec * 0.78));
        voiceFilter.Q.setValueAtTime(0.5, now);

        master.gain.setValueAtTime(peak, now);
        master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.80), now + Math.max(0.05, holdSec));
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
        source.stop(Math.min(stopAt, now + pianoBuf.duration));
        return;
    }

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    master.gain.setValueAtTime(0.0006, now);
    master.gain.linearRampToValueAtTime(peak * 0.6, now + 0.008);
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
