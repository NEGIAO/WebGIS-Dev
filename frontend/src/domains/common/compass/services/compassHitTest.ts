/**
 * 功能名称：风水罗盘宫位极坐标命中判定
 * 日    期：2026-11-24
 * 说    明：2D 与 3D 共用的纯函数。调用方只需提供「距罗盘中心的距离、地理/屏幕方位角、
 *           罗盘半径」，即可按与绘制函数完全一致的层带与扇区规则算出命中宫位。
 */
import type { FengShuiCompassConfig } from '@common/compass/svg/types';
import { BASE_CONFIG_SIZE, clamp, toLayerArray } from './compassDrawUtils';
import { getBoundaryRadiusAtAngle } from './compassCanvasGeometry';

const TAU = Math.PI * 2;

/** 极坐标命中输入 */
export interface CompassPolarHitOptions {
    /** 点击点到罗盘中心的距离，单位与 radius 一致（2D=px，3D=米） */
    distance: number;
    /** 从正北顺时针计的方位角（弧度） */
    bearingRad: number;
    /** 罗盘外圆半径，单位与 distance 一致 */
    radius: number;
    /** 罗盘配置（主题） */
    config: Partial<FengShuiCompassConfig> | null | undefined;
    /** 罗盘旋转角（度） */
    rotationDeg: number;
}

/** 命中的宫位 */
export interface CompassPalaceHit {
    layerIndex: number;
    segmentIndex: number;
    data: string | string[];
}

/**
 * 按极坐标判定点击落在哪一层哪一宫。
 * @returns 命中宫位；落在天池内或罗盘外返回 null
 */
export function resolveCompassPalaceByPolar({
    distance,
    bearingRad,
    radius,
    config,
    rotationDeg,
}: CompassPolarHitOptions): CompassPalaceHit | null {
    const layers = toLayerArray(config?.data as FengShuiCompassConfig['data']);
    if (!layers.length) return null;

    const dist = Number(distance);
    const r = Number(radius);
    if (!Number.isFinite(dist) || !Number.isFinite(r) || r <= 0) return null;

    const configWidth = Number(config?.compassSize?.width || BASE_CONFIG_SIZE);
    const tianChiRatio = clamp(
        Number(config?.compassSize?.tianChiRadius || configWidth * 0.1) / Math.max(1, configWidth),
        0.06,
        0.22,
    );
    const tianChiRadius = r * tianChiRatio;
    const contentOuterRadius = config?.isShowScale !== false ? r * 0.82 : r * 0.95;
    if (dist < tianChiRadius) return null;

    // 层带宽度与绘制端（compassCanvasStyle / drawCompassTexture）保持一致（最小 1 单位）
    const layerBand = Math.max(
        1,
        (contentOuterRadius - tianChiRadius) / Math.max(1, layers.length),
    );
    const rotationRad = (Number(rotationDeg || 0) * Math.PI) / 180;
    // 绘制端 canvas 角度约定：-π/2 为正北、顺时针增大；罗盘整体顺时针旋转 rotationRad。
    // 与 getBoundaryRadiusAtAngle 的入参约定一致（它内部再叠加各层 startAngle）。
    const geometryAngle = -Math.PI / 2 + bearingRad - rotationRad;

    // 逐层按真实边界求交：circle 层是圆，polygon 层是正多边形（边心距随角度变化）。
    // 此前直接用径向距离除以层带宽度，会把 polygon 主题的盘面当圆处理，
    // 边中点附近（多边形边界 < 外接圆）误判为外层/盘外，顶点附近误判为内层。
    let layerIndex = -1;
    for (let i = 0; i < layers.length; i += 1) {
        const innerR = tianChiRadius + layerBand * i;
        const outerR = innerR + layerBand;
        const innerBoundaryLayer = i > 0 ? layers[i - 1] : undefined;
        const innerBound = getBoundaryRadiusAtAngle(innerBoundaryLayer, innerR, geometryAngle);
        const outerBound = getBoundaryRadiusAtAngle(layers[i], outerR, geometryAngle);
        if (dist >= innerBound && dist <= outerBound) {
            layerIndex = i;
            break;
        }
    }
    if (layerIndex < 0) return null;
    const layer = layers[layerIndex];
    if (!layer) return null;

    const segmentCount = Array.isArray(layer.data) ? Math.max(1, layer.data.length) : 1;
    const span = TAU / segmentCount;
    const startOffset = (Number(layer.startAngle || 0) * Math.PI) / 180;

    let angle = (bearingRad - rotationRad - startOffset) % TAU;
    if (angle < 0) angle += TAU;
    const segmentIndex = clamp(Math.floor(angle / span), 0, segmentCount - 1);
    const data = Array.isArray(layer.data)
        ? (layer.data[segmentIndex] ?? '')
        : (layer.data ?? '');

    return { layerIndex, segmentIndex, data: data as string | string[] };
}
