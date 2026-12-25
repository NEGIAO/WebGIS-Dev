/**
 * 共享平面布尔运算与 SoS 多环半平面裁剪（零第三方依赖、纯 TypeScript）。
 *
 * 功能：基于局部原点平移与动态量化格网的精确平面布置（union / subtract / intersect / self_evenodd），
 *   消除传统奇偶 XOR 挖洞、1px 顶点碰撞和尖点反向转向错误；并提供基于 Simulation of Simplicity
 *   的凹环/多环矩形裁剪，避免 Sutherland-Hodgman 零宽桥自相交。
 */

import {
    AREA_EPS,
    GEOM_EPS,
    WGS_AREA_EPS,
    WGS_EPS,
    closeRing,
    insideUnionPolys,
    isRingSimple,
    nestRingsToPolygons,
    openRing,
    pointInRings,
    ringBBox,
    samePoint,
    sanitizeRing,
    splitRingCycles,
    type Bbox2D,
    type Point2D,
    type PolygonRings,
    type Ring,
} from './planarRing';

export type PlanarOpMode = 'union' | 'subtract' | 'intersect' | 'self_evenodd';

interface SegEntry {
    a: Point2D;
    b: Point2D;
    cuts: number[];
    x0: number;
    x1: number;
    y0: number;
    y1: number;
}

interface BoundaryEdge {
    a: Point2D;
    b: Point2D;
    ak: string;
    bk: string;
    used: boolean;
}

/** 计算两线段内部交叉与共线覆盖所需的切分参数 t ∈ (0, 1)。 */
export function segSplitParams(
    a: Point2D,
    b: Point2D,
    c: Point2D,
    d: Point2D,
    eps = GEOM_EPS,
): [number[], number[]] {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const lr = Math.hypot(rx, ry);
    const ls = Math.hypot(sx, sy);
    const ra: number[] = [];
    const rb: number[] = [];
    if (lr <= eps || ls <= eps) return [ra, rb];
    const qx = c[0] - a[0];
    const qy = c[1] - a[1];
    const den = rx * sy - ry * sx;
    const push = (arr: number[], v: number) => {
        if (v > 1e-9 && v < 1 - 1e-9) arr.push(v);
    };
    if (Math.abs(den) > 1e-10 * lr * ls) {
        const ta = (qx * sy - qy * sx) / den;
        const tb = (qx * ry - qy * rx) / den;
        if (ta >= -1e-9 && ta <= 1 + 1e-9 && tb >= -1e-9 && tb <= 1 + 1e-9) {
            push(ra, ta);
            push(rb, tb);
        }
        return [ra, rb];
    }
    if (Math.abs(qx * ry - qy * rx) > eps * lr) return [ra, rb];
    const rr = rx * rx + ry * ry;
    const ss = sx * sx + sy * sy;
    if (rr > eps * eps) {
        push(ra, ((c[0] - a[0]) * rx + (c[1] - a[1]) * ry) / rr);
        push(ra, ((d[0] - a[0]) * rx + (d[1] - a[1]) * ry) / rr);
    }
    if (ss > eps * eps) {
        push(rb, ((a[0] - c[0]) * sx + (a[1] - c[1]) * sy) / ss);
        push(rb, ((b[0] - c[0]) * sx + (b[1] - c[1]) * sy) / ss);
    }
    return [ra, rb];
}

/**
 * 局部原点平移 + 动态量化的孔感知平面布尔运算。
 */
export function planarOp(
    polysA: PolygonRings[],
    polysB: PolygonRings[] | null,
    mode: PlanarOpMode,
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    let ox = Infinity;
    let oy = Infinity;
    let mx = -Infinity;
    let my = -Infinity;
    const touchBounds = (r: Ring) => {
        for (const p of r) {
            if (p[0] < ox) ox = p[0];
            if (p[1] < oy) oy = p[1];
            if (p[0] > mx) mx = p[0];
            if (p[1] > my) my = p[1];
        }
    };
    const cleanList = (polys: PolygonRings[] | null): PolygonRings[] => {
        const out: PolygonRings[] = [];
        for (const poly of polys || []) {
            const cr: Ring[] = [];
            for (let ri = 0; ri < (poly?.length || 0); ri += 1) {
                const s = sanitizeRing(poly[ri], eps, mode === 'self_evenodd' ? 0 : areaEps);
                if (!s) {
                    if (ri === 0) {
                        cr.length = 0;
                        break;
                    }
                    continue;
                }
                touchBounds(s);
                cr.push(s);
            }
            if (cr.length) out.push(cr);
        }
        return out;
    };

    const cA = cleanList(polysA);
    const cB = mode === 'subtract' || mode === 'intersect' ? cleanList(polysB) : [];
    if (!cA.length) return [];
    if (mode === 'intersect' && !cB.length) return [];

    const span = Math.max(mx - ox, my - oy, eps > 0 ? eps * 1e4 : 1);
    const maxKeyQ = eps > 0 ? Math.min(1e9, Math.max(1e6, Math.round(0.01 / eps))) : 1e6;
    const keyQ = Math.min(maxKeyQ, Math.max(1e2, Math.floor(1e12 / span)));
    const shiftPoly = (poly: PolygonRings): PolygonRings =>
        poly.map((r) => openRing(r, eps).map((p): Point2D => [p[0] - ox, p[1] - oy]));
    const lA = cA.map(shiftPoly);
    const lB = cB.map(shiftPoly);
    const lABbs = lA.map((p) => ringBBox(p[0]));
    const lBBbs = lB.map((p) => ringBBox(p[0]));

    const source: SegEntry[] = [];
    const pushPolySegs = (poly: PolygonRings) => {
        for (const r of poly) {
            const n = r.length;
            for (let i = 0; i < n; i += 1) {
                const a = r[i];
                const b = r[(i + 1) % n];
                if (samePoint(a, b, eps)) continue;
                source.push({
                    a,
                    b,
                    cuts: [0, 1],
                    x0: Math.min(a[0], b[0]),
                    x1: Math.max(a[0], b[0]),
                    y0: Math.min(a[1], b[1]),
                    y1: Math.max(a[1], b[1]),
                });
            }
        }
    };
    for (const p of lA) pushPolySegs(p);
    for (const p of lB) pushPolySegs(p);
    if (!source.length) return [];

    source.sort((u, v) => u.x0 - v.x0);
    for (let l = 0; l < source.length; l += 1) {
        const sl = source[l];
        for (let r = l + 1; r < source.length; r += 1) {
            const sr = source[r];
            if (sr.x0 > sl.x1 + eps) break;
            if (sr.y1 < sl.y0 - eps || sr.y0 > sl.y1 + eps) continue;
            const [ca, cb] = segSplitParams(sl.a, sl.b, sr.a, sr.b, eps);
            if (ca.length) sl.cuts.push(...ca);
            if (cb.length) sr.cuts.push(...cb);
        }
    }

    const canonPts = new Map<string, Point2D>();
    const pKey = (p: Point2D): string => {
        const qx = Math.round(p[0] * keyQ);
        const qy = Math.round(p[1] * keyQ);
        const k = `${qx},${qy}`;
        const direct = canonPts.get(k);
        if (direct && samePoint(direct, p, eps)) return k;
        for (let dx = -1; dx <= 1; dx += 1) {
            for (let dy = -1; dy <= 1; dy += 1) {
                if (dx === 0 && dy === 0) continue;
                const nk = `${qx + dx},${qy + dy}`;
                const existing = canonPts.get(nk);
                if (existing && samePoint(existing, p, eps)) return nk;
            }
        }
        if (!direct) canonPts.set(k, p);
        return k;
    };
    const insideFn =
        mode === 'subtract'
            ? (pt: Point2D) => insideUnionPolys(lA, pt, lABbs) && !insideUnionPolys(lB, pt, lBBbs)
            : mode === 'intersect'
                ? (pt: Point2D) => insideUnionPolys(lA, pt, lABbs) && insideUnionPolys(lB, pt, lBBbs)
                : mode === 'self_evenodd'
                    ? (pt: Point2D) => pointInRings(lA[0], pt)
                    : (pt: Point2D) => insideUnionPolys(lA, pt, lABbs);

    const seenUndir = new Set<string>();
    const boundary: BoundaryEdge[] = [];
    for (const e of source) {
        e.cuts.sort((a, b) => a - b);
        const cuts = [e.cuts[0]];
        for (let i = 1; i < e.cuts.length; i += 1) {
            if (e.cuts[i] - cuts[cuts.length - 1] > 1e-9) cuts.push(e.cuts[i]);
        }
        for (let i = 0; i + 1 < cuts.length; i += 1) {
            const t0 = cuts[i];
            const t1 = cuts[i + 1];
            const a: Point2D = [e.a[0] + (e.b[0] - e.a[0]) * t0, e.a[1] + (e.b[1] - e.a[1]) * t0];
            const b: Point2D = [e.a[0] + (e.b[0] - e.a[0]) * t1, e.a[1] + (e.b[1] - e.a[1]) * t1];
            const ak = pKey(a);
            const bk = pKey(b);
            if (ak === bk) continue;
            const uk = ak < bk ? `${ak}|${bk}` : `${bk}|${ak}`;
            if (seenUndir.has(uk)) continue;
            seenUndir.add(uk);
            const ca = canonPts.get(ak)!;
            const cb = canonPts.get(bk)!;
            const dx = cb[0] - ca[0];
            const dy = cb[1] - ca[1];
            const len = Math.hypot(dx, dy);
            if (len <= eps) continue;
            const mid: Point2D = [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2];
            const d = Math.min(len * 0.01, Math.min(1e-3, Math.max(eps * 10, span * 1e-6)));
            const li = insideFn([mid[0] - (dy / len) * d, mid[1] + (dx / len) * d]);
            const ri = insideFn([mid[0] + (dy / len) * d, mid[1] - (dx / len) * d]);
            if (li === ri) continue;
            boundary.push(
                li
                    ? { a: ca, b: cb, ak, bk, used: false }
                    : { a: cb, b: ca, ak: bk, bk: ak, used: false },
            );
        }
    }

    const uniq = new Map<string, BoundaryEdge>();
    for (const e of boundary) {
        const f = `${e.ak}>${e.bk}`;
        const r = `${e.bk}>${e.ak}`;
        if (uniq.has(r)) uniq.delete(r);
        else if (!uniq.has(f)) uniq.set(f, e);
    }
    const edges = [...uniq.values()];
    const outgoing = new Map<string, BoundaryEdge[]>();
    for (const e of edges) {
        let bucket = outgoing.get(e.ak);
        if (!bucket) {
            bucket = [];
            outgoing.set(e.ak, bucket);
        }
        bucket.push(e);
    }

    // 紧右转（从入射反方向顺时针最小夹角），防止尖点捏合处跨环穿插
    const cwFromBack = (e: BoundaryEdge, back: number): number => {
        const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
        const d = ((back - ang) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        return d < 1e-12 ? Math.PI * 2 : d;
    };

    const traced: Ring[] = [];
    for (const first of edges) {
        if (first.used) continue;
        first.used = true;
        const ring: Ring = [first.a, first.b];
        let prev = first.a;
        let cur = first.b;
        let curKey = first.bk;
        const startKey = first.ak;
        while (curKey !== startKey) {
            const cand = (outgoing.get(curKey) || []).filter((e) => !e.used);
            if (!cand.length) break;
            if (cand.length > 1) {
                const back = Math.atan2(cur[1] - prev[1], cur[0] - prev[0]) + Math.PI;
                cand.sort((u, v) => cwFromBack(u, back) - cwFromBack(v, back));
            }
            const nx = cand[0];
            nx.used = true;
            prev = cur;
            cur = nx.b;
            curKey = nx.bk;
            ring.push(cur);
            if (ring.length > edges.length + 1) break;
        }
        if (curKey === startKey && ring.length >= 4) {
            for (const cyc of splitRingCycles(ring, pKey)) {
                const s = sanitizeRing(
                    cyc.map((p): Point2D => [p[0] + ox, p[1] + oy]),
                    eps,
                    areaEps,
                );
                if (s) traced.push(s);
            }
        }
    }
    return nestRingsToPolygons(traced, eps, areaEps);
}

export function unionPolygons(
    polys: PolygonRings[],
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    return planarOp(polys, null, 'union', eps, areaEps);
}

export function subtractPolygons(
    polysA: PolygonRings[],
    polysB: PolygonRings[],
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    return planarOp(polysA, polysB, 'subtract', eps, areaEps);
}

export function intersectPolygons(
    polysA: PolygonRings[],
    polysB: PolygonRings[],
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    return planarOp(polysA, polysB, 'intersect', eps, areaEps);
}

/** 清洗单环并拆解自相交（快速路径跳过简单环）。 */
export function cleanRingToPolygons(
    ring: Ring,
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    const s = sanitizeRing(ring, eps, areaEps);
    if (!s) return [];
    if (isRingSimple(s, eps)) return [[s]];
    return planarOp([[s]], null, 'self_evenodd', eps, areaEps);
}

/** 兼容入口：对一组环执行孔感知 Union 并展平返回环列表。 */
export function unionRings(rings: Ring[], eps = GEOM_EPS, areaEps = AREA_EPS): Ring[] {
    const polys: PolygonRings[] = [];
    for (const r of rings) {
        for (const p of cleanRingToPolygons(r, eps, areaEps)) polys.push(p);
    }
    if (!polys.length) return [];
    return unionPolygons(polys, eps, areaEps).flat();
}

interface CrossingEntry {
    point: Point2D;
    along: number;
    slope: number;
    idx: number;
    sp: number;
    end: 'entry' | 'exit';
}

/**
 * 基于 Simulation of Simplicity 的单轴半平面多环裁剪（支持凹环及贴边折返拆分）。
 */
export function clipRingHalfPlane(
    ring: Ring,
    axis: 0 | 1,
    bound: number,
    keepGreater: boolean,
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): Ring[] {
    const s = sanitizeRing(ring, eps, areaEps);
    if (!s) return [];
    const open: Point2D[] = s.slice(0, -1).map((p): Point2D =>
        Math.abs(p[axis] - bound) <= eps
            ? axis === 0
                ? [bound, p[1]]
                : [p[0], bound]
            : [p[0], p[1]],
    );
    const n = open.length;
    const isInside = keepGreater ? (p: Point2D) => p[axis] > bound : (p: Point2D) => p[axis] < bound;
    const isOutside = keepGreater ? (p: Point2D) => p[axis] < bound : (p: Point2D) => p[axis] > bound;
    if (!open.some(isInside)) return [];
    if (!open.some(isOutside)) {
        const snapped = sanitizeRing(open, eps, areaEps);
        return snapped ? [snapped] : [];
    }

    let start = open.findIndex(isOutside);
    if (start < 0) start = open.findIndex((p) => !isInside(p));
    if (start < 0) return [s];

    const subpaths: Array<{ points: Point2D[]; entryKey: number; exitKey: number }> = [];
    const crossings: CrossingEntry[] = [];
    const pushC = (pt: Point2D, sp: number, end: 'entry' | 'exit', slope: number): number => {
        const idx = crossings.length;
        crossings.push({ point: pt, along: pt[1 - axis], slope, idx, sp, end });
        return idx;
    };

    let run: Point2D[] | null = null;
    let runEntry = -1;
    for (let step = 0; step < n; step += 1) {
        const a = open[(start + step) % n];
        const b = open[(start + step + 1) % n];
        const inA = isInside(a);
        const inB = isInside(b);
        if (inA && inB) {
            if (!run) {
                run = [[a[0], a[1]]];
                runEntry = -1;
            }
            run.push([b[0], b[1]]);
            continue;
        }
        if (!inA && !inB) continue;
        const den = b[axis] - a[axis];
        let c: Point2D;
        if (a[axis] === bound) {
            c = [a[0], a[1]];
        } else if (b[axis] === bound) {
            c = [b[0], b[1]];
        } else {
            const t = (bound - a[axis]) / den;
            c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            c[axis] = bound;
        }
        if (inB) {
            run = [c, [b[0], b[1]]];
            runEntry = pushC(c, subpaths.length, 'entry', (b[1 - axis] - a[1 - axis]) / Math.abs(den));
        } else {
            if (!run) {
                run = [[a[0], a[1]]];
                runEntry = pushC([a[0], a[1]], subpaths.length, 'entry', 0);
            }
            run.push(c);
            const exitKey = pushC(c, subpaths.length, 'exit', (a[1 - axis] - b[1 - axis]) / Math.abs(den));
            subpaths.push({ points: run, entryKey: runEntry, exitKey });
            run = null;
            runEntry = -1;
        }
    }
    if (run) {
        subpaths.push({
            points: run,
            entryKey: runEntry,
            exitKey: pushC(run[0], subpaths.length, 'exit', 0),
        });
    }
    if (!subpaths.length) return [];

    const order = crossings.map((_, i) => i).sort((i, j) => crossings[i].along - crossings[j].along);
    const clusterAlong = new Array<number>(crossings.length);
    for (let k = 0; k < order.length; k += 1) {
        const cur = order[k];
        if (k > 0 && crossings[cur].along - crossings[order[k - 1]].along <= eps) {
            clusterAlong[cur] = clusterAlong[order[k - 1]];
        } else {
            clusterAlong[cur] = crossings[cur].along;
        }
    }
    order.sort(
        (i, j) =>
            clusterAlong[i] - clusterAlong[j] ||
            crossings[i].slope - crossings[j].slope ||
            crossings[i].idx - crossings[j].idx,
    );
    const partner = new Array<number>(crossings.length).fill(-1);
    for (let i = 0; i + 1 < order.length; i += 2) {
        partner[order[i]] = order[i + 1];
        partner[order[i + 1]] = order[i];
    }

    const ox = open[0][0];
    const oy = open[0][1];
    const q = eps < 1e-9 ? 1e9 : 1e3;
    const pKey = (p: Point2D) => `${Math.round((p[0] - ox) * q)},${Math.round((p[1] - oy) * q)}`;

    const rings: Ring[] = [];
    const used = new Array<boolean>(subpaths.length).fill(false);
    for (let seed = 0; seed < subpaths.length; seed += 1) {
        if (used[seed]) continue;
        const startKey = subpaths[seed].entryKey;
        const pts: Point2D[] = [];
        let cur: number = seed;
        let fwd: boolean = true;
        for (let guard = 0; guard <= subpaths.length + 2; guard += 1) {
            used[cur] = true;
            const seq = fwd ? subpaths[cur].points : subpaths[cur].points.slice().reverse();
            for (let i = pts.length ? 1 : 0; i < seq.length; i += 1) {
                pts.push([seq[i][0], seq[i][1]]);
            }
            const next: number = partner[fwd ? subpaths[cur].exitKey : subpaths[cur].entryKey];
            if (next < 0) break;
            pts.push([crossings[next].point[0], crossings[next].point[1]]);
            if (next === startKey) break;
            cur = crossings[next].sp;
            fwd = crossings[next].end === 'entry';
        }
        const closed = closeRing(pts, eps);
        if (closed.length >= 4) {
            for (const cyc of splitRingCycles(closed, pKey)) {
                const cl = sanitizeRing(cyc, eps, areaEps);
                if (cl) rings.push(cl);
            }
        }
    }
    return rings;
}

export function clipRingToRectMulti(
    ring: Ring,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): Ring[] {
    let rs: Ring[] = [closeRing(ring, eps)];
    const planes: Array<[0 | 1, number, boolean]> = [
        [0, x0, true],
        [0, x1, false],
        [1, y0, true],
        [1, y1, false],
    ];
    for (const [ax, bd, kg] of planes) {
        rs = rs.flatMap((r) => clipRingHalfPlane(r, ax, bd, kg, eps, areaEps));
        if (!rs.length) return [];
    }
    return rs.filter((r) => r.length >= 4);
}

/** 孔感知矩形裁剪（先裁外环再减去裁剪后的孔洞）。 */
export function clipPolygonToRect(
    poly: PolygonRings,
    bbox: Bbox2D,
    eps = WGS_EPS,
    areaEps = WGS_AREA_EPS,
): PolygonRings[] {
    if (!poly || !poly.length) return [];
    const [x0, y0, x1, y1] = bbox;
    const bb = ringBBox(poly[0]);
    if (bb[2] <= x0 + eps || bb[0] >= x1 - eps || bb[3] <= y0 + eps || bb[1] >= y1 - eps) {
        return [];
    }
    if (
        bb[0] >= x0 + eps &&
        bb[2] <= x1 - eps &&
        bb[1] >= y0 + eps &&
        bb[3] <= y1 - eps &&
        poly.every((r) => isRingSimple(r, eps))
    ) {
        const outer = sanitizeRing(poly[0], eps, areaEps);
        if (!outer) return [];
        const cleaned: PolygonRings = [outer];
        for (let i = 1; i < poly.length; i += 1) {
            const h = sanitizeRing(poly[i], eps, areaEps);
            if (h) cleaned.push(h);
        }
        return [cleaned];
    }
    const outer = clipRingToRectMulti(poly[0], x0, y0, x1, y1, eps, areaEps);
    if (!outer.length) return [];
    const outerPolys = outer.flatMap((r) => cleanRingToPolygons(r, eps, areaEps));
    if (poly.length === 1) return outerPolys;
    const holes = poly
        .slice(1)
        .flatMap((h) => clipRingToRectMulti(h, x0, y0, x1, y1, eps, areaEps))
        .flatMap((r) => cleanRingToPolygons(r, eps, areaEps));
    return holes.length ? subtractPolygons(outerPolys, holes, eps, areaEps) : outerPolys;
}
