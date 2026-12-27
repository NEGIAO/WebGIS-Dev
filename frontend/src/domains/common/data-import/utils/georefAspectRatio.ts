/**
 * @file georefAspectRatio.ts
 * @description 坐标往返（GeorefStudio）导出框选宽高比预设与 EPSG:3857 几何换算纯函数。
 *
 * 主流多模态生图 / 图像编辑模型倾向于按 1:1、9:16、3:4、4:3、16:9 等标准画幅输出；
 * 当用户自由框选出非标准比例时，外部编辑极易被模型重采样、裁切或补边为标准比例，
 * 导致回注 GeoTIFF 时无法无损还原地理坐标。本模块在投影坐标（EPSG:3857，与后端
 * plan_export 计算输出尺寸所用投影一致）下对选区施加标准宽高比约束与尺寸估算。
 */

export type GeorefAspectRatioId = '1:1' | '9:16' | '3:4' | '4:3' | '16:9' | 'free';

export type Extent3857 = [number, number, number, number];

export type FitAspectMode = 'inscribe' | 'preserve-area';

export interface GeorefAspectRatioPreset {
    id: GeorefAspectRatioId;
    /** 宽高比 width / height；free 模式为 null */
    ratio: number | null;
    /** 国际化文案键 */
    labelKey: string;
    /** 短标签（用于按钮徽标与提示词注入，如 16:9） */
    badge: string;
}

/**
 * EPSG:3857 安全世界边界（米），留出小余量防止触及 ±90°/±180° 极点奇异区。
 */
export const MERCATOR_BOUND = 20037500;

/**
 * 常用多模态生图标准宽高比预设清单（含自由比例兜底）。
 */
export const GEOREF_ASPECT_RATIO_PRESETS: readonly GeorefAspectRatioPreset[] = [
    { id: '1:1', ratio: 1, labelKey: 'georef.ratioSquare', badge: '1:1' },
    { id: '9:16', ratio: 9 / 16, labelKey: 'georef.ratioPortrait916', badge: '9:16' },
    { id: '3:4', ratio: 3 / 4, labelKey: 'georef.ratioPortrait34', badge: '3:4' },
    { id: '4:3', ratio: 4 / 3, labelKey: 'georef.ratioLandscape43', badge: '4:3' },
    { id: '16:9', ratio: 16 / 9, labelKey: 'georef.ratioLandscape169', badge: '16:9' },
    { id: 'free', ratio: null, labelKey: 'georef.ratioFree', badge: 'Free' },
] as const;

const clampCoord = (value: number): number => Math.max(-MERCATOR_BOUND, Math.min(MERCATOR_BOUND, value));

const normalizeExtent = (extent: Extent3857): Extent3857 => {
    const minX = clampCoord(Math.min(extent[0], extent[2]));
    const maxX = clampCoord(Math.max(extent[0], extent[2]));
    const minY = clampCoord(Math.min(extent[1], extent[3]));
    const maxY = clampCoord(Math.max(extent[1], extent[3]));
    return [minX, minY, maxX, maxY];
};

const clampCenteredBox = (cx: number, cy: number, rawWidth: number, rawHeight: number, targetRatio: number): Extent3857 => {
    const maxWorldSpan = MERCATOR_BOUND * 2;
    let width = Math.max(0, rawWidth);
    let height = Math.max(0, rawHeight);

    if (width > maxWorldSpan || height > maxWorldSpan) {
        const shrink = Math.min(maxWorldSpan / width, maxWorldSpan / height);
        width *= shrink;
        height = width / targetRatio;
    }

    let minX = cx - width / 2;
    let maxX = cx + width / 2;
    if (minX < -MERCATOR_BOUND) {
        maxX += -MERCATOR_BOUND - minX;
        minX = -MERCATOR_BOUND;
    } else if (maxX > MERCATOR_BOUND) {
        minX -= maxX - MERCATOR_BOUND;
        maxX = MERCATOR_BOUND;
    }

    let minY = cy - height / 2;
    let maxY = cy + height / 2;
    if (minY < -MERCATOR_BOUND) {
        maxY += -MERCATOR_BOUND - minY;
        minY = -MERCATOR_BOUND;
    } else if (maxY > MERCATOR_BOUND) {
        minY -= maxY - MERCATOR_BOUND;
        maxY = MERCATOR_BOUND;
    }

    return [minX, minY, maxX, maxY];
};

/**
 * 根据预设 ID 获取数值宽高比（width / height），自由模式返回 null。
 */
export function getAspectRatioValue(id: GeorefAspectRatioId): number | null {
    const found = GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === id);
    return found ? found.ratio : null;
}

/**
 * 以起点为锚点、结合鼠标当前位置计算锁定比例的 EPSG:3857 矩形范围。
 * 支持四个拖拽象限；触及世界边界时按原比例等比缩放，保证比例不被截断破坏。
 */
export function computeAnchoredAspectExtent(
    start: [number, number],
    end: [number, number],
    targetRatio: number | null,
): Extent3857 {
    const x0 = clampCoord(start[0]);
    const y0 = clampCoord(start[1]);
    const x1 = clampCoord(end[0]);
    const y1 = clampCoord(end[1]);

    if (!targetRatio || !Number.isFinite(targetRatio) || targetRatio <= 0) {
        return normalizeExtent([x0, y0, x1, y1]);
    }

    const dx = x1 - x0;
    const dy = y1 - y0;
    const sx = dx >= 0 ? 1 : -1;
    const sy = dy >= 0 ? 1 : -1;

    let width = Math.max(Math.abs(dx), Math.abs(dy) * targetRatio);
    let height = width / targetRatio;

    if (width > 0 && height > 0) {
        const maxW = sx > 0 ? MERCATOR_BOUND - x0 : x0 + MERCATOR_BOUND;
        const maxH = sy > 0 ? MERCATOR_BOUND - y0 : y0 + MERCATOR_BOUND;
        const scale = Math.min(1, maxW / width, maxH / height);
        width *= scale;
        height = width / targetRatio;
    }

    const endX = x0 + sx * width;
    const endY = y0 + sy * height;
    return [
        Math.min(x0, endX),
        Math.min(y0, endY),
        Math.max(x0, endX),
        Math.max(y0, endY),
    ];
}

/**
 * 保持选区中心点不变，将现有 EPSG:3857 矩形重算为指定宽高比。
 * - `inscribe`：在原矩形内接（适合「使用当前视图」），可传 `scale`（如 0.92）留出边距。
 * - `preserve-area`：保持面积近似不变（适合用户已框选后切换宽高比预设）。
 */
export function fitCenteredAspectExtent(
    extent: Extent3857,
    targetRatio: number | null,
    mode: FitAspectMode = 'preserve-area',
    scale = 1,
): Extent3857 {
    const [minX, minY, maxX, maxY] = normalizeExtent(extent);
    const curW = maxX - minX;
    const curH = maxY - minY;

    if (!targetRatio || !Number.isFinite(targetRatio) || targetRatio <= 0 || curW <= 0 || curH <= 0) {
        return [minX, minY, maxX, maxY];
    }

    const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    let width: number;
    let height: number;

    if (mode === 'inscribe') {
        const boundW = curW * safeScale;
        const boundH = curH * safeScale;
        if (boundW / boundH > targetRatio) {
            height = boundH;
            width = height * targetRatio;
        } else {
            width = boundW;
            height = width / targetRatio;
        }
    } else {
        const area = curW * curH * safeScale;
        height = Math.sqrt(area / targetRatio);
        width = height * targetRatio;
    }

    return clampCenteredBox(cx, cy, width, height, targetRatio);
}

/**
 * 根据最大边长与目标宽高比（或实测 3857 选区）计算预期输出像素宽高。
 * 计算规则与后端 georef_engine.plan_export 一致。
 */
export function computeExpectedOutputSize(
    maxEdge: number,
    targetRatio: number | null,
    extent3857?: Extent3857 | null,
): { width: number; height: number } {
    const edge = Math.max(1, Math.round(maxEdge));
    let ratio = targetRatio && Number.isFinite(targetRatio) && targetRatio > 0 ? targetRatio : null;

    if (!ratio && extent3857) {
        const dx = Math.abs(extent3857[2] - extent3857[0]);
        const dy = Math.abs(extent3857[3] - extent3857[1]);
        if (dx > 0 && dy > 0) ratio = dx / dy;
    }

    if (!ratio) return { width: edge, height: edge };

    if (ratio >= 1) {
        return { width: edge, height: Math.max(1, Math.round(edge / ratio)) };
    }
    return { width: Math.max(1, Math.round(edge * ratio)), height: edge };
}

const gcd = (a: number, b: number): number => {
    let x = Math.abs(a);
    let y = Math.abs(b);
    while (y !== 0) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x || 1;
};

/**
 * 将任意正像素宽高格式化为可读比例文本；
 * 可约分为小整数比（分子分母均 ≤ 32）时输出如 `16:9`，否则输出 `1.37:1`。
 */
export function formatActualAspectRatio(width: number, height: number): string {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return '1:1';
    }
    const w = Math.round(width);
    const h = Math.round(height);
    if (w > 0 && h > 0) {
        const divisor = gcd(w, h);
        const rw = w / divisor;
        const rh = h / divisor;
        if (rw <= 32 && rh <= 32) {
            return `${rw}:${rh}`;
        }
    }
    return `${(width / height).toFixed(2)}:1`;
}

const MERCATOR_RADIUS = 6378137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_MERCATOR_LAT = 85;
const MERCATOR_Y_BOUND = MERCATOR_RADIUS * Math.log(Math.tan(Math.PI / 4 + (MAX_MERCATOR_LAT * DEG_TO_RAD) / 2));

const clampMercatorY = (value: number): number =>
    Math.max(-MERCATOR_Y_BOUND, Math.min(MERCATOR_Y_BOUND, value));

const clampLonLatAspectMercator = (extent: Extent3857, targetRatio: number | null): Extent3857 => {
    const [x0, y0, x1, y1] = extent;
    const minY = clampMercatorY(Math.min(y0, y1));
    const maxY = clampMercatorY(Math.max(y0, y1));
    if (!targetRatio || !Number.isFinite(targetRatio) || targetRatio <= 0 || (minY === Math.min(y0, y1) && maxY === Math.max(y0, y1))) {
        return [x0, minY, x1, maxY];
    }
    const maxH = maxY - minY;
    const curW = Math.max(0, x1 - x0);
    const nextW = Math.min(curW, maxH * targetRatio);
    const cx = (x0 + x1) / 2;
    return [cx - nextW / 2, minY, cx + nextW / 2, maxY];
};

/** EPSG:4326 经纬度 → EPSG:3857 投影坐标（米），用于与二维和后端一致的画幅比例约束。 */
export function lonLatToMercator(lon: number, lat: number): [number, number] {
    const safeLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
    const x = MERCATOR_RADIUS * lon * DEG_TO_RAD;
    const y = MERCATOR_RADIUS * Math.log(Math.tan(Math.PI / 4 + (safeLat * DEG_TO_RAD) / 2));
    return [clampCoord(x), clampMercatorY(y)];
}

/** EPSG:3857 投影坐标（米）→ EPSG:4326 经纬度（限制在 Cesium 安全纬度 ±85°）。 */
export function mercatorToLonLat(x: number, y: number): [number, number] {
    const lon = (x / MERCATOR_RADIUS) * RAD_TO_DEG;
    const lat = (2 * Math.atan(Math.exp(y / MERCATOR_RADIUS)) - Math.PI / 2) * RAD_TO_DEG;
    return [Math.max(-180, Math.min(180, lon)), Math.max(-85, Math.min(85, lat))];
}

/** 在 EPSG:3857 投影空间按锚点拖拽约束经纬度包围盒宽高比（供 Cesium 3D 复用）。 */
export function computeAnchoredLonLatAspectExtent(
    start: [number, number],
    end: [number, number],
    targetRatio: number | null,
): [number, number, number, number] {
    const m = clampLonLatAspectMercator(
        computeAnchoredAspectExtent(
            lonLatToMercator(start[0], start[1]),
            lonLatToMercator(end[0], end[1]),
            targetRatio,
        ),
        targetRatio,
    );
    const [w, s] = mercatorToLonLat(m[0], m[1]);
    const [e, n] = mercatorToLonLat(m[2], m[3]);
    return [w, s, e, n];
}

/** 在 EPSG:3857 投影空间保持中心不变重算经纬度包围盒宽高比（供 Cesium 3D 复用）。 */
export function fitCenteredLonLatAspectExtent(
    bbox: [number, number, number, number],
    targetRatio: number | null,
    mode: FitAspectMode = 'preserve-area',
    scale = 1,
): [number, number, number, number] {
    const [x0, y0] = lonLatToMercator(bbox[0], bbox[1]);
    const [x1, y1] = lonLatToMercator(bbox[2], bbox[3]);
    const m = clampLonLatAspectMercator(
        fitCenteredAspectExtent([x0, y0, x1, y1], targetRatio, mode, scale),
        targetRatio,
    );
    const [w, s] = mercatorToLonLat(m[0], m[1]);
    const [e, n] = mercatorToLonLat(m[2], m[3]);
    return [w, s, e, n];
}
