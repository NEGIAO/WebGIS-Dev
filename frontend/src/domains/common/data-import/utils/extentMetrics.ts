/**
 * @file extentMetrics.ts
 * @description 范围度量：跨度（度）、近似地面尺寸（km）与预览矩形尺寸。
 *
 * 背景：下载面板已有「跨度 0.0163° × 0.0084° / 约 1.49 km × 0.93 km + 比例缩略框」
 * 的实时预览，用户借此一眼判断「这块范围有多大」。该信息对坐标往返、建筑抓取等
 * 所有「先选范围再处理」的面板同样有用，故抽成纯函数供二三维选择器共用。
 *
 * 纯函数、无 DOM/无地图依赖：可直接单测，避免把度量逻辑散落在各面板的 computed 里。
 */

export interface ExtentMetrics {
    /** 是否可计算（宽高均为正且有限） */
    valid: boolean;
    /** 东西跨度（度） */
    dxDeg: number;
    /** 南北跨度（度） */
    dyDeg: number;
    /** 东西向近似地面长度（km）；无效时为 0 */
    widthKm: number;
    /** 南北向近似地面长度（km）；无效时为 0 */
    heightKm: number;
    /** 预览矩形宽度（px），按真实比例缩放 */
    previewWidthPx: number;
    /** 预览矩形高度（px） */
    previewHeightPx: number;
}

export interface ExtentMetricsOptions {
    /** 预览框最大宽（px），默认 44 */
    maxWidthPx?: number;
    /** 预览框最大高（px），默认 28 */
    maxHeightPx?: number;
    /** 预览矩形最小边（px），避免极扁范围退化成一条线，默认 4 */
    minPx?: number;
}

/** 赤道处 1° 经度的近似地面长度（km） */
const KM_PER_DEG_LON_EQUATOR = 111.32;
/** 1° 纬度的近似地面长度（km），随纬度变化很小 */
const KM_PER_DEG_LAT = 110.574;

/**
 * 计算范围度量。
 *
 * 经度方向的地面长度随纬度收缩，故按**范围中心纬度**做 `cos(lat)` 修正；
 * 纬向直接按固定 110.574 km/° 估算——两者都是球面近似，用于「大概多大」足够，
 * 精确面积仍需按投影计算。
 *
 * @param bbox 4326 包围盒 [minLon, minLat, maxLon, maxLat]
 */
export function computeExtentMetrics(
    bbox: [number, number, number, number] | number[] | null | undefined,
    options: ExtentMetricsOptions = {},
): ExtentMetrics {
    const maxWidthPx = options.maxWidthPx ?? 44;
    const maxHeightPx = options.maxHeightPx ?? 28;
    const minPx = options.minPx ?? 4;

    const empty: ExtentMetrics = {
        valid: false,
        dxDeg: 0,
        dyDeg: 0,
        widthKm: 0,
        heightKm: 0,
        previewWidthPx: minPx,
        previewHeightPx: minPx,
    };

    if (!Array.isArray(bbox) || bbox.length < 4) return empty;
    const [minLon, minLat, maxLon, maxLat] = bbox.slice(0, 4).map(Number);
    if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite)) return empty;

    const dxDeg = maxLon - minLon;
    const dyDeg = maxLat - minLat;
    if (dxDeg <= 0 || dyDeg <= 0) return empty;

    const midLat = Math.max(-90, Math.min(90, (minLat + maxLat) / 2));
    const kmPerDegLon = KM_PER_DEG_LON_EQUATOR * Math.cos((midLat * Math.PI) / 180);

    // 预览矩形按真实比例缩放进固定框；两侧都取 min 保证不溢出
    const scale = Math.min(maxWidthPx / dxDeg, maxHeightPx / dyDeg);

    return {
        valid: true,
        dxDeg,
        dyDeg,
        widthKm: Math.abs(dxDeg * kmPerDegLon),
        heightKm: Math.abs(dyDeg * KM_PER_DEG_LAT),
        previewWidthPx: Math.max(minPx, Math.round(dxDeg * scale)),
        previewHeightPx: Math.max(minPx, Math.round(dyDeg * scale)),
    };
}

/** 保留最多 4 位小数并去掉尾随 0（与下载面板口径一致） */
export function trimExtentNumber(value: number): string {
    if (!Number.isFinite(value)) return '—';
    return String(Number(value.toFixed(4)));
}

/** km 数值格式化：≥100 取整，≥10 一位小数，其余两位 */
export function formatExtentKm(value: number): string {
    if (!Number.isFinite(value)) return '—';
    if (value >= 100) return String(Math.round(value));
    if (value >= 10) return value.toFixed(1);
    return value.toFixed(2);
}
