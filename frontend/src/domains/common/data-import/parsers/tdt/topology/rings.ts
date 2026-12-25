/**
 * 天地图环嵌套、同 id 面合并与洞感知残余重叠审计。
 *
 * 复用共享平面几何内核 `../../topology/{planarRing,planarBoolean}`：
 * - `nestRings` 严格按面积降序与扫描线内点执行任意层嵌套；
 * - `mergeIdPolygons` 先逐记录清洗与孔洞嵌套，再在全局整数格网规范化去重、
 *   判定接缝或接触/重叠后执行孔感知 Union 与净面积守恒校验，失败时保留各自合法多边形；
 * - `auditResidualOverlap` 覆盖顶点、边中点及十字交叉（`+` 形）严格重叠判定。
 */

import { clipRingToTile } from '../../tdtBuildingTopology';
import {
    AREA_EPS,
    GEOM_EPS,
    WGS_AREA_EPS,
    WGS_EPS,
    allInsideOrOnPoly,
    bboxHit,
    canonicalPolyKey,
    distSeg as coreDistSeg,
    distToRing,
    insideOrOnPoly,
    nestRingsToPolygons,
    normalizeWgsPolygons,
    polysNetArea,
    polygonsStrictlyOverlap,
    polygonsTouchOrOverlap,
    ringBBox,
    strictlyInsidePoly,
    type Point2D,
    type PolygonRings,
    type Ring,
} from '../../topology/planarRing';
import { cleanRingToPolygons, unionPolygons } from '../../topology/planarBoolean';
import { globalRing, globalTileToLngLat, samePoint, touchesTileSeam } from './geometry';

export function nestRings(coords: any[], eps = WGS_EPS, areaEps = WGS_AREA_EPS) {
    return nestRingsToPolygons(coords as Ring[], eps, areaEps);
}

/** 同 id 面合并：核心裁剪 → 逐记录清洗与洞嵌套 → 全局规范去重 → 条件 Union → 守恒回退 → RFC 7946 输出。 */
export function mergeIdPolygons(records: any[], opt: any) {
    const groups = new Map<string, any>();
    for (const r of records) {
        if (!groups.has(r.id)) {
            groups.set(r.id, {
                polys: [] as PolygonRings[],
                seenKeys: new Set<string>(),
                tileKeys: new Set<string>(),
                seam: false,
                partial: false,
                zoom: r.zoom,
                filled: false,
                extra: null as any,
            });
        }
        const g = groups.get(r.id);
        if (r.partial) g.partial = true;

        const recordRings: Ring[] = [];
        for (const ring of r.rings || []) {
            const closed: Ring =
                ring.length >= 3 && !samePoint(ring[0], ring[ring.length - 1])
                    ? [...ring, ring[0]]
                    : ring.slice();
            for (const clipped of clipRingToTile(closed)) {
                if (clipped.length < 4) continue;
                if (touchesTileSeam(clipped)) g.seam = true;
                for (const poly of cleanRingToPolygons(clipped as Ring, GEOM_EPS, AREA_EPS)) {
                    for (const rr of poly) recordRings.push(rr);
                }
            }
        }
        if (recordRings.length) {
            const tk = `${r.tx},${r.ty},${r.zoom}`;
            for (const poly of nestRingsToPolygons(recordRings, GEOM_EPS, AREA_EPS)) {
                const gPoly: PolygonRings = poly.map((rr) => globalRing(rr, r.tx, r.ty) as Ring);
                const key = canonicalPolyKey(gPoly, GEOM_EPS, 1);
                if (!key || g.seenKeys.has(key)) continue;
                g.seenKeys.add(key);
                g.polys.push(gPoly);
                g.tileKeys.add(tk);
            }
        }
        if (!g.filled) {
            g.extra = { ...(r.extra || {}) };
            g.filled = true;
        } else if (opt.fillExtra) {
            opt.fillExtra(g.extra, r.extra || {});
        }
    }

    const features: any[] = [];
    let unionCount = 0;
    let fallbackCount = 0;
    for (const [id, group] of groups) {
        if (!group.polys.length) continue;
        const zoom = group.zoom;
        const uniquePolys: PolygonRings[] = group.polys;
        let hasTouch = false;
        let hasOverlap = false;
        if (uniquePolys.length > 1) {
            for (let i = 0; i < uniquePolys.length; i += 1) {
                for (let j = i + 1; j < uniquePolys.length; j += 1) {
                    if (!hasTouch && polygonsTouchOrOverlap(uniquePolys[i], uniquePolys[j], GEOM_EPS)) {
                        hasTouch = true;
                    }
                    if (!hasOverlap && polygonsStrictlyOverlap(uniquePolys[i], uniquePolys[j], GEOM_EPS)) {
                        hasOverlap = true;
                    }
                    if (hasTouch && hasOverlap) break;
                }
                if (hasTouch && hasOverlap) break;
            }
        }
        const needsUnion =
            uniquePolys.length > 1 && ((group.tileKeys.size > 1 && group.seam) || hasTouch);

        let merged: PolygonRings[] = uniquePolys;
        let mergedFlag = false;
        if (needsUnion) {
            const areas = uniquePolys.map((p) => polysNetArea([p]));
            const sumArea = areas.reduce((s, a) => s + a, 0);
            const maxArea = Math.max(...areas);
            const minExpected = hasOverlap ? maxArea * 0.99 - 1 : sumArea * 0.99 - 1;
            try {
                const u = unionPolygons(uniquePolys, GEOM_EPS, AREA_EPS);
                const uArea = polysNetArea(u);
                if (u.length && uArea >= minExpected && uArea <= sumArea * 1.01 + 1) {
                    merged = u;
                    mergedFlag = true;
                    unionCount += 1;
                } else {
                    fallbackCount += 1;
                }
            } catch {
                fallbackCount += 1;
            }
        }

        const wgsPolys = normalizeWgsPolygons(
            merged.map((poly) =>
                poly.map((r) => r.map(([x, y]) => globalTileToLngLat(x, y, zoom) as Point2D)),
            ),
        );
        if (!wgsPolys.length) continue;

        const properties = { [opt.idProp]: id, ...opt.props(group.extra || {}) };
        if (mergedFlag) properties._seam_merged = 1;
        if (group.partial) properties._geom_partial = 1;
        features.push({
            type: 'Feature',
            properties,
            geometry:
                wgsPolys.length > 1
                    ? { type: 'MultiPolygon', coordinates: wgsPolys }
                    : { type: 'Polygon', coordinates: wgsPolys[0] },
        });
    }
    return { features, unionCount, fallbackCount };
}

/* ---------- 残余重叠审计（洞感知 + 十字交叉边检测） ---------- */

export function distSeg(p: number[], a: number[], b: number[]) {
    return coreDistSeg(p as Point2D, a as Point2D, b as Point2D);
}

export function strictlyInsideRings(polyRings: number[][][], pt: number[]) {
    return strictlyInsidePoly(polyRings as PolygonRings, pt as Point2D, 1e-9);
}

export function polyBbox(ring: any) {
    return ringBBox(ring as Ring);
}

export function distToRings(ring: number[][], pt: number[]) {
    return distToRing(ring as Ring, pt as Point2D);
}

export function insideOrOnRings(polyRings: number[][][], pt: number[]) {
    return insideOrOnPoly(polyRings as PolygonRings, pt as Point2D, 1e-9);
}

export function allInsideOrOnRings(srcRings: number[][][], dstRings: number[][][]) {
    return allInsideOrOnPoly(srcRings as PolygonRings, dstRings as PolygonRings, 1e-9);
}

/**
 * 残余严格重叠审计：两两存在正面积重叠（含十字交叉边）才打标 `_topo_review`（不改几何）。
 * `opt.allowContainment=true` 时跳过纯包含关系（如 AP 行政区划父子层级）。
 */
export function auditResidualOverlap(features: any[], opt: any = {}) {
    const polys: Array<{ rings: PolygonRings; idx: number; bb: [number, number, number, number] }> = [];
    features.forEach((f, idx) => {
        if (!f.geometry) return;
        const gs =
            f.geometry.type === 'Polygon'
                ? [f.geometry.coordinates]
                : f.geometry.type === 'MultiPolygon'
                    ? f.geometry.coordinates
                    : null;
        if (!gs) return;
        for (const poly of gs) {
            if (poly && poly.length) {
                polys.push({ rings: poly as PolygonRings, idx, bb: ringBBox(poly[0] as Ring) });
            }
        }
    });
    polys.sort((a, b) => a.bb[0] - b.bb[0]);
    const flag = new Set<number>();
    for (let i = 0; i < polys.length; i += 1) {
        const A = polys[i];
        for (let j = i + 1; j < polys.length; j += 1) {
            const B = polys[j];
            if (B.bb[0] > A.bb[2]) break;
            if (A.idx === B.idx) continue;
            if (!bboxHit(A.bb, B.bb, 0)) continue;
            if (!polygonsStrictlyOverlap(A.rings, B.rings, 1e-9)) continue;
            if (
                opt.allowContainment &&
                (allInsideOrOnPoly(A.rings, B.rings, 1e-9) ||
                    allInsideOrOnPoly(B.rings, A.rings, 1e-9))
            ) {
                continue;
            }
            flag.add(A.idx);
            flag.add(B.idx);
        }
    }
    for (const idx of flag) features[idx].properties._topo_review = 1;
    return flag.size;
}
