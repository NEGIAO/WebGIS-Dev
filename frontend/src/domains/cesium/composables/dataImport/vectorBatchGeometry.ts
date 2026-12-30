/**
 * vectorBatchGeometry.ts — 大规模通用矢量图层合批策略判定、几何提取与共享辅助（纯函数，无 WebGL 依赖）。
 * 依赖方向（严格 DAG）：vectorBatchGeometry -> buildingBatchGeometry / vectorExtrusion。
 */

import { CESIUM_ATTR_DATASET_PREFIX, CESIUM_ATTR_ROW_LIMIT } from '@cesium-domain/layers/toc-adapters/cesiumAttrDataset';
import type { LayerShape } from '@cesium-domain/utils/cesiumLayerSerialization';
import {
    EARTH_DEG_TO_RAD,
    METERS_PER_DEG_LAT,
    forEachPolygonRings,
    shouldUseBuildingBatchPrimitive,
    stripClosingVertex,
    type BuildingBatchBounds,
} from './buildingBatchGeometry';

/** 启用通用 Primitive / Collection 合批渲染的最小要素数量。 */
export const PRIMITIVE_VECTOR_BATCH_MIN_FEATURES = 200;
/** 启用通用 Primitive / Collection 合批渲染的最小顶点总数。 */
export const PRIMITIVE_VECTOR_BATCH_MIN_VERTICES = 5_000;
/** 建筑面图层建议升级为 3D Tiles 的最小数量阈值。 */
export const TILESET_RECOMMEND_MIN_BUILDINGS = 20_000;
/** 通用矢量图层建议升级为 3D Tiles 的最小要素阈值。 */
export const TILESET_RECOMMEND_MIN_FEATURES = 50_000;

export type CesiumVectorRenderStrategy = 'building-batch' | 'vector-batch' | 'entity';
export interface VectorGeometryStats { pointCount: number; lineCount: number; polygonCount: number; vertexCount?: number }
export interface VectorStrategyResult { strategy: CesiumVectorRenderStrategy; recommendTileset: boolean }
export interface VectorPointItem { featureIndex: number; featureId: string; coordIndex: number; properties: Record<string, unknown> }
export interface VectorLineItem { featureIndex: number; featureId: string; positions: Array<[number, number, number]>; properties: Record<string, unknown> }
export interface VectorPolygonItem { featureIndex: number; featureId: string; outer: Array<[number, number]>; holes: Array<Array<[number, number]>>; properties: Record<string, unknown> }

export interface VectorBatchInput {
    points: { items: VectorPointItem[]; coords: Float64Array };
    lines: VectorLineItem[];
    polygons: VectorPolygonItem[];
    featureCount: number;
    pointCount: number;
    lineCount: number;
    polygonCount: number;
    vertexCount: number;
    bounds: BuildingBatchBounds | null;
}

function toFiniteCoord(pt: unknown): [number, number, number] | null {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return [lng, lat, pt.length >= 3 && Number.isFinite(Number(pt[2])) ? Number(pt[2]) : 0];
}

function countGeometryVertices(geometry: any): number {
    if (!geometry || !Array.isArray(geometry.coordinates)) return 0;
    const { type, coordinates: c } = geometry;
    if (type === 'Point') return c.length >= 2 ? 1 : 0;
    if (type === 'MultiPoint' || type === 'LineString') return c.length;
    if (type === 'MultiLineString' || type === 'Polygon') return c.reduce((s: number, list: unknown) => s + (Array.isArray(list) ? list.length : 0), 0);
    if (type === 'MultiPolygon') return c.reduce((s: number, poly: unknown) => s + (Array.isArray(poly) ? poly.reduce((ps: number, ring: unknown) => ps + (Array.isArray(ring) ? ring.length : 0), 0) : 0), 0);
    return 0;
}

function countGeoJsonStats(geojsonData: any) {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    let pointCount = 0;
    let lineCount = 0;
    let polygonCount = 0;
    let vertexCount = 0;
    for (let i = 0; i < features.length; i += 1) {
        const g = features[i]?.geometry;
        if (!g || !Array.isArray(g.coordinates) || !g.coordinates.length) continue;
        const v = countGeometryVertices(g);
        if (v <= 0) continue;
        if (g.type === 'Point' || g.type === 'MultiPoint') pointCount += 1;
        else if (g.type === 'LineString' || g.type === 'MultiLineString') lineCount += 1;
        else if (g.type === 'Polygon' || g.type === 'MultiPolygon') polygonCount += 1;
        else continue;
        vertexCount += v;
    }
    return { pointCount, lineCount, polygonCount, vertexCount };
}

function hasVectorBatchApis(Cesium: any, counts: { pointCount: number; lineCount: number; polygonCount: number }): boolean {
    const total = counts.pointCount + counts.lineCount + counts.polygonCount;
    if (!Cesium || total <= 0 || !Cesium.Cartesian3) return false;
    if (typeof Cesium.Color !== 'function' && typeof Cesium.Color?.fromCssColorString !== 'function') return false;
    if (counts.pointCount > 0 && typeof Cesium.PointPrimitiveCollection !== 'function' && typeof Cesium.BillboardCollection !== 'function') return false;
    if (counts.lineCount > 0 && !(typeof Cesium.GroundPolylinePrimitive === 'function' && typeof Cesium.GroundPolylineGeometry === 'function') && typeof Cesium.PolylineCollection !== 'function') return false;
    if (counts.polygonCount > 0 && !(typeof Cesium.GroundPrimitive === 'function' && typeof Cesium.PolygonGeometry === 'function' && typeof Cesium.GeometryInstance === 'function') && typeof Cesium.Primitive !== 'function') return false;
    return true;
}

/** 判定 GeoJSON 矢量图层在 Cesium 中的最优渲染后端与 3D Tiles 升级提示。 */
export function resolveCesiumVectorRenderStrategy(geojsonData: any, Cesium: any, stats?: VectorGeometryStats): VectorStrategyResult {
    if (!Cesium || !geojsonData || !Array.isArray(geojsonData.features)) return { strategy: 'entity', recommendTileset: false };
    if (shouldUseBuildingBatchPrimitive(geojsonData, Cesium, stats)) {
        const polygonCount = stats ? stats.polygonCount : countGeoJsonStats(geojsonData).polygonCount;
        return { strategy: 'building-batch', recommendTileset: polygonCount >= TILESET_RECOMMEND_MIN_BUILDINGS };
    }
    const counts = stats
        ? { ...stats, vertexCount: stats.vertexCount ?? countGeoJsonStats(geojsonData).vertexCount }
        : countGeoJsonStats(geojsonData);
    const featureCount = counts.pointCount + counts.lineCount + counts.polygonCount;
    if ((featureCount >= PRIMITIVE_VECTOR_BATCH_MIN_FEATURES || counts.vertexCount >= PRIMITIVE_VECTOR_BATCH_MIN_VERTICES) && hasVectorBatchApis(Cesium, counts)) {
        return { strategy: 'vector-batch', recommendTileset: featureCount >= TILESET_RECOMMEND_MIN_FEATURES };
    }
    return { strategy: 'entity', recommendTileset: false };
}

function dedupeLineCoords(raw: unknown): Array<[number, number, number]> {
    if (!Array.isArray(raw)) return [];
    const out: Array<[number, number, number]> = [];
    for (const item of raw) {
        const pt = toFiniteCoord(item);
        const prev = out[out.length - 1];
        if (pt && (!prev || Math.abs(prev[0] - pt[0]) >= 1e-11 || Math.abs(prev[1] - pt[1]) >= 1e-11)) out.push(pt);
    }
    return out;
}

function extractRings(rawRings: unknown[]): { outer: Array<[number, number]>; holes: Array<Array<[number, number]>> } | null {
    const outer = rawRings.length ? stripClosingVertex(rawRings[0]) : [];
    if (outer.length < 3) return null;
    const holes = rawRings.slice(1).map(stripClosingVertex).filter((hole) => hole.length >= 3);
    return { outer, holes };
}

function stringifyProps(raw: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return out;
    const props = raw as Record<string, unknown>;
    for (const key of Object.keys(props)) {
        const v = props[key];
        if (v === null || v === undefined) continue;
        out[key] = typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return out;
}

/** 将 GeoJSON 展平为适合合批提交的紧凑结构与全局经纬度包围盒。 */
export function extractVectorBatchInput(geojsonData: any): VectorBatchInput {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const items: VectorPointItem[] = [];
    const coords: number[] = [];
    const lines: VectorLineItem[] = [];
    const polygons: VectorPolygonItem[] = [];
    let minLng = Infinity; let minLat = Infinity; let maxLng = -Infinity; let maxLat = -Infinity;
    let pointCount = 0; let lineCount = 0; let polygonCount = 0; let vertexCount = 0;

    const expand = (lng: number, lat: number) => {
        if (lng < minLng) minLng = lng; if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
    };
    const pushPoint = (pt: [number, number, number], featureIndex: number, featureId: string, properties: Record<string, unknown>) => {
        items.push({ featureIndex, featureId, coordIndex: items.length, properties });
        coords.push(pt[0], pt[1], pt[2]);
        expand(pt[0], pt[1]);
        vertexCount += 1;
    };

    for (let fi = 0; fi < features.length; fi += 1) {
        const f = features[fi];
        const g = f?.geometry;
        if (!g || typeof g !== 'object') continue;
        const featureId = String(f?.id ?? `f_${fi + 1}`);
        const properties: Record<string, unknown> = f?.properties && typeof f.properties === 'object' ? f.properties : {};
        if (g.type === 'Point') {
            const pt = toFiniteCoord(g.coordinates);
            if (pt) { pointCount += 1; pushPoint(pt, fi, featureId, properties); }
        } else if (g.type === 'MultiPoint' && Array.isArray(g.coordinates)) {
            let added = false;
            for (const raw of g.coordinates) {
                const pt = toFiniteCoord(raw);
                if (pt) { pushPoint(pt, fi, featureId, properties); added = true; }
            }
            if (added) pointCount += 1;
        } else if (g.type === 'LineString' || (g.type === 'MultiLineString' && Array.isArray(g.coordinates))) {
            const segs = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
            let added = false;
            for (const seg of segs) {
                const positions = dedupeLineCoords(seg);
                if (positions.length < 2) continue;
                lines.push({ featureIndex: fi, featureId, positions, properties });
                for (const [lng, lat] of positions) expand(lng, lat);
                vertexCount += positions.length;
                added = true;
            }
            if (added) lineCount += 1;
        } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
            let added = false;
            forEachPolygonRings(g, (rawRings) => {
                const parsed = extractRings(rawRings);
                if (!parsed) return;
                polygons.push({ featureIndex: fi, featureId, outer: parsed.outer, holes: parsed.holes, properties });
                for (const [lng, lat] of parsed.outer) expand(lng, lat);
                vertexCount += parsed.outer.length;
                for (const hole of parsed.holes) vertexCount += hole.length;
                added = true;
            });
            if (added) polygonCount += 1;
        }
    }
    return {
        points: { items, coords: new Float64Array(coords) }, lines, polygons,
        featureCount: pointCount + lineCount + polygonCount, pointCount, lineCount, polygonCount, vertexCount,
        bounds: Number.isFinite(minLng) ? { minLng, minLat, maxLng, maxLat } : null,
    };
}

function computeAnyGeometryBounds(geometry: any): BuildingBatchBounds | null {
    if (!geometry || typeof geometry !== 'object') return null;
    let minLng = Infinity; let minLat = Infinity; let maxLng = -Infinity; let maxLat = -Infinity;
    const expand = (pt: unknown) => {
        if (!Array.isArray(pt) || pt.length < 2) return;
        const lng = Number(pt[0]); const lat = Number(pt[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
        if (lng < minLng) minLng = lng; if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
    };
    const { type, coordinates: c } = geometry;
    if (type === 'Point') expand(c);
    else if ((type === 'MultiPoint' || type === 'LineString') && Array.isArray(c)) c.forEach(expand);
    else if (type === 'MultiLineString' && Array.isArray(c)) for (const seg of c) if (Array.isArray(seg)) seg.forEach(expand);
    else if (type === 'Polygon' || type === 'MultiPolygon') {
        forEachPolygonRings(geometry, (rings) => { for (const ring of rings) if (Array.isArray(ring)) ring.forEach(expand); });
    }
    return Number.isFinite(minLng) ? { minLng, minLat, maxLng, maxLat } : null;
}

/** 由经纬度包围盒计算 Cesium 外接包围球。 */
export function computeGeoJsonBoundingSphere(bounds: BuildingBatchBounds | null, Cesium: any): any | null {
    if (!bounds || !Cesium?.Cartesian3?.fromDegrees || typeof Cesium.BoundingSphere !== 'function') return null;
    const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
    const center = Cesium.Cartesian3.fromDegrees((bounds.minLng + bounds.maxLng) * 0.5, midLat, 0);
    const radius = Math.max(25, Math.hypot(
        (bounds.maxLng - bounds.minLng) * METERS_PER_DEG_LAT * Math.cos(midLat * EARTH_DEG_TO_RAD),
        (bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT,
    ) * 0.6);
    return new Cesium.BoundingSphere(center, radius);
}

/** 计算单个 GeoJSON 要素的外接包围球（用于属性表定位）。 */
export function computeFeatureBoundingSphere(feature: any, Cesium: any): any | null {
    return computeGeoJsonBoundingSphere(computeAnyGeometryBounds(feature?.geometry), Cesium);
}

function inferAttrFieldType(samples: string[]): 'string' | 'number' | 'boolean' {
    if (!samples.length) return 'string';
    if (samples.every((v) => v === 'true' || v === 'false')) return 'boolean';
    return samples.every((v) => v !== '' && Number.isFinite(Number(v))) ? 'number' : 'string';
}

/** 构造与 `cesiumAttrDataset.ts` 契约一致的 attrStore 数据集（带惰性 extent/searchText）。 */
export function buildGeoJsonAttrDataset(
    features: any[],
    layerId: string,
    layerName: string,
    geometryType: string,
): { dataset: any; truncated: boolean; rowCount: number } {
    const list = Array.isArray(features) ? features : [];
    if (!list.length) return { dataset: null, truncated: false, rowCount: 0 };
    const truncated = list.length > CESIUM_ATTR_ROW_LIMIT;
    const slice = truncated ? list.slice(0, CESIUM_ATTR_ROW_LIMIT) : list;
    const colSet = new Set<string>();
    const samplesByKey = new Map<string, string[]>();
    const rawRows = slice.map((f, i) => {
        const featureId = String(f?.id ?? `f_${i + 1}`);
        const values = stringifyProps(f?.properties);
        for (const key of Object.keys(values)) {
            colSet.add(key);
            const arr = samplesByKey.get(key) || [];
            if (arr.length < 50) { arr.push(values[key]); samplesByKey.set(key, arr); }
        }
        return { featureId, name: values.name || values.Name || `${layerName}_${i + 1}`, values, feature: f };
    });

    const fieldConfig: Record<string, { key: string; alias: string; visible: boolean; type: 'string' | 'number' | 'boolean' }> = {};
    for (const key of colSet) {
        fieldConfig[key] = { key, alias: key, visible: true, type: inferAttrFieldType(samplesByKey.get(key) || []) };
    }
    const rows = rawRows.map((row, index) => {
        const attrRow: Record<string, any> = {
            id: `${layerId}::${row.featureId}`, featureId: row.featureId, layerId, layerName,
            sourceType: 'cesium', geometryType, properties: row.values, rawAttributes: row.values,
            statistics: {}, geometry: null, extent: null, __index: index,
        };
        let resolved = false; let cachedExtent: number[] | null = null; let cachedSearch: string | undefined;
        Object.defineProperty(attrRow, 'extent', {
            enumerable: true, configurable: true,
            get() { if (!resolved) { const b = computeAnyGeometryBounds(row.feature?.geometry); cachedExtent = b ? [b.minLng, b.minLat, b.maxLng, b.maxLat] : null; resolved = true; } return cachedExtent; },
            set(val: number[] | null) { cachedExtent = val; resolved = true; },
        });
        Object.defineProperty(attrRow, 'searchText', {
            enumerable: false, configurable: true,
            get() { return (cachedSearch ??= `${row.name} ${Object.values(row.values).join(' ')}`.toLowerCase()); },
            set(val: string | undefined) { cachedSearch = val; },
        });
        return attrRow;
    });
    return {
        dataset: { id: `${CESIUM_ATTR_DATASET_PREFIX}${layerId}`, layerId, layerName, sourceType: 'cesium', geometryType, metadata: { engine: 'cesium', rowCount: rows.length, truncated }, rows, fieldConfig, statistics: {} },
        truncated, rowCount: rows.length,
    };
}

/** 将 GeoJSON 转换为 `LayerShape[]`，供导出与跨引擎转移无损复用。 */
export function convertGeoJsonToLayerShapes(geojsonData: any): LayerShape[] {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const shapes: LayerShape[] = [];
    for (let i = 0; i < features.length; i += 1) {
        const f = features[i];
        const g = f?.geometry;
        if (!g || typeof g !== 'object') continue;
        const properties = stringifyProps(f?.properties);
        const featureId = f?.id !== undefined && f?.id !== null ? String(f.id) : '';
        if (g.type === 'Point' || (g.type === 'MultiPoint' && Array.isArray(g.coordinates))) {
            const list = g.type === 'Point' ? [g.coordinates] : g.coordinates;
            for (const raw of list) {
                const pt = toFiniteCoord(raw);
                if (pt) shapes.push({ type: 'point', lonLats: [[pt[0], pt[1]]], properties, featureId });
            }
        } else if (g.type === 'LineString' || (g.type === 'MultiLineString' && Array.isArray(g.coordinates))) {
            const segs = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
            for (const seg of segs) {
                const line = dedupeLineCoords(seg).map(([lng, lat]) => [lng, lat] as [number, number]);
                if (line.length >= 2) shapes.push({ type: 'line', lonLats: line, properties, featureId });
            }
        } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
            forEachPolygonRings(g, (rawRings) => {
                const parsed = extractRings(rawRings);
                if (parsed) shapes.push({ type: 'polygon', lonLats: parsed.outer, ...(parsed.holes.length ? { holes: parsed.holes } : {}), properties, featureId });
            });
        }
    }
    return shapes;
}

export interface GroundRectBounds {
    west: number;
    south: number;
    east: number;
    north: number;
}

/**
 * 扫描线贪心分批：保证同一 GroundPrimitive 批次内任意两实例的外接矩形互不重叠。
 *
 * Cesium GroundPrimitive 在单一颜色通道里仅按每个实例的轴对齐 boundingRectangle 裁剪
 * （ShadowVolumeAppearanceFS 的 CULL_FRAGMENTS），若同一批次内两个多边形的外接矩形重叠，
 * 颜色会溢出到邻居多边形区域造成方块化串色；分批后可保持零串色且批次数极少。
 */
export function partitionNonOverlappingRectBatches<T>(
    entries: readonly { item: T; rect: GroundRectBounds }[],
    padding = 1e-6,
): T[][] {
    if (entries.length <= 1) return entries.length ? [[entries[0].item]] : [];
    const pad = Math.max(0, padding);
    const normalized = entries.map((entry, index) => {
        const { west, south, east, north } = entry.rect;
        const wraps = west > east;
        return {
            index,
            west: wraps ? -Math.PI : west - pad,
            east: wraps ? Math.PI : east + pad,
            south: south - pad,
            north: north + pad,
        };
    });
    normalized.sort((a, b) => a.west - b.west || a.south - b.south);

    const batches: Array<{ items: T[]; active: Array<{ east: number; south: number; north: number }> }> = [];
    for (let i = 0; i < normalized.length; i += 1) {
        const e = normalized[i];
        let placed = false;
        for (let b = 0; b < batches.length; b += 1) {
            const batch = batches[b];
            const active = batch.active;
            let write = 0;
            let collides = false;
            for (let k = 0; k < active.length; k += 1) {
                const other = active[k];
                if (other.east < e.west) continue;
                active[write] = other;
                write += 1;
                if (!collides && !(e.north < other.south || e.south > other.north)) {
                    collides = true;
                }
            }
            active.length = write;
            if (!collides) {
                batch.items.push(entries[e.index].item);
                active.push({ east: e.east, south: e.south, north: e.north });
                placed = true;
                break;
            }
        }
        if (!placed) {
            batches.push({
                items: [entries[e.index].item],
                active: [{ east: e.east, south: e.south, north: e.north }],
            });
        }
    }
    return batches.map((batch) => batch.items);
}
