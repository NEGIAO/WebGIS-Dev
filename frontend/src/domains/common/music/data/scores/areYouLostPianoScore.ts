import type { HeroTrackSection, ScoreEvent, StatBeatVelocity, SynthVoice } from '../trackCatalog';

export const ARE_YOU_LOST_STEP_MS = 158;
export const ARE_YOU_LOST_TOTAL_STEPS = 320;
const BASE_BPM = 95;
const BEAT_SEC = 60 / BASE_BPM;
const BAR_SEC = 4 * BEAT_SEC;
const MELODY_PEDAL_SCALE = 1.48;
const BASS_PEDAL_SCALE = 1.25;

/** 柔和乐句强弱弧线（A1 轻柔引入 → A2 温润呼应 → B1/B2 饱满三角钢琴副歌 → Outro 渐弱收束） */
const PHRASE_DYNAMICS: readonly number[] = [
    0.92, 0.96, 0.92, 0.84, // M1–M4  (A1)
    0.96, 1.00, 0.96, 0.86, // M5–M8  (A2)
    0.94, 0.98, 0.96, 0.90, // M9–M12 (B1 singing grand piano)
    1.00, 1.02, 0.96, 0.88, // M13–M16 (B2 lush climax)
    0.90, 0.86, 0.78, 0.72, // M17–M20 (A3 / Outro)
];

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

/** 按 MIDI 音区均分 6 轨，M1–M8 居低中轨，M9–M16 高潮段舒展跃升至高轨 */
const midiToPad = (midi: number): number => {
    if (midi <= 49) return 0; // Ab1–Db3 深沉低音根音区
    if (midi <= 59) return 1; // Eb3–B3 中低伴奏区
    if (midi <= 68) return 2; // C4–Ab4 中音旋律区
    if (midi <= 74) return 3; // Bb4–D5 中高音区
    if (midi <= 79) return 4; // Eb5–G5 副歌高音区
    return 5; // Ab5–Bb5 副歌顶点区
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

type HandVoice = 'rh1' | 'rh2' | 'lh';
type RawEvent = readonly [
    m: number,
    b: number,
    d: number,
    n: readonly string[],
    v: HandVoice,
    vel: number,
];

const RAW_EVENTS: readonly RawEvent[] = [
    // ── A1 (M1–M4, 原八度, Dbmaj7 → Abmaj7 → Eb) ──
    [1, 1.0, 1.0, ['F5'], 'rh1', 0.80],
    [1, 1.0, 0.5, ['Db3'], 'lh', 0.65],
    [1, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [1, 3.0, 0.5, ['Db3'], 'lh', 0.62],
    [1, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [1, 4.0, 0.5, ['Ab4'], 'rh1', 0.72],
    [1, 4.5, 0.25, ['Bb4'], 'rh1', 0.75],
    [1, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [1, 4.75, 0.25, ['Eb5'], 'rh1', 0.78],

    [2, 1.0, 1.0, ['C5'], 'rh1', 0.80],
    [2, 1.0, 0.5, ['Db3'], 'lh', 0.65],
    [2, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [2, 3.0, 1.0, ['F4'], 'rh1', 0.72],
    [2, 3.0, 0.5, ['Db3'], 'lh', 0.62],
    [2, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [2, 4.0, 1.0, ['Bb4'], 'rh1', 0.76],

    [3, 1.0, 1.0, ['G4'], 'rh1', 0.76],
    [3, 1.0, 0.5, ['Ab2'], 'lh', 0.65],
    [3, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.55],
    [3, 3.0, 0.5, ['Eb2'], 'lh', 0.65],
    [3, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.55],
    [3, 4.0, 1.0, ['Eb4'], 'rh1', 0.70],
    [3, 4.5, 0.5, ['Eb3', 'G3'], 'lh', 0.52],

    [4, 1.0, 1.0, ['Bb3'], 'rh1', 0.72],
    [4, 1.0, 0.5, ['Ab2'], 'lh', 0.62],
    [4, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.52],
    [4, 3.0, 0.5, ['Ab2'], 'lh', 0.60],
    [4, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.50],

    // ── A2 (M5–M8, 原八度) ──
    [5, 1.0, 1.0, ['F5'], 'rh1', 0.82],
    [5, 1.0, 0.5, ['Db3'], 'lh', 0.65],
    [5, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [5, 3.0, 0.5, ['Db3'], 'lh', 0.62],
    [5, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [5, 4.0, 0.5, ['Ab4'], 'rh1', 0.74],
    [5, 4.5, 0.25, ['Bb4'], 'rh1', 0.76],
    [5, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [5, 4.75, 0.25, ['Eb5'], 'rh1', 0.80],

    [6, 1.0, 1.0, ['C5'], 'rh1', 0.82],
    [6, 1.0, 0.5, ['Db3'], 'lh', 0.65],
    [6, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [6, 3.0, 1.0, ['Bb4'], 'rh1', 0.76],
    [6, 3.0, 0.5, ['Db3'], 'lh', 0.62],
    [6, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.55],
    [6, 4.0, 1.0, ['Eb5'], 'rh1', 0.82],

    [7, 1.0, 1.0, ['C5'], 'rh1', 0.80],
    [7, 1.0, 0.5, ['Ab2'], 'lh', 0.65],
    [7, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.55],
    [7, 3.0, 0.5, ['Eb2'], 'lh', 0.65],
    [7, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.55],
    [7, 4.0, 1.0, ['G4'], 'rh1', 0.72],
    [7, 4.5, 0.5, ['Eb3', 'G3'], 'lh', 0.52],

    [8, 1.0, 1.0, ['Eb4'], 'rh1', 0.72],
    [8, 1.0, 1.0, ['Ab2'], 'lh', 0.65],

    // ── B1 (M9–M12, 回归三角钢琴黄金歌唱音区 C5–Bb5，搭配深沉 Db2/Ab1 低音八度托底) ──
    [9, 1.0, 1.0, ['Eb5', 'F5'], 'rh1', 0.78],
    [9, 1.0, 0.5, ['Db2', 'Db3'], 'lh', 0.64],
    [9, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [9, 2.0, 1.0, ['Ab4', 'C5'], 'rh1', 0.74],
    [9, 2.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],
    [9, 3.0, 0.5, ['Eb5', 'Ab5'], 'rh1', 0.80],
    [9, 3.0, 0.5, ['Db3'], 'lh', 0.60],
    [9, 3.5, 0.25, ['G5'], 'rh1', 0.76],
    [9, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [9, 3.75, 0.25, ['Eb5'], 'rh1', 0.74],
    [9, 4.0, 1.0, ['Ab4', 'Bb4'], 'rh1', 0.75],
    [9, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],

    [10, 1.0, 0.5, ['Db5', 'Eb5'], 'rh1', 0.78],
    [10, 1.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [10, 1.0, 0.5, ['Db2', 'Db3'], 'lh', 0.62],
    [10, 1.5, 0.5, ['Ab5'], 'rh1', 0.80],
    [10, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [10, 2.0, 0.5, ['G5'], 'rh1', 0.78],
    [10, 2.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [10, 2.5, 0.5, ['Eb5'], 'rh1', 0.74],
    [10, 2.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],
    [10, 3.0, 1.0, ['Ab4', 'Bb4'], 'rh1', 0.76],
    [10, 3.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [10, 3.0, 0.5, ['Db3'], 'lh', 0.58],
    [10, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [10, 4.0, 1.0, ['Eb5'], 'rh1', 0.78],
    [10, 4.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [10, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],

    [11, 1.0, 1.0, ['Bb4'], 'rh1', 0.78],
    [11, 1.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [11, 1.0, 0.5, ['Ab1', 'Ab2'], 'lh', 0.62],
    [11, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.50],
    [11, 2.0, 0.5, ['C4'], 'rh2', 0.44],
    [11, 2.5, 0.5, ['Eb3', 'G3'], 'lh', 0.48],
    [11, 3.0, 0.5, ['C4'], 'rh2', 0.44],
    [11, 3.0, 0.5, ['Ab2'], 'lh', 0.58],
    [11, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.50],
    [11, 4.0, 0.5, ['C4'], 'rh2', 0.44],
    [11, 4.5, 0.25, ['Ab4'], 'rh1', 0.72],
    [11, 4.5, 0.5, ['Eb3', 'G3'], 'lh', 0.48],
    [11, 4.75, 0.25, ['G4'], 'rh1', 0.70],

    [12, 1.0, 1.0, ['F4'], 'rh1', 0.74],
    [12, 1.0, 0.5, ['Bb3'], 'rh2', 0.44],
    [12, 1.0, 0.5, ['Ab1', 'Ab2'], 'lh', 0.60],
    [12, 1.5, 0.5, ['Eb3', 'F3'], 'lh', 0.50],
    [12, 2.0, 0.5, ['Bb3'], 'rh2', 0.43],
    [12, 2.5, 0.5, ['Eb3', 'F3'], 'lh', 0.48],
    [12, 3.0, 0.5, ['Bb3'], 'rh2', 0.43],
    [12, 3.0, 0.5, ['Ab2'], 'lh', 0.56],
    [12, 3.5, 0.5, ['Eb3', 'F3'], 'lh', 0.50],
    [12, 4.0, 0.5, ['Bb3'], 'rh2', 0.43],
    [12, 4.5, 0.5, ['Eb3', 'F3'], 'lh', 0.48],

    // ── B2 (M13–M16, 饱满温暖高潮顶点 Bb5，配合浑厚低音八度推进) ──
    [13, 1.0, 1.0, ['Eb5', 'F5'], 'rh1', 0.80],
    [13, 1.0, 0.5, ['Db2', 'Db3'], 'lh', 0.64],
    [13, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [13, 2.0, 1.0, ['Ab4', 'C5'], 'rh1', 0.76],
    [13, 2.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],
    [13, 3.0, 0.25, ['Eb5', 'Bb5'], 'rh1', 0.84],
    [13, 3.0, 0.5, ['Db3'], 'lh', 0.60],
    [13, 3.25, 0.25, ['Ab5'], 'rh1', 0.80],
    [13, 3.5, 0.25, ['G5'], 'rh1', 0.78],
    [13, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [13, 3.75, 0.25, ['Eb5'], 'rh1', 0.75],
    [13, 4.0, 1.0, ['Ab4', 'Bb4'], 'rh1', 0.76],
    [13, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],

    [14, 1.0, 0.5, ['Db5', 'Eb5'], 'rh1', 0.80],
    [14, 1.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [14, 1.0, 0.5, ['Db2', 'Db3'], 'lh', 0.62],
    [14, 1.5, 0.5, ['Ab5'], 'rh1', 0.82],
    [14, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [14, 2.0, 0.5, ['G5'], 'rh1', 0.80],
    [14, 2.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [14, 2.5, 0.25, ['Eb5'], 'rh1', 0.76],
    [14, 2.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],
    [14, 2.75, 0.25, ['C5'], 'rh1', 0.74],
    [14, 3.0, 1.0, ['Ab4', 'Bb4'], 'rh1', 0.76],
    [14, 3.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [14, 3.0, 0.5, ['Db3'], 'lh', 0.58],
    [14, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [14, 4.0, 1.0, ['Eb5'], 'rh1', 0.78],
    [14, 4.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [14, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],

    [15, 1.0, 1.0, ['Bb4'], 'rh1', 0.78],
    [15, 1.0, 0.5, ['Eb4'], 'rh2', 0.46],
    [15, 1.0, 0.5, ['Ab1', 'Ab2'], 'lh', 0.62],
    [15, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.50],
    [15, 2.0, 0.5, ['C4'], 'rh2', 0.44],
    [15, 2.5, 0.5, ['Eb3', 'G3'], 'lh', 0.48],
    [15, 3.0, 0.5, ['C4'], 'rh2', 0.44],
    [15, 3.0, 0.5, ['Ab2'], 'lh', 0.58],
    [15, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.50],
    [15, 4.0, 0.5, ['C4'], 'rh2', 0.44],
    [15, 4.5, 0.25, ['Ab4'], 'rh1', 0.72],
    [15, 4.5, 0.5, ['Eb3', 'G3'], 'lh', 0.48],
    [15, 4.75, 0.25, ['Bb4'], 'rh1', 0.75],

    [16, 1.0, 1.0, ['G4'], 'rh1', 0.74],
    [16, 1.0, 1.0, ['Bb3'], 'rh2', 0.46],
    [16, 1.0, 1.0, ['Ab1', 'Ab2'], 'lh', 0.60],

    // ── A3 / Outro (M17–M20, 恢复原八度, M19–M20 rit.) ──
    [17, 1.0, 1.0, ['F5'], 'rh1', 0.78],
    [17, 1.0, 0.5, ['Db3'], 'lh', 0.62],
    [17, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [17, 3.0, 0.5, ['Db3'], 'lh', 0.60],
    [17, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [17, 4.0, 0.5, ['Ab4'], 'rh1', 0.70],
    [17, 4.5, 0.25, ['Bb4'], 'rh1', 0.72],
    [17, 4.5, 0.5, ['Ab3', 'C4'], 'lh', 0.50],
    [17, 4.75, 0.25, ['Eb5'], 'rh1', 0.74],

    [18, 1.0, 1.0, ['C5'], 'rh1', 0.76],
    [18, 1.0, 0.5, ['Db3'], 'lh', 0.62],
    [18, 1.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [18, 3.0, 1.0, ['F4'], 'rh1', 0.68],
    [18, 3.0, 0.5, ['Db3'], 'lh', 0.60],
    [18, 3.5, 0.5, ['Ab3', 'C4'], 'lh', 0.52],
    [18, 4.0, 1.0, ['Bb4'], 'rh1', 0.70],

    [19, 1.0, 1.0, ['G4'], 'rh1', 0.70],
    [19, 1.0, 0.5, ['Ab2'], 'lh', 0.58],
    [19, 1.5, 0.5, ['Eb3', 'G3'], 'lh', 0.48],
    [19, 3.0, 0.5, ['Eb2'], 'lh', 0.56],
    [19, 3.5, 0.5, ['Eb3', 'G3'], 'lh', 0.46],
    [19, 4.0, 1.0, ['Eb4'], 'rh1', 0.62],
    [19, 4.5, 0.5, ['Eb3', 'G3'], 'lh', 0.44],

    [20, 1.0, 3.0, ['Bb3'], 'rh1', 0.60],
    [20, 1.0, 3.0, ['Ab2'], 'lh', 0.58],
];

/**
 * 《Are You Lost》片段节选（20 小节 / 320 个十六分音符步长，4/4，♩ = 95，A♭ 大调 4 降号 Bb/Eb/Ab/Db）
 * 严格按核对音高还原，M9–M16 副歌回到黄金歌唱音区 C5–Bb5 并配 Db2/Ab1 低音八度托底；
 * 视觉层按 MIDI 音区均分 6 轨，换小节前抬踏板避免和声串音，M19–M20 采用线性 BPM 插值（95 → 58 BPM）平滑 rit.。
 */
export function buildAreYouLostPianoScore(): {
    events: ScoreEvent[];
    totalSteps: number;
    sections: HeroTrackSection[];
} {
    const byStep = new Map<
        number,
        {
            pads: number[];
            voices: SynthVoice[];
            velocity: StatBeatVelocity;
            stepMs?: number;
            holdMs?: number;
        }
    >();

    for (const [m, b, d, notes, voice, vel] of RAW_EVENTS) {
        const step = (m - 1) * 16 + Math.round((b - 1) * 4);
        const isMelody = voice === 'rh1';
        const isBass = voice === 'lh';
        const isDeepBassOctave = isBass && notes.length === 2 && noteToMidi(notes[1]) <= 50;
        const isBassRoot = isBass && (notes.length === 1 || isDeepBassOctave);
        const phrase = PHRASE_DYNAMICS[m - 1] ?? 1;

        // 换和弦前抬踏板：除 M20 外左手低音在下一小节第 1 拍前 0.10s 自然收束，M12 低音大二度略收干防浑浊
        const noteStartSec = (b - 1) * BEAT_SEC;
        const maxClearDur = Math.max(0.24, BAR_SEC - noteStartSec - 0.10);
        const isLowSecondAccomp = m === 12 && isBass && !isBassRoot;
        const durSec =
            m === 20
                ? 3.85
                : isBassRoot
                  ? Math.min(maxClearDur, Math.max(1.0, Math.min(2.1, (d + 1.35) * BEAT_SEC * BASS_PEDAL_SCALE)))
                  : isLowSecondAccomp
                    ? Math.min(maxClearDur, 0.58)
                    : isBass
                      ? Math.min(maxClearDur, Math.max(0.68, Math.min(1.45, (d + 0.72) * BEAT_SEC)))
                      : isMelody
                        ? Math.min(maxClearDur + 0.12, Math.max(0.36, d * BEAT_SEC * MELODY_PEDAL_SCALE))
                        : Math.min(maxClearDur + 0.08, Math.max(0.38, d * BEAT_SEC * 1.40));

        // 清晰主次层次：主旋律温暖靠前，低音根音稳健托底，伴奏双音与内声部退后营造呼吸空间
        const gainScale = isMelody
            ? vel * 1.18 * phrase
            : isBassRoot
              ? vel * 0.72 * phrase
              : isLowSecondAccomp
                ? vel * 0.44 * phrase
                : isBass
                  ? vel * 0.48 * phrase
                  : vel * 0.42 * phrase;

        // 细腻触键微错落（Micro-roll），消除多音齐砸的机械 MIDI 感
        const rollStepSec = m === 20 && isMelody ? 0.048 : notes.length >= 2 ? (isBass ? 0.016 : 0.013) : 0;
        const holdMs = m === 20 ? 1800 : Math.max(145, Math.round(d * BEAT_SEC * 760));
        const tier = velToTier(vel, isMelody);

        const synthVoices: SynthVoice[] = notes.map((note, idx) => {
            const delaySec = m === 20 && isMelody ? 0.048 : rollStepSec * idx;
            // 右手双音和弦（含 M9–M16 8va 邻音）：突显最高音歌唱，下方和声轻柔退后消除刺耳拍频
            const isLowerClusterNote = isMelody && notes.length >= 2 && idx < notes.length - 1;
            const voiceGain = isLowerClusterNote ? gainScale * 0.52 : gainScale;
            return {
                freq: hz(note),
                durationSec: durSec,
                gain: Math.round(voiceGain * 1000) / 1000,
                ...(isBass ? { isBass: true } : {}),
                ...(delaySec > 0 ? { delaySec } : {}),
            };
        });
        const pads = [...new Set(notes.map((n) => midiToPad(noteToMidi(n))))];

        const existing = byStep.get(step);
        if (!existing) {
            byStep.set(step, {
                pads,
                voices: synthVoices,
                velocity: tier,
                ...(isMelody ? { holdMs } : {}),
            });
            continue;
        }
        for (const p of pads) {
            if (!existing.pads.includes(p)) existing.pads.push(p);
        }
        existing.voices.push(...synthVoices);
        if (isMelody) {
            if (VEL_RANK[tier] >= VEL_RANK[existing.velocity]) existing.velocity = tier;
            existing.holdMs = Math.max(existing.holdMs ?? 0, holdMs);
        }
    }

    // M19–M20 (steps 288..319): 线性 BPM 插值 95 → 58 BPM 渐慢呼吸
    const ritStartStep = 288;
    const ritEndStep = ARE_YOU_LOST_TOTAL_STEPS - 1;
    for (let s = ritStartStep; s <= ritEndStep; s++) {
        const progress = (s - ritStartStep) / (ritEndStep - ritStartStep);
        const bpm = BASE_BPM + (58 - BASE_BPM) * progress;
        const stepMs = Math.round(60000 / (bpm * 4));
        const existing = byStep.get(s);
        if (existing) {
            existing.stepMs = stepMs;
        } else {
            byStep.set(s, { pads: [], voices: [], velocity: 'soft', stepMs });
        }
    }

    const events: ScoreEvent[] = [];
    for (let s = 0; s < ARE_YOU_LOST_TOTAL_STEPS; s++) {
        const ev = byStep.get(s);
        if (!ev) continue;
        const out: ScoreEvent = { step: s, pads: ev.pads, velocity: ev.velocity };
        if (ev.voices.length) out.voices = ev.voices;
        if (ev.stepMs !== undefined) out.stepMs = ev.stepMs;
        if (ev.holdMs !== undefined) out.holdMs = ev.holdMs;
        events.push(out);
    }

    return {
        events,
        totalSteps: ARE_YOU_LOST_TOTAL_STEPS,
        sections: [
            { step: 0, labelKey: 'landing.statSectionIntro' },
            { step: 128, labelKey: 'landing.statSectionClimax' },
            { step: 256, labelKey: 'landing.statSectionCoda' },
        ],
    };
}
