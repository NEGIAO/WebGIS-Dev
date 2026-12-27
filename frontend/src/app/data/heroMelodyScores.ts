export type StatBeatVelocity = 'soft' | 'mid' | 'accent';
export type HeroTrackId = 'lawrence' | 'canon';
export type HeroTrackTimbre = 'piano' | 'marimba';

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

export const CANON_STEP_MS = 242;
export const CANON_TOTAL_STEPS = 64;

const VELOCITIES: readonly StatBeatVelocity[] = ['soft', 'mid', 'accent'];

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

type VoiceTuple = readonly [notes: readonly string[], dur: number, gain: number, isBass?: boolean, delaySec?: number];

const v = (notes: string | readonly string[], dur: number, gain = 1, isBass = false, delaySec?: number): SynthVoice[] => {
    const list = Array.isArray(notes) ? notes : [notes];
    return list.map((n, i) => ({
        freq: hz(n),
        durationSec: dur,
        gain,
        ...(isBass ? { isBass: true } : {}),
        ...(delaySec ? { delaySec: delaySec * i } : {}),
    }));
};

const buildLawrenceFullScore = (): {
    events: ScoreEvent[];
    totalSteps: number;
    sections: HeroTrackSection[];
} => {
    const events: ScoreEvent[] = [];
    const sections: HeroTrackSection[] = [];
    let cursor = 0;
    const stepMap = new Map<number, ScoreEvent>();

    const push = (
        offset: number,
        pads: readonly number[],
        vel: 0 | 1 | 2,
        voiceGroups: readonly VoiceTuple[],
        opts?: { stepMs?: number; holdMs?: number; strumMs?: number },
    ) => {
        const step = cursor + offset;
        const voices: SynthVoice[] = [];
        for (const [notes, dur, gain, isBass, delaySec] of voiceGroups) {
            voices.push(...v(notes, dur, gain, Boolean(isBass), delaySec));
        }
        const existing = stepMap.get(step);
        if (existing) {
            existing.voices = [...(existing.voices ?? []), ...voices];
            if (pads.length) {
                const merged = [...existing.pads];
                for (const p of pads) {
                    if (!merged.includes(p)) merged.push(p);
                }
                existing.pads = merged;
            }
            const prevVelIdx = VELOCITIES.indexOf(existing.velocity);
            if (vel > prevVelIdx) existing.velocity = VELOCITIES[vel];
            if (opts?.holdMs !== undefined) existing.holdMs = Math.max(existing.holdMs ?? 0, opts.holdMs);
            if (opts?.strumMs !== undefined && existing.strumMs === undefined) existing.strumMs = opts.strumMs;
            if (opts?.stepMs !== undefined && existing.stepMs === undefined) existing.stepMs = opts.stepMs;
            return;
        }
        const ev: ScoreEvent = {
            step,
            pads,
            velocity: VELOCITIES[vel],
            voices,
            ...(opts?.stepMs ? { stepMs: opts.stepMs } : {}),
            ...(opts?.holdMs ? { holdMs: opts.holdMs } : {}),
            ...(opts?.strumMs ? { strumMs: opts.strumMs } : {}),
        };
        stepMap.set(step, ev);
        events.push(ev);
    };

    const advance = (steps: number, stepMs?: number) => {
        if (stepMs) {
            for (let i = 0; i < steps; i++) {
                const s = cursor + i;
                const ev = stepMap.get(s);
                if (ev && !ev.stepMs) ev.stepMs = stepMs;
                else if (!ev) {
                    const spacer: ScoreEvent = { step: s, pads: [], velocity: 'soft', stepMs };
                    stepMap.set(s, spacer);
                    events.push(spacer);
                }
            }
        }
        cursor += steps;
    };

    // ── Section 1: Page 1 — Lento 12/8 Intro (15 bars × 12 steps = 180 steps, pp) ──
    sections.push({ step: cursor, labelKey: 'landing.statSectionIntro' });
    const INTRO_STEP = 218;
    const introBars: ReadonlyArray<{
        top: string;
        lh: readonly string[];
        lh2?: readonly string[];
        padTop: number;
        lhPad: number;
    }> = [
        { top: 'Bb6', lh: ['Gb4', 'Bb4', 'Db5'], padTop: 5, lhPad: 1 },
        { top: 'Ab6', lh: ['Ab4', 'C5', 'Eb5'], padTop: 4, lhPad: 4 },
        { top: 'Bb6', lh: ['F4', 'Bb4', 'Db5'], padTop: 5, lhPad: 3 },
        { top: 'Bb6', lh: ['Db4', 'Gb4', 'Bb4', 'Db5'], lh2: ['Eb4', 'Gb4', 'Bb4'], padTop: 5, lhPad: 1 },
        { top: 'Ab6', lh: ['Ab4', 'C5', 'Eb5'], padTop: 4, lhPad: 4 },
        { top: 'Ab6', lh: ['Ab4', 'Db5', 'F5'], padTop: 4, lhPad: 4 },
        { top: 'C7', lh: ['Ab4', 'C5', 'Eb5'], padTop: 5, lhPad: 4 },
        { top: 'Db7', lh: ['Db4', 'F4', 'Ab4', 'Db5'], padTop: 5, lhPad: 1 },
        { top: 'Bb6', lh: ['F4', 'Bb4', 'Db5'], padTop: 5, lhPad: 3 },
        { top: 'Ab6', lh: ['Eb4', 'Gb4', 'Bb4', 'Db5'], padTop: 4, lhPad: 2 },
        { top: 'Ab6', lh: ['Ab4', 'C5', 'Eb5'], padTop: 4, lhPad: 4 },
        { top: 'Db7', lh: ['Db4', 'Gb4', 'Bb4', 'Eb5'], padTop: 5, lhPad: 1 },
        { top: 'Bb6', lh: ['Gb4', 'Bb4', 'Db5', 'F5'], padTop: 5, lhPad: 1 },
        { top: 'Ab6', lh: ['Ab4', 'C5', 'Eb5', 'F5'], padTop: 4, lhPad: 4 },
    ];
    for (const bar of introBars) {
        const rhNotes = ['F6', 'Eb6', 'F6', bar.top, 'F6', 'Eb6', 'F6', 'Eb6', 'F6', bar.top, 'F6', 'Eb6'];
        for (let i = 0; i < 12; i++) {
            const isBeat1 = i === 0;
            const isAccent = i === 3 || i === 9;
            const vel: 0 | 1 | 2 = i === 3 ? 2 : isAccent || isBeat1 || i === 6 ? 1 : 0;
            const pads = isAccent
                ? [bar.padTop]
                : isBeat1
                  ? bar.lhPad === 3
                      ? [3]
                      : [bar.lhPad, 3]
                  : i === 6
                    ? bar.lh2
                        ? [2, 3]
                        : [3]
                    : i === 1 || i === 5 || i === 7 || i === 11
                      ? [2]
                      : [3];
            const groups: VoiceTuple[] = [[[rhNotes[i]], isAccent ? 0.9 : 0.62, isAccent ? 0.56 : 0.36]];
            if (isBeat1) groups.push([bar.lh, 2.75, 0.36, true]);
            else if (i === 6 && bar.lh2) groups.push([bar.lh2, 1.5, 0.32, true]);
            push(i, pads, vel, groups, { stepMs: INTRO_STEP });
        }
        advance(12, INTRO_STEP);
    }
    // Bar 15: Intro turnaround into Andante 4/4 (bass clef descent Db4-C4-Bb3-Ab3-Gb3-F3)
    const bar15Rh = ['F6', 'Eb6', 'F6', 'Bb6', 'F6', 'Eb6', 'F6', 'Eb6', 'F6', 'Bb6', 'F6', 'Eb6'];
    const bar15Descent = ['Db4', 'C4', 'Bb3', 'Ab3', 'Gb3', 'F3'];
    const bar15DescentPads = [1, 1, 0, 4, 2, 3];
    for (let i = 0; i < 12; i++) {
        const isAccent = i === 3 || i === 9;
        const rhPad = isAccent ? 5 : i === 1 || i === 5 || i === 7 || i === 11 ? 2 : 3;
        const bar15Pads: number[] = [];
        if (i === 0) bar15Pads.push(0);
        if (i >= 6 && !bar15Pads.includes(bar15DescentPads[i - 6])) bar15Pads.push(bar15DescentPads[i - 6]);
        if (!bar15Pads.includes(rhPad)) bar15Pads.push(rhPad);
        const groups: VoiceTuple[] = [[[bar15Rh[i]], 0.72, isAccent ? 0.52 : 0.34]];
        if (i === 0) groups.push([['Bb2', 'Bb3', 'F4', 'Db5'], 2.4, 0.44, true]);
        if (i >= 6) groups.push([[bar15Descent[i - 6]], 0.68, 0.42, true]);
        push(i, bar15Pads, isAccent ? 1 : 0, groups, { stepMs: INTRO_STEP + (i >= 10 ? 28 : 0) });
    }
    advance(12, INTRO_STEP);

    // ── Helper: Andante 4/4 Main Theme (A1 / A1b / A2 / A3 / C2 / A4) ──
    const A = 326; // ~92 BPM straight 4/4
    const addThemeA = (opts: {
        octaveUp: boolean;
        dyn: number;
        lhStyle: 'sparse' | 'deep' | 'walk' | 'drive' | 'arp';
        stepMs?: number;
        ritLast2?: number;
        codaEnd?: boolean;
    }) => {
        const ms = opts.stepMs ?? A;
        const d = opts.dyn;
        const o = opts.octaveUp;
        const m = (n: string) => {
            if (!o) return n;
            return n.replace(/(\d)$/, (x) => String(Number(x) + 1));
        };
        const harmony = (low: string, high: string) => (o ? [low, high] : [high]);
        const s = (k: number) => (opts.ritLast2 && k >= 6 ? opts.ritLast2 : ms);

        // Bar 1 (Gb)
        push(0, [2], 1, [[harmony('Gb4', m('Eb4')), 0.55, 0.92 * d]], { stepMs: s(0) });
        push(1, [3], 1, [[harmony('Ab4', m('F4')), 0.55, 0.92 * d]], { stepMs: s(0) });
        push(2, [2], 0, [[harmony('Gb4', m('Eb4')), 0.55, 0.78 * d]], { stepMs: s(0) });
        push(3, [0], 1, [[harmony('F4', m('Bb3')), 0.55, 0.88 * d]], { stepMs: s(0) });
        push(4, [2], 2, [[o ? ['Gb4', 'Bb4', 'Eb5'] : ['Eb4'], 2.15, 1.0 * d]], { stepMs: s(0), holdMs: 920 });
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 5 || i === 7 ? [1] : i === 6 ? [0] : [], 0, [[['Gb2', 'Db3'], 0.42, (i % 2 === 0 ? 0.5 : 0.34) * d, true]]);
            }
        } else if (opts.lhStyle === 'arp' || opts.lhStyle === 'walk') {
            push(0, [], 0, [[['Gb2', 'Gb1'], 1.9, 0.55 * d, true]]);
            push(2, [], 0, [[['Db3'], 0.9, 0.42 * d, true]]);
            push(4, [], 0, [[['Gb3', 'Bb3'], 1.2, 0.46 * d, true]]);
            push(6, [1], 0, [[['Db3'], 0.9, 0.38 * d, true]]);
        } else {
            push(0, [], 0, [[opts.lhStyle === 'deep' ? ['Gb1', 'Gb2'] : ['Gb2'], 2.4, 0.58 * d, true]]);
            push(4, [], 0, [[['Db3'], 1.6, 0.42 * d, true]]);
        }
        advance(8, s(0));

        // Bar 2 (Ab) — beat-1 RH rest
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 0 ? [4] : i === 1 ? [2] : [], 0, [[['Ab2', 'Eb3'], 0.42, (i % 2 === 0 ? 0.5 : 0.34) * d, true]]);
            }
        } else if (opts.lhStyle === 'arp' || opts.lhStyle === 'walk') {
            push(0, [4], 0, [[['Ab2', 'Ab1'], 1.9, 0.55 * d, true]]);
            push(2, [], 0, [[['Eb3'], 0.9, 0.42 * d, true]]);
            push(4, [], 0, [[['Ab3', 'C4'], 1.2, 0.46 * d, true]]);
            push(6, [], 0, [[['Eb3'], 0.9, 0.38 * d, true]]);
        } else {
            push(0, [4], 0, [[opts.lhStyle === 'deep' ? ['Ab1', 'Ab2'] : ['Ab2'], 2.4, 0.58 * d, true]]);
            push(4, [], 0, [[['Eb3'], 1.6, 0.42 * d, true]]);
        }
        push(2, [2], 1, [[harmony('Ab4', m('Eb4')), 0.55, 0.88 * d]]);
        push(3, [3], 1, [[harmony('Bb4', m('F4')), 0.55, 0.92 * d]]);
        push(4, [2], 0, [[harmony('Ab4', m('Eb4')), 0.55, 0.78 * d]]);
        push(5, [3], 1, [[harmony('Bb4', m('F4')), 0.55, 0.92 * d]]);
        push(6, [4], 2, [[harmony('C5', m('Ab4')), 0.65, 1.0 * d]]);
        push(7, [3], 1, [[harmony('Bb4', m('F4')), 0.68, 0.9 * d]]);
        advance(8, s(1));

        // Bar 3 (Bbm)
        push(0, [2], 1, [[harmony('Bb4', m('Eb4')), 0.55, 0.92 * d]]);
        push(1, [3], 1, [[harmony('C5', m('F4')), 0.55, 0.92 * d]]);
        push(2, [2], 0, [[harmony('Bb4', m('Eb4')), 0.55, 0.78 * d]]);
        push(3, [0], 1, [[harmony('F4', m('Bb3')), 0.55, 0.88 * d]]);
        push(4, [1], 2, [[o ? ['F4', 'Bb4', 'Db5'] : ['Db4'], 2.1, 1.0 * d]], { holdMs: 900 });
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 5 || i === 7 ? [3] : i === 6 ? [0] : [], 0, [[['Bb2', 'F3'], 0.42, (i % 2 === 0 ? 0.5 : 0.34) * d, true]]);
            }
        } else {
            push(0, [], 0, [[opts.lhStyle === 'deep' ? ['Bb1', 'Bb2'] : ['Bb2'], 2.4, 0.58 * d, true]]);
            push(4, [], 0, [[['F3', 'Bb3'], 1.6, 0.44 * d, true]]);
        }
        advance(8, s(2));

        // Bar 4 (Bbm high turnaround) — beat-1 RH rest
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 0 || i === 7 ? [0] : i === 1 || i === 3 ? [3] : [], 0, [[['Bb2', 'F3'], 0.42, (i % 2 === 0 ? 0.48 : 0.32) * d, true]]);
            }
        } else {
            push(0, [0], 0, [[['Bb2'], 1.1, 0.52 * d, true]]);
            push(1, [3], 0, [[['F3'], 0.85, 0.38 * d, true]]);
            push(2, [], 0, [[['Bb3'], 1.4, 0.46 * d, true]]);
            push(5, [], 0, [[['F3'], 1.2, 0.38 * d, true]]);
        }
        push(2, [5], 2, [[o ? ['F5', 'Db6'] : ['F4', 'Db5'], 1.0, 1.0 * d]], { holdMs: 680 });
        push(4, [5], 0, [[o ? ['Eb5', 'C6'] : ['Eb4', 'C5'], 0.62, 0.82 * d]]);
        push(5, [4], 1, [[[m('Ab4')], 0.62, 0.88 * d]]);
        push(6, [3], 1, [[o ? ['C5', 'F5'] : ['C4', 'F4'], 1.15, 0.92 * d]], { holdMs: 620 });
        advance(8, s(3));

        // Bar 5 (Gb repeat)
        push(0, [2], 1, [[harmony('Gb4', m('Eb4')), 0.55, 0.92 * d]]);
        push(1, [3], 1, [[harmony('Ab4', m('F4')), 0.55, 0.92 * d]]);
        push(2, [2], 0, [[harmony('Gb4', m('Eb4')), 0.55, 0.78 * d]]);
        push(3, [0], 1, [[harmony('F4', m('Bb3')), 0.55, 0.88 * d]]);
        push(4, [2], 2, [[o ? ['Gb4', 'Bb4', 'Eb5'] : ['Eb4'], 2.15, 1.0 * d]], { holdMs: 920 });
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 5 || i === 7 ? [1] : i === 6 ? [0] : [], 0, [[['Gb2', 'Db3'], 0.42, (i % 2 === 0 ? 0.52 : 0.36) * d, true]]);
            }
        } else {
            push(0, [], 0, [[opts.lhStyle === 'deep' ? ['Gb1', 'Gb2'] : ['Gb2'], 2.4, 0.58 * d, true]]);
            push(4, [], 0, [[['Db3', 'Gb3'], 1.6, 0.44 * d, true]]);
        }
        advance(8, s(4));

        // Bar 6 (Ab repeat)
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 0 ? [4] : i === 1 ? [2] : [], 0, [[['Ab2', 'Eb3'], 0.42, (i % 2 === 0 ? 0.52 : 0.36) * d, true]]);
            }
        } else {
            push(0, [4], 0, [[opts.lhStyle === 'deep' ? ['Ab1', 'Ab2'] : ['Ab2'], 2.4, 0.58 * d, true]]);
            push(4, [], 0, [[['Eb3', 'Ab3'], 1.6, 0.44 * d, true]]);
        }
        push(2, [2], 1, [[harmony('Ab4', m('Eb4')), 0.55, 0.88 * d]]);
        push(3, [3], 1, [[harmony('Bb4', m('F4')), 0.55, 0.92 * d]]);
        push(4, [2], 0, [[harmony('Ab4', m('Eb4')), 0.55, 0.78 * d]]);
        push(5, [3], 1, [[harmony('Bb4', m('F4')), 0.55, 0.92 * d]]);
        push(6, [4], 2, [[harmony('C5', m('Ab4')), 0.65, 1.0 * d]]);
        push(7, [3], 1, [[harmony('Bb4', m('F4')), 0.68, 0.9 * d]]);
        advance(8, s(5));

        // Bar 7 (Bbm resolve)
        push(0, [2], 1, [[harmony('Bb4', m('Eb4')), 0.55, 0.92 * d]]);
        push(1, [3], 1, [[harmony('C5', m('F4')), 0.55, 0.92 * d]]);
        push(2, [2], 0, [[harmony('Bb4', m('Eb4')), 0.55, 0.78 * d]]);
        push(3, [1], 1, [[harmony('Ab4', m('Db4')), 0.55, 0.9 * d]]);
        push(4, [0], 2, [[o ? ['F4', 'Bb4', 'Db5'] : ['F3', 'Bb3'], opts.codaEnd ? 2.8 : 2.1, 1.0 * d]], { holdMs: 1050 });
        if (opts.lhStyle === 'drive') {
            for (let i = 0; i < 8; i++) {
                push(i, i === 5 || i === 7 ? [3] : i === 6 ? [0] : [], 0, [[['Bb2', 'F3'], 0.42, (i % 2 === 0 ? 0.52 : 0.36) * d, true]]);
            }
        } else {
            push(0, [], 0, [[opts.lhStyle === 'deep' ? ['Bb1', 'Bb2'] : ['Bb2'], 2.6, 0.58 * d, true]]);
            push(4, [], 0, [[['F3', 'Bb3'], 1.8, 0.44 * d, true]]);
        }
        advance(8, s(6));

        // Bar 8 (Bbm turnaround arpeggio)
        push(0, [0], 0, [[['Bb1'], 1.3, 0.52 * d, true]], { stepMs: s(7) });
        push(1, [3], 0, [[['F2'], 1.1, 0.38 * d, true]], { stepMs: s(7) });
        push(2, [1, 3, 4], 1, [[o ? ['Db5', 'F5', 'Ab5'] : ['Db4', 'F4', 'Ab4'], 2.0, 0.86 * d, false, 0.02]], { stepMs: s(7), strumMs: 20 });
        push(2, [], 0, [[['Bb2'], 1.1, 0.44 * d, true]]);
        push(4, [1, 3], 0, [[['Db3', 'F3'], 1.6, 0.42 * d, true]]);
        push(6, [2], 0, [[o ? ['Eb5'] : ['Eb4'], 0.72, 0.68 * d]]);
        advance(8, s(7));
    };

    // ── Section 2: Page 2 — Andante 4/4 (A1 mp + A1b deep + A2 octave mf) ──
    sections.push({ step: cursor, labelKey: 'landing.statSectionTheme' });
    addThemeA({ octaveUp: false, dyn: 0.9, lhStyle: 'sparse' });
    addThemeA({ octaveUp: false, dyn: 0.96, lhStyle: 'deep' });
    addThemeA({ octaveUp: true, dyn: 1.04, lhStyle: 'walk' });

    // ── Section 3: Page 3 Systems 1–2 — Bridge B (8 bars, mf) ──
    sections.push({ step: cursor, labelKey: 'landing.statSectionBridge' });
    const bridgeChords: ReadonlyArray<{ lh: readonly string[]; rh: readonly (readonly string[])[]; pads: readonly number[] }> = [
        { lh: ['Gb2', 'Db3'], rh: [['Bb4', 'Db5', 'F5'], ['Ab4', 'Db5', 'Eb5'], ['Gb4', 'Bb4', 'Db5'], ['F4', 'Bb4', 'Db5']], pads: [3, 4, 2, 1] },
        { lh: ['Ab2', 'Eb3'], rh: [['Ab4', 'C5', 'Eb5'], ['Bb4', 'Eb5', 'F5'], ['Ab4', 'C5', 'Eb5'], ['Gb4', 'C5', 'Eb5']], pads: [4, 5, 4, 3] },
        { lh: ['F2', 'C3'], rh: [['F4', 'Ab4', 'C5'], ['G4', 'C5', 'Eb5'], ['F4', 'Ab4', 'C5'], ['Eb4', 'Ab4', 'C5']], pads: [3, 4, 3, 2] },
        { lh: ['Bb2', 'F3'], rh: [['F4', 'Bb4', 'Db5'], ['Ab4', 'Db5', 'F5'], ['Gb4', 'Bb4', 'Db5'], ['F4', 'Bb4', 'Db5']], pads: [3, 5, 4, 3] },
        { lh: ['Gb2', 'Db3'], rh: [['Bb4', 'Db5', 'F5'], ['Ab4', 'Db5', 'Eb5'], ['Gb4', 'Bb4', 'Db5'], ['F4', 'Bb4', 'Db5']], pads: [3, 4, 2, 1] },
        { lh: ['Ab2', 'Eb3'], rh: [['Ab4', 'C5', 'Eb5'], ['C5', 'Eb5', 'Ab5'], ['Bb4', 'Eb5', 'F5'], ['Ab4', 'C5', 'Eb5']], pads: [4, 5, 4, 3] },
        { lh: ['G2', 'C3'], rh: [['E4', 'G4', 'Bb4'], ['F4', 'A4', 'C5'], ['G4', 'Bb4', 'E5'], ['A4', 'C5', 'F5']], pads: [1, 2, 3, 4] },
        { lh: ['F2', 'C3'], rh: [['A4', 'C5', 'F5'], ['Bb4', 'Db5', 'F5'], ['C5', 'Eb5', 'F5'], ['Eb5', 'F5', 'A5']], pads: [3, 4, 4, 5] },
    ];
    for (const bar of bridgeChords) {
        for (let b = 0; b < 4; b++) {
            push(b * 2, [bar.pads[b]], b === 0 ? 2 : 1, [[bar.rh[b], 0.95, (b === 0 ? 0.95 : 0.8) * 0.95]]);
            push(b * 2, [], 0, [[b % 2 === 0 ? bar.lh : [bar.lh[1]], 0.92, (b === 0 ? 0.54 : 0.4) * 0.95, true]]);
        }
        advance(8, A);
    }

    // ── Section 4: Page 3 Systems 3–6 — A3 Return (cresc.) + 4-bar p poco rit. ──
    addThemeA({ octaveUp: true, dyn: 1.08, lhStyle: 'arp' });
    addThemeA({ octaveUp: true, dyn: 0.86, lhStyle: 'sparse', ritLast2: 355 });

    // ── Section 5: Page 4 Systems 1–2 — C1 Driving Pulse Build-up (8 bars, p → cresc.) ──
    sections.push({ step: cursor, labelKey: 'landing.statSectionClimax' });
    const pulseBars: ReadonlyArray<{ bass: string; rh: readonly string[]; pad: number }> = [
        { bass: 'Gb1', rh: ['Gb4', 'Bb4', 'Db5'], pad: 2 },
        { bass: 'Ab1', rh: ['Ab4', 'C5', 'Eb5'], pad: 3 },
        { bass: 'Bb1', rh: ['F4', 'Bb4', 'Db5'], pad: 4 },
        { bass: 'F1', rh: ['F4', 'Ab4', 'C5'], pad: 3 },
        { bass: 'Gb1', rh: ['Gb4', 'Bb4', 'Db5'], pad: 2 },
        { bass: 'Ab1', rh: ['Ab4', 'C5', 'Eb5'], pad: 4 },
        { bass: 'Bb1', rh: ['F4', 'Bb4', 'Db5'], pad: 4 },
        { bass: 'C2', rh: ['F4', 'Ab4', 'C5', 'Eb5'], pad: 5 },
    ];
    pulseBars.forEach((bar, barIdx) => {
        const gain = 0.68 + barIdx * 0.06;
        const bassOct = [bar.bass, bar.bass.replace(/(\d)$/, (x) => String(Number(x) + 1))];
        for (let i = 0; i < 8; i++) {
            const isBeat = i % 2 === 0;
            const pads =
                i === 0
                    ? bar.pad === 0
                        ? [0]
                        : [0, bar.pad]
                    : isBeat
                      ? [bar.pad]
                      : [Math.max(0, bar.pad - 1)];
            push(
                i,
                pads,
                i === 0 ? 2 : isBeat ? 1 : 0,
                [
                    [bar.rh, 0.36, (isBeat ? 0.62 : 0.42) * gain],
                    [bassOct, 0.4, (isBeat ? 0.48 : 0.34) * gain, true],
                ],
            );
        }
        advance(8, A);
    });

    // ── Section 6: Page 4 Systems 3–6 — C2 Grand f Climax (16 bars, f) ──
    addThemeA({ octaveUp: true, dyn: 1.18, lhStyle: 'drive' });
    addThemeA({ octaveUp: true, dyn: 1.15, lhStyle: 'drive' });

    // ── Section 7: Page 5 Systems 1–2 — A4 Final espressivo & rit. (8 bars) ──
    sections.push({ step: cursor, labelKey: 'landing.statSectionCoda' });
    addThemeA({ octaveUp: true, dyn: 0.96, lhStyle: 'arp', ritLast2: 375, codaEnd: true });

    // ── Section 8: Page 5 Systems 3–4 — Meno Mosso Coda & Bbm9 Fermata (8 bars) ──
    const CODA_STEP = 390;
    const codaMelody: ReadonlyArray<{ note: string; pad: number; dur: number }> = [
        { note: 'Db4', pad: 1, dur: 2.5 },
        { note: 'F4', pad: 3, dur: 2.5 },
        { note: 'Eb4', pad: 2, dur: 2.4 },
        { note: 'Db4', pad: 1, dur: 2.4 },
        { note: 'C4', pad: 1, dur: 2.4 },
        { note: 'Bb3', pad: 0, dur: 2.6 },
    ];
    codaMelody.forEach((item, idx) => {
        const g = 0.68 - idx * 0.04;
        push(0, [item.pad], idx === 0 ? 1 : 0, [[[item.note], item.dur, g]], { stepMs: CODA_STEP, holdMs: 880 });
        for (let i = 0; i < 4; i++) {
            push(
                i * 2,
                i === 0 ? [] : [0],
                0,
                [[['Bb1', 'Bb2'], 0.95, (i === 0 ? 0.36 : 0.24) * g, true]],
                { stepMs: CODA_STEP },
            );
        }
        advance(8, CODA_STEP);
    });
    // Final bar: warm rolled Bbm9 fermata chord + calm breathing silence
    push(
        0,
        [0, 3, 5],
        2,
        [
            [['Bb1', 'Bb2', 'F3'], 4.0, 0.48, true, 0.05],
            [['Bb3', 'Db4', 'F4', 'C5'], 4.0, 0.72, false, 0.06],
        ],
        { stepMs: 420, holdMs: 1400, strumMs: 55 },
    );
    advance(10, 420);

    return { events, totalSteps: cursor, sections };
};

const LAWRENCE_BUILT = buildLawrenceFullScore();

/**
 * 坂本龙一《Merry Christmas Mr. Lawrence》完整 5 页总谱（1983 原版，D♭ 大调 / B♭ 小调 5 降号）
 * 音位：0=La(B♭3) · 1=Do(D♭4) · 2=Re(E♭4) · 3=Mi(F4) · 4=Sol(A♭4) · 5=Do'(D♭5)
 */
export const LAWRENCE_MELODIC_SCORE: readonly ScoreEvent[] = Object.freeze(LAWRENCE_BUILT.events);

type CanonRow = readonly [
    step: number,
    pads: readonly number[],
    vel: 0 | 1 | 2,
    strumMs?: number,
    holdMs?: number,
];

const decodeCanon = (rows: readonly CanonRow[]): ScoreEvent[] =>
    rows.map(([step, pads, vel, strumMs, holdMs]) => {
        const event: ScoreEvent = { step, pads, velocity: VELOCITIES[vel] };
        if (strumMs !== undefined) event.strumMs = strumMs;
        if (holdMs !== undefined) event.holdMs = holdMs;
        return event;
    });

/**
 * 《卡农》灵感六音五声电子琶音（8 小节 / 64 个八分音符步长，124 BPM）
 */
export const CANON_MELODIC_SCORE: readonly ScoreEvent[] = Object.freeze(
    decodeCanon([
        [0, [5], 2], [2, [4], 1], [4, [3], 1], [6, [2], 0],
        [8, [1], 2], [10, [0], 1], [12, [1], 0], [14, [2], 1], [15, [3], 0],
        [16, [0, 5], 2], [18, [4], 0], [19, [3], 1], [20, [1, 4], 1], [22, [3], 0], [23, [2], 0],
        [24, [0, 3], 2], [26, [2], 0], [27, [1], 1], [28, [1, 4], 1], [30, [3], 0], [31, [4], 1],
        [32, [0], 1], [33, [1], 0], [34, [2], 1], [35, [3], 0], [36, [4], 1], [37, [5], 2], [39, [4], 0],
        [40, [3, 5], 2], [42, [2], 0], [43, [4], 1], [44, [1, 3], 1], [46, [2, 4], 1], [47, [5], 2],
        [48, [0, 2, 5], 2, 18], [50, [3], 0], [51, [4], 1], [52, [1, 3, 5], 2, 18], [54, [4], 0], [55, [3], 1],
        [56, [0, 2, 3, 5], 2, 16, 640], [59, [4], 0], [60, [0, 5], 1, undefined, 620],
    ]),
);

export const HERO_MELODY_TRACKS: readonly HeroTrackSpec[] = Object.freeze([
    {
        id: 'lawrence',
        titleKey: 'landing.statTrackLawrence',
        notes: ['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"] as const,
        frequencies: [hz('Bb3'), hz('Db4'), hz('Eb4'), hz('F4'), hz('Ab4'), hz('Db5')] as const,
        timbre: 'piano',
        stepMs: 326,
        swingMs: 0,
        totalSteps: LAWRENCE_BUILT.totalSteps,
        sections: Object.freeze(LAWRENCE_BUILT.sections),
        score: LAWRENCE_MELODIC_SCORE,
    },
    {
        id: 'canon',
        titleKey: 'landing.statTrackCanon',
        notes: ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"] as const,
        frequencies: STAT_NOTE_FREQUENCIES,
        timbre: 'marimba',
        stepMs: CANON_STEP_MS,
        swingMs: 10,
        totalSteps: CANON_TOTAL_STEPS,
        sections: Object.freeze([
            { step: 0, labelKey: 'landing.statSectionTheme' },
            { step: 32, labelKey: 'landing.statSectionClimax' },
        ]),
        score: CANON_MELODIC_SCORE,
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
