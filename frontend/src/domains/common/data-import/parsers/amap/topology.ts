/**
 * 高德全局整数格网 `(R, N)` 拓扑引擎（与 `amap_vector_fetch.mjs` 对齐）。
 *
 * 复用共享平面几何内核 `../topology/{planarRing,planarBoolean}`：
 * - `emitAmapGeoJsonFeature`：一次性转 WGS-84 并执行 RFC 7946 绕向与单次闭合；
 * - `dedupAmapIntFeatures`：点/线/面整数域规范化去重（起点与绕向无关）；
 * - `stitchAmapBuildings`：跨瓦片 z15 建筑接缝边缘匹配与孔感知 Union 缝合（面积守恒校验）；
 * - `dedupNearAmapBuildings`：跨瓦片同高高 IoU (≥0.80) 近重复建筑去重；
 * - `dedupAmapRegionLod`：多 LOD 区域面去重（严格按 `region_class|mainKey|subKey` 分组）；
 * - `stitchAmapRegions`：区域面跨瓦片接缝缝合（严格按 `region_class|mainKey|subKey|drawOrder` 分组）；
 * - `auditAmapPolygons`：非破坏性严格重叠审计（含十字交叉边检测）。
 */

import { globalIntToWgs84, type AmapTileBoundsInt } from './coords';
import {
    AREA_EPS,
    GEOM_EPS,
    bboxHit,
    canonicalPolyKey,
    normalizeWgsPolygons,
    polyVertexCount,
    polysBBox,
    polysNetArea,
    polygonsStrictlyOverlap,
    ringBBox,
    type Point2D,
    type PolygonRings,
} from '../topology/planarRing';
import { intersectPolygons, unionPolygons } from '../topology/planarBoolean';

export interface SeamEdge {
    axis: 'x' | 'y';
    val: number;
    lo: number;
    hi: number;
    side: 'W' | 'E' | 'S' | 'N';
}

export interface AmapIntPointFeature {
    kind: 'point';
    point: Point2D;
    sw0?: number;
    properties: Record<string, any>;
}

export interface AmapIntLineFeature {
    kind: 'line';
    line: Point2D[];
    sw0?: number;
    properties: Record<string, any>;
}

export interface AmapIntPolygonFeature {
    kind: 'polygon';
    polys: PolygonRings[];
    sw0?: number;
    bounds?: AmapTileBoundsInt | null;
    seamEdges?: SeamEdge[];
    properties: Record<string, any>;
}

export type AmapIntFeature = AmapIntPointFeature | AmapIntLineFeature | AmapIntPolygonFeature;

export interface AmapLayerTopoStats {
    in: number;
    out: number;
    dedup: number;
    seam_union: number;
    near_dedup: number;
    lod_dedup: number;
    fallback: number;
    review: number;
    overlap: number;
}

/** 提取落在瓦片四条接缝边上的边缘线段（容差 tol 用于跨分辨率匹配）。 */
export function extractSeamEdges(
    polys: PolygonRings[],
    b: AmapTileBoundsInt | null | undefined,
    tol = 0,
): SeamEdge[] {
    const edges: SeamEdge[] = [];
    if (!b) return edges;
    for (const poly of polys) {
        if (!poly.length) continue;
        const r = poly[0];
        const n = r.length;
        for (let i = 0; i < n; i += 1) {
            const ga = r[i];
            const gb = r[(i + 1) % n];
            if (ga[0] === gb[0] && ga[1] === gb[1]) continue;
            if (Math.abs(ga[0] - b.minR) <= tol && Math.abs(gb[0] - b.minR) <= tol && ga[1] !== gb[1]) {
                edges.push({ axis: 'x', val: ga[0], lo: Math.min(ga[1], gb[1]), hi: Math.max(ga[1], gb[1]), side: 'W' });
            } else if (Math.abs(ga[0] - b.maxR) <= tol && Math.abs(gb[0] - b.maxR) <= tol && ga[1] !== gb[1]) {
                edges.push({ axis: 'x', val: ga[0], lo: Math.min(ga[1], gb[1]), hi: Math.max(ga[1], gb[1]), side: 'E' });
            }
            if (Math.abs(ga[1] - b.minN) <= tol && Math.abs(gb[1] - b.minN) <= tol && ga[0] !== gb[0]) {
                edges.push({ axis: 'y', val: ga[1], lo: Math.min(ga[0], gb[0]), hi: Math.max(ga[0], gb[0]), side: 'S' });
            } else if (Math.abs(ga[1] - b.maxN) <= tol && Math.abs(gb[1] - b.maxN) <= tol && ga[0] !== gb[0]) {
                edges.push({ axis: 'y', val: ga[1], lo: Math.min(ga[0], gb[0]), hi: Math.max(ga[0], gb[0]), side: 'N' });
            }
        }
    }
    return edges;
}

/**
 * 精简高德要素导出属性（每层严格只保留 1 个核心属性以加快解析与避免干扰 3D 高度专题）：
 * - `building` 仅保留 `{ height_m }`（绝不包含 BUILDING_USAGE_FIELD_KEYS）；
 * - `poi` / `road` / `region` / `transit` 仅保留 `{ render_cls }`。
 */
export function slimAmapProperties(properties: Record<string, any> | undefined): Record<string, any> {
    if (!properties) return {};
    if (properties.layer === 'building') {
        const h = properties.height_m ?? properties.mainBuildingHeight;
        return h != null ? { height_m: h } : {};
    }
    return properties.render_cls ? { render_cls: properties.render_cls } : {};
}

/** 整数域要素一次性转 WGS-84 GeoJSON（面要素执行 RFC 7946 绕向与单次闭合，属性经 slimAmapProperties 精简）。 */
export function emitAmapGeoJsonFeature(rec: AmapIntFeature): any | null {
    const sw0 = rec.sw0 ?? 0;
    const properties = slimAmapProperties(rec.properties);
    if (rec.kind === 'point') {
        return {
            type: 'Feature',
            properties,
            geometry: { type: 'Point', coordinates: globalIntToWgs84(rec.point[0], rec.point[1], sw0) },
        };
    }
    if (rec.kind === 'line') {
        if (rec.line.length < 2) return null;
        return {
            type: 'Feature',
            properties,
            geometry: {
                type: 'LineString',
                coordinates: rec.line.map(([r, n]) => globalIntToWgs84(r, n, sw0)),
            },
        };
    }
    const wgsPolys = normalizeWgsPolygons(
        rec.polys.map((poly) =>
            poly.map((ring) => ring.map(([r, n]): Point2D => globalIntToWgs84(r, n, sw0))),
        ),
    );
    if (!wgsPolys.length) return null;
    return {
        type: 'Feature',
        properties,
        geometry:
            wgsPolys.length > 1
                ? { type: 'MultiPolygon', coordinates: wgsPolys }
                : { type: 'Polygon', coordinates: wgsPolys[0] },
    };
}

/** 全局整数 `(R, N)` 规范化去重（精简单属性模式下点/线/面均走 O(1) Set 指纹去重）。 */
export function dedupAmapIntFeatures(
    recs: AmapIntFeature[],
): { features: AmapIntFeature[]; dedup: number } {
    const seen = new Set<string>();
    const uniq: AmapIntFeature[] = [];
    let dedup = 0;
    for (const rec of recs) {
        const p = rec.properties;
        if (rec.kind === 'point') {
            const k = `P|${p.layer}|${p.mainKey ?? ''}|${p.subKey ?? ''}|${p.uid ?? ''}|${rec.point[0]},${rec.point[1]}`;
            if (seen.has(k)) {
                dedup += 1;
                continue;
            }
            seen.add(k);
            uniq.push(rec);
        } else if (rec.kind === 'line') {
            const fwd = rec.line.map((pt) => `${pt[0]},${pt[1]}`).join(';');
            const rev = rec.line.slice().reverse().map((pt) => `${pt[0]},${pt[1]}`).join(';');
            const k = `L|${p.layer}|${p.mainKey ?? ''}|${p.subKey ?? ''}|${fwd < rev ? fwd : rev}`;
            if (seen.has(k)) {
                dedup += 1;
                continue;
            }
            seen.add(k);
            uniq.push(rec);
        } else {
            const gk = rec.polys
                .map((poly) => canonicalPolyKey(poly, GEOM_EPS, 1))
                .filter(Boolean)
                .sort()
                .join('#');
            const h = p.height_m ?? p.mainBuildingHeight ?? '';
            const k = `A|${p.layer}|${p.region_class ?? ''}|${p.mainKey ?? ''}|${p.subKey ?? ''}|${h}|${p.bz ?? ''}|${gk}`;
            if (seen.has(k)) {
                dedup += 1;
                continue;
            }
            seen.add(k);
            uniq.push(rec);
        }
    }
    return { features: uniq, dedup };
}

const heightOf = (p: Record<string, any>) => p.height_m ?? p.mainBuildingHeight ?? null;

/** 建筑接缝缝合：异瓦、同高、同 subKey、相向接缝边重合 (≤2) 时执行孔感知 Union。 */
export function stitchAmapBuildings(
    recs: AmapIntPolygonFeature[],
): { features: AmapIntPolygonFeature[]; seamUnion: number; fallback: number } {
    const n = recs.length;
    if (n <= 1) return { features: recs, seamUnion: 0, fallback: 0 };
    const par = recs.map((_, i) => i);
    const find = (a: number): number => (par[a] === a ? a : (par[a] = find(par[a])));
    const edgesList = recs.map((r) => r.seamEdges || extractSeamEdges(r.polys, r.bounds, 0));
    const buckets = new Map<string, Array<{ idx: number; e: SeamEdge }>>();
    for (let i = 0; i < n; i += 1) {
        for (const e of edgesList[i]) {
            const bk = `${e.axis}:${Math.round(e.val / 2)}`;
            let list = buckets.get(bk);
            if (!list) {
                list = [];
                buckets.set(bk, list);
            }
            list.push({ idx: i, e });
        }
    }
    for (let i = 0; i < n; i += 1) {
        const pA = recs[i].properties;
        for (const ea of edgesList[i]) {
            const b0 = Math.round(ea.val / 2);
            for (let db = -1; db <= 1; db += 1) {
                const cands = buckets.get(`${ea.axis}:${b0 + db}`);
                if (!cands) continue;
                for (const { idx: j, e: eb } of cands) {
                    if (j <= i) continue;
                    const pB = recs[j].properties;
                    if (pA.layer_tile && pB.layer_tile && pA.layer_tile === pB.layer_tile) continue;
                    if (pA.tile && pB.tile && !pA.layer_tile && pA.tile === pB.tile) continue;
                    if (heightOf(pA) !== heightOf(pB)) continue;
                    if ((pA.subKey ?? null) !== (pB.subKey ?? null)) continue;
                    if (pA.bz && pB.bz && pA.bz !== pB.bz) continue;
                    if (ea.side === eb.side) continue;
                    if (
                        Math.abs(ea.val - eb.val) <= 2 &&
                        Math.abs(ea.lo - eb.lo) <= 2 &&
                        Math.abs(ea.hi - eb.hi) <= 2
                    ) {
                        par[find(i)] = find(j);
                    }
                }
            }
        }
    }

    const comps = new Map<number, number[]>();
    for (let i = 0; i < n; i += 1) {
        const rt = find(i);
        let list = comps.get(rt);
        if (!list) {
            list = [];
            comps.set(rt, list);
        }
        list.push(i);
    }

    const out: AmapIntPolygonFeature[] = [];
    let seamUnion = 0;
    let fallback = 0;
    for (const idxs of comps.values()) {
        if (idxs.length === 1) {
            out.push(recs[idxs[0]]);
            continue;
        }
        const inPolys = idxs.flatMap((i) => recs[i].polys);
        const sumNet = polysNetArea(inPolys);
        let merged: PolygonRings[] | null = null;
        try {
            const u = unionPolygons(inPolys, GEOM_EPS, AREA_EPS);
            const outNet = polysNetArea(u);
            if (u.length && outNet >= sumNet * 0.99 - 10 && outNet <= sumNet * 1.01 + 10) {
                merged = u;
            }
        } catch {
            merged = null;
        }
        if (!merged) {
            fallback += 1;
            for (const i of idxs) out.push(recs[i]);
            continue;
        }
        seamUnion += 1;
        const base = recs[idxs[0]];
        const props: Record<string, any> = { ...base.properties };
        for (const i of idxs) {
            const p = recs[i].properties;
            if (!props.bz && p.bz) props.bz = p.bz;
            if (!props.name && p.name) props.name = p.name;
            if (!props.name_en && p.name_en) props.name_en = p.name_en;
            if (props.uid == null && p.uid != null) props.uid = p.uid;
        }
        out.push({ ...base, polys: merged, properties: props });
    }
    return { features: out, seamUnion, fallback };
}

/** 跨瓦片同高高 IoU (≥0.80) 近重复建筑去重，保留顶点数更多的版本。 */
export function dedupNearAmapBuildings(
    recs: AmapIntPolygonFeature[],
): { features: AmapIntPolygonFeature[]; nearDedup: number } {
    const n = recs.length;
    if (n <= 1) return { features: recs, nearDedup: 0 };
    const bbs = recs.map((r) => polysBBox(r.polys));
    const areas = recs.map((r) => polysNetArea(r.polys));
    const par = recs.map((_, i) => i);
    const find = (a: number): number => (par[a] === a ? a : (par[a] = find(par[a])));
    const order = recs.map((_, i) => i).sort((a, b) => bbs[a][0] - bbs[b][0]);
    for (let a = 0; a < n; a += 1) {
        const i = order[a];
        for (let b = a + 1; b < n; b += 1) {
            const j = order[b];
            if (bbs[j][0] > bbs[i][2]) break;
            const pA = recs[i].properties;
            const pB = recs[j].properties;
            if (pA.layer_tile && pB.layer_tile && pA.layer_tile === pB.layer_tile) continue;
            if (pA.tile && pB.tile && !pA.layer_tile && pA.tile === pB.tile) continue;
            if (heightOf(pA) !== heightOf(pB)) continue;
            if (!bboxHit(bbs[i], bbs[j], 0)) continue;
            const ox0 = Math.max(bbs[i][0], bbs[j][0]);
            const ox1 = Math.min(bbs[i][2], bbs[j][2]);
            const oy0 = Math.max(bbs[i][1], bbs[j][1]);
            const oy1 = Math.min(bbs[i][3], bbs[j][3]);
            const bbOv = Math.max(0, ox1 - ox0) * Math.max(0, oy1 - oy0);
            if (bbOv <= 0) continue;
            const uLow = areas[i] + areas[j] - bbOv;
            if (uLow > 0 && bbOv / uLow < 0.8) continue;
            const ia = polysNetArea(intersectPolygons(recs[i].polys, recs[j].polys, GEOM_EPS, AREA_EPS));
            const ua = areas[i] + areas[j] - ia;
            if (ua > 0 && ia / ua >= 0.8) par[find(i)] = find(j);
        }
    }
    const comps = new Map<number, number[]>();
    for (let i = 0; i < n; i += 1) {
        const rt = find(i);
        let list = comps.get(rt);
        if (!list) {
            list = [];
            comps.set(rt, list);
        }
        list.push(i);
    }
    const out: AmapIntPolygonFeature[] = [];
    let nearDedup = 0;
    for (const idxs of comps.values()) {
        if (idxs.length === 1) {
            out.push(recs[idxs[0]]);
            continue;
        }
        idxs.sort(
            (a, b) =>
                polyVertexCount(recs[b].polys) - polyVertexCount(recs[a].polys) ||
                areas[b] - areas[a],
        );
        out.push(recs[idxs[0]]);
        nearDedup += idxs.length - 1;
    }
    return { features: out, nearDedup };
}

/** 区域面多 LOD 去重（按 `region_class|mainKey|subKey` 分组，防止跨类误删）。 */
export function dedupAmapRegionLod(
    recs: AmapIntPolygonFeature[],
): { features: AmapIntPolygonFeature[]; lodDedup: number } {
    const groups = new Map<string, number[]>();
    for (let i = 0; i < recs.length; i += 1) {
        const p = recs[i].properties;
        const k = `${p.region_class ?? ''}|${p.mainKey ?? ''}|${p.subKey ?? ''}`;
        let list = groups.get(k);
        if (!list) {
            list = [];
            groups.set(k, list);
        }
        list.push(i);
    }
    const dropped = new Set<number>();
    for (const idxs of groups.values()) {
        if (idxs.length <= 1) continue;
        const bbs = new Map(idxs.map((i) => [i, polysBBox(recs[i].polys)]));
        const areas = new Map(idxs.map((i) => [i, polysNetArea(recs[i].polys)]));
        const verts = new Map(idxs.map((i) => [i, polyVertexCount(recs[i].polys)]));
        const sorted = idxs.slice().sort((a, b) => bbs.get(a)![0] - bbs.get(b)![0]);
        for (let a = 0; a < sorted.length; a += 1) {
            const i = sorted[a];
            if (dropped.has(i)) continue;
            const bbI = bbs.get(i)!;
            for (let b = a + 1; b < sorted.length; b += 1) {
                const j = sorted[b];
                const bbJ = bbs.get(j)!;
                if (bbJ[0] > bbI[2]) break;
                if (dropped.has(j)) continue;
                const pI = recs[i].properties;
                const pJ = recs[j].properties;
                const mzI = pI.minZoom ?? -1;
                const mzJ = pJ.minZoom ?? -1;
                const rsI = pI.resolution ?? 12;
                const rsJ = pJ.resolution ?? 12;
                if (mzI === mzJ && rsI === rsJ) continue;
                if (!bboxHit(bbI, bbJ, 0)) continue;
                const aI = areas.get(i)!;
                const aJ = areas.get(j)!;
                if (aI <= 0 || aJ <= 0) continue;
                const ox0 = Math.max(bbI[0], bbJ[0]);
                const ox1 = Math.min(bbI[2], bbJ[2]);
                const oy0 = Math.max(bbI[1], bbJ[1]);
                const oy1 = Math.min(bbI[3], bbJ[3]);
                const bbOv = Math.max(0, ox1 - ox0) * Math.max(0, oy1 - oy0);
                if (bbOv <= 0) continue;
                const jFiner =
                    mzJ > mzI ||
                    (mzJ === mzI && rsJ > rsI) ||
                    (mzJ === mzI && rsJ === rsI && verts.get(j)! > verts.get(i)!);
                const coarser = jFiner ? i : j;
                const aCoarse = areas.get(coarser)!;
                const uLow = aI + aJ - bbOv;
                if (bbOv / aCoarse < 0.85 && (uLow <= 0 || bbOv / uLow < 0.65)) continue;
                const ia = polysNetArea(intersectPolygons(recs[i].polys, recs[j].polys, GEOM_EPS, AREA_EPS));
                const denom = aI + aJ - ia;
                const iou = denom > 0 ? ia / denom : 0;
                const coverCoarse = ia / aCoarse;
                if (iou >= 0.65 || coverCoarse >= 0.85) {
                    dropped.add(coarser);
                    if (coarser === i) break;
                }
            }
        }
    }
    return { features: recs.filter((_, i) => !dropped.has(i)), lodDedup: dropped.size };
}

/** 区域面跨瓦片接缝缝合（严格按 `region_class|mainKey|subKey|drawOrder` 分组）。 */
export function stitchAmapRegions(
    recs: AmapIntPolygonFeature[],
): { features: AmapIntPolygonFeature[]; seamUnion: number; fallback: number } {
    const groups = new Map<string, AmapIntPolygonFeature[]>();
    for (const r of recs) {
        const p = r.properties;
        const k = `${p.region_class ?? ''}|${p.mainKey ?? ''}|${p.subKey ?? ''}|${p.drawOrder ?? ''}`;
        let list = groups.get(k);
        if (!list) {
            list = [];
            groups.set(k, list);
        }
        list.push(r);
    }
    const out: AmapIntPolygonFeature[] = [];
    let seamUnion = 0;
    let fallback = 0;
    for (const g of groups.values()) {
        const n = g.length;
        if (n === 1) {
            out.push(g[0]);
            continue;
        }
        const par = g.map((_, i) => i);
        const find = (a: number): number => (par[a] === a ? a : (par[a] = find(par[a])));
        const edgesList = g.map((r) => r.seamEdges || extractSeamEdges(r.polys, r.bounds, 256));
        const buckets = new Map<string, Array<{ idx: number; e: SeamEdge }>>();
        for (let i = 0; i < n; i += 1) {
            for (const e of edgesList[i]) {
                const bk = `${e.axis}:${Math.round(e.val / 256)}`;
                let list = buckets.get(bk);
                if (!list) {
                    list = [];
                    buckets.set(bk, list);
                }
                list.push({ idx: i, e });
            }
        }
        for (let i = 0; i < n; i += 1) {
            for (const ea of edgesList[i]) {
                const b0 = Math.round(ea.val / 256);
                for (let db = -1; db <= 1; db += 1) {
                    const cands = buckets.get(`${ea.axis}:${b0 + db}`);
                    if (!cands) continue;
                    for (const { idx: j, e: eb } of cands) {
                        if (j <= i) continue;
                        const pI = g[i].properties;
                        const pJ = g[j].properties;
                        if (pI.layer_tile && pJ.layer_tile && pI.layer_tile === pJ.layer_tile) continue;
                        if (pI.tile && pJ.tile && !pI.layer_tile && pI.tile === pJ.tile) continue;
                        if (ea.side === eb.side) continue;
                        const ov = Math.min(ea.hi, eb.hi) - Math.max(ea.lo, eb.lo);
                        if (Math.abs(ea.val - eb.val) <= 256 && ov > 0) par[find(i)] = find(j);
                    }
                }
            }
        }
        const comps = new Map<number, number[]>();
        for (let i = 0; i < n; i += 1) {
            const rt = find(i);
            let list = comps.get(rt);
            if (!list) {
                list = [];
                comps.set(rt, list);
            }
            list.push(i);
        }
        for (const idxs of comps.values()) {
            if (idxs.length === 1) {
                out.push(g[idxs[0]]);
                continue;
            }
            const inPolys = idxs.flatMap((i) => g[i].polys);
            const sumNet = polysNetArea(inPolys);
            let merged: PolygonRings[] | null = null;
            if (polyVertexCount(inPolys) <= 20000) {
                try {
                    const u = unionPolygons(inPolys, GEOM_EPS, AREA_EPS);
                    const outNet = polysNetArea(u);
                    if (u.length && outNet >= sumNet * 0.99 - 100 && outNet <= sumNet * 1.01 + 100) {
                        merged = u;
                    }
                } catch {
                    merged = null;
                }
            }
            if (!merged) {
                fallback += 1;
                for (const i of idxs) out.push(g[i]);
                continue;
            }
            seamUnion += 1;
            const base = g[idxs[0]];
            out.push({ ...base, polys: merged });
        }
    }
    return { features: out, seamUnion, fallback };
}

/** 非破坏性严格重叠审计：建筑按同高/异高区分，区域按同样式/异样式区分。 */
export function auditAmapPolygons(
    recs: AmapIntFeature[],
    isBuilding: boolean,
): { review: number; overlap: number } {
    const items: Array<{ poly: PolygonRings; bb: [number, number, number, number]; idx: number }> = [];
    recs.forEach((r, idx) => {
        if (r.kind !== 'polygon') return;
        for (const poly of r.polys) {
            if (poly.length) items.push({ poly, bb: ringBBox(poly[0]), idx });
        }
    });
    items.sort((a, b) => a.bb[0] - b.bb[0]);
    const rev = new Set<number>();
    const ovl = new Set<number>();
    for (let i = 0; i < items.length; i += 1) {
        const A = items[i];
        for (let j = i + 1; j < items.length; j += 1) {
            const B = items[j];
            if (B.bb[0] > A.bb[2]) break;
            if (A.idx === B.idx) continue;
            if (!bboxHit(A.bb, B.bb, 0)) continue;
            if (!polygonsStrictlyOverlap(A.poly, B.poly, 1e-6)) continue;
            const pA = recs[A.idx].properties;
            const pB = recs[B.idx].properties;
            const isReview = isBuilding
                ? heightOf(pA) === heightOf(pB)
                : (pA.region_class ?? null) === (pB.region_class ?? null) &&
                  (pA.mainKey ?? null) === (pB.mainKey ?? null) &&
                  (pA.subKey ?? null) === (pB.subKey ?? null) &&
                  (pA.drawOrder ?? null) === (pB.drawOrder ?? null);
            const target = isReview ? rev : ovl;
            target.add(A.idx);
            target.add(B.idx);
        }
    }
    let taggedOverlap = 0;
    for (const idx of ovl) {
        if (!rev.has(idx)) taggedOverlap += 1;
    }
    return { review: rev.size, overlap: taggedOverlap };
}

/** 分层全局整数域拓扑编排入口（供五层全量抓取与老建筑单层抓取共用）。 */
export function processAmapLayerInt(
    layerCode: string,
    rawItems: AmapIntFeature[],
): { features: AmapIntFeature[]; stats: AmapLayerTopoStats } {
    const stats: AmapLayerTopoStats = {
        in: rawItems.length,
        out: 0,
        dedup: 0,
        seam_union: 0,
        near_dedup: 0,
        lod_dedup: 0,
        fallback: 0,
        review: 0,
        overlap: 0,
    };
    const d = dedupAmapIntFeatures(rawItems);
    stats.dedup = d.dedup;

    const isBuilding = layerCode === 'building';
    const isRegion = layerCode === 'region' || layerCode.startsWith('region_');
    let features = d.features;

    if (isBuilding) {
        const nonPolys = features.filter((f): f is AmapIntPointFeature | AmapIntLineFeature => f.kind !== 'polygon');
        let polys = features.filter((f): f is AmapIntPolygonFeature => f.kind === 'polygon');
        const st = stitchAmapBuildings(polys);
        polys = st.features;
        stats.seam_union = st.seamUnion;
        stats.fallback = st.fallback;
        const nd = dedupNearAmapBuildings(polys);
        polys = nd.features;
        stats.near_dedup = nd.nearDedup;
        features = [...nonPolys, ...polys];
        const au = auditAmapPolygons(features, true);
        stats.review = au.review;
        stats.overlap = au.overlap;
    } else if (isRegion) {
        const nonPolys = features.filter((f): f is AmapIntPointFeature | AmapIntLineFeature => f.kind !== 'polygon');
        let polys = features.filter((f): f is AmapIntPolygonFeature => f.kind === 'polygon');
        const ld = dedupAmapRegionLod(polys);
        polys = ld.features;
        stats.lod_dedup = ld.lodDedup;
        const st = stitchAmapRegions(polys);
        polys = st.features;
        stats.seam_union = st.seamUnion;
        stats.fallback = st.fallback;
        features = [...nonPolys, ...polys];
        const au = auditAmapPolygons(features, false);
        stats.review = au.review;
        stats.overlap = au.overlap;
    }
    stats.out = features.length;
    return { features, stats };
}
