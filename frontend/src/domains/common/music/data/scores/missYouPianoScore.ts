import type { HeroTrackSection, ScoreEvent, StatBeatVelocity, SynthVoice } from '../trackCatalog';

export const MISS_YOU_STEP_MS = 197; // ♩ = 76, 16th-note grid (60000 / (76 * 4) ≈ 197.4ms)
const BASE_BPM = 76;
const BEAT_SEC = 60 / BASE_BPM;
const BAR_SEC = 4 * BEAT_SEC;

const NOTE_SEMITONES: Record<string, number> = {
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
};

const noteToMidi = (note: string): number => {
    const match = /^([A-G])([b#]?)(-?\d)$/.exec(note);
    if (!match) return 69;
    const base = NOTE_SEMITONES[match[1]] ?? 9;
    const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
    return (Number(match[3]) + 1) * 12 + base + accidental;
};

const hz = (note: string): number => {
    const midi = noteToMidi(note);
    return Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100;
};

/** 1=A3 真实抒情音区主旋律简谱映射（`.` 低八度，`^` 高八度，全曲落在 E3–D5 温暖钢琴歌唱域） */
const JP_MAP: Record<string, string> = {
    '5.': 'E3',
    '6.': 'F#3',
    '7.': 'G#3',
    '1': 'A3',
    '2': 'B3',
    '3': 'C#4',
    '4': 'D4',
    '5': 'E4',
    '6': 'F#4',
    '7': 'G#4',
    '1^': 'A4',
    '#1^': 'A#4',
    '2^': 'B4',
    '3^': 'C#5',
    '4^': 'D5',
};

/** 1=A3 大调温暖全音域均分 6 轨（A1–F#5） */
const midiToPad = (midi: number): number => {
    if (midi <= 45) return 0; // A1–A2 深沉低音根音区
    if (midi <= 52) return 1; // B2–E3 中低伴奏区
    if (midi <= 58) return 2; // F#3–A#3 温暖内声部
    if (midi <= 64) return 3; // B3–E4 主歌歌唱区
    if (midi <= 69) return 4; // F#4–A4 副歌高潮区
    return 5; // A#4–F#5 间奏与前奏高音区
};

const velToTier = (vel: number, isMelody: boolean): StatBeatVelocity => {
    if (isMelody) {
        if (vel >= 0.78) return 'accent';
        if (vel >= 0.68) return 'mid';
        return 'soft';
    }
    return 'soft';
};

const VEL_RANK: Record<StatBeatVelocity, number> = { soft: 0, mid: 1, accent: 2 };

type AccompStyle = 'quarter' | 'arp' | 'chorus' | 'interlude' | 'soft';
type ChordKey = 'Dmaj7' | 'E/D' | 'E/C#' | 'C#m7' | 'F#m' | 'F#7' | 'Bm7' | 'E' | 'A' | 'B' | 'F#m9';

interface ChordDef {
    bass: readonly string[];
    mid: readonly string[];
    arp: readonly string[];
}

const CHORDS: Record<ChordKey, ChordDef> = {
    Dmaj7: { bass: ['D2', 'A2'], mid: ['F#3', 'C#4'], arp: ['A2', 'D3', 'F#3', 'A3'] },
    'E/D': { bass: ['D2', 'A2'], mid: ['G#3', 'B3'], arp: ['G#2', 'B2', 'E3', 'G#3'] },
    'E/C#': { bass: ['C#2', 'G#2'], mid: ['G#3', 'B3'], arp: ['G#2', 'C#3', 'E3', 'G#3'] },
    'C#m7': { bass: ['C#2', 'G#2'], mid: ['E3', 'B3'], arp: ['G#2', 'C#3', 'E3', 'G#3'] },
    'F#m': { bass: ['F#2', 'C#3'], mid: ['A3', 'C#4'], arp: ['C#3', 'F#3', 'A3', 'C#4'] },
    'F#7': { bass: ['F#2', 'C#3'], mid: ['A#3', 'E4'], arp: ['C#3', 'F#3', 'A#3', 'C#4'] },
    Bm7: { bass: ['B1', 'F#2'], mid: ['D3', 'A3'], arp: ['F#2', 'B2', 'D3', 'F#3'] },
    E: { bass: ['E2', 'B2'], mid: ['G#3', 'B3'], arp: ['B2', 'E3', 'G#3', 'B3'] },
    A: { bass: ['A1', 'E2'], mid: ['C#3', 'A3'], arp: ['E2', 'A2', 'C#3', 'E3'] },
    B: { bass: ['B1', 'F#2'], mid: ['D#3', 'F#3'], arp: ['F#2', 'B2', 'D#3', 'F#3'] },
    'F#m9': { bass: ['F#2', 'C#3'], mid: ['G#3', 'A3', 'E4'], arp: ['C#3', 'F#3', 'A3', 'E4'] },
};

type MelNote = readonly [beat: number, dur: number, tok: string, vel?: number];

interface StepBucket {
    pads: number[];
    voices: SynthVoice[];
    velocity: StatBeatVelocity;
    stepMs?: number;
    holdMs?: number;
}

/** 666 弹唱网原版钢琴前奏 M1–M12（保留精确双手织体与延音线） */
type RawIntroEvent = readonly [m: number, b: number, d: number, n: readonly string[], v: 'rh' | 'ch' | 'lh', vel: number];
const INTRO_EVENTS: readonly RawIntroEvent[] = [
    // M1 (Dmaj7, warm ballad register C#4–F#4)
    [1, 1.0, 0.5, ['C#4'], 'rh', 0.76], [1, 1.5, 0.5, ['F#4'], 'rh', 0.80], [1, 2.0, 0.5, ['E4'], 'rh', 0.74],
    [1, 2.5, 1.0, ['C#4'], 'rh', 0.76], [1, 3.5, 0.5, ['F#4'], 'rh', 0.78], [1, 4.0, 0.5, ['E4'], 'rh', 0.72],
    [1, 4.5, 4.5, ['C#4'], 'rh', 0.74],
    [1, 1.0, 0.5, ['D2'], 'lh', 0.66], [1, 1.5, 0.5, ['A2'], 'lh', 0.56], [1, 2.0, 0.5, ['E3'], 'lh', 0.52],
    [1, 2.5, 0.5, ['F#3'], 'lh', 0.54], [1, 3.0, 2.0, ['A3'], 'lh', 0.54],
    // M2 (Dmaj7)
    [2, 1.0, 0.5, ['D2'], 'lh', 0.64], [2, 1.5, 0.5, ['A2'], 'lh', 0.54], [2, 2.0, 0.5, ['E3'], 'lh', 0.50],
    [2, 2.5, 2.5, ['F#3'], 'lh', 0.52],
    // M3 (E/C#)
    [3, 1.0, 0.5, ['B3'], 'rh', 0.76], [3, 1.5, 0.5, ['F#4'], 'rh', 0.80], [3, 2.0, 0.5, ['E4'], 'rh', 0.74],
    [3, 2.5, 1.0, ['B3'], 'rh', 0.76], [3, 3.5, 0.5, ['F#4'], 'rh', 0.78], [3, 4.0, 0.5, ['E4'], 'rh', 0.72],
    [3, 4.5, 0.5, ['B3'], 'rh', 0.70],
    [3, 1.0, 0.5, ['C#2'], 'lh', 0.66], [3, 1.5, 0.5, ['G#2'], 'lh', 0.56], [3, 2.0, 0.5, ['E3'], 'lh', 0.52],
    [3, 2.5, 2.5, ['G#3'], 'lh', 0.52],
    // M4 (F#m ascending)
    [4, 1.0, 1.0, ['E3', 'G#3'], 'rh', 0.72], [4, 2.0, 1.0, ['F#3', 'A3'], 'rh', 0.76],
    [4, 3.0, 1.0, ['G#3', 'B3'], 'rh', 0.80], [4, 4.0, 1.0, ['A3', 'C#4'], 'rh', 0.84],
    [4, 1.0, 0.5, ['F#2'], 'lh', 0.66], [4, 1.5, 1.0, ['C#3'], 'lh', 0.54],
    [4, 2.5, 1.0, ['C#3'], 'lh', 0.52], [4, 3.5, 1.5, ['C#3'], 'lh', 0.56],
    // M5 (Dmaj7 warm octave C#4–F#5)
    [5, 1.0, 0.5, ['C#4', 'C#5'], 'rh', 0.80], [5, 1.5, 0.5, ['F#4', 'F#5'], 'rh', 0.84], [5, 2.0, 0.5, ['E4', 'E5'], 'rh', 0.78],
    [5, 2.5, 1.0, ['C#4', 'C#5'], 'rh', 0.78], [5, 3.5, 0.5, ['F#4', 'F#5'], 'rh', 0.82], [5, 4.0, 0.5, ['E4', 'E5'], 'rh', 0.76],
    [5, 4.5, 1.0, ['C#4', 'C#5'], 'rh', 0.78],
    [5, 1.0, 0.5, ['D2'], 'lh', 0.66], [5, 1.5, 0.5, ['A2'], 'lh', 0.54], [5, 2.0, 0.5, ['D3'], 'lh', 0.52],
    [5, 2.5, 0.5, ['F#3'], 'lh', 0.48], [5, 3.0, 0.5, ['A3'], 'lh', 0.52], [5, 3.5, 0.5, ['D3'], 'lh', 0.48],
    [5, 4.0, 0.5, ['F#3'], 'lh', 0.48], [5, 4.5, 0.5, ['A3'], 'lh', 0.50],
    // M6 (E warm octave)
    [6, 1.5, 0.5, ['F#4', 'F#5'], 'rh', 0.84], [6, 2.0, 0.5, ['E4', 'E5'], 'rh', 0.78], [6, 2.5, 1.0, ['B3', 'B4'], 'rh', 0.78],
    [6, 3.5, 0.5, ['F#4', 'F#5'], 'rh', 0.82], [6, 4.0, 0.5, ['E4', 'E5'], 'rh', 0.76], [6, 4.5, 1.0, ['B3', 'B4'], 'rh', 0.78],
    [6, 1.0, 0.5, ['E2'], 'lh', 0.66], [6, 1.5, 0.5, ['B2'], 'lh', 0.54], [6, 2.0, 0.5, ['E3'], 'lh', 0.52],
    [6, 2.5, 0.5, ['G#3'], 'lh', 0.48], [6, 3.0, 0.5, ['B3'], 'lh', 0.52], [6, 3.5, 0.5, ['G#3'], 'lh', 0.48],
    [6, 4.0, 0.5, ['E3'], 'lh', 0.48], [6, 4.5, 0.5, ['D2', 'D3'], 'lh', 0.58],
    // M7 (C#m11 warm octave)
    [7, 1.5, 0.5, ['F#4', 'F#5'], 'rh', 0.82], [7, 2.0, 0.5, ['E4', 'E5'], 'rh', 0.76], [7, 2.5, 1.0, ['B3', 'B4'], 'rh', 0.76],
    [7, 3.5, 0.5, ['F#4', 'F#5'], 'rh', 0.80], [7, 4.0, 0.5, ['E4', 'E5'], 'rh', 0.74], [7, 4.5, 0.5, ['B3', 'B4'], 'rh', 0.72],
    [7, 1.0, 0.5, ['C#2'], 'lh', 0.66], [7, 1.5, 0.5, ['G#2'], 'lh', 0.54], [7, 2.0, 0.5, ['E3'], 'lh', 0.52],
    [7, 2.5, 0.5, ['G#3'], 'lh', 0.48], [7, 3.0, 0.5, ['B3'], 'lh', 0.52], [7, 3.5, 0.5, ['G#3'], 'lh', 0.48],
    [7, 4.0, 0.5, ['E3'], 'lh', 0.48], [7, 4.5, 0.5, ['C#3'], 'lh', 0.52],
    // M8 (F#m/F#7 warm octave)
    [8, 1.0, 1.0, ['D4', 'D5'], 'rh', 0.80], [8, 2.0, 1.0, ['C#4', 'C#5'], 'rh', 0.78],
    [8, 3.0, 1.0, ['D4', 'D5'], 'rh', 0.82], [8, 4.0, 1.0, ['E4', 'E5'], 'rh', 0.86],
    [8, 1.0, 0.5, ['F#2'], 'lh', 0.66], [8, 1.5, 0.5, ['C#3'], 'lh', 0.54], [8, 2.0, 0.5, ['F#3'], 'lh', 0.52],
    [8, 2.5, 0.5, ['A#3'], 'lh', 0.50], [8, 3.0, 0.5, ['C#4'], 'lh', 0.48], [8, 3.5, 0.5, ['A3'], 'lh', 0.48],
    [8, 4.0, 0.5, ['F#3'], 'lh', 0.50], [8, 4.5, 0.5, ['C#3'], 'lh', 0.52],
    // M9–M12 (Bridge vamp, clean re-articulated bass instead of organ drone)
    [9, 1.0, 1.5, ['F#3', 'A3'], 'ch', 0.56], [9, 3.0, 1.0, ['F#3', 'A3'], 'ch', 0.48], [9, 4.0, 1.0, ['D4'], 'ch', 0.56],
    [9, 1.0, 1.9, ['D2'], 'lh', 0.66], [9, 3.0, 1.8, ['A2'], 'lh', 0.54],
    [10, 1.0, 1.5, ['G#3', 'B3'], 'ch', 0.56], [10, 3.0, 1.0, ['G#3', 'B3'], 'ch', 0.48], [10, 4.0, 1.0, ['F#4'], 'ch', 0.58],
    [10, 1.0, 1.9, ['D2'], 'lh', 0.66], [10, 3.0, 1.8, ['A2'], 'lh', 0.54],
    [11, 1.0, 1.8, ['G#3', 'B3'], 'ch', 0.56], [11, 3.0, 1.8, ['D4'], 'ch', 0.52],
    [11, 1.0, 1.9, ['C#2'], 'lh', 0.66], [11, 3.0, 1.8, ['G#2'], 'lh', 0.54],
    [12, 1.0, 0.9, ['G#3', 'C#4'], 'ch', 0.54], [12, 2.0, 0.9, ['G#3', 'C#4'], 'ch', 0.52],
    [12, 3.0, 0.9, ['A#3', 'C#4'], 'ch', 0.58], [12, 4.0, 0.9, ['B3', 'C#4'], 'ch', 0.60],
    [12, 1.0, 1.4, ['F#2'], 'lh', 0.66], [12, 2.5, 0.5, ['F#3'], 'lh', 0.54],
    [12, 3.0, 0.5, ['F#2'], 'lh', 0.58], [12, 3.5, 0.9, ['F#3'], 'lh', 0.54], [12, 4.5, 0.5, ['F#3'], 'lh', 0.56],
];

/**
 * 吴青峰《我好想你》完整版钢琴编配（1=A，4/4，♩=76，共 94 小节 ≈ 4 分 55 秒）
 * Intro M1–M12 与主歌伴奏取自 666 弹唱网原谱，全曲旋律完整对齐用户提供的两页全曲简谱。
 */
export function buildMissYouPianoScore(): {
    events: ScoreEvent[];
    totalSteps: number;
    sections: HeroTrackSection[];
} {
    const byStep = new Map<number, StepBucket>();
    const sections: HeroTrackSection[] = [];
    let barCursor = 1; // 1-based measure cursor

    const pushNotes = (
        step: number,
        notes: readonly string[],
        durSec: number,
        gainScale: number,
        role: 'rh' | 'ch' | 'lh',
        vel: number,
        holdMs: number,
    ) => {
        const isMelody = role === 'rh';
        const isBass = role === 'lh';
        const rollSec = notes.length >= 2 ? (durSec >= 3.2 ? 0.028 : isBass ? 0.015 : role === 'ch' ? 0.011 : 0.010) : 0;
        const tier = velToTier(vel, isMelody);
        const voices: SynthVoice[] = notes.map((note, idx) => {
            const midi = noteToMidi(note);
            const isHighDouble = isMelody && notes.length === 2 && idx === 1 && midi >= 74;
            const isLowHarm = isMelody && notes.length === 2 && idx === 0 && midi < 62;
            const isTopSparkle = isMelody && notes.length === 1 && midi >= 74;
            const voiceGain = isHighDouble
                ? gainScale * 0.72
                : isLowHarm
                  ? gainScale * 0.62
                  : isTopSparkle
                    ? gainScale * 0.88
                    : gainScale;
            return {
                freq: hz(note),
                durationSec: durSec,
                gain: Math.round(voiceGain * 1000) / 1000,
                ...(isBass ? { isBass: true } : {}),
                ...(rollSec > 0 ? { delaySec: rollSec * idx } : {}),
            };
        });
        const pads = [...new Set(notes.map((n) => midiToPad(noteToMidi(n))))];
        const existing = byStep.get(step);
        if (!existing) {
            byStep.set(step, { pads, voices, velocity: tier, ...(isMelody ? { holdMs } : {}) });
            return;
        }
        for (const p of pads) {
            if (!existing.pads.includes(p)) existing.pads.push(p);
        }
        existing.voices.push(...voices);
        if (isMelody) {
            if (VEL_RANK[tier] >= VEL_RANK[existing.velocity]) existing.velocity = tier;
            existing.holdMs = Math.max(existing.holdMs ?? 0, holdMs);
        }
    };

    // ── Helper: 添加 1 小节旋律 + 钢琴伴奏（自动按小节/半小节抬踏板） ──
    const addBar = (
        melody: readonly MelNote[],
        chord: ChordKey,
        style: AccompStyle,
        dyn = 0.94,
        chord2?: { atBeat: number; chord: ChordKey },
    ) => {
        const m = barCursor++;
        const barStartStep = (m - 1) * 16;

        for (const [b, d, tok, rawVel = 0.78] of melody) {
            const note = JP_MAP[tok];
            if (!note) continue;
            const step = barStartStep + Math.round((b - 1) * 4);
            const rawDur = d * BEAT_SEC;
            const durSec = Math.min(3.6, Math.max(0.34, rawDur * 0.98));
            pushNotes(step, [note], durSec, rawVel * 1.18 * dyn, 'rh', rawVel, Math.max(160, Math.round(rawDur * 760)));
        }

        const renderAccomp = (key: ChordKey, startBeat: number, endBeat: number) => {
            const c = CHORDS[key];
            const spanSec = (endBeat - startBeat) * BEAT_SEC - 0.12;
            const bassStep = barStartStep + Math.round((startBeat - 1) * 4);
            const bassDur = Math.max(0.55, spanSec);

            if (style === 'quarter') {
                // 主歌：第 1 拍根音 + 第 3 拍轻柔五度换击，杜绝 4 拍风琴长鸣
                const halfBeats = (endBeat - startBeat) / 2;
                const bDur = Math.max(0.55, halfBeats * BEAT_SEC - 0.08);
                pushNotes(bassStep, [c.bass[0]], bDur, 0.66 * 0.70 * dyn, 'lh', 0.66, 260);
                if (endBeat - startBeat >= 3 && c.bass[1]) {
                    pushNotes(bassStep + 8, [c.bass[1]], bDur, 0.56 * 0.60 * dyn, 'lh', 0.56, 240);
                }
                for (let b = startBeat; b < endBeat; b += 1) {
                    const s = barStartStep + Math.round((b - 1) * 4);
                    const chVel = b === startBeat ? 0.52 : 0.45;
                    pushNotes(s, c.mid, BEAT_SEC * 1.12, chVel * 0.36 * dyn, 'ch', chVel, 220);
                }
            } else if (style === 'arp') {
                const halfDur = Math.max(0.55, Math.min(1.5, bassDur * 0.54));
                pushNotes(bassStep, [c.bass[0]], halfDur, 0.68 * 0.72 * dyn, 'lh', 0.68, 280);
                const len = Math.round((endBeat - startBeat) * 2);
                for (let i = 1; i < len; i++) {
                    const n = c.arp[(i - 1) % c.arp.length];
                    const s = bassStep + i * 2;
                    const dur = Math.min(Math.max(0.65, (endBeat - startBeat - i * 0.5) * BEAT_SEC - 0.08), 1.05);
                    pushNotes(s, [n], dur, (i % 2 === 0 ? 0.52 : 0.44) * 0.46 * dyn, 'ch', 0.48, 180);
                }
            } else if (style === 'chorus') {
                // 副歌：分拍击弦低音八度/五度 + 柔润连贯和弦，饱满不干硬
                const halfSpan = (endBeat - startBeat) >= 3 ? 2 : endBeat - startBeat;
                const bDur = Math.max(0.55, halfSpan * BEAT_SEC - 0.06);
                pushNotes(bassStep, c.bass, bDur, 0.74 * 0.76 * dyn, 'lh', 0.74, 320);
                if (endBeat - startBeat >= 3) {
                    pushNotes(bassStep + 8, [c.bass[0]], bDur, 0.66 * 0.68 * dyn, 'lh', 0.66, 280);
                }
                for (let b = startBeat; b < endBeat; b += 1) {
                    const s = barStartStep + Math.round((b - 1) * 4);
                    const vel = b === startBeat ? 0.58 : 0.50;
                    pushNotes(s, c.mid, BEAT_SEC * 1.12, vel * 0.42 * dyn, 'ch', vel, 240);
                    if (b + 0.5 < endBeat) {
                        const topNote = c.arp[(Math.floor(b) % 2) + 1] ?? c.mid[0];
                        pushNotes(s + 2, [topNote], BEAT_SEC * 0.85, 0.46 * 0.38 * dyn, 'ch', 0.46, 165);
                    }
                }
            } else if (style === 'interlude') {
                const halfDur = Math.max(0.55, bassDur * 0.55);
                pushNotes(bassStep, [c.bass[0]], halfDur, 0.64 * 0.70 * dyn, 'lh', 0.64, 280);
                const len = Math.round((endBeat - startBeat) * 2);
                for (let i = 1; i < len; i++) {
                    const n = c.arp[(i - 1) % c.arp.length];
                    const s = bassStep + i * 2;
                    pushNotes(s, [n], 0.88, 0.44 * 0.42 * dyn, 'ch', 0.44, 175);
                }
            } else {
                // 温和钢琴滚奏收尾和弦（28ms 轻柔错落）
                pushNotes(bassStep, c.bass, 3.6, 0.58 * 0.68 * dyn, 'lh', 0.58, 1200);
                pushNotes(bassStep, c.mid, 3.6, 0.54 * 0.52 * dyn, 'ch', 0.54, 1200);
            }
        };

        if (chord2) {
            renderAccomp(chord, 1, chord2.atBeat);
            renderAccomp(chord2.chord, chord2.atBeat, 5);
        } else {
            renderAccomp(chord, 1, 5);
        }
    };

    // ── Section 1: Intro (M1–M12, 666 弹唱网原谱, 干净颗粒触键) ──
    sections.push({ step: 0, labelKey: 'landing.statSectionIntro' });
    const introPhrase = [0.88, 0.84, 0.90, 0.94, 0.98, 1.00, 0.98, 1.02, 0.84, 0.86, 0.82, 0.88];
    for (const [m, b, d, notes, role, vel] of INTRO_EVENTS) {
        const step = (m - 1) * 16 + Math.round((b - 1) * 4);
        const noteStartSec = (b - 1) * BEAT_SEC;
        const maxClear = Math.max(0.24, BAR_SEC - noteStartSec - 0.12);
        const rawDur = d * BEAT_SEC;
        const durSec = role === 'rh' ? Math.max(0.32, rawDur * 0.96) : Math.min(maxClear, Math.max(0.45, rawDur * 0.94));
        const phrase = introPhrase[m - 1] ?? 0.92;
        const gainScale = role === 'rh' ? vel * 1.18 * phrase : role === 'lh' ? vel * 0.72 * phrase : vel * 0.44 * phrase;
        pushNotes(step, notes, durSec, gainScale, role, vel, Math.max(150, Math.round(rawDur * 720)));
    }
    barCursor = 13;

    // ── Verse helper (M13–M20 & M50–M57) ──
    const addVerse = (isSecond: boolean, dyn: number) => {
        // 1: 开了灯 眼前的模
        addBar([[1.5, 0.5, '3', 0.80], [2.0, 0.5, '3', 0.78], [2.5, 0.25, '3', 0.76], [2.75, 0.75, '3', 0.80], [3.5, 0.5, '2', 0.76], [4.0, 0.5, '3', 0.80], [4.5, 1.0, '4', 0.84]], 'Dmaj7', 'quarter', dyn);
        // 2: 样 偌大的房
        addBar([[1.5, 0.25, '3', 0.78], [1.75, 1.25, '2', 0.80], [3.0, 0.5, '2', 0.78], [3.5, 0.5, '7.', 0.74], [4.0, 0.5, '5.', 0.72], [4.5, 2.0, '2', 0.82]], 'E/D', 'quarter', dyn);
        // 3: 寂寞的
        addBar([[2.5, 1.0, '2', 0.80], [3.5, 1.0, '7.', 0.76], [4.5, 0.5, '5.', 0.70]], 'E/C#', 'quarter', dyn - 0.02);
        // 4: 床
        if (isSecond) {
            addBar([[1.0, 0.5, '1', 0.80], [1.5, 0.5, '7.', 0.76], [2.0, 2.0, '1', 0.78]], 'F#m', 'quarter', dyn - 0.04);
        } else {
            addBar([[1.0, 2.5, '1', 0.80]], 'F#m', 'quarter', dyn - 0.04);
        }
        // 5: 关了灯 全都一个
        addBar([[1.5, 0.5, '3', 0.80], [2.0, 0.5, '3', 0.78], [2.5, 0.25, '3', 0.76], [2.75, 0.75, '3', 0.80], [3.5, 0.5, '2', 0.76], [4.0, 0.5, '3', 0.80], [4.5, 1.0, '6', 0.84]], 'Dmaj7', 'quarter', dyn);
        // 6: 样 心里的伤
        addBar([[1.5, 1.5, '2', 0.80], [3.0, 0.5, '2', 0.78], [3.5, 0.5, '7.', 0.74], [4.0, 0.5, '5.', 0.72], [4.5, 1.5, '2', 0.80]], 'E/D', 'quarter', dyn);
        // 7: 无法分
        addBar([[2.5, 0.5, '2', 0.78], [3.0, 0.5, '2', 0.78], [3.5, 0.5, '3', 0.80], [4.0, 1.0, '4', 0.82]], 'E/C#', 'quarter', dyn + 0.02);
        // 8: 享 生命
        addBar([[1.0, 2.0, '3', 0.82], [3.0, 1.0, '4', 0.78], [4.0, 1.0, '5', 0.80]], 'F#m', 'quarter', dyn + 0.02);
    };

    // ── Pre-Chorus helper (8 bars) ──
    const addPreChorus = (dyn: number) => {
        // 1: 随年月流去 随
        addBar([[1.0, 0.5, '3', 0.80], [1.5, 0.5, '1', 0.76], [2.0, 0.5, '1', 0.74], [2.5, 0.5, '6.', 0.72], [3.0, 1.0, '1', 0.78], [4.5, 1.0, '2', 0.76]], 'Dmaj7', 'arp', dyn);
        // 2: 白发老去 随
        addBar([[1.5, 0.5, '7.', 0.74], [2.0, 0.5, '7.', 0.72], [2.5, 0.5, '5.', 0.70], [3.0, 1.0, '7.', 0.76], [4.5, 1.0, '2', 0.78]], 'E/D', 'arp', dyn);
        // 3: 着你离去 快乐
        addBar([[1.5, 0.5, '7.', 0.76], [2.0, 0.5, '7.', 0.74], [2.5, 0.5, '5.', 0.72], [3.0, 1.0, '7.', 0.78], [4.0, 0.5, '2', 0.78], [4.5, 0.5, '2', 0.80]], 'C#m7', 'arp', dyn + 0.02);
        // 4: 渺无音讯
        addBar([[1.0, 1.0, '6.', 0.76], [2.0, 1.0, '7.', 0.78], [3.0, 1.0, '1', 0.80], [4.0, 1.0, '3', 0.82]], 'F#m', 'arp', dyn + 0.02);
        // 5: 随往事淡去 随
        addBar([[1.0, 0.5, '3', 0.82], [1.5, 0.5, '1', 0.78], [2.0, 0.5, '1', 0.76], [2.5, 0.5, '6.', 0.74], [3.0, 1.0, '1', 0.80], [4.5, 1.0, '2', 0.78]], 'Dmaj7', 'arp', dyn + 0.04);
        // 6: 梦境睡去 随
        addBar([[1.5, 0.5, '7.', 0.76], [2.0, 0.5, '7.', 0.74], [2.5, 0.5, '5.', 0.72], [3.0, 1.0, '7.', 0.78], [4.5, 1.0, '2', 0.80]], 'E/D', 'arp', dyn + 0.04);
        // 7: 麻痹的心 逐渐远
        addBar([[1.5, 0.5, '7.', 0.78], [2.0, 0.5, '7.', 0.76], [2.5, 0.25, '5.', 0.74], [2.75, 0.75, '7.', 0.78], [3.5, 0.5, '1', 0.80], [4.0, 0.5, '2', 0.82], [4.5, 0.5, '3', 0.84]], 'C#m7', 'arp', dyn + 0.06);
        // 8: 去 我好想你
        addBar([[1.0, 1.0, '6', 0.86], [2.5, 0.5, '6', 0.82], [3.0, 0.5, '6', 0.84], [3.5, 0.5, '5', 0.80], [4.0, 0.5, '5', 0.82], [4.5, 1.5, '3', 0.86]], 'F#7', 'arp', dyn + 0.08);
    };

    // ── Chorus main block helper: 好想你 → 却不露痕迹 → 我还踮着脚思念… → 我还装作无所谓 ──
    const addChorusCore = (dyn: number) => {
        // 好想你
        addBar([[2.0, 0.5, '6', 0.84], [2.5, 0.5, '5', 0.80], [3.0, 0.5, '5', 0.82], [3.5, 0.25, '2', 0.78], [3.75, 0.25, '3', 0.82]], 'Dmaj7', 'chorus', dyn, { atBeat: 3, chord: 'Bm7' });
        // 却不露痕
        addBar([[1.0, 1.0, '2', 0.80], [2.75, 0.25, '5.', 0.74], [3.0, 0.5, '7.', 0.76], [3.5, 1.0, '1', 0.80], [4.5, 0.5, '4', 0.82]], 'E', 'chorus', dyn - 0.02, { atBeat: 3, chord: 'A' });
        // 迹
        addBar([[1.0, 0.5, '3', 0.82], [1.5, 0.5, '2', 0.78], [2.0, 2.5, '3', 0.84]], 'A', 'chorus', dyn - 0.02);
        // 我还踮
        addBar([[3.0, 0.5, '3', 0.82], [3.5, 1.0, '1^', 0.88], [4.5, 1.0, '7', 0.84]], 'F#m', 'chorus', dyn + 0.02);
        // 着脚思念
        addBar([[1.5, 1.0, '6', 0.86], [2.5, 0.5, '3', 0.80], [3.0, 0.5, '3', 0.80], [3.5, 1.0, '6', 0.84], [4.5, 1.5, '6', 0.82]], 'Dmaj7', 'chorus', dyn + 0.02);
        // 我还任
        addBar([[3.0, 0.5, '3', 0.82], [3.5, 1.0, '1^', 0.88], [4.5, 1.0, '7', 0.84]], 'F#m', 'chorus', dyn + 0.02);
        // 记忆盘旋
        addBar([[1.5, 1.0, '6', 0.86], [2.5, 0.5, '3', 0.80], [3.0, 0.5, '3', 0.80], [3.5, 1.0, '6', 0.84], [4.5, 1.0, '7', 0.86]], 'B', 'chorus', dyn + 0.04);
        // 我还闭
        addBar([[1.5, 1.5, '6', 0.84], [3.0, 0.5, '3', 0.82], [3.5, 1.0, '1^', 0.88], [4.5, 1.0, '7', 0.84]], 'F#m', 'chorus', dyn + 0.04);
        // 着眼流泪
        addBar([[1.5, 1.0, '6', 0.86], [2.5, 0.5, '3', 0.80], [3.0, 0.5, '3', 0.80], [3.5, 1.0, '6', 0.84], [4.5, 1.5, '6', 0.82]], 'Dmaj7', 'chorus', dyn + 0.04);
        // 我还装
        addBar([[3.0, 0.5, '3', 0.84], [3.5, 1.0, '1^', 0.90], [4.5, 1.0, '7', 0.86]], 'F#m', 'chorus', dyn + 0.05);
        // 作无所谓
        addBar([[1.5, 1.0, '6', 0.86], [2.5, 0.5, '3', 0.82], [3.0, 0.5, '3', 0.82], [3.5, 1.0, '6', 0.86], [4.5, 1.0, '7', 0.88]], 'B', 'chorus', dyn + 0.06);
    };

    // ── Interlude / Outro melody helper (8 bars) ──
    const addInterlude = (isOutro: boolean, dyn: number) => {
        const b1: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 0.5, '6'], [3, 0.5, '5'], [3.5, 0.5, '6'], [4, 0.5, '1^'], [4.5, 0.5, '6']];
        const b2: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 0.5, '6'], [3, 0.5, '5'], [3.5, 0.5, '6'], [4, 0.5, '2^'], [4.5, 0.5, isOutro ? '6' : '2^']];
        const b3: MelNote[] = [[1, 0.5, '2^'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 1.0, '7'], [3.5, 0.5, '5'], [4, 0.5, '7'], [4.5, 0.5, '5']];
        const b4: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '1^'], [2, 0.5, '1^'], [2.5, 0.5, '2^'], [3, 0.5, '2^'], [3.5, 0.5, '2^'], [4, 1.0, '3^']];
        const b5: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 0.5, '6'], [3, 0.5, '6'], [3.5, 0.5, '6'], [4, 0.5, '1^'], [4.5, 0.5, '6']];
        const b6: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 0.5, '6'], [3, 0.5, '5'], [3.5, 0.5, '6'], [4, 0.5, '2^'], [4.5, 0.5, '6']];
        const b7: MelNote[] = [[1, 0.5, '5'], [1.5, 0.5, '6'], [2, 0.5, '5'], [2.5, 1.0, '7'], [3.5, 0.5, '5'], [4, 0.5, '7'], [4.5, 0.5, '5']];
        const b8: MelNote[] = isOutro
            ? [[1, 0.5, '4^'], [1.5, 0.5, '3^'], [2, 1.0, '#1^'], [3, 1.0, '2^'], [4, 1.0, '3^']]
            : [[1, 0.5, '6'], [1.5, 0.5, '#1^'], [2, 0.5, '1^'], [2.5, 0.5, '6'], [3, 1.0, '2^'], [4, 1.0, '3^']];
        addBar(b1, 'Dmaj7', 'interlude', dyn);
        addBar(b2, 'E/D', 'interlude', dyn);
        addBar(b3, 'C#m7', 'interlude', dyn);
        addBar(b4, 'F#m', 'interlude', dyn);
        addBar(b5, 'Dmaj7', 'interlude', dyn);
        addBar(b6, 'E/D', 'interlude', dyn);
        addBar(b7, 'C#m7', 'interlude', dyn);
        addBar(b8, 'F#7', 'interlude', isOutro ? dyn - 0.06 : dyn + 0.02);
    };

    // ── Section 2: Verse 1 (M13–M20) ──
    sections.push({ step: (barCursor - 1) * 16, labelKey: 'landing.statSectionTheme' });
    addVerse(false, 0.92);

    // ── Section 3: Pre-Chorus 1 (M21–M28) ──
    addPreChorus(0.90);

    // ── Section 4: Chorus 1 (M29–M43, 情绪敞亮高潮) ──
    sections.push({ step: (barCursor - 1) * 16, labelKey: 'landing.statSectionClimax' });
    addChorusCore(1.04);
    // 我好想你 (pickup -> chorus ending)
    addBar([[1.5, 1.0, '6', 0.86], [2.5, 0.5, '6', 0.84], [3.0, 1.0, '6', 0.86], [4.0, 1.0, '5', 0.82]], 'Dmaj7', 'chorus', 0.98);
    addBar([[1.0, 1.5, '3', 0.86], [2.5, 0.5, '6', 0.84], [3.0, 0.5, '5', 0.80], [3.5, 0.5, '5', 0.82], [4.0, 0.5, '2', 0.78], [4.5, 0.5, '3', 0.82]], 'Dmaj7', 'chorus', 0.98, { atBeat: 3, chord: 'Bm7' });
    addBar([[1.0, 1.0, '2', 0.82], [2.75, 0.25, '5.', 0.76], [3.0, 0.5, '7.', 0.78], [3.5, 1.0, '1', 0.82], [4.5, 0.5, '4', 0.84]], 'E', 'chorus', 0.96, { atBeat: 3, chord: 'A' });
    addBar([[1.0, 0.5, '3', 0.82], [1.5, 0.5, '2', 0.78], [2.0, 2.5, '3', 0.84]], 'A', 'chorus', 0.92);
    addBar([[1.0, 4.0, '3', 0.76]], 'A', 'soft', 0.82);

    // ── Section 5: Interlude (M44–M51) ──
    sections.push({ step: (barCursor - 1) * 16, labelKey: 'landing.statSectionBridge' });
    addInterlude(false, 0.90);

    // ── Section 6: Verse 2 (M52–M59) & Pre-Chorus 2 (M60–M67) ──
    addVerse(true, 0.92);
    addPreChorus(0.92);

    // ── Section 7: Chorus 2 + Tag (M68–M89, 全曲最高潮) ──
    sections.push({ step: (barCursor - 1) * 16, labelKey: 'landing.statSectionClimax' });
    addChorusCore(1.08);
    // 咿... (high emotional sustain)
    addBar([[1.5, 0.5, '1^', 0.90], [2.0, 0.5, '6', 0.86], [2.5, 2.5, '6', 0.84]], 'Dmaj7', 'chorus', 0.98);
    // 我好想你 好想你 却欺骗自己
    addBar([[1.0, 0.5, '6', 0.82], [2.0, 0.5, '6', 0.86], [2.5, 0.5, '6', 0.86], [3.0, 0.5, '5', 0.82], [3.5, 1.0, '5', 0.84]], 'Dmaj7', 'chorus', 1.00);
    addBar([[1.0, 1.5, '3', 0.88], [2.5, 0.5, '6', 0.86], [3.0, 0.5, '5', 0.82], [3.5, 0.5, '5', 0.84], [4.0, 0.5, '2', 0.80], [4.5, 0.5, '3', 0.84]], 'Dmaj7', 'chorus', 1.02, { atBeat: 3, chord: 'Bm7' });
    addBar([[1.0, 1.0, '2', 0.82], [2.75, 0.25, '5.', 0.76], [3.0, 0.5, '7.', 0.78], [3.5, 1.0, '1', 0.82], [4.5, 0.5, '4', 0.84]], 'E', 'chorus', 0.98, { atBeat: 3, chord: 'A' });
    addBar([[1.0, 0.5, '4', 0.84], [1.5, 0.5, '3', 0.82], [2.0, 1.5, '3', 0.82], [4.0, 0.5, '4', 0.80]], 'A', 'chorus', 0.94);
    // 啊 我好想你 好想你 就当作秘密
    addBar([[1.0, 0.5, '5', 0.82], [2.0, 0.5, '6', 0.86], [2.5, 0.5, '6', 0.86], [3.0, 0.5, '5', 0.82], [3.5, 1.0, '5', 0.84]], 'Dmaj7', 'chorus', 1.00);
    addBar([[1.0, 1.25, '3', 0.86], [2.25, 0.25, '2', 0.80], [2.5, 0.5, '3', 0.84], [3.0, 0.5, '6', 0.86], [3.5, 0.5, '1^', 0.88], [4.0, 0.5, '2', 0.84], [4.5, 0.5, '3', 0.84]], 'Dmaj7', 'chorus', 1.00, { atBeat: 3, chord: 'Bm7' });
    addBar([[1.0, 1.0, '2', 0.82], [2.75, 0.25, '5.', 0.76], [3.0, 0.5, '7.', 0.78], [3.5, 1.0, '1', 0.82], [4.5, 0.5, '4', 0.84]], 'E', 'chorus', 0.96, { atBeat: 3, chord: 'A' });
    addBar([[1.0, 1.0, '3', 0.84], [2.0, 1.25, '3', 0.82], [3.25, 0.25, '3', 0.80], [3.5, 0.5, '6', 0.82], [4.0, 0.5, '7', 0.84], [4.5, 0.5, '6', 0.82]], 'A', 'arp', 0.92);
    // 啊 我好想你 好想你 就深藏在心 (rit.)
    addBar([[1.0, 0.5, '5', 0.82], [2.0, 0.5, '6', 0.84], [2.5, 0.5, '6', 0.84], [3.0, 0.5, '5', 0.80], [3.5, 0.5, '5', 0.80], [4.0, 1.0, '3', 0.84]], 'Dmaj7', 'arp', 0.90);
    addBar([[1.0, 1.5, '3', 0.84], [2.5, 0.5, '6', 0.82], [3.0, 0.5, '5', 0.78], [3.5, 0.5, '5', 0.80], [4.0, 0.5, '2', 0.76], [4.5, 0.5, '3', 0.80]], 'Dmaj7', 'arp', 0.86, { atBeat: 3, chord: 'Bm7' });
    const ritStartBar = barCursor;
    addBar([[1.0, 1.0, '2', 0.80], [2.75, 0.25, '5.', 0.74], [3.0, 0.5, '7.', 0.76], [3.5, 1.0, '1', 0.80], [4.5, 0.5, '4', 0.80]], 'E', 'soft', 0.82, { atBeat: 3, chord: 'A' });
    addBar([[1.0, 0.5, '4', 0.80], [1.5, 0.5, '3', 0.78], [2.0, 2.5, '3', 0.76]], 'A', 'soft', 0.78);

    // ── Section 8: Outro (9 bars, fading on F#m9) ──
    sections.push({ step: (barCursor - 1) * 16, labelKey: 'landing.statSectionCoda' });
    addInterlude(true, 0.82);
    const finalBar = barCursor;
    addBar([[1.0, 4.0, '6', 0.74]], 'F#m9', 'soft', 0.76);

    const totalSteps = (barCursor - 1) * 16;

    // ── 轻柔 rit.：最后两句「就深藏在心」略渐慢，结尾终曲小节悠然收束 ──
    const ritStartStep = (ritStartBar - 1) * 16;
    for (let s = ritStartStep; s < ritStartStep + 32; s++) {
        const progress = (s - ritStartStep) / 31;
        const bpm = BASE_BPM + (64 - BASE_BPM) * progress;
        const stepMs = Math.round(60000 / (bpm * 4));
        const existing = byStep.get(s);
        if (existing) existing.stepMs = stepMs;
        else byStep.set(s, { pads: [], voices: [], velocity: 'soft', stepMs });
    }
    const finalStartStep = (finalBar - 1) * 16;
    for (let s = finalStartStep; s < totalSteps; s++) {
        const progress = (s - finalStartStep) / 15;
        const bpm = BASE_BPM + (52 - BASE_BPM) * progress;
        const stepMs = Math.round(60000 / (bpm * 4));
        const existing = byStep.get(s);
        if (existing) existing.stepMs = stepMs;
        else byStep.set(s, { pads: [], voices: [], velocity: 'soft', stepMs });
    }

    const events: ScoreEvent[] = [];
    for (let s = 0; s < totalSteps; s++) {
        const ev = byStep.get(s);
        if (!ev) continue;
        const out: ScoreEvent = { step: s, pads: ev.pads, velocity: ev.velocity };
        if (ev.voices.length) out.voices = ev.voices;
        if (ev.stepMs !== undefined) out.stepMs = ev.stepMs;
        if (ev.holdMs !== undefined) out.holdMs = ev.holdMs;
        events.push(out);
    }

    return { events, totalSteps, sections };
}
