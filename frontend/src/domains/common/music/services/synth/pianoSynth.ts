import type { HeroTrackTimbre, StatBeatVelocity } from '../../data/trackCatalog';
import {
    cutHeroBalladSynthTail,
    muteHeroBalladSynth,
    playBalladPianoNote,
} from './balladPianoSynth';
import {
    cutCharacterSynthsTail,
    muteCharacterSynths,
    playCharacterSynthNote,
} from './characterSynths';
import {
    cutLawrencePianoSynthTail,
    muteLawrencePianoSynth,
    playLawrencePianoNote,
} from './lawrencePianoSynth';
import {
    cutPhysicalPianoSynthsTail,
    mutePhysicalPianoSynths,
    playPhysicalPianoNote,
} from './physicalPianoSynths';

const MARIMBA_ENVELOPE: Record<StatBeatVelocity, { peak: number; decay: number }> = {
    soft: { peak: 0.055, decay: 0.34 },
    mid: { peak: 0.105, decay: 0.48 },
    accent: { peak: 0.145, decay: 0.62 },
};

const PIANO_VELOCITY_GAIN: Record<StatBeatVelocity, number> = {
    soft: 0.130,
    mid: 0.205,
    accent: 0.260,
};

interface BusChannel {
    dryBus: GainNode;
    masterGain: GainNode;
}

interface AmbienceBusState {
    /** 三弦清透三角钢琴共用总线（立体声音乐厅卷积残响，供《Are You Lost》与《Merry Christmas Mr. Lawrence》共用） */
    feltBus: BusChannel;
    pianoBufferCache: Map<string, AudioBuffer>;
    activeVoices: number;
}

const MAX_ACTIVE_VOICES = 40;
const HALL_DURATION_SEC = 1.95;
const HALL_PREDELAY_SEC = 0.022;
const TWO_PI = Math.PI * 2;
const ambienceBusMap = new WeakMap<AudioContext, AmbienceBusState>();

const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

export const isResumableAudioContext = (ctx: AudioContext | null | undefined): boolean =>
    Boolean(ctx && (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted'));

/** 确定性伪随机生成器，确保脉冲响应与毛毡木质触键每次一致、无毛刺波动 */
const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0xffffffff;
    };
};

/** 钢琴弦刚性非谐性频率（按 MIDI 连续指数过渡，消除相邻半音断层与金属偏移） */
const inharmonicFreq = (baseFreq: number, harmonic: number, midi: number): number => {
    const stiffness = clamp(0.000035 * Math.pow(2, (midi - 28) / 16.5), 0.000035, 0.0009);
    return baseFreq * harmonic * Math.sqrt(1 + stiffness * harmonic * harmonic);
};

/** 按钢琴键盘位置映射柔和立体声声像：低音略偏左，高音略偏右 */
const computeStereoPan = (freq: number): number =>
    clamp(Math.log2(Math.max(60, freq) / 261.63) * 0.13, -0.32, 0.34);

/** 人耳等响度（Fletcher-Munson）高频舒适衰减：保留 C5–Bb5 歌唱亮度，柔和收束极高音 */
const trebleComfortTrim = (freq: number): number => {
    if (freq <= 440) return 1;
    if (freq <= 880) {
        const t = Math.log2(freq / 440);
        return 1 - t * 0.14;
    }
    const t = Math.log2(freq / 880);
    return clamp(0.86 - t * 0.28, 0.44, 0.86);
};

/** 生成清透自然音乐厅立体声卷积脉冲响应（《Are You Lost》专用） */
const createHallImpulseResponse = (ctx: AudioContext): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * HALL_DURATION_SEC));
    const buffer = ctx.createBuffer(2, length, sampleRate);
    const earlyRefs: readonly [number, number][] = [
        [0.012, 0.28],
        [0.021, -0.22],
        [0.032, 0.18],
        [0.047, -0.14],
        [0.068, 0.11],
        [0.092, -0.08],
    ];

    for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        const rand = createSeededRandom(ch === 0 ? 0x62b4d1 : 0xa74f29);
        let lp1 = 0;
        let lp2 = 0;

        for (let i = 0; i < length; i++) {
            const t = i / sampleRate;
            const norm = i / length;
            const fadeIn = Math.min(1, t / 0.018);
            const env = fadeIn * Math.pow(1 - norm, 2.2) * Math.exp(-t * 2.45);
            const white = rand() * 2 - 1;
            const damp = 0.60 + norm * 0.28;
            lp1 = lp1 * damp + white * (1 - damp);
            lp2 = lp2 * (damp * 0.92) + lp1 * (1 - damp * 0.92);
            data[i] = lp2 * env * 0.92;
        }

        for (const [delaySec, amp] of earlyRefs) {
            const chOffset = ch === 0 ? 0 : Math.floor(0.0029 * sampleRate);
            const idx = Math.floor(delaySec * sampleRate) + chOffset;
            if (idx >= 0 && idx < length) {
                data[idx] += amp * (ch === 0 ? 1 : 0.94);
            }
        }
    }
    return buffer;
};

/** 离屏物理建模生成单音「清透三角钢琴（Clear Grand Piano）」AudioBuffer（《Are You Lost》专用） */
const getOrRenderFeltPianoBuffer = (
    ctx: AudioContext,
    bus: AmbienceBusState,
    freq: number,
): AudioBuffer | null => {
    if (typeof ctx.createBuffer !== 'function') return null;
    const midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
    const cacheKey = String(midi);
    const cached = bus.pianoBufferCache.get(cacheKey);
    if (cached) return cached;

    const sampleRate = ctx.sampleRate || 44100;
    const exactFreq = 440 * Math.pow(2, (midi - 69) / 12);
    const decayBase = clamp(2.25 * Math.pow(2, -(midi - 60) / 17.5), 0.34, 4.4);
    const renderSec = clamp(decayBase * 2.15, 0.78, 4.6);
    const length = Math.max(1, Math.floor(sampleRate * renderSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    const detuneCents = clamp(1.15 - (midi - 36) * 0.015, 0.35, 1.25);
    const detuneUp = Math.pow(2, detuneCents / 1200);
    const detuneDown = Math.pow(2, (-detuneCents * 0.72) / 1200);
    const useTripleString = midi >= 48;
    const strikePos = 0.125;
    const rolloffExp = clamp(1.38 + (midi - 48) * 0.025, 1.32, 2.35);
    const maxHz = Math.min(sampleRate * 0.42, 7800);
    const maxHarmonics = midi >= 84 ? 6 : midi >= 72 ? 8 : midi >= 54 ? 10 : 12;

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
        const strikeFactor = Math.max(0.18, Math.abs(Math.sin(k * Math.PI * strikePos)));
        const brightTilt = Math.pow(0.92, k - 1);
        const amp = (Math.pow(k, -rolloffExp) * strikeFactor * brightTilt) / (k === 1 ? 0.38 : 0.50);
        const tauK = decayBase / (1 + 0.36 * Math.pow(k - 1, 1.48));
        const omegaA = (TWO_PI * fK) / sampleRate;
        const omegaB = omegaA * (k <= 2 ? detuneUp : 1 / detuneUp);
        const omegaC = omegaA * (k <= 2 ? detuneDown : 1 / detuneDown);
        partials.push({
            omegaA,
            omegaB,
            omegaC,
            amp,
            dPrompt: Math.exp(-1 / Math.max(1, sampleRate * tauK * 0.44)),
            dTail: Math.exp(-1 / Math.max(1, sampleRate * tauK * 1.18)),
            phase: (k * 1.17) % TWO_PI,
        });
    }

    const attackSamples = Math.max(
        1,
        Math.floor(sampleRate * clamp(0.0085 - (midi - 48) * 0.00010, 0.0038, 0.011)),
    );
    const fadeOutSamples = Math.max(1, Math.floor(sampleRate * 0.018));
    const rand = createSeededRandom(0x198300 + midi * 97);

    const feltLen = Math.floor(sampleRate * 0.026);
    const feltDamp = clamp(0.70 + (midi - 48) * 0.003, 0.64, 0.84);
    const feltAmp = clamp(0.16 - (midi - 48) * 0.0018, 0.07, 0.19);
    const knockFreq = clamp(132 + (midi - 40) * 1.8, 120, 220);
    const knockOmega = (TWO_PI * knockFreq) / sampleRate;
    const knockDecay = Math.exp(-1 / Math.max(1, sampleRate * 0.009));
    const knockAmp = clamp(0.042 - (midi - 48) * 0.00055, 0.018, 0.046);
    let feltLp1 = 0;
    let feltLp2 = 0;
    let knockEnv = 1;

    const pitchBendAmp = clamp(0.0013 - (midi - 40) * 0.000022, 0.00035, 0.0014);
    const pitchDropTau = Math.max(1, sampleRate * 0.010);
    const pCount = partials.length;
    const envPrompt = new Float64Array(pCount);
    const envTail = new Float64Array(pCount);
    const phaseA = new Float64Array(pCount);
    const phaseB = new Float64Array(pCount);
    const phaseC = new Float64Array(pCount);
    for (let p = 0; p < pCount; p++) {
        envPrompt[p] = 0.66;
        envTail[p] = 0.34;
        phaseA[p] = partials[p].phase;
        phaseB[p] = partials[p].phase * 0.63;
        phaseC[p] = partials[p].phase * 1.37;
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
            const fEnv = Math.sin(Math.min(1, progress * 6) * (Math.PI * 0.5)) * Math.pow(1 - progress, 2.3);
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
        const warm = Math.tanh(shaped * 0.42) / 0.42;
        data[i] = warm;
        const abs = Math.abs(warm);
        if (abs > peak) peak = abs;
    }

    if (peak > 0.0001) {
        const norm = 0.68 / peak;
        for (let i = 0; i < length; i++) {
            data[i] *= norm;
        }
    }

    bus.pianoBufferCache.set(cacheKey, buffer);
    return buffer;
};

const createFeltBus = (ctx: AudioContext): BusChannel => {
    const now = ctx.currentTime;
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, now);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, now);
    masterGain.connect(ctx.destination);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-15, now);
    compressor.knee.setValueAtTime(18, now);
    compressor.ratio.setValueAtTime(2.1, now);
    compressor.attack.setValueAtTime(0.016, now);
    compressor.release.setValueAtTime(0.24, now);
    compressor.connect(masterGain);

    const warmShelf = ctx.createBiquadFilter();
    warmShelf.type = 'lowshelf';
    warmShelf.frequency.setValueAtTime(165, now);
    warmShelf.gain.setValueAtTime(1.6, now);

    const mudTrim = ctx.createBiquadFilter();
    mudTrim.type = 'peaking';
    mudTrim.frequency.setValueAtTime(300, now);
    mudTrim.Q.setValueAtTime(1.0, now);
    mudTrim.gain.setValueAtTime(-2.5, now);

    const comfortDip = ctx.createBiquadFilter();
    comfortDip.type = 'peaking';
    comfortDip.frequency.setValueAtTime(2400, now);
    comfortDip.Q.setValueAtTime(1.0, now);
    comfortDip.gain.setValueAtTime(-1.6, now);

    const feltRollOff = ctx.createBiquadFilter();
    feltRollOff.type = 'lowpass';
    feltRollOff.frequency.setValueAtTime(6200, now);
    feltRollOff.Q.setValueAtTime(0.55, now);

    dryBus.connect(warmShelf);
    warmShelf.connect(mudTrim);
    mudTrim.connect(comfortDip);
    comfortDip.connect(feltRollOff);
    feltRollOff.connect(compressor);

    const preDelay = ctx.createDelay(0.1);
    preDelay.delayTime.setValueAtTime(HALL_PREDELAY_SEC, now);
    const wetFilter = ctx.createBiquadFilter();
    wetFilter.type = 'lowpass';
    wetFilter.frequency.setValueAtTime(2750, now);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.23, now);

    const hallIr = createHallImpulseResponse(ctx);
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
        fallbackFeedback.gain.setValueAtTime(0.16, now);
        dryBus.connect(preDelay);
        preDelay.connect(wetFilter);
        wetFilter.connect(fallbackFeedback);
        fallbackFeedback.connect(preDelay);
        wetFilter.connect(wetGain);
        wetGain.connect(compressor);
    }

    return { dryBus, masterGain };
};

const ensureAmbienceBus = (ctx: AudioContext): AmbienceBusState => {
    const existing = ambienceBusMap.get(ctx);
    if (existing) return existing;

    const state: AmbienceBusState = {
        feltBus: createFeltBus(ctx),
        pianoBufferCache: new Map<string, AudioBuffer>(),
        activeVoices: 0,
    };
    ambienceBusMap.set(ctx, state);
    return state;
};

const applyMasterGainAction = (
    ctx: AudioContext | null | undefined,
    action: (channel: BusChannel, now: number) => void,
): void => {
    if (!ctx) return;
    const bus = ambienceBusMap.get(ctx);
    if (!bus) return;
    const now = ctx.currentTime;
    try {
        action(bus.feltBus, now);
    } catch {
        // 忽略已关闭上下文
    }
};

/** 静音/恢复总输出（平滑 20ms 淡出/淡入，消除已排程音符与残响尾音突兀残留）。 */
export function muteHeroSynth(ctx: AudioContext | null | undefined, muted: boolean): void {
    const target = muted ? 0.0001 : 1;
    applyMasterGainAction(ctx, (ch, now) => {
        ch.masterGain.gain.cancelScheduledValues?.(now);
        ch.masterGain.gain.setValueAtTime(Math.max(0.0001, ch.masterGain.gain.value || target), now);
        ch.masterGain.gain.linearRampToValueAtTime(target, now + 0.02);
    });
    muteHeroBalladSynth(ctx, muted);
    muteLawrencePianoSynth(ctx, muted);
    mutePhysicalPianoSynths(ctx, muted);
    muteCharacterSynths(ctx, muted);
}

/** 拖动进度/切曲时快速收束尾音并平滑恢复总增益。 */
export function cutHeroSynthTail(ctx: AudioContext | null | undefined): void {
    applyMasterGainAction(ctx, (ch, now) => {
        ch.masterGain.gain.cancelScheduledValues?.(now);
        ch.masterGain.gain.setValueAtTime(Math.max(0.0001, ch.masterGain.gain.value || 1), now);
        ch.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
        ch.masterGain.gain.linearRampToValueAtTime(1, now + 0.045);
    });
    cutHeroBalladSynthTail(ctx);
    cutLawrencePianoSynthTail(ctx);
    cutPhysicalPianoSynthsTail(ctx);
    cutCharacterSynthsTail(ctx);
}

export interface SynthNoteOptions {
    durationSec?: number;
    isBass?: boolean;
    /** Exact AudioContext.currentTime to schedule on (sample-accurate lookahead clock) */
    startAt?: number;
    /** Relative loudness multiplier (1.0 = standard voice) */
    gainScale?: number;
}

export function playHeroSynthNote(
    ctx: AudioContext,
    timbre: HeroTrackTimbre,
    freq: number,
    velocity: StatBeatVelocity = 'mid',
    opts?: SynthNoteOptions,
): void {
    // 仅在音频上下文处于 running 状态时调度节点，避免挂起期间积压爆音
    if (ctx.state !== 'running') return;
    // ── 4 种零依赖物理建模钢琴引擎（A/B/C/D，D feltGrand 为《Merry Christmas Mr. Lawrence》默认音色） ──
    if (
        timbre === 'feltGrand'
        || timbre === 'modalPiano'
        || timbre === 'waveguidePiano'
        || timbre === 'sympatheticPiano'
    ) {
        playPhysicalPianoNote(ctx, timbre, freq, velocity, opts);
        return;
    }
    // ── 《Merry Christmas Mr. Lawrence》银色清透音乐会三角钢琴引擎（保留供手动切换） ──
    if (timbre === 'crystalPiano') {
        playLawrencePianoNote(ctx, freq, velocity, opts);
        return;
    }
    // ── 《我好想你》专用温暖抒情钢琴引擎（完全独立总线，零影响前两首） ──
    if (timbre === 'balladPiano') {
        playBalladPianoNote(ctx, freq, velocity, opts);
        return;
    }
    // ── 可选特色乐器引擎（八音盒 / 风琴 / 吉他，各自独立总线与缓冲缓存） ──
    if (timbre === 'musicBox' || timbre === 'organ' || timbre === 'guitar') {
        playCharacterSynthNote(ctx, timbre, freq, velocity, opts);
        return;
    }
    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const busState = ensureAmbienceBus(ctx);
    if (busState.activeVoices >= MAX_ACTIVE_VOICES + 18) return;
    busState.activeVoices += 1;

    const master = ctx.createGain();
    const panner =
        typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
        const pan = clamp(computeStereoPan(freq) * 1.24, -0.42, 0.44);
        panner.pan.setValueAtTime(pan, now);
        master.connect(panner);
        panner.connect(busState.feltBus.dryBus);
    } else {
        master.connect(busState.feltBus.dryBus);
    }
    const scale = opts?.gainScale ?? 1;

    // ── 三弦清透三角钢琴引擎（连续力度动态滤波 + 自然踏板衰减，供《Are You Lost》专用） ──
    if (timbre === 'piano' || opts?.isBass) {
        const midi = clamp(Math.round(69 + 12 * Math.log2(Math.max(27.5, freq) / 440)), 21, 108);
        const hiTrim = trebleComfortTrim(freq);
        const baseGain = opts?.isBass ? 0.185 : PIANO_VELOCITY_GAIN[velocity];
        const peak = Math.max(0.0008, baseGain * scale * hiTrim);
        const regDecayCap = midi >= 84 ? 1.05 : midi >= 74 ? 1.65 : 4.4;
        const holdSec = clamp(opts?.durationSec ?? (opts?.isBass ? 1.45 : 1.1), 0.24, regDecayCap);
        const releaseSec = midi >= 84 ? 0.20 : 0.24;
        const stopAt = now + holdSec + releaseSec + 0.03;

        const pianoBuf = getOrRenderFeltPianoBuffer(ctx, busState, freq);

        if (pianoBuf && typeof ctx.createBufferSource === 'function') {
            const source = ctx.createBufferSource();
            source.buffer = pianoBuf;

            const voiceFilter = ctx.createBiquadFilter();
            voiceFilter.type = 'lowpass';
            const startMult = opts?.isBass
                ? clamp(3.6 + scale * 2.4, 3.8, 5.4)
                : clamp(3.2 + scale * 4.4, 3.4, 8.2);
            const endMult = opts?.isBass ? 2.0 : clamp(1.9 + scale * 1.2, 2.0, 3.1);
            const startCutoff = clamp(freq * startMult, opts?.isBass ? 420 : 1400, opts?.isBass ? 2200 : 7200);
            const endCutoff = Math.max(
                200,
                Math.min(startCutoff, clamp(freq * endMult, opts?.isBass ? 280 : 850, opts?.isBass ? 1100 : 3400)),
            );
            voiceFilter.frequency.setValueAtTime(startCutoff, now);
            voiceFilter.frequency.exponentialRampToValueAtTime(endCutoff, now + Math.max(0.18, holdSec * 0.72));
            voiceFilter.Q.setValueAtTime(0.55, now);

            master.gain.setValueAtTime(peak, now);
            master.gain.exponentialRampToValueAtTime(Math.max(0.0005, peak * 0.82), now + Math.max(0.05, holdSec));
            master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);

            source.connect(voiceFilter);
            voiceFilter.connect(master);
            source.onended = () => {
                busState.activeVoices = Math.max(0, busState.activeVoices - 1);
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
        master.gain.linearRampToValueAtTime(peak * 0.6, now + 0.01);
        master.gain.exponentialRampToValueAtTime(0.0004, now + holdSec + releaseSec);
        osc.connect(master);
        osc.onended = () => {
            busState.activeVoices = Math.max(0, busState.activeVoices - 1);
            try {
                panner?.disconnect();
                master.disconnect();
            } catch {
                // 忽略已关闭上下文
            }
        };
        osc.start(now);
        osc.stop(stopAt);
        return;
    }

    const env = MARIMBA_ENVELOPE[velocity];
    const decay = clamp(opts?.durationSec ?? env.decay, 0.32, 3.2);
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const overtoneGain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2, now);
    overtoneGain.gain.setValueAtTime(0.18, now);

    master.gain.setValueAtTime(0.001, now);
    master.gain.linearRampToValueAtTime(Math.max(0.0008, env.peak * scale), now + 0.012);
    master.gain.exponentialRampToValueAtTime(0.0008, now + decay);

    osc.connect(master);
    overtone.connect(overtoneGain);
    overtoneGain.connect(master);

    const stopAt = now + decay + 0.02;
    osc.onended = () => {
        busState.activeVoices = Math.max(0, busState.activeVoices - 1);
        try {
            panner?.disconnect();
            master.disconnect();
        } catch {
            // 忽略已关闭上下文
        }
    };
    osc.start(now);
    overtone.start(now);
    osc.stop(stopAt);
    overtone.stop(stopAt);
}
