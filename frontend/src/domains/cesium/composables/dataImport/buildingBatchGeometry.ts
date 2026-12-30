/**
 * buildingBatchGeometry.ts
 * 大规模纯建筑面图层 GPU 合批几何构建与高度字段探测（纯函数，无 WebGL 依赖）。
 *
 * 将 GeoJSON Polygon / MultiPolygon（含孔洞）用 Cesium 原生 `PolygonPipeline.triangulate`
 * 合并为单一 TypedArray（FP64 ECEF position + FP32 normal + FP32 upDir + FP32 extrudeHeight），
 * 供 `extrudedBuildingBatch.ts` 创建单一 `Cesium.Primitive`。
 */

import { DEFAULT_HEIGHT_PROPERTY_KEYS, MAX_EXTRUDE_METERS, sortExtrusionFields } from './vectorExtrusion';

/** 启用 GPU 合批 Primitive 的最小纯面建筑数量（小图层保留 Entity 路径，兼容既有测试与逐要素编辑）。 */
export const PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS = 200;

/** 非默认高度键扫描上限：避免超大数据集遍历全部属性字典。 */
const MAX_FIELD_SCAN_FEATURES = 2000;

export const EARTH_DEG_TO_RAD = Math.PI / 180;
export const METERS_PER_DEG_LAT = 111320;

export interface BuildingBatchBounds {
    minLng: number;
    minLat: number;
    maxLng: number;
    maxLat: number;
}

export interface ExtrudedBuildingGeometryData {
    positions: Float64Array;
    normals: Float32Array;
    upDirs: Float32Array;
    extrudeHeights: Float32Array;
    baseHeights: Float32Array;
    colors: Uint8Array;
    featureIndices: Float32Array;
    /** CPU 侧顶点角色标记：0=屋顶，1=立面顶边，2=立面底边（不上传 GPU） */
    vertexFlags: Uint8Array;
    featureExtrudeHeights: Float32Array;
    featureCentroids: Float64Array;
    featureBounds: Float64Array;
    indices: Uint16Array | Uint32Array;
    vertexCount: number;
    triangleCount: number;
    polygonCount: number;
    extrudedCount: number;
    bounds: BuildingBatchBounds | null;
}

export interface BuildingGeometryBuildOptions {
    baseHeights?: Float32Array | null;
    skirtBottoms?: Float32Array | null;
    featureColors?: Uint8Array | null;
}

export function defaultHeightKeyRank(name: string): number {
    const idx = DEFAULT_HEIGHT_PROPERTY_KEYS.indexOf(
        name.toLowerCase() as (typeof DEFAULT_HEIGHT_PROPERTY_KEYS)[number],
    );
    return idx >= 0 ? idx : DEFAULT_HEIGHT_PROPERTY_KEYS.length;
}

function toValidHeightMeters(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 && num <= MAX_EXTRUDE_METERS ? num : null;
}

/** 扫描 GeoJSON 要素中的可选高度拉伸数值字段（与 vectorExtrusion 同优先级规则）。 */
export function detectGeoJsonExtrusionFields(geojsonData: any): string[] {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const valid = new Set<string>();
    for (let i = 0; i < features.length; i += 1) {
        const props = features[i]?.properties;
        if (!props || typeof props !== 'object') continue;
        const withinSample = i < MAX_FIELD_SCAN_FEATURES;
        for (const key of Object.keys(props)) {
            if (valid.has(key)) continue;
            if (!withinSample && defaultHeightKeyRank(key) >= DEFAULT_HEIGHT_PROPERTY_KEYS.length) continue;
            if (toValidHeightMeters(props[key]) !== null) valid.add(key);
        }
    }
    return sortExtrusionFields(valid);
}

/** 判断 GeoJSON 与 Cesium 运行时是否满足 GPU 合批 Primitive 渲染条件。 */
export function shouldUseBuildingBatchPrimitive(
    geojsonData: any,
    Cesium: any,
    stats?: { polygonCount: number; lineCount: number; pointCount: number },
): boolean {
    if (!Cesium || !geojsonData || !Array.isArray(geojsonData.features)) return false;
    const hasApis = typeof Cesium.Primitive === 'function'
        && typeof Cesium.Appearance === 'function'
        && typeof Cesium.Geometry === 'function'
        && typeof Cesium.GeometryAttribute === 'function'
        && typeof Cesium.GeometryInstance === 'function'
        && typeof Cesium.BoundingSphere?.fromVertices === 'function'
        && typeof Cesium.PolygonPipeline?.triangulate === 'function'
        && !!Cesium.Ellipsoid?.WGS84
        && !!Cesium.ComponentDatatype
        && !!Cesium.PrimitiveType;
    if (!hasApis) return false;

    let polygonCount = 0;
    let hasNonPolygon = false;
    if (stats) {
        polygonCount = stats.polygonCount;
        hasNonPolygon = stats.lineCount > 0 || stats.pointCount > 0;
    } else {
        for (const f of geojsonData.features) {
            const type = f?.geometry?.type;
            if (type === 'Polygon' || type === 'MultiPolygon') polygonCount += 1;
            else if (type) { hasNonPolygon = true; break; }
        }
    }
    if (hasNonPolygon || polygonCount < PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS) return false;
    const fields = detectGeoJsonExtrusionFields(geojsonData);
    return fields.some((field) => defaultHeightKeyRank(field) < DEFAULT_HEIGHT_PROPERTY_KEYS.length);
}

export function forEachPolygonRings(geometry: any, visit: (rings: unknown[]) => void): void {
    if (!geometry || typeof geometry !== 'object') return;
    if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
        visit(geometry.coordinates);
    } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
        for (const poly of geometry.coordinates) {
            if (Array.isArray(poly)) visit(poly);
        }
    }
}

/** 计算单个 Polygon / MultiPolygon 几何的经纬度包围盒。 */
export function computeGeometryBounds(geometry: any): BuildingBatchBounds | null {
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    forEachPolygonRings(geometry, (rings) => {
        for (const ring of rings) {
            if (!Array.isArray(ring)) continue;
            for (const pt of ring) {
                const lng = Number(pt?.[0]);
                const lat = Number(pt?.[1]);
                if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
                if (lng < minLng) minLng = lng;
                if (lng > maxLng) maxLng = lng;
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
            }
        }
    });
    return Number.isFinite(minLng) ? { minLng, minLat, maxLng, maxLat } : null;
}

export function stripClosingVertex(ring: unknown): Array<[number, number]> {
    if (!Array.isArray(ring)) return [];
    const out: Array<[number, number]> = [];
    for (let i = 0; i < ring.length; i += 1) {
        const pt = ring[i];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const lng = Number(pt[0]);
        const lat = Number(pt[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        const prev = out[out.length - 1];
        if (prev && Math.abs(prev[0] - lng) < 1e-11 && Math.abs(prev[1] - lat) < 1e-11) continue;
        out.push([lng, lat]);
    }
    const first = out[0];
    const last = out[out.length - 1];
    if (out.length >= 2 && Math.abs(first[0] - last[0]) < 1e-11 && Math.abs(first[1] - last[1]) < 1e-11) {
        out.pop();
    }
    return out;
}

function signedArea2D(pts: Array<[number, number]>): number {
    let area = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        area += (pts[j][0] * pts[i][1]) - (pts[i][0] * pts[j][1]);
    }
    return area * 0.5;
}

/**
 * 纯几何构建：将全部建筑多边形（含 MultiPolygon 与孔洞）三角剖分为单一合并 TypedArray。
 * 无 WebGL 依赖，可在 Node 单测中直接验证绕向、法线、孔洞、边界与索引位宽。
 */
export function buildExtrudedBuildingGeometryData(
    geojsonData: any,
    Cesium: any,
    heightField: string,
    options?: BuildingGeometryBuildOptions,
): ExtrudedBuildingGeometryData {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    const featureCount = features.length;
    const ellipsoid = Cesium.Ellipsoid.WGS84;
    const positionsArr: number[] = [];
    const normalsArr: number[] = [];
    const upDirsArr: number[] = [];
    const heightsArr: number[] = [];
    const baseHeightsArr: number[] = [];
    const colorsArr: number[] = [];
    const featureIndicesArr: number[] = [];
    const vertexFlagsArr: number[] = [];
    const indicesArr: number[] = [];

    const featureExtrudeHeights = new Float32Array(featureCount);
    const featureCentroids = new Float64Array(featureCount * 2).fill(Number.NaN);
    const featureBounds = new Float64Array(featureCount * 4).fill(Number.NaN);

    const optBase = options?.baseHeights && options.baseHeights.length === featureCount ? options.baseHeights : null;
    const optSkirt = options?.skirtBottoms && options.skirtBottoms.length === featureCount ? options.skirtBottoms : null;
    const optColors = options?.featureColors && options.featureColors.length === featureCount * 4 ? options.featureColors : null;

    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    let polygonCount = 0;
    let extrudedCount = 0;
    let vertexCount = 0;

    const pushVertex = (
        px: number, py: number, pz: number,
        nx: number, ny: number, nz: number,
        ux: number, uy: number, uz: number,
        h: number,
        fi: number,
        flag: 0 | 1 | 2,
    ): number => {
        positionsArr.push(px, py, pz);
        normalsArr.push(nx, ny, nz);
        upDirsArr.push(ux, uy, uz);
        heightsArr.push(h);
        const bh = flag === 2 ? (optSkirt ? optSkirt[fi] : 0) : (optBase ? optBase[fi] : 0);
        baseHeightsArr.push(Number.isFinite(bh) ? bh : 0);
        if (optColors) {
            const ci = fi * 4;
            colorsArr.push(optColors[ci], optColors[ci + 1], optColors[ci + 2], optColors[ci + 3]);
        } else {
            colorsArr.push(255, 255, 255, 255);
        }
        featureIndicesArr.push(fi);
        vertexFlagsArr.push(flag);
        return vertexCount++;
    };

    const scratchCarto = new Cesium.Cartographic();
    const scratchPos = new Cesium.Cartesian3();
    const scratchUp = new Cesium.Cartesian3();

    for (let fi = 0; fi < featureCount; fi += 1) {
        const feature = features[fi];
        const height = toValidHeightMeters(heightField ? feature?.properties?.[heightField] : undefined) ?? 0;
        featureExtrudeHeights[fi] = height;
        let fMinLng = Infinity;
        let fMinLat = Infinity;
        let fMaxLng = -Infinity;
        let fMaxLat = -Infinity;
        let centroidSumLng = 0;
        let centroidSumLat = 0;
        let centroidCount = 0;

        forEachPolygonRings(feature?.geometry, (rawRings) => {
            if (!rawRings.length) return;
            const outer = stripClosingVertex(rawRings[0]);
            if (outer.length < 3) return;
            const holes: Array<Array<[number, number]>> = [];
            for (let hi = 1; hi < rawRings.length; hi += 1) {
                const hole = stripClosingVertex(rawRings[hi]);
                if (hole.length >= 3) holes.push(hole);
            }

            // 局部切平面坐标（以首顶点为原点，米制）用于耳切与绕向校正
            const [originLng, originLat] = outer[0];
            const cosLat = Math.max(0.01, Math.cos(originLat * EARTH_DEG_TO_RAD));
            const toLocal = (ring: Array<[number, number]>): Array<[number, number]> =>
                ring.map(([lng, lat]) => [(lng - originLng) * METERS_PER_DEG_LAT * cosLat, (lat - originLat) * METERS_PER_DEG_LAT]);

            let outerLocal = toLocal(outer);
            let outerOrdered = outer;
            if (signedArea2D(outerLocal) < 0) {
                outerOrdered = outer.slice().reverse();
                outerLocal = outerLocal.slice().reverse();
            }

            const holeOrderedList: Array<Array<[number, number]>> = [];
            const holeLocalList: Array<Array<[number, number]>> = [];
            for (const hole of holes) {
                let hLocal = toLocal(hole);
                let hOrdered = hole;
                if (signedArea2D(hLocal) > 0) {
                    hOrdered = hole.slice().reverse();
                    hLocal = hLocal.slice().reverse();
                }
                holeOrderedList.push(hOrdered);
                holeLocalList.push(hLocal);
            }

            const triPts2D: any[] = outerLocal.map(([x, y]) => new Cesium.Cartesian2(x, y));
            const holeIndices: number[] = [];
            for (const hLocal of holeLocalList) {
                holeIndices.push(triPts2D.length);
                for (const [x, y] of hLocal) triPts2D.push(new Cesium.Cartesian2(x, y));
            }

            let roofTris: number[];
            try {
                roofTris = Cesium.PolygonPipeline.triangulate(triPts2D, holeIndices.length ? holeIndices : undefined);
            } catch {
                return;
            }
            if (!roofTris || roofTris.length < 3) return;

            polygonCount += 1;
            if (height > 0) extrudedCount += 1;

            for (const [lng, lat] of outerOrdered) {
                centroidSumLng += lng;
                centroidSumLat += lat;
                centroidCount += 1;
            }

            const ringsOrdered = [outerOrdered, ...holeOrderedList];
            const ringEcef: Array<Array<[number, number, number]>> = [];
            const ringUp: Array<Array<[number, number, number]>> = [];
            const roofBase = vertexCount;

            for (const ring of ringsOrdered) {
                const ecefPts: Array<[number, number, number]> = [];
                const upPts: Array<[number, number, number]> = [];
                for (const [lng, lat] of ring) {
                    if (lng < minLng) minLng = lng;
                    if (lng > maxLng) maxLng = lng;
                    if (lat < minLat) minLat = lat;
                    if (lat > maxLat) maxLat = lat;
                    if (lng < fMinLng) fMinLng = lng;
                    if (lng > fMaxLng) fMaxLng = lng;
                    if (lat < fMinLat) fMinLat = lat;
                    if (lat > fMaxLat) fMaxLat = lat;
                    scratchCarto.longitude = lng * EARTH_DEG_TO_RAD;
                    scratchCarto.latitude = lat * EARTH_DEG_TO_RAD;
                    scratchCarto.height = 0;
                    const p = ellipsoid.cartographicToCartesian(scratchCarto, scratchPos);
                    const u = ellipsoid.geodeticSurfaceNormal(p, scratchUp);
                    ecefPts.push([p.x, p.y, p.z]);
                    upPts.push([u.x, u.y, u.z]);
                    pushVertex(p.x, p.y, p.z, u.x, u.y, u.z, u.x, u.y, u.z, height, fi, 0);
                }
                ringEcef.push(ecefPts);
                ringUp.push(upPts);
            }
            for (let ti = 0; ti < roofTris.length; ti += 1) {
                indicesArr.push(roofBase + roofTris[ti]);
            }

            // 仅对正高度面生成外立面（含内洞壁），每段独立 4 顶点实现锐利建筑硬边
            if (height > 0) {
                for (let ri = 0; ri < ringEcef.length; ri += 1) {
                    const pts = ringEcef[ri];
                    const ups = ringUp[ri];
                    for (let vi = 0; vi < pts.length; vi += 1) {
                        const next = (vi + 1) % pts.length;
                        const a = pts[vi];
                        const b = pts[next];
                        const ua = ups[vi];
                        const ub = ups[next];
                        const ex = b[0] - a[0];
                        const ey = b[1] - a[1];
                        const ez = b[2] - a[2];
                        const mx = ua[0] + ub[0];
                        const my = ua[1] + ub[1];
                        const mz = ua[2] + ub[2];
                        // outer CCW → edge × up 指向外侧；hole CW → 指向庭院内（建筑外侧）
                        let nx = ey * mz - ez * my;
                        let ny = ez * mx - ex * mz;
                        let nz = ex * my - ey * mx;
                        const nLen = Math.hypot(nx, ny, nz);
                        if (nLen < 1e-8) continue;
                        nx /= nLen; ny /= nLen; nz /= nLen;

                        const i0 = pushVertex(a[0], a[1], a[2], nx, ny, nz, ua[0], ua[1], ua[2], 0, fi, 2);
                        const i1 = pushVertex(b[0], b[1], b[2], nx, ny, nz, ub[0], ub[1], ub[2], 0, fi, 2);
                        const i2 = pushVertex(b[0], b[1], b[2], nx, ny, nz, ub[0], ub[1], ub[2], height, fi, 1);
                        const i3 = pushVertex(a[0], a[1], a[2], nx, ny, nz, ua[0], ua[1], ua[2], height, fi, 1);
                        indicesArr.push(i0, i1, i2, i0, i2, i3);
                    }
                }
            }
        });

        if (Number.isFinite(fMinLng)) {
            const bi = fi * 4;
            featureBounds[bi] = fMinLng;
            featureBounds[bi + 1] = fMinLat;
            featureBounds[bi + 2] = fMaxLng;
            featureBounds[bi + 3] = fMaxLat;
            const ci = fi * 2;
            featureCentroids[ci] = centroidCount > 0 ? centroidSumLng / centroidCount : (fMinLng + fMaxLng) * 0.5;
            featureCentroids[ci + 1] = centroidCount > 0 ? centroidSumLat / centroidCount : (fMinLat + fMaxLat) * 0.5;
        }
    }

    return {
        positions: new Float64Array(positionsArr),
        normals: new Float32Array(normalsArr),
        upDirs: new Float32Array(upDirsArr),
        extrudeHeights: new Float32Array(heightsArr),
        baseHeights: new Float32Array(baseHeightsArr),
        colors: new Uint8Array(colorsArr),
        featureIndices: new Float32Array(featureIndicesArr),
        vertexFlags: new Uint8Array(vertexFlagsArr),
        featureExtrudeHeights,
        featureCentroids,
        featureBounds,
        indices: vertexCount > 65535 ? new Uint32Array(indicesArr) : new Uint16Array(indicesArr),
        vertexCount,
        triangleCount: Math.floor(indicesArr.length / 3),
        polygonCount,
        extrudedCount,
        bounds: Number.isFinite(minLng) ? { minLng, minLat, maxLng, maxLat } : null,
    };
}

/** O(V) 原地写入逐栋地形高程：flag=2 立面底边写入 skirtBottoms，其余写入 baseHeights。 */
export function applyPerFeatureBaseHeights(
    data: ExtrudedBuildingGeometryData,
    baseHeights: Float32Array,
    skirtBottoms: Float32Array,
): void {
    const out = data.baseHeights;
    const flags = data.vertexFlags;
    const fidx = data.featureIndices;
    const len = data.vertexCount;
    for (let v = 0; v < len; v += 1) {
        const fi = fidx[v];
        const raw = flags[v] === 2 ? skirtBottoms[fi] : baseHeights[fi];
        out[v] = Number.isFinite(raw) ? raw : 0;
    }
}

/** O(V) 原地写入逐栋顶点颜色 RGBA；featureColors 为 null 时重置全白交由 u_color 控色。 */
export function applyPerFeatureColors(
    data: ExtrudedBuildingGeometryData,
    featureColors: Uint8Array | null,
): void {
    const out = data.colors;
    if (!featureColors) {
        out.fill(255);
        return;
    }
    const fidx = data.featureIndices;
    const len = data.vertexCount;
    const maxFeat = Math.floor(featureColors.length / 4);
    for (let v = 0; v < len; v += 1) {
        const fi = fidx[v];
        const oi = v * 4;
        if (fi >= 0 && fi < maxFeat) {
            const ci = fi * 4;
            out[oi] = featureColors[ci];
            out[oi + 1] = featureColors[ci + 1];
            out[oi + 2] = featureColors[ci + 2];
            out[oi + 3] = featureColors[ci + 3];
        } else {
            out[oi] = 255;
            out[oi + 1] = 255;
            out[oi + 2] = 255;
            out[oi + 3] = 255;
        }
    }
}
