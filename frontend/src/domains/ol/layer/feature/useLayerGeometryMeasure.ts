/**
 * 功能名称：OpenLayers 图层几何量算适配器
 * 日    期：2026/12/01
 *
 * 职责：把 OL 要素（几何位于地图投影，通常 EPSG:3857）换算为 WGS-84 后，
 *       复用 `common/geometry` 的纯量算算法，输出「要素 id → 几何量字段」映射。
 *
 * 为什么必须转换：`serializeManagedFeature` 存的是 `geometry.getCoordinates()`，
 * 即**地图投影坐标（米）**；直接喂给球面算法会把它当经纬度，得出完全错误的数值。
 * 量算一律以活要素（`layer.getSource().getFeatures()`）为准，序列化快照只用于属性表。
 */

import { toLonLat } from 'ol/proj';
import type GeoJSON from 'ol/format/GeoJSON';
import { measureLayerFeatures, type LayerGeometrySummary } from '@common/geometry/layerGeometryMetrics';

/** 圆形离散化段数：64 段在村级尺度下的面积误差 < 0.1% */
const CIRCLE_SEGMENTS = 64;
/** 每度纬度对应的米数（用于圆形离散化的经纬度增量，小范围近似足够） */
const METERS_PER_DEGREE = 111320;

/**
 * 递归把坐标从地图投影转到 WGS-84
 * @param raw OL 坐标（任意嵌套深度）
 * @returns 同结构经纬度坐标
 */
function transformCoordinates(raw: any): any {
    if (!Array.isArray(raw)) return raw;
    if (typeof raw[0] === 'number' && typeof raw[1] === 'number') {
        const [lon, lat] = toLonLat([raw[0], raw[1]]);
        return [lon, lat];
    }
    return raw.map(transformCoordinates);
}

/**
 * 把 OL 几何转为 WGS-84 GeoJSON 几何
 *
 * 投影从几何自身读取（`geometry.getProjection()`）而非硬编码 3857：
 * 若视图改用其他投影（或要素已是 4326），无条件 `toLonLat` 会造成二次转换，
 * 量算值随之失真。已是 4326 时直接透传坐标。
 *
 * `Circle` 不是标准 GeoJSON：按真实地面半径离散成 64 边形，使其与面要素走同一套算法。
 * （3857 的半径是墨卡托米，需按纬度余弦折算真实地面半径。）
 * @param geometry OL 几何对象
 * @returns GeoJSON 几何；无法识别时返回 null
 */
export function toWgs84GeoJsonGeometry(geometry: any): any | null {
    if (!geometry || typeof geometry.getType !== 'function') return null;
    const type = String(geometry.getType() || '');
    const projectionCode = String(geometry.getProjection?.()?.getCode?.() || 'EPSG:3857');
    const alreadyWgs84 = projectionCode.toUpperCase() === 'EPSG:4326';
    const convert = (coordinates: any) =>
        alreadyWgs84 ? coordinates : transformCoordinates(coordinates);

    if (type === 'Circle') {
        const center = geometry.getCenter?.();
        const radius = Number(geometry.getRadius?.() || 0);
        if (!Array.isArray(center) || !(radius > 0)) return null;

        const [lon, lat] = alreadyWgs84 ? center : toLonLat(center);
        // 4326 下半径单位不是米，无法折算：直接放弃量算，避免给出错误面积
        if (alreadyWgs84) return null;

        const trueRadius = radius * Math.cos((lat * Math.PI) / 180);
        const latScale = Math.max(1e-6, Math.cos((lat * Math.PI) / 180));
        const ring: number[][] = [];
        for (let index = 0; index < CIRCLE_SEGMENTS; index += 1) {
            const angle = (2 * Math.PI * index) / CIRCLE_SEGMENTS;
            const deltaLat = (trueRadius * Math.cos(angle)) / METERS_PER_DEGREE;
            const deltaLon = (trueRadius * Math.sin(angle)) / (METERS_PER_DEGREE * latScale);
            ring.push([lon + deltaLon, lat + deltaLat]);
        }
        ring.push(ring[0]);
        return { type: 'Polygon', coordinates: [ring] };
    }

    const coordinates = geometry.getCoordinates?.();
    if (coordinates === undefined) return null;
    return { type, coordinates: convert(coordinates) };
}

/**
 * 序列化 OL 要素为 WGS-84 GeoJSON FeatureCollection，并将 `ol/geom/Circle` 离散为 64 边 Polygon。
 * OL 原生 `GeoJSON.writeFeaturesObject` 会将 Circle 输出为空 GeometryCollection。
 */
export function writeFeaturesObjectWithCircles(
    format: GeoJSON,
    features: any[],
    options: { dataProjection: string; featureProjection: string },
): any {
    const obj = format.writeFeaturesObject(features, options);
    const outFeatures = Array.isArray(obj?.features) ? obj.features : [];
    features.forEach((feature, index) => {
        const geom = feature?.getGeometry?.();
        if (geom?.getType?.() !== 'Circle') return;
        const polygonGeoJson = toWgs84GeoJsonGeometry(geom);
        if (polygonGeoJson && outFeatures[index]) {
            outFeatures[index].geometry = polygonGeoJson;
        }
    });
    return obj;
}

/** 量算结果：按要素 id 索引的几何量字段 */
export interface OlLayerGeometryResult {
    /** 要素 id → 几何量字段（仅含有量算结果的要素） */
    byId: Map<string, Record<string, number>>;
    /** 汇总摘要（沿用 common 口径） */
    summary: LayerGeometrySummary;
}

/**
 * 解析要素 id（与序列化快照的 `id` / `properties._gid` 同源）
 * @param feature OL 要素
 * @param index 兜底序号
 * @returns 要素 id
 */
function resolveFeatureId(feature: any, index: number): string {
    return String(feature?.getId?.() ?? feature?.get?.('_gid') ?? `#${index}`);
}

/**
 * 批量量算 OL 图层要素
 *
 * 输入是**活要素**（几何在 3857），输出按 id 索引的字段映射；
 * 调用方据此同时写回活要素（识别面板）与序列化快照（属性表）。
 * @param features OL 要素数组
 * @returns 量算映射与摘要
 */
export function measureOlLayerFeatures(features: any[]): OlLayerGeometryResult {
    const list = Array.isArray(features) ? features : [];
    const ids: string[] = [];
    const projected: any[] = [];

    list.forEach((feature, index) => {
        ids.push(resolveFeatureId(feature, index));
        projected.push({
            type: 'Feature',
            properties: {},
            geometry: toWgs84GeoJsonGeometry(feature?.getGeometry?.()),
        });
    });

    const { features: measured, summary } = measureLayerFeatures(projected);

    const byId = new Map<string, Record<string, number>>();
    measured.forEach((item: any, index: number) => {
        const properties = item?.properties;
        if (!properties || !Object.keys(properties).length) return;
        byId.set(ids[index], properties as Record<string, number>);
    });

    return { byId, summary };
}
