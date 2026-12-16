/**
 * 功能名称：标准 XYZ 瓦片网格纯计算
 * 日    期：2026/11/30
 *
 * 职责：按 EPSG:3857 标准 XYZ 瓦片矩阵计算视野内的瓦片索引范围、
 *       投影分辨率与实际地面分辨率。零 OL 依赖，便于单独验证与复用。
 * 口径：网格边界恒按 256 逻辑像元划分；瓦片服务实际像元宽度 P 只影响
 *       分辨率（W / (P × 2^z)），不改变瓦片地理覆盖范围。
 */
import {
    DEFAULT_TILE_SIZE,
    EARTH_RADIUS,
    MAX_OL_ZOOM,
    MIN_OL_ZOOM,
} from '@common/utils/viewScale/constants';
import {
    olZoomToResolution,
    webMercatorResolutionToGroundResolution,
} from '@common/utils/viewScale/webMercator';

/** Web Mercator 世界宽度（米） */
export const XYZ_WORLD_SIZE = 2 * Math.PI * EARTH_RADIUS;
/** Web Mercator 世界半宽（米），即 EPSG:3857 原点偏移 */
export const XYZ_HALF_WORLD = XYZ_WORLD_SIZE / 2;

/** 视野内瓦片索引窗口（闭区间，xyz 行序：y 自北向南增长） */
export interface XyzTileRange {
    /** 整数瓦片层级 */
    z: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    /** 单个瓦片在 EPSG:3857 下的投影跨度（米） */
    tileSpan: number;
}

/** 某层级、某实际像元宽度下的两种分辨率（米/像素） */
export interface XyzTileResolutions {
    /** EPSG:3857 投影坐标下的像元尺寸 */
    projected: number;
    /** 按纬度修正后的真实地面尺寸 */
    ground: number;
}

/**
 * 把浮点视图 zoom 收敛到整数瓦片层级
 * @param zoom OL 视图 zoom（可能是小数）
 * @returns 钳制到 [0, 22] 的整数层级
 */
export function toTileZoom(zoom: number): number {
    if (!Number.isFinite(zoom)) return 0;
    const floored = Math.floor(zoom + 1e-9);
    return Math.max(MIN_OL_ZOOM, Math.min(MAX_OL_ZOOM, floored));
}

/**
 * 计算视图范围覆盖的标准 XYZ 瓦片索引窗口
 * @param extent EPSG:3857 范围 [minX, minY, maxX, maxY]
 * @param zoom 视图 zoom（内部取整）
 * @param maxTiles 瓦片数上限，超出返回 null 以避免低缩放级别绘制爆炸
 * @returns 瓦片索引窗口；输入非法或超出上限时返回 null
 */
export function tileRangeForExtent(
    extent: readonly [number, number, number, number],
    zoom: number,
    maxTiles = 2500,
): XyzTileRange | null {
    const [minX, minY, maxX, maxY] = extent;
    if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) {
        return null;
    }

    const z = toTileZoom(zoom);
    const count = Math.pow(2, z);
    const tileSpan = XYZ_WORLD_SIZE / count;
    const clampIndex = (value: number) => Math.max(0, Math.min(count - 1, value));

    const startX = clampIndex(Math.floor((minX + XYZ_HALF_WORLD) / tileSpan));
    const endX = clampIndex(Math.floor((maxX + XYZ_HALF_WORLD) / tileSpan));
    const startY = clampIndex(Math.floor((XYZ_HALF_WORLD - maxY) / tileSpan));
    const endY = clampIndex(Math.floor((XYZ_HALF_WORLD - minY) / tileSpan));

    if ((endX - startX + 1) * (endY - startY + 1) > maxTiles) return null;

    return { z, minX: startX, maxX: endX, minY: startY, maxY: endY, tileSpan };
}

/**
 * 计算指定层级、实际像元宽度、纬度下的投影与地面分辨率
 * @param z XYZ 层级
 * @param tilePixelWidth 实际请求瓦片的像元宽度（256/512/…）
 * @param latitudeDeg 纬度（度），用于 cos 修正
 * @returns 投影分辨率与地面分辨率
 */
export function tileResolutions(
    z: number,
    tilePixelWidth: number,
    latitudeDeg: number,
): XyzTileResolutions {
    const width =
        Number.isFinite(tilePixelWidth) && tilePixelWidth > 0 ? tilePixelWidth : DEFAULT_TILE_SIZE;
    const projected = olZoomToResolution(z, width);
    return {
        projected,
        ground: webMercatorResolutionToGroundResolution(projected, latitudeDeg),
    };
}

/**
 * 分辨率数值格式化：按量级选择小数位，保证 0.46 / 0.298 / 0.0448 均可读
 * @param value 米/像素
 * @returns 格式化字符串
 */
export function formatResolution(value: number): string {
    if (!Number.isFinite(value)) return '—';
    if (value >= 1) return value.toFixed(2);
    if (value >= 0.1) return value.toFixed(3);
    return value.toFixed(4);
}

/**
 * 标准 XYZ 瓦片中心点经纬度（WGS84），用于构造官方 Wayback 查询链接
 * @param z XYZ 层级
 * @param x 列号（自西向东）
 * @param y 行号（自北向南）
 * @returns [经度, 纬度]（度）
 */
export function tileCenterLonLat(z: number, x: number, y: number): [number, number] {
    const n = Math.pow(2, z);
    const lon = ((x + 0.5) / n) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
    return [lon, lat];
}

/**
 * 生成瓦片标签文本：首行标准 XYZ 编号，次行地面分辨率
 * @param z XYZ 层级
 * @param x 列号
 * @param y 行号
 * @param groundResolution 地面分辨率（米/像素）
 * @returns 两行标签文本
 */
export function formatTileLabel(z: number, x: number, y: number, groundResolution: number): string {
    return `${z}/${x}/${y}\n${formatResolution(groundResolution)} m/px`;
}
