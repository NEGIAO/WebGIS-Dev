/**
 * 天地图建筑面跨瓦片拓扑融合（复刻 `tdtBuildingTopology` 公共契约）。
 *
 * 复用共享平面几何内核 `topology/{planarRing,planarBoolean}`：
 * - 单瓦片环裁剪走 SoS 多环半平面裁剪，先清洗 180° 毛刺与自相交再按记录装配孔洞；
 * - 跨瓦片同 `elemid` 面在全局整数格网做规范化去重、接缝/接触判定与孔感知 Union；
 * - 面积守恒校验失败时安全回退为各独立合法多边形，绝不扁平化丢洞；
 * - 输出标准 CRS84 与 RFC 7946 绕向（CCW 外环、CW 内洞、单次闭合）。
 */

import {
    AREA_EPS,
    GEOM_EPS,
    canonicalPolyKey,
    nestRingsToPolygons,
    normalizeWgsPolygons,
    polysNetArea,
    polygonsStrictlyOverlap,
    polygonsTouchOrOverlap,
    type Point2D,
    type PolygonRings,
    type Ring,
} from './topology/planarRing';
import {
    cleanRingToPolygons,
    clipRingToRectMulti as coreClipRingToRectMulti,
    unionPolygons,
    unionRings as coreUnionRings,
} from './topology/planarBoolean';

const EXTENT = 4096;
const SEAM_EPS = 2;

/** 瓦片局部环 → 全局整数格网环。 */
function globalRing(ring: Ring, tx: number, ty: number): Ring {
    return ring.map(([x, y]): Point2D => [
        Math.round(tx * EXTENT + x),
        Math.round(ty * EXTENT + y),
    ]);
}

/** 全局整数格网点 → WGS-84 经纬度。 */
function globalTileToLngLat(x: number, y: number, zoom: number): Point2D {
    const n = 2 ** zoom;
    const gx = x / EXTENT;
    const gy = y / EXTENT;
    return [
        (gx / n) * 360 - 180,
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI,
    ];
}

function touchesTileSeam(ring: Ring): boolean {
    return ring.some(
        ([x, y]) =>
            x <= SEAM_EPS ||
            x >= EXTENT - SEAM_EPS ||
            y <= SEAM_EPS ||
            y >= EXTENT - SEAM_EPS,
    );
}

/** 面裁剪到任意矩形（返回多个闭合环）。 */
function clipRingToRectMulti(
    ring: Ring,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
): Ring[] {
    return coreClipRingToRectMulti(ring, x0, y0, x1, y1, GEOM_EPS, AREA_EPS);
}

/** 面裁剪到任意矩形（返回多个环）。`clipRingToTile` 为其 [0,4096] 特例。 */
function clipRingToRect(ring: Ring, x0: number, y0: number, x1: number, y1: number): Ring[] {
    return clipRingToRectMulti(ring, x0, y0, x1, y1);
}

/** 面裁剪到瓦片核心 [0,4096]（返回多个环）。 */
function clipRingToTile(ring: Ring): Ring[] {
    return clipRingToRectMulti(ring, 0, 0, EXTENT, EXTENT);
}

/** 兼容导出：一组环的孔感知 Union。 */
function unionRings(rings: Ring[]): Ring[] {
    return coreUnionRings(rings, GEOM_EPS, AREA_EPS);
}

interface TdtBuildingRecord {
    id: string | number;
    rings?: Ring[];
    tx: number;
    ty: number;
    zoom: number;
    h?: number | null;
    floors?: number | string | null;
    A6?: string | number | null;
    name?: string | null;
}

interface TdtBuildingGroup {
    polys: PolygonRings[];
    seenKeys: Set<string>;
    tileKeys: Set<string>;
    touchesSeam: boolean;
    zoom: number;
    height: number | null | undefined;
    floors: number | string | null | undefined;
    A6: string | number | null | undefined;
    name: string | null | undefined;
}

/** Merge decoded CE fragments by elemid, Union seam-crossing or touching multi-tile groups. */
export function mergeTdtBuildings(records: TdtBuildingRecord[]) {
    const groups = new Map<string | number, TdtBuildingGroup>();
    for (const record of records) {
        if (!groups.has(record.id)) {
            groups.set(record.id, {
                polys: [],
                seenKeys: new Set<string>(),
                tileKeys: new Set<string>(),
                touchesSeam: false,
                zoom: record.zoom,
                height: record.h,
                floors: record.floors,
                A6: record.A6,
                name: record.name,
            });
        }
        const group = groups.get(record.id)!;
        const recordRings: Ring[] = [];
        for (const ring of record.rings || []) {
            for (const clipped of clipRingToTile(ring)) {
                if (clipped.length < 4) continue;
                if (touchesTileSeam(clipped)) group.touchesSeam = true;
                for (const p of cleanRingToPolygons(clipped, GEOM_EPS, AREA_EPS)) {
                    for (const rr of p) recordRings.push(rr);
                }
            }
        }
        if (recordRings.length) {
            const tileKey = `${record.tx},${record.ty},${record.zoom}`;
            const nestedPolys = nestRingsToPolygons(recordRings, GEOM_EPS, AREA_EPS);
            for (const poly of nestedPolys) {
                const gPoly: PolygonRings = poly.map((r) => globalRing(r, record.tx, record.ty));
                const k = canonicalPolyKey(gPoly, GEOM_EPS, 1);
                if (!k || group.seenKeys.has(k)) continue;
                group.seenKeys.add(k);
                group.polys.push(gPoly);
                group.tileKeys.add(tileKey);
            }
        }
        if (group.height == null && record.h != null) group.height = record.h;
        if (group.floors == null && record.floors != null) group.floors = record.floors;
        if (group.A6 == null && record.A6 != null) group.A6 = record.A6;
        if (!group.name && record.name) group.name = record.name;
    }

    const features = [];
    for (const [id, group] of groups) {
        if (!group.polys.length) continue;
        let hasPairTouch = false;
        let hasOverlap = false;
        if (group.polys.length > 1) {
            for (let i = 0; i < group.polys.length; i += 1) {
                for (let j = i + 1; j < group.polys.length; j += 1) {
                    if (!hasPairTouch && polygonsTouchOrOverlap(group.polys[i], group.polys[j], GEOM_EPS)) {
                        hasPairTouch = true;
                    }
                    if (!hasOverlap && polygonsStrictlyOverlap(group.polys[i], group.polys[j], GEOM_EPS)) {
                        hasOverlap = true;
                    }
                    if (hasPairTouch && hasOverlap) break;
                }
                if (hasPairTouch && hasOverlap) break;
            }
        }
        const needsUnion =
            group.polys.length > 1 &&
            ((group.tileKeys.size > 1 && group.touchesSeam) || hasPairTouch);

        let mergedPolys = group.polys;
        if (needsUnion) {
            const areas = group.polys.map((p) => polysNetArea([p]));
            const sumArea = areas.reduce((s, a) => s + a, 0);
            const maxArea = Math.max(...areas);
            const minExpected = hasOverlap ? maxArea * 0.99 - 1 : sumArea * 0.99 - 1;
            try {
                const u = unionPolygons(group.polys, GEOM_EPS, AREA_EPS);
                const uArea = polysNetArea(u);
                if (u.length && uArea >= minExpected && uArea <= sumArea * 1.01 + 1) {
                    mergedPolys = u;
                }
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                console.error(`建筑 ${id} Union 失败: ${msg}`);
            }
        }

        const wgsPolys = normalizeWgsPolygons(
            mergedPolys.map((poly) =>
                poly.map((r) => r.map(([x, y]) => globalTileToLngLat(x, y, group.zoom))),
            ),
        );
        if (!wgsPolys.length) continue;

        const properties: {
            elemid: string | number;
            A6?: string | number;
            floors?: number;
            height_m?: number;
            name?: string;
        } = { elemid: id };
        if (group.height != null && group.height > 0) properties.height_m = group.height;
        if (group.floors != null) properties.floors = Number(group.floors);
        if (group.A6 != null) properties.A6 = group.A6;
        if (group.name) properties.name = group.name;

        features.push({
            type: 'Feature',
            properties,
            geometry: {
                type: wgsPolys.length > 1 ? 'MultiPolygon' : 'Polygon',
                coordinates: wgsPolys.length > 1 ? wgsPolys : wgsPolys[0],
            },
        });
    }
    return {
        type: 'FeatureCollection',
        crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
        features,
    };
}

export { clipRingToTile, clipRingToRect, clipRingToRectMulti, unionRings };
