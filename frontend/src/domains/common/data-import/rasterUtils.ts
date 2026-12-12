/**
 * 栅格数据处理工具函数
 * 纯函数，不依赖外部状态
 */

/**
 * 计算波段数据的最小最大值
 * 对大数据集自动采样以避免全量遍历的性能开销
 * @param {Array|TypedArray} data - 波段数据
 * @param {number} [maxSamples=200000] - 最大采样数，与 computePercentileStretch 保持一致
 * @returns {{ min: number, max: number }} 最小最大值
 */
export function getBandMinMax(data: any, maxSamples = 200000) {
    if (!data?.length) return { min: 0, max: 1 };

    const step = Math.max(1, Math.floor(data.length / maxSamples));
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < data.length; i += step) {
        const v = data[i];
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
        return { min: 0, max: 1 };
    }
    return { min, max };
}

/**
 * 将值拉伸到 0-255 范围
 * @param {number} value - 原始值
 * @param {number} min - 最小值
 * @param {number} max - 最大值
 * @returns {number} 0-255 的值
 */
export function stretchToByte(value: number, min: number, max: number) {
    if (!Number.isFinite(value)) return 0;
    const n = (value - min) / (max - min);
    return Math.max(0, Math.min(255, Math.round(n * 255)));
}

/**
 * 判断是否为 NoData 值
 * @param {number} value - 像元值
 * @param {number|null} nodataValue - NoData 值
 * @returns {boolean} 是否为 NoData
 */
export function isNoDataValue(value: number, nodataValue: number | null) {
    if (nodataValue === null || nodataValue === undefined || !Number.isFinite(value))
        return false;
    const eps = Math.max(1e-9, Math.abs(nodataValue) * 1e-9);
    return Math.abs(value - nodataValue) <= eps;
}

/**
 * 计算百分比拉伸范围
 * @param {Array|TypedArray} data - 波段数据
 * @param {number|null} nodataValue - NoData 值
 * @param {number} lowPct - 低百分位
 * @param {number} highPct - 高百分位
 * @returns {{ min: number, max: number }} 拉伸范围
 */
export function computePercentileStretch(data: any, nodataValue: number | null, lowPct = 2, highPct = 98) {
    if (!data?.length) return { min: 0, max: 1 };

    const maxSamples = 200000;
    const step = Math.max(1, Math.floor(data.length / maxSamples));
    const values = [];

    for (let i = 0; i < data.length; i += step) {
        const v = data[i];
        if (!Number.isFinite(v) || isNoDataValue(v, nodataValue)) continue;
        values.push(v);
    }

    if (!values.length) return { min: 0, max: 1 };

    values.sort((a, b) => a - b);
    const lowIndex = Math.max(0, Math.floor((values.length - 1) * (lowPct / 100)));
    const highIndex = Math.max(0, Math.floor((values.length - 1) * (highPct / 100)));

    let min = values[lowIndex];
    let max = values[highIndex];
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
        min = values[0];
        max = values[values.length - 1];
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
        return { min: 0, max: 1 };
    }
    return { min, max };
}

/**
 * 推断回退 NoData 值
 * @param {Array|TypedArray} data - 波段数据
 * @param {number|null} explicitNoDataValue - 显式 NoData 值
 * @returns {number|null} 推断的 NoData 值
 */
export function inferFallbackNoDataValue(data: any, explicitNoDataValue: number | null) {
    if (explicitNoDataValue !== null && Number.isFinite(explicitNoDataValue)) return explicitNoDataValue;
    if (!data?.length) return null;

    const sentinelCandidates = [0, -9999, -32768, 32767, 65535];
    const counts = new Map(sentinelCandidates.map((v) => [v, 0]));

    const maxSamples = 200000;
    const step = Math.max(1, Math.floor(data.length / maxSamples));
    let sampled = 0;

    for (let i = 0; i < data.length; i += step) {
        const v = data[i];
        if (!Number.isFinite(v)) continue;
        sampled += 1;
        if (counts.has(v)) {
            counts.set(v, (counts.get(v) ?? 0) + 1);
        }
    }

    if (!sampled) return null;

    let bestValue: any = null;
    let bestCount = 0;
    for (const [value, count] of counts.entries()) {
        if (count > bestCount) {
            bestValue = value;
            bestCount = count;
        }
    }

    return bestCount / sampled >= 0.05 ? bestValue : null;
}

/**
 * 智能检测单波段栅格数据的有效范围和 nodata 值
 *
 * 核心算法：
 * 1. 采样并排除非有限值，计算基础统计量
 * 2. 哨兵值检测：常见 nodata 候选值（0/-9999/-32768/32767/65535）若远离主数据分布则标记
 * 3. GAP 离群检测：排序后寻找最大间隔，若远超中位间隔则小端为离群值
 * 4. 返回 nodata 值和有效数据的 min/max
 *
 * @param {Array|TypedArray} data - 单波段像素数据
 * @param {Object} [options] - 可选参数
 * @param {number|null} [options.nodataValue] - 显式 nodata 值（GDAL 标记）
 * @returns {{ nodataValue: number|null, min: number, max: number }}
 */
export function detectDataRange(data: any, options: any = {}) {
    if (!data?.length) return { nodataValue: null, min: 0, max: 1 };

    const MAX_SAMPLES = 200000;
    const step = Math.max(1, Math.floor(data.length / MAX_SAMPLES));
    const SENTINEL_CANDIDATES = [0, -9999, -32768, 32767, 65535];

    // ── 阶段 1：采样 + 基础统计 ──
    const finite = [];
    const explicitNodata = Number.isFinite(options.nodataValue) ? options.nodataValue : null;

    for (let i = 0; i < data.length; i += step) {
        const v = data[i];
        if (Number.isFinite(v)) finite.push(v);
    }
    if (!finite.length) return { nodataValue: explicitNodata, min: 0, max: 1 };

    finite.sort((a, b) => a - b);
    const total = finite.length;
    const dataMin = finite[0];
    const dataMax = finite[total - 1];

    // 全部值相同 → 无离群可言
    if (dataMin === dataMax) {
        return { nodataValue: explicitNodata, min: dataMin, max: dataMax };
    }

    let sum = 0;
    for (let i = 0; i < total; i++) sum += finite[i];
    const mean = sum / total;
    let varianceSum = 0;
    for (let i = 0; i < total; i++) varianceSum += (finite[i] - mean) ** 2;
    const stdDev = Math.sqrt(varianceSum / total);

    // ── 阶段 2：哨兵 nodata 检测 ──
    // 规则：候选值在数据中出现且远离主分布（距均值 > 3σ）
    let sentinelNodata: any = null;
    if (explicitNodata === null) {
        const sentinelCounts = new Map(SENTINEL_CANDIDATES.map((v) => [v, 0]));
        for (let i = 0; i < total; i++) {
            if (sentinelCounts.has(finite[i])) {
                sentinelCounts.set(finite[i], (sentinelCounts.get(finite[i]) ?? 0) + 1);
            }
        }

        for (const [value, count] of sentinelCounts) {
            if (count === 0) continue;
            // 占比 ≥ 5% → 极可能是合法数据（如大面积 0 值），跳过
            if (count / total >= 0.05) continue;
            // 占比 < 1% → 太稀疏，不像 nodata 标记
            if (count / total < 0.01) continue;
            // 距均值 > 3σ → 明显偏离主分布，视为 nodata
            if (stdDev > 0 && Math.abs(value - mean) > 3 * stdDev) {
                sentinelNodata = value;
                break;
            }
        }
    }

    const nodataValue = explicitNodata ?? sentinelNodata;

    // ── 阶段 3：排除 nodata 后重新计算 ──
    const validValues = [];
    for (let i = 0; i < total; i++) {
        const v = finite[i];
        if (nodataValue !== null && Math.abs(v - nodataValue) <= Math.max(1e-9, Math.abs(nodataValue) * 1e-9)) {
            continue;
        }
        validValues.push(v);
    }
    if (!validValues.length) {
        return { nodataValue, min: 0, max: 1 };
    }

    const vTotal = validValues.length;
    const vMin = validValues[0];
    const vMax = validValues[vTotal - 1];
    if (vMin === vMax) return { nodataValue, min: vMin, max: vMin + 1 };

    // ── 阶段 4：GAP 离群检测（仅在哨兵检测未找到 nodata 时） ──
    // 有效数据应连续分布；nodata 值会产生大间隔
    let validMin = vMin;
    let validMax = vMax;

    if (nodataValue === null && vTotal >= 10) {
        // 计算相邻值间隔（仅正值，即排序后严格递增处）
        const gapEntries = [];
        for (let i = 1; i < vTotal; i++) {
            const gap = validValues[i] - validValues[i - 1];
            if (gap > 0) gapEntries.push({ gap, splitIdx: i });
        }

        if (gapEntries.length >= 3) {
            gapEntries.sort((a, b) => a.gap - b.gap);
            const medianGap = gapEntries[Math.floor(gapEntries.length / 2)].gap;
            const maxGap = gapEntries[gapEntries.length - 1].gap;

            // 最大间隔 > 中位间隔 10 倍 → 存在明显离群
            if (medianGap > 0 && maxGap / medianGap > 10) {
                // 收集所有与最大间隔相等的候选位置，选取少数端占比最小的
                let bestCandidate: any = null;
                let bestMinorityRatio = Infinity;
                for (const entry of gapEntries) {
                    if (entry.gap < maxGap) break; // 已排序，后续更小
                    const lowerCount = entry.splitIdx;
                    const upperCount = vTotal - entry.splitIdx;
                    const minorityRatio = Math.min(lowerCount, upperCount) / vTotal;
                    if (minorityRatio < bestMinorityRatio) {
                        bestMinorityRatio = minorityRatio;
                        bestCandidate = entry.splitIdx;
                    }
                }

                if (bestCandidate !== null && bestMinorityRatio < 0.20) {
                    if (bestCandidate < vTotal - bestCandidate) {
                        validMin = validValues[bestCandidate]; // 跳过小端离群
                    } else {
                        validMax = validValues[bestCandidate - 1]; // 跳过大端离群
                    }
                }
            }
        }
    }

    return { nodataValue, min: validMin, max: validMax };
}

/**
 * 判断是否为栅格上传图层
 * @param {Object} item - 图层对象
 * @returns {boolean}
 */
export function isRasterUploadLayer(item: any) {
    const t = String(item?.type || '').toLowerCase();
    return item?.sourceType === 'upload' && (t === 'tif' || t === 'tiff');
}

/**
 * 判断是否为 TIF 类型
 * @param {string} type - 类型字符串
 * @returns {boolean}
 */
export function isTiffType(type: any) {
    const normalized = String(type || '').toLowerCase();
    return normalized === 'tif' || normalized === 'tiff';
}

/**
 * 读取文件自带的 GDAL_NODATA 标记值（二维 / 三维共用）。
 *
 * 优先读原始 TIFF 标签，而不是 `image.getGDALNoData()`：
 * geotiff.js 的该方法**无条件截掉字符串最后一个字符**（假定以 NUL 结尾），
 * 标签缺 NUL 终止符时 `-9999` 会被读成 `-999`、`-3.4028234663852886e+38` 会被读成
 * `-3.4028234663852886e+3`——值错了就永远匹配不上，表现为「声明了 NoData 但没生效」。
 * 原始标签 + `parseFloat` 两种写法都能正确取值。
 *
 * @param image geotiff.js 的 GeoTIFFImage
 * @returns 标记值；文件未声明或无法解析时返回 null
 */
export function readGdalNoData(image: any): number | null {
    let raw: any;
    try {
        raw = image?.fileDirectory?.getValue?.('GDAL_NODATA');
    } catch {
        raw = null;
    }
    if (raw === null || raw === undefined) {
        // 兜底：标签读取不可用时退回官方 API（虽有截尾缺陷，仍好过完全没有）
        try {
            raw = image?.getGDALNoData?.();
        } catch {
            raw = null;
        }
    }
    if (raw === null || raw === undefined) return null;
    const value = Number.parseFloat(String(raw).replace(/\0/g, '').trim());
    return Number.isFinite(value) ? value : null;
}

/**
 * 探测文件自带的 alpha 波段号（1-based），无可信声明时返回 null。
 *
 * 唯一判据是 TIFF 的 `ExtraSamples` 标签（1 = 预乘 alpha、2 = 非预乘 alpha），
 * 且波段数必须是 4（RGBA）或 2（LA）。**不能按波段数猜**：4 波段也可能是
 * RGB + NIR 多光谱，把 NIR 当 alpha 会让影像按近红外亮度整幅变透明。
 *
 * 该函数是 OL 受管链路、非地理参考兜底链路与 Worker 共用的判据 SSOT。
 *
 * @param image geotiff.js 的 GeoTIFFImage
 * @param bandCount 文件波段数
 * @returns alpha 波段号（1-based）；无可信 alpha 声明时返回 null
 */
export function detectAlphaBandIndex(image: any, bandCount: number): number | null {
    if (bandCount !== 4 && bandCount !== 2) return null;
    let extraSamples: any;
    try {
        extraSamples = image?.fileDirectory?.getValue?.('ExtraSamples');
    } catch {
        extraSamples = null;
    }
    if (!extraSamples || !extraSamples.length) return null;
    const values = Array.from(extraSamples as ArrayLike<number>).map((v) => Number(v));
    return values.some((v) => v === 1 || v === 2) ? bandCount : null;
}


/**
 * NoData 规格：一组「值」与一组「闭区间」。
 *
 * 语法（用户在右键菜单里输入）：
 * - 单值：`5`、`-9999`
 * - 多值：`0, 255`、`0 255 -9999`（逗号 / 分号 / 空格分隔）
 * - 连续区间：`0-10`、`-10--5`、`1.5~2.5`、`0..100`
 * - 混写：`0, 255, 100-120`
 */
export interface NodataSpec {
    /** 原始输入（去空白），空串表示未设置 */
    raw: string;
    /** 单值集合 */
    values: number[];
    /** 闭区间集合 */
    ranges: Array<[number, number]>;
}

const NODATA_RANGE_RE = /^(-?\d+(?:\.\d+)?)\s*(?:-|~|\.\.)\s*(-?\d+(?:\.\d+)?)$/;
/**
 * 单值：允许指数写法（`1e-7` / `-3.4028234663852886e+38`）。
 *
 * 这是**必需**的：GDAL 把 float32 的 NoData 写成 `-3.4028234663852886e+38`，
 * geotiff.js 的 `getGDALNoData()` / 本仓库的 `readGdalNoData()` 读出来是 number，
 * 经 `String()` 往返必然是指数写法。早期正则只认 `\d+(\.\d+)?`，这类值一律报
 * 「无法识别」→ 调用方把规格丢掉 → 用户明明声明了 NoData 却完全没生效（静默降级）。
 *
 * 区间**不**支持指数写法：`1e-7-2e-7` 无法与「两个单值」可靠区分，宁可报错。
 */
const NODATA_SINGLE_RE = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

/**
 * 解析 NoData 输入串。
 *
 * @param input 用户输入（可能为 null / 数字 / 字符串）
 * @returns `{ spec, error }`；`error` 非空时调用方应拒绝提交，`spec` 为可用的部分结果
 *
 * 核心逻辑：先按分隔符切分，再逐项尝试「区间 → 单值」。
 * 区间正则放在前面，是为了让 `-10--5` 这类负数区间不被误判成两个单值。
 * 任何一项无法解析都返回 error（**不做静默丢弃**：静默丢掉一项会让用户以为
 * 某个背景值生效了，实际没有）。
 */
export function parseNodataSpec(input: any): { spec: NodataSpec; error: string } {
    const raw = String(input ?? '').trim();
    const spec: NodataSpec = { raw, values: [], ranges: [] };
    if (!raw) return { spec, error: '' };

    const tokens = raw
        .split(/[,;，；\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    if (!tokens.length) return { spec, error: '' };

    for (const token of tokens) {
        const rangeMatch = NODATA_RANGE_RE.exec(token);
        if (rangeMatch) {
            const lo = Number(rangeMatch[1]);
            const hi = Number(rangeMatch[2]);
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
                return { spec, error: `无法识别「${token}」` };
            }
            if (lo > hi) return { spec, error: `区间「${token}」的起点大于终点` };
            spec.ranges.push([lo, hi]);
            continue;
        }
        if (!NODATA_SINGLE_RE.test(token)) {
            return { spec, error: `无法识别「${token}」，支持 5 / 0,255 / 0-10 这类写法` };
        }
        const value = Number(token);
        if (!Number.isFinite(value)) {
            return { spec, error: `无法识别「${token}」` };
        }
        spec.values.push(value);
    }
    return { spec, error: '' };
}

/**
 * 单个像元值是否命中 NoData 规格。
 * @param spec 解析后的规格
 * @param value 原始像元值
 * @returns 是否应视为背景
 */
export function nodataSpecMatches(spec: NodataSpec | null | undefined, value: number): boolean {
    if (!spec) return false;
    if (!Number.isFinite(value)) return true;
    for (const item of spec.values) {
        if (value === item) return true;
    }
    for (const [lo, hi] of spec.ranges) {
        if (value >= lo && value <= hi) return true;
    }
    return false;
}

/**
 * 判断一组波段值是否整体命中 NoData（**所有波段都命中**才算背景）。
 *
 * 用「全部命中」而不是「任一命中」：纯红像素的 G/B 恰好是 0，
 * 用「任一命中」会把整片红色地物判成背景。
 *
 * @param spec 解析后的规格
 * @param values 各波段值
 * @returns 是否视为背景
 */
export function nodataSpecMatchesAll(spec: NodataSpec | null | undefined, values: number[]): boolean {
    if (!spec || (!spec.values.length && !spec.ranges.length)) return false;
    if (!values.length) return false;
    return values.every((value) => nodataSpecMatches(spec, value));
}
