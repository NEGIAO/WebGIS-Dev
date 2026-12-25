/**
 * 共享平面环几何原语（零第三方依赖、纯 TypeScript）。
 *
 * 功能：为高德 / 腾讯 / 天地图三套矢量瓦片提取管线提供统一的原点平移面积、
 *   180° 折返毛刺清洗、起点与绕向无关的规范化指纹、扫描线内点、
 *   任意奇偶层孔洞嵌套、RFC 7946 绕向规范化、环自相交检测及严格重叠判定。
 * 坐标约定：不假设 WGS-84 或整型像素，调用方按所在坐标空间传入 eps/areaEps。
 */

export type Point2D = [number, number];
export type Ring = Point2D[];
/** 单多边形环组：[外环, ...洞环] */
export type PolygonRings = Ring[];
export type Bbox2D = [number, number, number, number];

export const GEOM_EPS = 1e-7;
export const AREA_EPS = 1e-3;
export const WGS_EPS = 1e-11;
export const WGS_AREA_EPS = 1e-15;

export function samePoint(a: Point2D, b: Point2D, eps = GEOM_EPS): boolean {
    return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

/** 去除连续重复点，返回点副本数组。 */
export function dedupeRing(ring: Ring, eps = GEOM_EPS): Ring {
    const out: Ring = [];
    for (const p of ring) {
        if (!out.length || !samePoint(out[out.length - 1], p, eps)) {
            out.push([p[0], p[1]]);
        }
    }
    return out;
}

/** 开环化：去掉连续重复点及与首点重合的尾点，便于按 (i+1)%n 遍历。 */
export function openRing(ring: Ring, eps = GEOM_EPS): Ring {
    const out = dedupeRing(ring, eps);
    while (out.length > 1 && samePoint(out[0], out[out.length - 1], eps)) out.pop();
    return out;
}

/** 闭合环：去连续重点后确保首尾精确相同（仅追加一次闭合点）。 */
export function closeRing(ring: Ring, eps = GEOM_EPS): Ring {
    const out = dedupeRing(ring, eps);
    if (out.length < 2) return out;
    if (samePoint(out[0], out[out.length - 1], eps)) out[out.length - 1] = [out[0][0], out[0][1]];
    else out.push([out[0][0], out[0][1]]);
    return out;
}

/** 原点平移鞋带法有符号面积（防大整数全局坐标浮点相消）。 */
export function signedRingArea(ring: Ring): number {
    if (!ring || ring.length < 3) return 0;
    const ox = ring[0][0];
    const oy = ring[0][1];
    let sum = 0;
    const n = ring.length;
    for (let i = 0; i < n; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        sum += (a[0] - ox) * (b[1] - oy) - (b[0] - ox) * (a[1] - oy);
    }
    return sum / 2;
}

export function ringArea(ring: Ring): number {
    return Math.abs(signedRingArea(ring));
}

export function ringsArea(rings: Ring[]): number {
    let total = 0;
    for (const r of rings) total += ringArea(r);
    return total;
}

/** 单多边形 [outer, ...holes] 净面积（外环减去所有内洞）。 */
export function polyNetArea(poly: PolygonRings): number {
    if (!poly || !poly.length) return 0;
    let area = ringArea(poly[0]);
    for (let i = 1; i < poly.length; i += 1) area -= ringArea(poly[i]);
    return Math.max(0, area);
}

export function polysNetArea(polys: PolygonRings[]): number {
    let total = 0;
    for (const p of polys) total += polyNetArea(p);
    return total;
}

export function polyVertexCount(polys: PolygonRings[]): number {
    let total = 0;
    for (const poly of polys) {
        for (const r of poly) total += openRing(r, 0).length;
    }
    return total;
}

export function ringBBox(ring: Ring): Bbox2D {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of ring) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
    }
    return [minX, minY, maxX, maxY];
}

export function polysBBox(polys: PolygonRings[]): Bbox2D {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const poly of polys) {
        if (!poly.length) continue;
        const bb = ringBBox(poly[0]);
        if (bb[0] < minX) minX = bb[0];
        if (bb[1] < minY) minY = bb[1];
        if (bb[2] > maxX) maxX = bb[2];
        if (bb[3] > maxY) maxY = bb[3];
    }
    return [minX, minY, maxX, maxY];
}

export function bboxHit(a: Bbox2D, b: Bbox2D, pad = 0): boolean {
    return a[0] <= b[2] + pad && a[2] >= b[0] - pad && a[1] <= b[3] + pad && a[3] >= b[1] - pad;
}

export function distSeg(p: Point2D, a: Point2D, b: Point2D): number {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function distToRing(ring: Ring, pt: Point2D): number {
    let best = Infinity;
    const n = ring.length;
    for (let i = 0; i < n; i += 1) {
        const d = distSeg(pt, ring[i], ring[(i + 1) % n]);
        if (d < best) best = d;
    }
    return best;
}

/** 两条线段是否严格内部交叉（含十字交叉，不含仅端点接触）。 */
export function segmentsProperlyCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D, eps = GEOM_EPS): boolean {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const lr = Math.hypot(rx, ry);
    const ls = Math.hypot(sx, sy);
    if (lr <= eps || ls <= eps) return false;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) <= 1e-10 * lr * ls) return false;
    const qx = c[0] - a[0];
    const qy = c[1] - a[1];
    const ta = (qx * sy - qy * sx) / den;
    const tb = (qx * ry - qy * rx) / den;
    const margA = Math.min(0.1, eps / lr);
    const margB = Math.min(0.1, eps / ls);
    return ta > margA && ta < 1 - margA && tb > margB && tb < 1 - margB;
}

/** 共线线段是否存在正长度重叠。 */
export function collinearSegmentsOverlap(a: Point2D, b: Point2D, c: Point2D, d: Point2D, eps = GEOM_EPS): boolean {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const lr = Math.hypot(rx, ry);
    const ls = Math.hypot(sx, sy);
    if (lr <= eps || ls <= eps) return false;
    if (Math.abs(rx * sy - ry * sx) > 1e-9 * lr * ls) return false;
    if (Math.abs((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) > eps * lr) return false;
    const rr = rx * rx + ry * ry;
    const t0 = ((c[0] - a[0]) * rx + (c[1] - a[1]) * ry) / rr;
    const t1 = ((d[0] - a[0]) * rx + (d[1] - a[1]) * ry) / rr;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    return (hi - lo) * lr > eps;
}

/**
 * 环清洗：去连续重点 + 迭代剥除 180° 折返毛刺 + 点数/面积下限检查。
 * 返回闭合环或 null。
 */
export function sanitizeRing(ring: Ring, eps = GEOM_EPS, areaEps = AREA_EPS): Ring | null {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    for (const p of ring) {
        if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    }
    let pts = openRing(ring, eps);
    if (pts.length < 3) return null;
    let changed = true;
    let guard = 0;
    const maxIter = pts.length * 4 + 8;
    while (changed && pts.length >= 3 && guard < maxIter) {
        guard += 1;
        changed = false;
        const n = pts.length;
        const nextPts: Ring = [];
        let skipIdx = -1;
        for (let i = 0; i < n; i += 1) {
            const prev = pts[(i - 1 + n) % n];
            const cur = pts[i];
            const next = pts[(i + 1) % n];
            if (samePoint(cur, prev, eps) || samePoint(cur, next, eps) || samePoint(prev, next, eps)) {
                skipIdx = i;
                break;
            }
            const ux = prev[0] - cur[0];
            const uy = prev[1] - cur[1];
            const vx = next[0] - cur[0];
            const vy = next[1] - cur[1];
            const lu = Math.hypot(ux, uy);
            const lv = Math.hypot(vx, vy);
            if (lu <= eps || lv <= eps || (ux * vx + uy * vy > 0 && Math.abs(ux * vy - uy * vx) <= 1e-7 * lu * lv)) {
                skipIdx = i;
                break;
            }
        }
        if (skipIdx >= 0) {
            for (let i = 0; i < n; i += 1) {
                if (i !== skipIdx) nextPts.push(pts[i]);
            }
            pts = openRing(nextPts, eps);
            changed = true;
        }
    }
    if (pts.length < 3 || !(ringArea(pts) > areaEps)) return null;
    return closeRing(pts, eps);
}

/** 规范化单环指纹（起点无关、顺逆绕向无关）。 */
export function canonicalRingKey(ring: Ring, eps = GEOM_EPS, quant = 1): string {
    const pts = openRing(ring, eps);
    if (!pts.length) return '';
    const qPts = pts.map(([x, y]) => `${Math.round(x * quant)},${Math.round(y * quant)}`);
    const bestRotation = (arr: string[]): string => {
        const n = arr.length;
        let minIdx = 0;
        for (let i = 1; i < n; i += 1) {
            if (arr[i] < arr[minIdx]) minIdx = i;
            else if (arr[i] === arr[minIdx]) {
                for (let step = 1; step < n; step += 1) {
                    const a = arr[(i + step) % n];
                    const b = arr[(minIdx + step) % n];
                    if (a !== b) {
                        if (a < b) minIdx = i;
                        break;
                    }
                }
            }
        }
        const rotated: string[] = [];
        for (let step = 0; step < n; step += 1) rotated.push(arr[(minIdx + step) % n]);
        return rotated.join(';');
    };
    const fwd = bestRotation(qPts);
    const rev = bestRotation(qPts.slice().reverse());
    return fwd < rev ? fwd : rev;
}

/** 规范化多边形指纹（外环 + 排序后的内洞）。 */
export function canonicalPolyKey(poly: PolygonRings, eps = GEOM_EPS, quant = 1): string {
    if (!poly || !poly.length) return '';
    const outer = canonicalRingKey(poly[0], eps, quant);
    if (!outer) return '';
    if (poly.length === 1) return outer;
    const holes = poly.slice(1).map((h) => canonicalRingKey(h, eps, quant)).filter(Boolean).sort();
    return holes.length ? `${outer}|${holes.join(',')}` : outer;
}

/** 判定单个闭合环是否简单（无重复顶点、无非相邻边交叉或贴触）。 */
export function isRingSimple(ring: Ring, eps = GEOM_EPS): boolean {
    const pts = openRing(ring, eps);
    const n = pts.length;
    if (n < 3) return false;
    const seen = new Set<string>();
    const ox = pts[0][0];
    const oy = pts[0][1];
    const q = eps > 0 ? eps : 1e-6;
    for (let i = 0; i < n; i += 1) {
        const k = `${Math.round((pts[i][0] - ox) / q)},${Math.round((pts[i][1] - oy) / q)}`;
        if (seen.has(k)) return false;
        seen.add(k);
    }
    const segs = pts.map((a, i) => {
        const b = pts[(i + 1) % n];
        return {
            i,
            a,
            b,
            x0: Math.min(a[0], b[0]),
            x1: Math.max(a[0], b[0]),
            y0: Math.min(a[1], b[1]),
            y1: Math.max(a[1], b[1]),
        };
    });
    segs.sort((u, v) => u.x0 - v.x0);
    for (let u = 0; u < n; u += 1) {
        const su = segs[u];
        for (let v = u + 1; v < n; v += 1) {
            const sv = segs[v];
            if (sv.x0 > su.x1 + eps) break;
            if (sv.y1 < su.y0 - eps || sv.y0 > su.y1 + eps) continue;
            const diff = Math.abs(su.i - sv.i);
            if (diff === 1 || diff === n - 1) continue;
            if (segmentsProperlyCross(su.a, su.b, sv.a, sv.b, eps)) return false;
            if (distSeg(su.a, sv.a, sv.b) <= eps || distSeg(su.b, sv.a, sv.b) <= eps) return false;
            if (distSeg(sv.a, su.a, su.b) <= eps || distSeg(sv.b, su.a, su.b) <= eps) return false;
        }
    }
    return true;
}

export function pointInRing(pt: Point2D, ring: Ring): boolean {
    let inside = false;
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = ring[i];
        const b = ring[j];
        if (
            (a[1] > pt[1]) !== (b[1] > pt[1]) &&
            pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]
        ) {
            inside = !inside;
        }
    }
    return inside;
}

/** 奇偶环组内含判定（仅供 self_evenodd 自相交拆分使用）。 */
export function pointInRings(rings: Ring[], pt: Point2D): boolean {
    let inside = false;
    for (const r of rings) if (pointInRing(pt, r)) inside = !inside;
    return inside;
}

/** 孔感知点在单多边形内判定：外环内且所有内洞外。 */
export function pointInPoly(poly: PolygonRings, pt: Point2D): boolean {
    if (!poly.length || !pointInRing(pt, poly[0])) return false;
    for (let i = 1; i < poly.length; i += 1) {
        if (pointInRing(pt, poly[i])) return false;
    }
    return true;
}

export function insideUnionPolys(polys: PolygonRings[], pt: Point2D, bboxes?: Bbox2D[]): boolean {
    for (let i = 0; i < polys.length; i += 1) {
        if (bboxes) {
            const bb = bboxes[i];
            if (pt[0] < bb[0] || pt[0] > bb[2] || pt[1] < bb[1] || pt[1] > bb[3]) continue;
        }
        if (pointInPoly(polys[i], pt)) return true;
    }
    return false;
}

function collectRayCrossXs(pts: Ring, y: number, xs: number[]): void {
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]));
    }
}

/** 扫描线最大间隔内点（保证严格落在凹环内部，用于孔洞归属判定）。 */
export function interiorPointOfRing(ring: Ring): Point2D {
    const pts = openRing(ring, 0);
    if (pts.length < 3) return pts[0] || [0, 0];
    const ys = [...new Set(pts.map((p) => p[1]))].sort((a, b) => a - b);
    let bestY = pts[0][1];
    let bestGap = -1;
    for (let i = 0; i + 1 < ys.length; i += 1) {
        const gap = ys[i + 1] - ys[i];
        if (gap > bestGap) {
            bestGap = gap;
            bestY = (ys[i] + ys[i + 1]) / 2;
        }
    }
    if (bestGap <= 0) return pts[0];
    const xs: number[] = [];
    collectRayCrossXs(pts, bestY, xs);
    if (xs.length >= 2) {
        xs.sort((a, b) => a - b);
        let maxSpan = -1;
        let midX = (xs[0] + xs[1]) / 2;
        for (let i = 0; i + 1 < xs.length; i += 2) {
            const span = xs[i + 1] - xs[i];
            if (span > maxSpan) {
                maxSpan = span;
                midX = (xs[i] + xs[i + 1]) / 2;
            }
        }
        return [midX, bestY];
    }
    return pts[0];
}

/** 孔感知扫描线内点（保证严格落在多边形实体部分、避开所有内洞）。 */
export function interiorPointOfPoly(poly: PolygonRings): Point2D | null {
    if (!poly.length || !poly[0].length) return null;
    if (poly.length === 1) return interiorPointOfRing(poly[0]);
    const rings = poly.map((r) => openRing(r, 0)).filter((r) => r.length >= 3);
    if (!rings.length) return null;
    const ySet = new Set<number>();
    for (const r of rings) for (const p of r) ySet.add(p[1]);
    const ys = [...ySet].sort((a, b) => a - b);
    let bestPt: Point2D | null = null;
    let bestScore = -1;
    for (let k = 0; k + 1 < ys.length; k += 1) {
        const gap = ys[k + 1] - ys[k];
        if (gap <= 0) continue;
        const y = (ys[k] + ys[k + 1]) / 2;
        const xs: number[] = [];
        for (const r of rings) collectRayCrossXs(r, y, xs);
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let m = 0; m + 1 < xs.length; m += 1) {
            const score = Math.min(xs[m + 1] - xs[m], gap);
            if (score <= bestScore) continue;
            const pt: Point2D = [(xs[m] + xs[m + 1]) / 2, y];
            if (pointInPoly(poly, pt)) {
                bestScore = score;
                bestPt = pt;
            }
        }
    }
    return bestPt;
}

/**
 * 面积降序 + 任意奇偶层孔洞嵌套（depth 0/2/... 为外环，depth 1/3/... 为父外环内洞）。
 */
export function nestRingsToPolygons(
    rings: Ring[],
    eps = GEOM_EPS,
    areaEps = AREA_EPS,
): PolygonRings[] {
    const items: Array<{ ring: Ring; area: number; sample: Point2D }> = [];
    for (const raw of rings || []) {
        const s = sanitizeRing(raw, eps, areaEps);
        if (s) items.push({ ring: s, area: ringArea(s), sample: interiorPointOfRing(s) });
    }
    if (!items.length) return [];
    if (items.length === 1) return [[items[0].ring]];
    items.sort((a, b) => b.area - a.area);
    const parent = new Array<number>(items.length).fill(-1);
    for (let i = 1; i < items.length; i += 1) {
        const pt = items[i].sample;
        let best = -1;
        let bestArea = Infinity;
        for (let j = 0; j < i; j += 1) {
            if (items[j].area <= items[i].area) continue;
            if (pointInRing(pt, items[j].ring) && items[j].area < bestArea) {
                best = j;
                bestArea = items[j].area;
            }
        }
        parent[i] = best;
    }
    const depth = new Array<number>(items.length).fill(0);
    for (let i = 0; i < items.length; i += 1) {
        let d = 0;
        let p = parent[i];
        while (p >= 0) {
            d += 1;
            p = parent[p];
        }
        depth[i] = d;
    }
    const out: PolygonRings[] = [];
    const polyOf = new Array<PolygonRings | null>(items.length).fill(null);
    for (let i = 0; i < items.length; i += 1) {
        if (depth[i] % 2 === 0) {
            const poly: PolygonRings = [items[i].ring];
            polyOf[i] = poly;
            out.push(poly);
        } else {
            const p = parent[i];
            const host = p >= 0 ? polyOf[p] : null;
            if (host) {
                host.push(items[i].ring);
            } else {
                const poly: PolygonRings = [items[i].ring];
                polyOf[i] = poly;
                out.push(poly);
            }
        }
    }
    return out;
}

/** WGS-84 RFC 7946 绕向与闭合规范化：外环 CCW（正面积）、洞环 CW（负面积）、单次闭合。 */
export function normalizeWgsPolygons(
    wgsPolys: PolygonRings[],
    eps = WGS_EPS,
    areaEps = WGS_AREA_EPS,
): PolygonRings[] {
    const out: PolygonRings[] = [];
    for (const poly of wgsPolys || []) {
        if (!poly || !poly.length) continue;
        const cleaned: Ring[] = [];
        for (let ri = 0; ri < poly.length; ri += 1) {
            const raw = poly[ri];
            const finite =
                Array.isArray(raw) &&
                raw.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
            const r = finite ? closeRing(raw, eps) : [];
            const sa = r.length >= 4 ? signedRingArea(r) : 0;
            if (!finite || r.length < 4 || !(Math.abs(sa) > areaEps)) {
                if (ri === 0) {
                    cleaned.length = 0;
                    break;
                }
                continue;
            }
            const wantPos = ri === 0;
            if ((wantPos && sa < 0) || (!wantPos && sa > 0)) r.reverse();
            cleaned.push(r);
        }
        if (cleaned.length) out.push(cleaned);
    }
    return out;
}

/** 基于栈的环自切分解（拆解 8 字形 / 捏合顶点产生的多子环）。 */
export function splitRingCycles(ring: Ring, keyFn: (p: Point2D) => string): Ring[] {
    const pts = openRing(ring, 0);
    if (pts.length < 3) return [];
    const cycles: Ring[] = [];
    const stkPts: Point2D[] = [];
    const stkKeys: string[] = [];
    const posMap = new Map<string, number>();
    for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i];
        const k = keyFn(p);
        const idx = posMap.get(k);
        if (idx !== undefined) {
            const cyc = stkPts.slice(idx);
            cyc.push(p);
            if (cyc.length >= 4) cycles.push(cyc);
            for (let j = idx + 1; j < stkKeys.length; j += 1) posMap.delete(stkKeys[j]);
            stkPts.length = idx + 1;
            stkKeys.length = idx + 1;
        } else {
            posMap.set(k, stkPts.length);
            stkPts.push(p);
            stkKeys.push(k);
        }
    }
    if (stkPts.length >= 3) {
        const cyc = stkPts.slice();
        cyc.push(stkPts[0]);
        cycles.push(cyc);
    }
    return cycles;
}

export function strictlyInsidePoly(poly: PolygonRings, pt: Point2D, eps = GEOM_EPS): boolean {
    if (!pointInPoly(poly, pt)) return false;
    for (const r of poly) if (distToRing(r, pt) < eps) return false;
    return true;
}

export function insideOrOnPoly(poly: PolygonRings, pt: Point2D, eps = GEOM_EPS): boolean {
    if (!poly.length) return false;
    if (!pointInRing(pt, poly[0]) && distToRing(poly[0], pt) >= eps) return false;
    for (let i = 1; i < poly.length; i += 1) {
        if (pointInRing(pt, poly[i]) && distToRing(poly[i], pt) >= eps) return false;
    }
    return true;
}

export function allInsideOrOnPoly(src: PolygonRings, dst: PolygonRings, eps = GEOM_EPS): boolean {
    for (const r of src) {
        for (const pt of r) {
            if (!insideOrOnPoly(dst, pt, eps)) return false;
        }
    }
    return true;
}

/**
 * 两个多边形是否严格重叠（正面积交集）：覆盖顶点落入、边中点落入、十字边交叉及内点互含。
 */
export function polygonsStrictlyOverlap(
    polyA: PolygonRings,
    polyB: PolygonRings,
    eps = GEOM_EPS,
): boolean {
    if (!polyA.length || !polyB.length) return false;
    if (!bboxHit(ringBBox(polyA[0]), ringBBox(polyB[0]), 0)) return false;
    for (const r of polyA) {
        const n = r.length;
        for (let i = 0; i < n; i += 1) {
            if (strictlyInsidePoly(polyB, r[i], eps)) return true;
            const nxt = r[(i + 1) % n];
            if (strictlyInsidePoly(polyB, [(r[i][0] + nxt[0]) / 2, (r[i][1] + nxt[1]) / 2], eps)) {
                return true;
            }
        }
    }
    for (const r of polyB) {
        const n = r.length;
        for (let i = 0; i < n; i += 1) {
            if (strictlyInsidePoly(polyA, r[i], eps)) return true;
            const nxt = r[(i + 1) % n];
            if (strictlyInsidePoly(polyA, [(r[i][0] + nxt[0]) / 2, (r[i][1] + nxt[1]) / 2], eps)) {
                return true;
            }
        }
    }
    for (const ra of polyA) {
        for (const rb of polyB) {
            for (let i = 0; i < ra.length; i += 1) {
                for (let j = 0; j < rb.length; j += 1) {
                    if (segmentsProperlyCross(ra[i], ra[(i + 1) % ra.length], rb[j], rb[(j + 1) % rb.length], eps)) {
                        return true;
                    }
                }
            }
        }
    }
    const ptA = interiorPointOfPoly(polyA);
    if (ptA && strictlyInsidePoly(polyA, ptA, eps) && strictlyInsidePoly(polyB, ptA, eps)) return true;
    const ptB = interiorPointOfPoly(polyB);
    if (ptB && strictlyInsidePoly(polyB, ptB, eps) && strictlyInsidePoly(polyA, ptB, eps)) return true;
    return false;
}

/** 两个多边形是否接触或重叠（含共享顶点、顶点落边、共线重叠、边交叉及内含）。 */
export function polygonsTouchOrOverlap(
    polyA: PolygonRings,
    polyB: PolygonRings,
    eps = GEOM_EPS,
): boolean {
    if (!polyA.length || !polyB.length) return false;
    if (!bboxHit(ringBBox(polyA[0]), ringBBox(polyB[0]), eps)) return false;
    for (const r of polyA) {
        for (const pt of r) {
            if (pointInPoly(polyB, pt)) return true;
        }
    }
    for (const r of polyB) {
        for (const pt of r) {
            if (pointInPoly(polyA, pt)) return true;
        }
    }
    for (const ra of polyA) {
        for (const rb of polyB) {
            for (let i = 0; i < ra.length; i += 1) {
                const a1 = ra[i];
                const a2 = ra[(i + 1) % ra.length];
                for (let j = 0; j < rb.length; j += 1) {
                    const b1 = rb[j];
                    const b2 = rb[(j + 1) % rb.length];
                    if (distSeg(a1, b1, b2) <= eps || distSeg(b1, a1, a2) <= eps) return true;
                    if (segmentsProperlyCross(a1, a2, b1, b2, eps)) return true;
                    if (collinearSegmentsOverlap(a1, a2, b1, b2, eps)) return true;
                }
            }
        }
    }
    return false;
}
