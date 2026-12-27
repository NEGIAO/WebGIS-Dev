import type { HeroTrackTimbre, StatBeatVelocity } from '../data/heroMelodyScores';

const MARIMBA_ENVELOPE: Record<StatBeatVelocity, { peak: number; decay: number }> = {
    soft: { peak: 0.055, decay: 0.34 },
    mid: { peak: 0.105, decay: 0.48 },
    accent: { peak: 0.145, decay: 0.62 },
};

const PIANO_ENVELOPE: Record<StatBeatVelocity, { peak: number; decay: number }> = {
    soft: { peak: 0.052, decay: 0.68 },
    mid: { peak: 0.095, decay: 0.92 },
    accent: { peak: 0.132, decay: 1.24 },
};

interface AmbienceBusState {
    dryBus: GainNode;
    masterGain: GainNode;
    activeVoices: number;
}

const MAX_ACTIVE_VOICES = 32;
const ambienceBusMap = new WeakMap<AudioContext, AmbienceBusState>();

export const isResumableAudioContext = (ctx: AudioContext | null | undefined): boolean =>
    Boolean(ctx && (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted'));

const ensureAmbienceBus = (ctx: AudioContext): AmbienceBusState => {
    const existing = ambienceBusMap.get(ctx);
    if (existing) return existing;

    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(1, ctx.currentTime);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(1, ctx.currentTime);
    masterGain.connect(ctx.destination);

    // 温和动态压缩器：高潮强和弦不削波失真，轻奏部分保持自然通透
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, ctx.currentTime);
    compressor.knee.setValueAtTime(12, ctx.currentTime);
    compressor.ratio.setValueAtTime(4, ctx.currentTime);
    compressor.attack.setValueAtTime(0.005, ctx.currentTime);
    compressor.release.setValueAtTime(0.18, ctx.currentTime);
    compressor.connect(masterGain);

    dryBus.connect(compressor);

    // 双抽头大厅低通残响，营造真实三角钢琴木腔与音乐厅空气感
    const delayA = ctx.createDelay(0.5);
    delayA.delayTime.setValueAtTime(0.135, ctx.currentTime);
    const delayB = ctx.createDelay(0.5);
    delayB.delayTime.setValueAtTime(0.205, ctx.currentTime);
    const wetFilter = ctx.createBiquadFilter();
    wetFilter.type = 'lowpass';
    wetFilter.frequency.setValueAtTime(1850, ctx.currentTime);
    const feedback = ctx.createGain();
    feedback.gain.setValueAtTime(0.22, ctx.currentTime);
    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.24, ctx.currentTime);

    dryBus.connect(delayA);
    dryBus.connect(delayB);
    delayA.connect(wetFilter);
    delayB.connect(wetFilter);
    wetFilter.connect(feedback);
    feedback.connect(delayA);
    wetFilter.connect(wetGain);
    wetGain.connect(compressor);

    const state: AmbienceBusState = { dryBus, masterGain, activeVoices: 0 };
    ambienceBusMap.set(ctx, state);
    return state;
};

/** 静音/恢复总输出（平滑 20ms 淡出/淡入，消除已排程音符与残响尾音突兀残留）。 */
export function muteHeroSynth(ctx: AudioContext | null | undefined, muted: boolean): void {
    if (!ctx) return;
    const bus = ambienceBusMap.get(ctx);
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

/** 拖动进度/切曲时快速收束尾音并平滑恢复总增益。 */
export function cutHeroSynthTail(ctx: AudioContext | null | undefined): void {
    if (!ctx) return;
    const bus = ambienceBusMap.get(ctx);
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
    const now = Math.max(ctx.currentTime, opts?.startAt ?? ctx.currentTime);
    const busState = ensureAmbienceBus(ctx);
    const sparseVoice = busState.activeVoices >= MAX_ACTIVE_VOICES;
    if (busState.activeVoices >= MAX_ACTIVE_VOICES + 16) return;
    busState.activeVoices += 1;
    const master = ctx.createGain();
    master.connect(busState.dryBus);
    const scale = opts?.gainScale ?? 1;

    if (timbre === 'piano' || opts?.isBass) {
        const env = PIANO_ENVELOPE[velocity];
        const decay = Math.min(4.2, Math.max(0.28, opts?.durationSec ?? env.decay));
        // 高音区 8va 适度收柔，避免晶莹前奏刺耳
        const hiTrim = freq > 1100 ? 0.68 : freq > 800 ? 0.84 : 1;
        const peak = Math.max(0.0008, (opts?.isBass ? 0.056 : env.peak) * scale * hiTrim);
        const attack = opts?.isBass ? 0.014 : 0.008;

        // 动态低通琴槌滤波器：起音明亮，随延音自然变暖收拢
        const hammerFilter = ctx.createBiquadFilter();
        hammerFilter.type = 'lowpass';
        hammerFilter.Q.setValueAtTime(0.7, now);
        hammerFilter.frequency.setValueAtTime(Math.min(7200, freq * (opts?.isBass ? 3.2 : 6.2)), now);
        hammerFilter.frequency.exponentialRampToValueAtTime(Math.max(380, freq * 1.65), now + decay * 0.55);
        hammerFilter.connect(master);

        const stringA = ctx.createOscillator();
        const stringB = ctx.createOscillator();
        const gainB = ctx.createGain();
        const harmonic2 = ctx.createOscillator();
        const gainH2 = ctx.createGain();

        stringA.type = 'triangle';
        stringA.frequency.setValueAtTime(freq, now);
        stringB.type = 'sine';
        stringB.frequency.setValueAtTime(freq * 1.0018, now);
        gainB.gain.setValueAtTime(0.62, now);

        harmonic2.type = 'sine';
        harmonic2.frequency.setValueAtTime(freq * 2, now);
        gainH2.gain.setValueAtTime(opts?.isBass ? 0.14 : 0.22, now);
        gainH2.gain.exponentialRampToValueAtTime(0.001, now + decay * 0.42);

        master.gain.setValueAtTime(0.0008, now);
        master.gain.linearRampToValueAtTime(peak, now + attack);
        master.gain.exponentialRampToValueAtTime(0.0006, now + decay);

        stringA.connect(hammerFilter);
        stringB.connect(gainB);
        gainB.connect(hammerFilter);
        harmonic2.connect(gainH2);
        gainH2.connect(hammerFilter);

        const stopAt = now + decay + 0.04;
        stringA.onended = () => {
            busState.activeVoices = Math.max(0, busState.activeVoices - 1);
            try {
                hammerFilter.disconnect();
                master.disconnect();
            } catch {
                // 忽略已关闭上下文
            }
        };
        stringA.start(now);
        stringB.start(now);
        harmonic2.start(now);
        stringA.stop(stopAt);
        stringB.stop(stopAt);
        harmonic2.stop(stopAt);

        // 低中音区补充微失谐下偏弦，厚实木腔共鸣（超复音阈值时跳过以保护移动端 CPU）
        if (!sparseVoice && freq < 450) {
            const stringC = ctx.createOscillator();
            const gainC = ctx.createGain();
            stringC.type = 'sine';
            stringC.frequency.setValueAtTime(freq * 0.9986, now);
            gainC.gain.setValueAtTime(0.32, now);
            stringC.connect(gainC);
            gainC.connect(hammerFilter);
            stringC.start(now);
            stringC.stop(stopAt);
        }

        if (!sparseVoice && !opts?.isBass && freq < 1600) {
            const harmonic3 = ctx.createOscillator();
            const gainH3 = ctx.createGain();
            harmonic3.type = 'sine';
            harmonic3.frequency.setValueAtTime(freq * 3, now);
            gainH3.gain.setValueAtTime(0.085, now);
            gainH3.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
            harmonic3.connect(gainH3);
            gainH3.connect(hammerFilter);
            harmonic3.start(now);
            harmonic3.stop(now + 0.11);
        }
        return;
    }

    const env = MARIMBA_ENVELOPE[velocity];
    const decay = Math.min(3.2, Math.max(0.32, opts?.durationSec ?? env.decay));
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
