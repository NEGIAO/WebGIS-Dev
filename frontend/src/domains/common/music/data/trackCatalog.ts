import {
    ARE_YOU_LOST_STEP_MS,
    ARE_YOU_LOST_TOTAL_STEPS,
    buildAreYouLostPianoScore,
} from './scores/areYouLostPianoScore';
import {
    buildLawrencePianoScore,
    LAWRENCE_BASE_STEP_MS,
} from './scores/lawrencePianoScore';
import {
    buildMissYouPianoScore,
    MISS_YOU_STEP_MS,
} from './scores/missYouPianoScore';

import type { HeroTrackTimbre } from './timbres';
export type { HeroTrackTimbre, HeroTimbreMode } from './timbres';
export type StatBeatVelocity = 'soft' | 'mid' | 'accent';
export type HeroTrackId = 'lawrence' | 'areYouLost' | 'missYou';

export interface SynthVoice {
    /** Pitch in Hz */
    freq: number;
    /** Sustain duration in seconds */
    durationSec: number;
    /** Relative gain multiplier (1.0 = melody, 0.35–0.55 = harmony/LH, 0.28–0.4 = soft bass) */
    gain?: number;
    /** Left-hand / bass voice flag (warmer lowpass envelope) */
    isBass?: boolean;
    /** Optional micro-delay in seconds (rolled arpeggio chord) */
    delaySec?: number;
}

export interface ScoreEvent {
    /** 8th-note grid step in [0, totalSteps - 1] */
    step: number;
    /** 0-based indices into heroStats (0..5) */
    pads: readonly number[];
    velocity: StatBeatVelocity;
    /** Optional per-step duration override in ms (12/8 intro, Andante 4/4, rit./meno mosso) */
    stepMs?: number;
    /** Musical sustain length in 8th-note steps (1=eighth, 2=quarter, 4=half) */
    durationSteps?: number;
    /** Optional exact pitch override in Hz */
    freqOverride?: number;
    /** Optional left-hand bass accompaniment notes in Hz */
    bassFreqs?: readonly number[];
    /** Full polyphonic two-hand piano voices */
    voices?: readonly SynthVoice[];
    /** Optional strum stagger in ms between simultaneous chord pads */
    strumMs?: number;
    /** Optional visual hold duration in ms */
    holdMs?: number;
}

export interface HeroTrackSection {
    step: number;
    labelKey: string;
}

export interface HeroTrackSectionMarker extends HeroTrackSection {
    ratio: number;
}

export interface HeroTrackTimeline {
    stepOffsetsMs: readonly number[];
    stepDurationsMs: readonly number[];
    totalDurationMs: number;
    sections: readonly HeroTrackSectionMarker[];
}

export interface HeroTrackSpec {
    id: HeroTrackId;
    titleKey: string;
    notes: readonly [string, string, string, string, string, string];
    frequencies: readonly [number, number, number, number, number, number];
    timbre: HeroTrackTimbre;
    stepMs: number;
    swingMs?: number;
    totalSteps: number;
    sections?: readonly HeroTrackSection[];
    score: readonly ScoreEvent[];
}

export const STAT_KEY_BINDINGS = ['1', '2', '3', '4', '5', '6'] as const;
export const STAT_NOTE_FREQUENCIES = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25] as const;

export { ARE_YOU_LOST_STEP_MS, ARE_YOU_LOST_TOTAL_STEPS };

const NOTE_SEMITONES: Record<string, number> = {
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
};

const hzCache = new Map<string, number>();

const hz = (note: string): number => {
    const cached = hzCache.get(note);
    if (cached !== undefined) return cached;
    const match = /^([A-G])([b#]?)(-?\d)$/.exec(note);
    if (!match) return 440;
    const base = NOTE_SEMITONES[match[1]] ?? 9;
    const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
    const octave = Number(match[3]);
    const midi = (octave + 1) * 12 + base + accidental;
    const freq = Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100;
    hzCache.set(note, freq);
    return freq;
};

const LAWRENCE_BUILT = buildLawrencePianoScore();

/**
 * 坂本龙一《Merry Christmas Mr. Lawrence》完整 5 页总谱（1983 原版，D♭ 大调 / B♭ 小调 5 降号）
 * 音位：0=La(B♭3) · 1=Do(D♭4) · 2=Re(E♭4) · 3=Mi(F4) · 4=Sol(A♭4) · 5=Do'(D♭5)
 */
export const LAWRENCE_MELODIC_SCORE: readonly ScoreEvent[] = Object.freeze(LAWRENCE_BUILT.events);

const ARE_YOU_LOST_BUILT = buildAreYouLostPianoScore();

/**
 * 《Are You Lost》片段节选（20 小节 / 320 个十六分音符步长，♩ = 95，A♭ 大调 4 降号，M9–M16 黄金歌唱音区 C5–Bb5 + 深沉低音八度托底，M19–M20 线性渐慢至 58 BPM）
 * 视觉层按 MIDI 音区均分 6 轨：≤51 / 52–61 / 62–70 / 71–79 / 80–87 / ≥88
 */
export const ARE_YOU_LOST_MELODIC_SCORE: readonly ScoreEvent[] = Object.freeze(ARE_YOU_LOST_BUILT.events);

const MISS_YOU_BUILT = buildMissYouPianoScore();

/**
 * 吴青峰《我好想你》完整版（1=A，4/4，♩=76，复用清透三角钢琴引擎）
 */
export const MISS_YOU_MELODIC_SCORE: readonly ScoreEvent[] = Object.freeze(MISS_YOU_BUILT.events);

export const HERO_MELODY_TRACKS: readonly HeroTrackSpec[] = Object.freeze([
    {
        id: 'areYouLost',
        titleKey: 'landing.statTrackAreYouLost',
        notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"] as const,
        frequencies: [hz('Ab3'), hz('Bb3'), hz('C4'), hz('Eb4'), hz('F4'), hz('Ab4')] as const,
        timbre: 'piano',
        stepMs: ARE_YOU_LOST_STEP_MS,
        swingMs: 0,
        totalSteps: ARE_YOU_LOST_BUILT.totalSteps,
        sections: Object.freeze(ARE_YOU_LOST_BUILT.sections),
        score: ARE_YOU_LOST_MELODIC_SCORE,
    },
    {
        id: 'lawrence',
        titleKey: 'landing.statTrackLawrence',
        notes: ['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"] as const,
        frequencies: [hz('Bb3'), hz('Db4'), hz('Eb4'), hz('F4'), hz('Ab4'), hz('Db5')] as const,
        timbre: 'crystalPiano',
        stepMs: LAWRENCE_BASE_STEP_MS,
        swingMs: 0,
        totalSteps: LAWRENCE_BUILT.totalSteps,
        sections: Object.freeze(LAWRENCE_BUILT.sections),
        score: LAWRENCE_MELODIC_SCORE,
    },
    {
        id: 'missYou',
        titleKey: 'landing.statTrackMissYou',
        notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"] as const,
        frequencies: [hz('A3'), hz('B3'), hz('C#4'), hz('E4'), hz('F#4'), hz('A4')] as const,
        timbre: 'balladPiano',
        stepMs: MISS_YOU_STEP_MS,
        swingMs: 0,
        totalSteps: MISS_YOU_BUILT.totalSteps,
        sections: Object.freeze(MISS_YOU_BUILT.sections),
        score: MISS_YOU_MELODIC_SCORE,
    },
]);

export const buildHeroTrackTimeline = (track: HeroTrackSpec): HeroTrackTimeline => {
    const eventStepMs = new Map<number, number>();
    for (const event of track.score) {
        if (typeof event.stepMs === 'number') {
            eventStepMs.set(event.step, event.stepMs);
        }
    }
    const swing = track.swingMs ?? 0;
    const stepOffsetsMs: number[] = new Array(track.totalSteps);
    const stepDurationsMs: number[] = new Array(track.totalSteps);
    let totalDurationMs = 0;
    for (let step = 0; step < track.totalSteps; step++) {
        const base = eventStepMs.get(step) ?? track.stepMs;
        const dur = Math.max(1, base + (swing ? (step % 2 === 1 ? swing : -swing) : 0));
        stepOffsetsMs[step] = totalDurationMs;
        stepDurationsMs[step] = dur;
        totalDurationMs += dur;
    }
    const sections: HeroTrackSectionMarker[] = (track.sections ?? [])
        .filter((sec) => sec.step >= 0 && sec.step < track.totalSteps)
        .sort((a, b) => a.step - b.step)
        .map((sec) => ({
            step: sec.step,
            labelKey: sec.labelKey,
            ratio: totalDurationMs > 0 ? stepOffsetsMs[sec.step] / totalDurationMs : 0,
        }));
    return { stepOffsetsMs, stepDurationsMs, totalDurationMs, sections };
};

export const findStepForTimeMs = (timeline: HeroTrackTimeline, timeMs: number): number => {
    const offsets = timeline.stepOffsetsMs;
    if (!offsets.length) return 0;
    const clamped = Math.min(Math.max(0, timeMs), Math.max(0, timeline.totalDurationMs - 1));
    let low = 0;
    let high = offsets.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (offsets[mid] <= clamped) low = mid;
        else high = mid - 1;
    }
    return low;
};

export const findSectionKeyForStep = (
    sections: readonly HeroTrackSectionMarker[],
    step: number,
): string | null => {
    if (!sections.length) return null;
    let active = sections[0].labelKey;
    for (const sec of sections) {
        if (sec.step <= step) active = sec.labelKey;
        else break;
    }
    return active;
};
