/**
 * buildingBatchPicking.ts — 合批建筑 2D 空间网格 + 3D ECEF 射线-棱柱求交 + 瞬态 InfoBox 实体。
 *
 * 特点：
 * - 不创建常驻 Entity；点击时以均匀网格 O(1) 筛出候选建筑再做精确屋顶（含孔洞）与立面求交；
 * - 命中斜视前楼立面时严格按最小正射线距离 `t` 返回遮挡在前的建筑；
 * - InfoBox 属性表 HTML 做完整转义，复用 `.cesium-infoBox-defaultTable` 主题样式。
 */

import {
    EARTH_DEG_TO_RAD,
    METERS_PER_DEG_LAT,
    forEachPolygonRings,
    stripClosingVertex,
    type BuildingBatchBounds,
} from './buildingBatchGeometry';

export interface BuildingSpatialGrid {
    bounds: BuildingBatchBounds;
    cols: number;
    rows: number;
    cells: number[][];
}

export interface BuildingRayPickResult {
    featureIndex: number;
    featureId: string;
    properties: Record<string, unknown>;
    position: any;
    distance: number;
}

export interface BatchPickInfoEntityParams {
    layerId: string;
    layerName: string;
    featureId: string;
    featureIndex: number;
    properties: Record<string, unknown>;
    position: any;
    geometryType?: string;
}

interface Vec3 { x: number; y: number; z: number }

const MAX_GRID_SIDE = 64;
const FALLBACK_MAX_DIST_METERS = 50;

function escapeHtml(raw: unknown): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatPropValue(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch { return String(value); }
    }
    return String(value);
}

/** 构造自适应均匀 2D 空间网格，加速点击射线候选过滤。 */
export function createBuildingSpatialGrid(
    bounds: BuildingBatchBounds | null,
    featureBounds: Float64Array,
    featureCount: number,
): BuildingSpatialGrid | null {
    if (!bounds || featureCount <= 0) return null;
    const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
    const spanE = Math.max(1, (bounds.maxLng - bounds.minLng) * METERS_PER_DEG_LAT * Math.max(0.01, Math.cos(midLat * EARTH_DEG_TO_RAD)));
    const spanN = Math.max(1, (bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT);
    const targetCells = Math.max(1, Math.min(MAX_GRID_SIDE * MAX_GRID_SIDE, Math.ceil(featureCount / 4)));
    const aspect = spanE / spanN;
    const cols = Math.min(MAX_GRID_SIDE, Math.max(1, Math.round(Math.sqrt(targetCells * aspect))));
    const rows = Math.min(MAX_GRID_SIDE, Math.max(1, Math.round(Math.sqrt(targetCells / aspect))));
    const cells: number[][] = Array.from({ length: rows * cols }, () => []);

    const dLng = Math.max(1e-12, bounds.maxLng - bounds.minLng);
    const dLat = Math.max(1e-12, bounds.maxLat - bounds.minLat);

    for (let fi = 0; fi < featureCount; fi += 1) {
        const bi = fi * 4;
        const fMinLng = featureBounds[bi];
        const fMinLat = featureBounds[bi + 1];
        const fMaxLng = featureBounds[bi + 2];
        const fMaxLat = featureBounds[bi + 3];
        if (!Number.isFinite(fMinLng)) continue;
        const c0 = Math.max(0, Math.min(cols - 1, Math.floor(((fMinLng - bounds.minLng) / dLng) * cols)));
        const c1 = Math.max(0, Math.min(cols - 1, Math.floor(((fMaxLng - bounds.minLng) / dLng) * cols)));
        const r0 = Math.max(0, Math.min(rows - 1, Math.floor(((fMinLat - bounds.minLat) / dLat) * rows)));
        const r1 = Math.max(0, Math.min(rows - 1, Math.floor(((fMaxLat - bounds.minLat) / dLat) * rows)));
        for (let r = r0; r <= r1; r += 1) {
            for (let c = c0; c <= c1; c += 1) {
                cells[r * cols + c].push(fi);
            }
        }
    }
    return { bounds, cols, rows, cells };
}

function pointInRing(lng: number, lat: number, ring: Array<[number, number]>): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0];
        const yi = ring[i][1];
        const xj = ring[j][0];
        const yj = ring[j][1];
        const intersect = (yi > lat) !== (yj > lat)
            && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
        if (intersect) inside = !inside;
    }
    return inside;
}

function pointInPolygon(lng: number, lat: number, outer: Array<[number, number]>, holes: Array<Array<[number, number]>>): boolean {
    if (!pointInRing(lng, lat, outer)) return false;
    for (let i = 0; i < holes.length; i += 1) {
        if (pointInRing(lng, lat, holes[i])) return false;
    }
    return true;
}

function dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function collectCandidates(
    grid: BuildingSpatialGrid,
    minLng: number,
    minLat: number,
    maxLng: number,
    maxLat: number,
): number[] {
    const { bounds, cols, rows, cells } = grid;
    const dLng = Math.max(1e-12, bounds.maxLng - bounds.minLng);
    const dLat = Math.max(1e-12, bounds.maxLat - bounds.minLat);
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor(((minLng - bounds.minLng) / dLng) * cols)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor(((maxLng - bounds.minLng) / dLng) * cols)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor(((minLat - bounds.minLat) / dLat) * rows)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor(((maxLat - bounds.minLat) / dLat) * rows)));
    const seen = new Set<number>();
    const out: number[] = [];
    for (let r = r0; r <= r1; r += 1) {
        for (let c = c0; c <= c1; c += 1) {
            const bucket = cells[r * cols + c];
            for (let i = 0; i < bucket.length; i += 1) {
                const fi = bucket[i];
                if (!seen.has(fi)) {
                    seen.add(fi);
                    out.push(fi);
                }
            }
        }
    }
    return out;
}

function intersectRayHeight(
    origin: Vec3,
    dir: Vec3,
    centerPoint: Vec3,
    up: Vec3,
    ellipsoid: any,
    Cartesian3: any,
): { t: number; lng: number; lat: number } | null {
    const denom = dot(dir, up);
    if (Math.abs(denom) < 1e-7) return null;
    const t = dot({ x: centerPoint.x - origin.x, y: centerPoint.y - origin.y, z: centerPoint.z - origin.z }, up) / denom;
    if (t <= 0) return null;
    const hit = new Cartesian3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t);
    const carto = ellipsoid.cartesianToCartographic(hit);
    if (!carto) return null;
    return { t, lng: carto.longitude / EARTH_DEG_TO_RAD, lat: carto.latitude / EARTH_DEG_TO_RAD };
}

/** 通过 3D ECEF 射线与建筑棱柱（屋顶含孔洞 + 立面四边形）求交，返回最近正距离命中。 */
export function pickBuildingByRay(params: {
    ray: { origin: Vec3; direction: Vec3 };
    geojsonData: any;
    bounds: BuildingBatchBounds | null;
    grid: BuildingSpatialGrid | null;
    featureCentroids: Float64Array;
    featureExtrudeHeights: Float32Array;
    baseHeights: Float32Array;
    skirtBottoms: Float32Array;
    terrainActive: boolean;
    terrainOffset: number;
    extrudeScale: number;
    Cesium: any;
    fallbackCartesian?: any;
}): BuildingRayPickResult | null {
    const {
        ray, geojsonData, bounds, grid, featureCentroids, featureExtrudeHeights,
        baseHeights, skirtBottoms, terrainActive, terrainOffset, extrudeScale, Cesium, fallbackCartesian,
    } = params;
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    if (!ray || !bounds || !grid || !features.length || !Cesium?.Ellipsoid?.WGS84) return null;

    const ellipsoid = Cesium.Ellipsoid.WGS84;
    const Cartesian3 = Cesium.Cartesian3;
    const origin = ray.origin;
    const dir = ray.direction;
    const padDeg = 0.0004;

    let maxH = terrainOffset;
    let minH = terrainOffset;
    for (let i = 0; i < features.length; i += 1) {
        const b = terrainActive ? skirtBottoms[i] : 0;
        const top = (terrainActive ? baseHeights[i] : 0) + terrainOffset + featureExtrudeHeights[i] * extrudeScale + 1;
        if (b + terrainOffset < minH) minH = b + terrainOffset;
        if (top > maxH) maxH = top;
    }

    const midLng = (bounds.minLng + bounds.maxLng) * 0.5;
    const midLat = (bounds.minLat + bounds.maxLat) * 0.5;
    const midBase = Cartesian3.fromDegrees(midLng, midLat, 0);
    const midUp = ellipsoid.geodeticSurfaceNormal(midBase, new Cartesian3());

    let qMinLng = Infinity;
    let qMinLat = Infinity;
    let qMaxLng = -Infinity;
    let qMaxLat = -Infinity;
    const expandQ = (lng: number, lat: number) => {
        if (lng < qMinLng) qMinLng = lng;
        if (lng > qMaxLng) qMaxLng = lng;
        if (lat < qMinLat) qMinLat = lat;
        if (lat > qMaxLat) qMaxLat = lat;
    };

    const hitMin = intersectRayHeight(origin, dir, Cartesian3.fromDegrees(midLng, midLat, minH), midUp, ellipsoid, Cartesian3);
    const hitMax = intersectRayHeight(origin, dir, Cartesian3.fromDegrees(midLng, midLat, maxH), midUp, ellipsoid, Cartesian3);
    if (hitMin) expandQ(hitMin.lng, hitMin.lat);
    if (hitMax) expandQ(hitMax.lng, hitMax.lat);
    if (!hitMin || !hitMax) {
        const originCarto = ellipsoid.cartesianToCartographic(new Cartesian3(origin.x, origin.y, origin.z));
        if (originCarto) {
            expandQ(originCarto.longitude / EARTH_DEG_TO_RAD, originCarto.latitude / EARTH_DEG_TO_RAD);
        }
    }

    let fbLng = Number.NaN;
    let fbLat = Number.NaN;
    if (fallbackCartesian) {
        const fbCarto = ellipsoid.cartesianToCartographic(fallbackCartesian);
        if (fbCarto) {
            fbLng = fbCarto.longitude / EARTH_DEG_TO_RAD;
            fbLat = fbCarto.latitude / EARTH_DEG_TO_RAD;
            expandQ(fbLng, fbLat);
        }
    }

    const candidates = Number.isFinite(qMinLng)
        ? collectCandidates(grid, qMinLng - padDeg, qMinLat - padDeg, qMaxLng + padDeg, qMaxLat + padDeg)
        : Array.from({ length: features.length }, (_, i) => i);

    let bestFi = -1;
    let bestT = Infinity;
    const scratchPt = new Cartesian3();
    const scratchUp = new Cartesian3();
    const scratchA = new Cartesian3();
    const scratchB = new Cartesian3();
    const flatLift = extrudeScale < 0.001 ? (terrainActive ? 0.65 : 0.25) : 0;

    for (let ci = 0; ci < candidates.length; ci += 1) {
        const fi = candidates[ci];
        const cLng = featureCentroids[fi * 2];
        const cLat = featureCentroids[fi * 2 + 1];
        if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) continue;

        const baseH = terrainActive ? baseHeights[fi] : 0;
        const botH = (terrainActive ? skirtBottoms[fi] : 0) + terrainOffset;
        const extH = featureExtrudeHeights[fi] * extrudeScale;
        const topH = baseH + terrainOffset + extH + flatLift;

        Cartesian3.fromDegrees(cLng, cLat, topH, ellipsoid, scratchPt);
        ellipsoid.geodeticSurfaceNormal(scratchPt, scratchUp);

        forEachPolygonRings(features[fi]?.geometry, (rawRings) => {
            if (!rawRings.length) return;
            const outer = stripClosingVertex(rawRings[0]);
            if (outer.length < 3) return;
            const holes = rawRings.slice(1).map(stripClosingVertex).filter((h) => h.length >= 3);

            // 1) 屋顶平面求交
            const roofHit = intersectRayHeight(origin, dir, scratchPt, scratchUp, ellipsoid, Cartesian3);
            if (roofHit && roofHit.t < bestT && pointInPolygon(roofHit.lng, roofHit.lat, outer, holes)) {
                bestT = roofHit.t;
                bestFi = fi;
            }

            // 2) 立面四边形求交（仅拉伸态）
            if (extrudeScale > 0.001 && extH > 0.01) {
                const rings = [outer, ...holes];
                for (let ri = 0; ri < rings.length; ri += 1) {
                    const ring = rings[ri];
                    for (let vi = 0; vi < ring.length; vi += 1) {
                        const a = ring[vi];
                        const b = ring[(vi + 1) % ring.length];
                        Cartesian3.fromDegrees(a[0], a[1], 0, ellipsoid, scratchA);
                        Cartesian3.fromDegrees(b[0], b[1], 0, ellipsoid, scratchB);
                        const ex = scratchB.x - scratchA.x;
                        const ey = scratchB.y - scratchA.y;
                        const ez = scratchB.z - scratchA.z;
                        const edgeLenSq = ex * ex + ey * ey + ez * ez;
                        if (edgeLenSq < 1e-6) continue;
                        const n: Vec3 = {
                            x: ey * scratchUp.z - ez * scratchUp.y,
                            y: ez * scratchUp.x - ex * scratchUp.z,
                            z: ex * scratchUp.y - ey * scratchUp.x,
                        };
                        const denom = dot(dir, n);
                        if (Math.abs(denom) < 1e-7) continue;
                        const t = dot({ x: scratchA.x - origin.x, y: scratchA.y - origin.y, z: scratchA.z - origin.z }, n) / denom;
                        if (t <= 0 || t >= bestT) continue;
                        const px = origin.x + dir.x * t - scratchA.x;
                        const py = origin.y + dir.y * t - scratchA.y;
                        const pz = origin.z + dir.z * t - scratchA.z;
                        const u = (px * ex + py * ey + pz * ez) / edgeLenSq;
                        if (u < -0.001 || u > 1.001) continue;
                        const h = px * scratchUp.x + py * scratchUp.y + pz * scratchUp.z;
                        if (h >= botH - 0.5 && h <= topH + 0.5) {
                            bestT = t;
                            bestFi = fi;
                        }
                    }
                }
            }
        });
    }

    // 边缘未命中兜底：用 fallbackCartesian 做包含判定或 50m 内最近质心
    if (bestFi < 0 && Number.isFinite(fbLng) && Number.isFinite(fbLat)) {
        const fbCandidates = collectCandidates(grid, fbLng - padDeg, fbLat - padDeg, fbLng + padDeg, fbLat + padDeg);
        for (const fi of fbCandidates) {
            let matched = false;
            forEachPolygonRings(features[fi]?.geometry, (rawRings) => {
                if (matched || !rawRings.length) return;
                const outer = stripClosingVertex(rawRings[0]);
                if (outer.length < 3) return;
                const holes = rawRings.slice(1).map(stripClosingVertex).filter((h) => h.length >= 3);
                if (pointInPolygon(fbLng, fbLat, outer, holes)) matched = true;
            });
            if (matched) { bestFi = fi; bestT = 0; break; }
        }
        if (bestFi < 0) {
            let bestDist = FALLBACK_MAX_DIST_METERS;
            for (const fi of fbCandidates) {
                const cLng = featureCentroids[fi * 2];
                const cLat = featureCentroids[fi * 2 + 1];
                if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) continue;
                const dx = (cLng - fbLng) * METERS_PER_DEG_LAT * Math.cos(fbLat * EARTH_DEG_TO_RAD);
                const dy = (cLat - fbLat) * METERS_PER_DEG_LAT;
                const d = Math.hypot(dx, dy);
                if (d < bestDist) { bestDist = d; bestFi = fi; bestT = d; }
            }
        }
    }

    if (bestFi < 0) return null;
    const f = features[bestFi];
    const cLng = featureCentroids[bestFi * 2];
    const cLat = featureCentroids[bestFi * 2 + 1];
    const topH = (terrainActive ? baseHeights[bestFi] : 0) + terrainOffset + featureExtrudeHeights[bestFi] * extrudeScale + flatLift;
    return {
        featureIndex: bestFi,
        featureId: String(f?.id ?? `b_${bestFi + 1}`),
        properties: f?.properties && typeof f.properties === 'object' ? f.properties : {},
        position: Cartesian3.fromDegrees(cLng, cLat, topH),
        distance: bestT,
    };
}

/** 构造未挂载的瞬态 Entity 以复用 Cesium 原生 InfoBox 与 SelectionIndicator。 */
export function buildBatchPickInfoEntity(Cesium: any, params: BatchPickInfoEntityParams): any {
    const { layerId, layerName, featureId, featureIndex, properties, position, geometryType } = params;
    const rawName = properties?.name ?? properties?.Name ?? properties?.['名称'];
    const title = rawName !== undefined && rawName !== null && String(rawName).trim() !== ''
        ? String(rawName)
        : `${layerName || layerId} #${featureId}`;
    const keys = Object.keys(properties || {}).filter((k) => {
        const v = properties[k];
        return v !== null && v !== undefined && String(v) !== '';
    });
    const rowsHtml = keys.length
        ? keys.map((k) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(formatPropValue(properties[k]))}</td></tr>`).join('')
        : `<tr><th>要素 ID</th><td>${escapeHtml(featureId)}</td></tr>${geometryType ? `<tr><th>几何类型</th><td>${escapeHtml(geometryType)}</td></tr>` : ''}`;
    const description = `<table class="cesium-infoBox-defaultTable"><tbody>${rowsHtml}</tbody></table>`;
    const EntityCtor = Cesium?.Entity;
    const entity = typeof EntityCtor === 'function'
        ? new EntityCtor({
            id: `__batch_pick::${layerId}::${featureId}`,
            name: title,
            position,
            description,
        })
        : {
            id: `__batch_pick::${layerId}::${featureId}`,
            name: title,
            position,
            description,
        };
    entity.__cesiumBatchPickMeta = { layerId, featureId, featureIndex };
    return entity;
}
