/**
 * viewScale/mirrorFraming.ts — 2D→3D 视点镜像的取景口径
 *
 * 规范来源：Docs/Architecture/ol-cesium-coordinate-transform-spec.md §31/§35
 *
 * 两件事：
 * 1. 真实视场角：Cesium PerspectiveFrustum 的 `fov`（Viewer 默认 60°）作用于视口**长边**，
 *    横屏是水平视场角、竖屏是垂直视场角。解析模型若把 60° 当成垂直视场角，宽屏下
 *    实际视野只有二维的约一半（实测校正在瓦片未加载时会被跳过，偏差直接暴露给用户）。
 * 2. 取景下限：二维可自由缩放到 22 级，镜像高度线性跟随，几十米级的相机只会把底图
 *    放大到糊掉、看不出任何上下文。低于下限时把相机抬到「视口长边恰好覆盖
 *    MIN_MIRROR_FOOTPRINT_METERS」。
 */

import { DEFAULT_FOVY_RAD } from './constants';

/** Cesium Viewer 默认视场角（弧度），作用于视口长边 */
export const CESIUM_DEFAULT_LONG_EDGE_FOV_RAD = DEFAULT_FOVY_RAD;

/** 镜像到三维时视口长边至少覆盖的地面跨度（米） */
export const MIN_MIRROR_FOOTPRINT_METERS = 1000;

export interface ViewportSize {
    width: number;
    height: number;
}

/**
 * 由视口宽高比推 Cesium 实际垂直视场角（弧度）；视口非法时回退 60°。
 */
export function resolveCesiumVerticalFov(viewport?: ViewportSize | null): number {
    const width = Number(viewport?.width);
    const height = Number(viewport?.height);
    if (!(width > 0) || !(height > 0)) return CESIUM_DEFAULT_LONG_EDGE_FOV_RAD;
    const aspect = width / height;
    if (aspect >= 1) {
        // 横屏：60° 是水平视场角，垂直视场角按宽高比收窄
        return 2 * Math.atan(Math.tan(CESIUM_DEFAULT_LONG_EDGE_FOV_RAD / 2) / aspect);
    }
    // 竖屏：60° 就是垂直视场角
    return CESIUM_DEFAULT_LONG_EDGE_FOV_RAD;
}

/**
 * 正俯视相机高度对应的视口长边地面跨度（米，平面近似）。
 */
export function mirrorFootprintMeters(heightMeters: number): number {
    return 2 * Number(heightMeters) * Math.tan(CESIUM_DEFAULT_LONG_EDGE_FOV_RAD / 2);
}

/**
 * 正俯视下，视口长边覆盖 footprintMeters 所需的相机离地高度（米）。
 * 高度只由长边视场角决定，与视口宽高比无关。
 */
export function cameraHeightForFootprint(
    footprintMeters: number = MIN_MIRROR_FOOTPRINT_METERS,
): number {
    return footprintMeters / (2 * Math.tan(CESIUM_DEFAULT_LONG_EDGE_FOV_RAD / 2));
}

export interface MirrorHeightResult {
    /** 最终相机高度（米） */
    height: number;
    /** 是否触发了取景下限 */
    floored: boolean;
    /** 对应视口长边的地面跨度（米） */
    footprintMeters: number;
}

/**
 * 对镜像高度应用取景下限；高度非法时返回 null（交回调用方的既有兜底）。
 */
export function applyMirrorFootprintFloor(heightMeters: number | null | undefined): MirrorHeightResult | null {
    const height = Number(heightMeters);
    if (!Number.isFinite(height) || height <= 0) return null;
    if (height >= cameraHeightForFootprint()) {
        return { height, floored: false, footprintMeters: mirrorFootprintMeters(height) };
    }
    return { height: cameraHeightForFootprint(), floored: true, footprintMeters: MIN_MIRROR_FOOTPRINT_METERS };
}
