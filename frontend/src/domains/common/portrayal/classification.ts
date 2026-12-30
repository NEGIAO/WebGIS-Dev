/** 纯函数分类与色带引擎：零引擎依赖，供 TOC「分类与规则」与未来批量制图复用。 */

export type ColorRampKind = 'qualitative' | 'sequential' | 'diverging';

export type ColorRampId =
    | 'classic'
    | 'pastel'
    | 'vivid'
    | 'earth'
    | 'blues'
    | 'greens'
    | 'ylorrd'
    | 'viridis'
    | 'rdbu'
    | 'brbg';

export type BreakMethod = 'quantile' | 'equal-interval' | 'jenks';

export interface ColorRampDefinition {
    id: ColorRampId;
    kind: ColorRampKind;
    stops: readonly string[];
}

export interface ClassificationRuleDraft {
    id: string;
    value: string;
    numeric: boolean;
    valueType?: 'string' | 'number' | 'boolean';
    min: number;
    max: number;
    color: string;
    title: string;
    operator: '==' | '!=' | '<' | '<=' | '>' | '>=';
}

export interface FieldValueStat {
    value: string | number | boolean;
    numeric: boolean;
    count: number;
}

export interface FieldAnalysis {
    total: number;
    nullCount: number;
    numericCount: number;
    isMostlyNumeric: boolean;
    uniqueCount: number;
    uniqueValues: FieldValueStat[];
}

export interface UniqueDraftResult {
    rows: ClassificationRuleDraft[];
    counts: Record<string, number>;
    truncated: boolean;
    total: number;
    nullCount: number;
    uniqueCount: number;
}

export interface ClassBreakDraftResult {
    rows: ClassificationRuleDraft[];
    counts: Record<string, number>;
    total: number;
    nullCount: number;
    min: number;
    max: number;
}

export const DEFAULT_OTHER_COLOR = '#94a3b8';

/** 唯一值分类默认与校验上限（支持全国县级等数千要素唯一值渲染）。 */
export const MAX_UNIQUE_CLASSES = 50000;

export const COLOR_RAMPS: readonly ColorRampDefinition[] = Object.freeze([
    // 定性色带（唯一值分类）
    {
        id: 'pastel',
        kind: 'qualitative',
        stops: ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac', '#6b8e23', '#5fa8d3'],
    },
    {
        id: 'classic',
        kind: 'qualitative',
        stops: ['#2980b9', '#27ae60', '#e67e22', '#8e44ad', '#16a085', '#c0392b', '#d4ac0d', '#34495e', '#1abc9c', '#d35400', '#3498db', '#7f8c8d'],
    },
    {
        id: 'vivid',
        kind: 'qualitative',
        stops: ['#2563eb', '#16a34a', '#dc2626', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'],
    },
    {
        id: 'earth',
        kind: 'qualitative',
        stops: ['#3a7d44', '#6d9f71', '#a3b18a', '#dad7cd', '#dda15e', '#bc6c25', '#7f5539', '#5e81ac', '#81a1c1', '#a44a3f'],
    },
    // 顺序色带（数值分级）
    {
        id: 'blues',
        kind: 'sequential',
        stops: ['#deebf7', '#9ecae1', '#4292c6', '#08519c'],
    },
    {
        id: 'greens',
        kind: 'sequential',
        stops: ['#e5f5e0', '#a1d99b', '#41ab5d', '#006d2c'],
    },
    {
        id: 'ylorrd',
        kind: 'sequential',
        stops: ['#ffffb2', '#fecc5c', '#fd8d3c', '#e31a1c', '#800026'],
    },
    {
        id: 'viridis',
        kind: 'sequential',
        stops: ['#440154', '#31688e', '#35b779', '#fde725'],
    },
    // 发散色带（数值分级）
    {
        id: 'rdbu',
        kind: 'diverging',
        stops: ['#b2182b', '#ef8a62', '#f7f7f7', '#67a9cf', '#2166ac'],
    },
    {
        id: 'brbg',
        kind: 'diverging',
        stops: ['#8c510a', '#d8b365', '#f5f5f5', '#5ab4ac', '#01665e'],
    },
]);

export function getColorRamp(id: ColorRampId): ColorRampDefinition {
    return COLOR_RAMPS.find((ramp) => ramp.id === id) ?? COLOR_RAMPS[0];
}

export function buildRampGradientCss(id: ColorRampId, reverse = false): string {
    const ramp = getColorRamp(id);
    const stops = reverse ? [...ramp.stops].reverse() : ramp.stops;
    return `linear-gradient(to right, ${stops.join(', ')})`;
}

function parseHex(hex: string): [number, number, number] {
    const clean = hex.trim().replace('#', '');
    if (clean.length === 3) {
        return [
            parseInt(clean[0] + clean[0], 16),
            parseInt(clean[1] + clean[1], 16),
            parseInt(clean[2] + clean[2], 16),
        ];
    }
    return [
        parseInt(clean.slice(0, 2), 16) || 0,
        parseInt(clean.slice(2, 4), 16) || 0,
        parseInt(clean.slice(4, 6), 16) || 0,
    ];
}

function toHex(r: number, g: number, b: number): string {
    const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** 按色带生成 count 个 #rrggbb 颜色。定性色带循环取色；顺序/发散色带线性 RGB 插值。 */
export function sampleRampColors(rampId: ColorRampId, count: number, reverse = false): string[] {
    if (count <= 0) return [];
    const ramp = getColorRamp(rampId);
    const stops = reverse ? [...ramp.stops].reverse() : [...ramp.stops];
    if (ramp.kind === 'qualitative') {
        return Array.from({ length: count }, (_, idx) => stops[idx % stops.length]);
    }
    if (count === 1) return [stops[Math.floor(stops.length / 2)]];
    const parsed = stops.map(parseHex);
    const maxSeg = parsed.length - 1;
    return Array.from({ length: count }, (_, idx) => {
        const t = idx / (count - 1);
        const pos = t * maxSeg;
        const left = Math.min(maxSeg - 1, Math.floor(pos));
        const frac = pos - left;
        const [r1, g1, b1] = parsed[left];
        const [r2, g2, b2] = parsed[left + 1];
        return toHex(r1 + (r2 - r1) * frac, g1 + (g2 - g1) * frac, b1 + (b2 - b1) * frac);
    });
}

function isEmptyValue(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string' && value.trim() === '') return true;
    if (typeof value === 'number' && !Number.isFinite(value)) return true;
    return false;
}

/** 统计单字段取值分布（严格保留 number 与 string 的类型差异，匹配 resolveRule 的 === 语义）。 */
export function analyzeFieldValues(values: readonly unknown[]): FieldAnalysis {
    const counts = new Map<string | number | boolean, number>();
    let nullCount = 0;
    let numericCount = 0;

    for (const raw of values) {
        if (isEmptyValue(raw)) {
            nullCount++;
            continue;
        }
        const kind = typeof raw;
        if (kind !== 'string' && kind !== 'number' && kind !== 'boolean') {
            nullCount++;
            continue;
        }
        if (kind === 'number') numericCount++;
        const scalar = raw as string | number | boolean;
        counts.set(scalar, (counts.get(scalar) ?? 0) + 1);
    }

    const total = values.length;
    const valid = total - nullCount;
    const isMostlyNumeric = valid > 0 && numericCount / valid >= 0.8;

    const uniqueValues: FieldValueStat[] = [...counts.entries()].map(([value, count]) => ({
        value,
        numeric: typeof value === 'number',
        count,
    }));

    if (isMostlyNumeric) {
        uniqueValues.sort((a, b) => {
            if (a.numeric && b.numeric) return (a.value as number) - (b.value as number);
            if (a.numeric) return -1;
            if (b.numeric) return 1;
            return String(a.value).localeCompare(String(b.value), 'zh-CN');
        });
    } else {
        uniqueValues.sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value), 'zh-CN'));
    }

    return {
        total,
        nullCount,
        numericCount,
        isMostlyNumeric,
        uniqueCount: uniqueValues.length,
        uniqueValues,
    };
}

/** 格式化数值断点标签（保留必要小数位，去除尾随 0）。 */
export function formatBreakNumber(value: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    if (abs === 0) return '0';
    if (abs >= 1000) return Math.round(value).toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (abs >= 10) return Number(value.toFixed(1)).toString();
    if (abs >= 1) return Number(value.toFixed(2)).toString();
    return Number(value.toPrecision(3)).toString();
}

/** 从字段取值自动生成唯一值分类草稿。 */
export function buildUniqueRuleDrafts(
    values: readonly unknown[],
    rampId: ColorRampId = 'pastel',
    options: { reverse?: boolean; maxClasses?: number } = {},
): UniqueDraftResult {
    const maxClasses = Math.max(1, Math.min(MAX_UNIQUE_CLASSES, options.maxClasses ?? MAX_UNIQUE_CLASSES));
    const analysis = analyzeFieldValues(values);
    const chosen = analysis.uniqueValues.slice(0, maxClasses);
    const colors = sampleRampColors(rampId, chosen.length, options.reverse);
    const counts: Record<string, number> = {};

    const rows: ClassificationRuleDraft[] = chosen.map((item, idx) => {
        const id = `u-${idx}-${String(item.value)}`;
        counts[id] = item.count;
        return {
            id,
            value: String(item.value),
            numeric: item.numeric,
            valueType: typeof item.value === 'boolean' ? 'boolean' : typeof item.value === 'number' ? 'number' : 'string',
            min: 0,
            max: 0,
            color: colors[idx],
            title: String(item.value),
            operator: '==',
        };
    });

    return {
        rows,
        counts,
        truncated: analysis.uniqueCount > chosen.length,
        total: analysis.total,
        nullCount: analysis.nullCount,
        uniqueCount: analysis.uniqueCount,
    };
}

/** Fisher-Jenks 1D 自然间断（简化版：对于较大样本先等距采样，避免主线程卡顿）。 */
function computeJenksBreaks(sorted: readonly number[], k: number): number[] {
    const n = sorted.length;
    if (n === 0 || k <= 0) return [];
    const data = n > 200
        ? Array.from({ length: 200 }, (_, i) => sorted[Math.floor((i / 199) * (n - 1))])
        : [...sorted];
    const m = data.length;
    const classes = Math.min(k, m);
    // 平移至 data[0] 原点，避免大偏移小跨度数据（时间戳、EPSG:3857 坐标等）发生方差灾难性抵消
    const offset = data[0];

    const lower: number[][] = Array.from({ length: m + 1 }, () => Array(classes + 1).fill(0));
    const variance: number[][] = Array.from({ length: m + 1 }, () => Array(classes + 1).fill(Infinity));

    for (let i = 1; i <= classes; i++) {
        lower[1][i] = 1;
        variance[1][i] = 0;
    }

    for (let l = 2; l <= m; l++) {
        let sum = 0;
        let sumSq = 0;
        let w = 0;
        for (let p = 1; p <= l; p++) {
            const idx = l - p;
            const val = data[idx] - offset;
            w++;
            sum += val;
            sumSq += val * val;
            const ssd = Math.max(0, sumSq - (sum * sum) / w);
            if (idx > 0) {
                for (let j = 2; j <= classes; j++) {
                    const cost = ssd + variance[idx][j - 1];
                    if (variance[l][j] >= cost) {
                        lower[l][j] = idx + 1;
                        variance[l][j] = cost;
                    }
                }
            }
        }
        lower[l][1] = 1;
        variance[l][1] = Math.max(0, sumSq - (sum * sum) / w);
    }

    const breaks: number[] = Array(classes + 1).fill(0);
    breaks[classes] = data[m - 1];
    breaks[0] = data[0];
    let cursor = m;
    for (let j = classes; j >= 2; j--) {
        const splitIdx = lower[cursor][j] - 1;
        // 半开区间 [min, max)：内断点取高组起点 data[splitIdx]，避免低组最大值被划入高组
        breaks[j - 1] = data[Math.max(0, Math.min(m - 1, splitIdx))];
        cursor = Math.max(1, splitIdx);
    }
    return breaks;
}

/** 清理并保证断点严格递增（满足 normalizeRenderer 对 max > min && min >= previousMax 的强约束）。 */
function normalizeMonotonicBreaks(rawBreaks: readonly number[], minVal: number, maxVal: number): number[] {
    if (maxVal <= minVal) return [minVal, minVal + 1];
    const clean = rawBreaks
        .filter((n) => Number.isFinite(n))
        .map((n) => Math.max(minVal, Math.min(maxVal, n)));
    const uniqueSorted = [...new Set([minVal, ...clean, maxVal])].sort((a, b) => a - b);
    if (uniqueSorted.length < 2) return [minVal, maxVal];
    return uniqueSorted;
}

/** 从数值字段取值自动生成分级断点草稿。 */
export function buildClassBreakDrafts(
    values: readonly unknown[],
    method: BreakMethod = 'quantile',
    classCount = 5,
    rampId: ColorRampId = 'blues',
    options: { reverse?: boolean } = {},
): ClassBreakDraftResult {
    const k = Math.max(2, Math.min(12, Math.round(classCount)));
    const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
    const total = values.length;
    const nullCount = total - nums.length;

    if (nums.length === 0) {
        return { rows: [], counts: {}, total, nullCount, min: 0, max: 0 };
    }

    const minVal = nums[0];
    const maxVal = nums[nums.length - 1];
    let edges: number[];

    if (minVal === maxVal) {
        edges = [minVal, minVal + 1];
    } else if (method === 'equal-interval') {
        const step = (maxVal - minVal) / k;
        edges = Array.from({ length: k + 1 }, (_, i) => (i === k ? maxVal : minVal + step * i));
    } else if (method === 'jenks') {
        edges = computeJenksBreaks(nums, k);
    } else {
        edges = Array.from({ length: k + 1 }, (_, i) => {
            if (i === 0) return minVal;
            if (i === k) return maxVal;
            const pos = (i / k) * (nums.length - 1);
            const lo = Math.floor(pos);
            const hi = Math.ceil(pos);
            return nums[lo] + (nums[hi] - nums[lo]) * (pos - lo);
        });
    }

    const cleanEdges = normalizeMonotonicBreaks(edges, minVal, maxVal);
    const segCount = cleanEdges.length - 1;
    const colors = sampleRampColors(rampId, segCount, options.reverse);
    const counts: Record<string, number> = {};

    const rows: ClassificationRuleDraft[] = Array.from({ length: segCount }, (_, idx) => {
        const min = cleanEdges[idx];
        const max = cleanEdges[idx + 1];
        const id = `b-${idx}`;
        const count = nums.filter((n) => n >= min && (n < max || (idx === segCount - 1 && n === max))).length;
        counts[id] = count;
        return {
            id,
            value: '',
            numeric: true,
            min,
            max,
            color: colors[idx],
            title: `${formatBreakNumber(min)} – ${formatBreakNumber(max)}`,
            operator: '==',
        };
    });

    return { rows, counts, total, nullCount, min: minVal, max: maxVal };
}

/** 根据现有规则与字段取值计算每条规则的命中要素数。 */
export function countRuleMatches(
    values: readonly unknown[],
    mode: 'unique' | 'class-breaks',
    rows: readonly ClassificationRuleDraft[],
): { counts: Record<string, number>; unmatched: number } {
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.id] = 0;
    let unmatched = 0;

    if (mode === 'unique') {
        const lookup = new Map<unknown, string>();
        for (const row of rows) {
            let key: unknown;
            if (row.valueType === 'boolean') {
                if (row.value === 'true') key = true;
                else if (row.value === 'false') key = false;
                else continue;
            } else if (row.numeric || row.valueType === 'number') {
                if (!row.value.trim()) continue;
                key = Number(row.value);
                if (!Number.isFinite(key as number)) continue;
            } else {
                key = row.value;
            }
            if (!lookup.has(key)) lookup.set(key, row.id);
        }
        for (const val of values) {
            const hit = lookup.get(val);
            if (hit !== undefined) counts[hit]++;
            else unmatched++;
        }
        return { counts, unmatched };
    }

    for (const val of values) {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
            unmatched++;
            continue;
        }
        const idx = rows.findIndex((row, pos) => val >= row.min && (val < row.max || (pos === rows.length - 1 && val === row.max)));
        if (idx >= 0) counts[rows[idx].id]++;
        else unmatched++;
    }
    return { counts, unmatched };
}

/** 对现有规则列表重新应用色带，保留用户编辑的名称/区间/值。 */
export function recolorRuleDrafts<T extends { color: string }>(
    rows: readonly T[],
    rampId: ColorRampId,
    reverse = false,
): T[] {
    const colors = sampleRampColors(rampId, rows.length, reverse);
    return rows.map((row, idx) => ({ ...row, color: colors[idx] }));
}
