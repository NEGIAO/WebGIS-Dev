/**
 * 功能名称：行政区五级视图尺度
 * 日    期：2026/12/01
 *
 * 职责：把「省 / 市 / 县 / 乡镇 / 村」映射到各自合理的取景尺度，供 OL 与 Cesium 共用。
 *       取景优先由**数据实际范围**决定，级别只提供两类护栏：
 *       1. 面要素的缩放上限（防止极小面被拉到最大级）；
 *       2. 点要素的默认尺度与 Cesium 最小取景距离（点没有范围可 fit）。
 *       本文件属 common 域，禁止 import ol / cesium。
 */

import type { DistrictLevel } from './fiveLevelDistrictTypes';

/**
 * 面要素 fit 的缩放上限（OL `view.fit` 的 maxZoom）。
 *
 * 仅作护栏：实际范围算出的缩放通常小于该值；只有当要素极小时才会命中，
 * 避免一个 50m 的村级面被拉到 z20 而看不出上下文。
 */
export const DISTRICT_FIT_MAX_ZOOM: Record<DistrictLevel, number> = {
    province: 9,
    city: 12,
    county: 14,
    town: 16,
    village: 18,
};

/**
 * 点要素定位缩放（OL）。
 *
 * 村级在源数据中是 Point，`getExtent()` 退化为零面积，`fit` 会直接冲到 maxZoom；
 * 这里按级别给出默认尺度，避免「点被贴到最大级」或「沿用县级尺度」。
 *
 * **与 `DISTRICT_FIT_MAX_ZOOM` 的次序约束**：任一级的点尺度必须**严格大于上一级
 * 的面尺度上限**（town 15 > county 14、village 17 > town 16）。否则点状乡镇会与
 * 县级面要素落在同一 zoom 上，表现为「乡镇、村还是县的尺度」——这正是 V3.7.21
 * 修复的问题。
 */
export const DISTRICT_POINT_ZOOM: Record<DistrictLevel, number> = {
    province: 6,
    city: 9,
    county: 12,
    town: 15,
    village: 17,
};

/**
 * Cesium 最小取景距离（米）。
 *
 * 最终距离取 `max(包围球半径 × 2.2, 本表值)`：面要素按实际范围缩放，
 * 点要素（半径为 0）落到本表，从而呈现「村 ≈ 3km、乡镇 ≈ 7km、县 ≈ 25km」的层次。
 */
export const DISTRICT_MIN_VIEW_RANGE: Record<DistrictLevel, number> = {
    province: 300000,
    city: 90000,
    county: 30000,
    town: 8000,
    village: 2500,
};

/** GeoJSON 包围盒（WGS-84 经纬度） */
export interface DistrictBounds {
    west: number;
    south: number;
    east: number;
    north: number;
}

/**
 * 从 GeoJSON 读取经纬度包围盒
 *
 * 兼容 FeatureCollection / Feature / GeometryCollection；忽略非有限坐标。
 * 仅用于取景，不参与坐标转换。
 * @param geojson GeoJSON 对象
 * @returns 包围盒；无有效坐标时返回 null
 */
export function readDistrictBounds(geojson: any): DistrictBounds | null {
    const bounds: DistrictBounds = {
        west: Number.POSITIVE_INFINITY,
        south: Number.POSITIVE_INFINITY,
        east: Number.NEGATIVE_INFINITY,
        north: Number.NEGATIVE_INFINITY,
    };

    const visitCoordinates = (coords: any): void => {
        if (!Array.isArray(coords)) return;
        const [lng, lat] = coords;
        if (typeof lng === 'number' && typeof lat === 'number') {
            if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
            if (lng < bounds.west) bounds.west = lng;
            if (lng > bounds.east) bounds.east = lng;
            if (lat < bounds.south) bounds.south = lat;
            if (lat > bounds.north) bounds.north = lat;
            return;
        }
        coords.forEach(visitCoordinates);
    };

    const visitGeometry = (geometry: any): void => {
        if (!geometry || typeof geometry !== 'object') return;
        if (Array.isArray(geometry.geometries)) geometry.geometries.forEach(visitGeometry);
        if (geometry.coordinates) visitCoordinates(geometry.coordinates);
    };

    const features = Array.isArray(geojson?.features)
        ? geojson.features
        : geojson?.type === 'Feature'
          ? [geojson]
          : [];
    features.forEach((feature: any) => visitGeometry(feature?.geometry));

    if (!Number.isFinite(bounds.west) || !Number.isFinite(bounds.south)) return null;
    return bounds;
}
