/**
 * 高德矢量要素的 WGS-84 bbox 精确裁剪。
 *
 * 功能：把点/线/面要素按请求框选（WGS-84 bbox）裁剪——框内点保留、跨界线裁到 bbox 边缘
 *   （可断成多段线）、跨界面裁到 bbox 内（去洞、退化面积丢弃）。
 * 参数：GeoJSON Feature（WGS-84）+ bbox [minX,minY,maxX,maxY]。
 * 返回：裁剪后的 Feature；完全落框外返回 null。
 * 核心逻辑：Liang-Barsky 线段裁剪 + Sutherland-Hodgman 环裁剪，逐行移植自
 *   `amap_vector_fetch.mjs` 的 `--clip` 实现（与旧版「仅顶点落框」的粗裁剪区分）。
 */

export type LonLat = [number, number];
export type Bbox = [number, number, number, number];

/** 判断点是否落在 bbox 内（含边界） */
export function insideBbox([x, y]: LonLat, [minX, minY, maxX, maxY]: Bbox): boolean {
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
}

/** 浮点等价点判定（去重/续接线段用） */
export function samePoint(a: LonLat, b: LonLat): boolean {
    return Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
}

/** Liang-Barsky 线段裁剪：返回 bbox 内线段端点，完全在外返回 null */
export function clipSegment(a: LonLat, b: LonLat, bbox: Bbox): [LonLat, LonLat] | null {
    const [minX, minY, maxX, maxY] = bbox;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    let t0 = 0;
    let t1 = 1;
    const constraints: Array<[number, number]> = [
        [-dx, a[0] - minX],
        [dx, maxX - a[0]],
        [-dy, a[1] - minY],
        [dy, maxY - a[1]],
    ];
    for (const [p, q] of constraints) {
        if (p === 0) {
            if (q < 0) return null;
            continue;
        }
        const r = q / p;
        if (p < 0) {
            if (r > t1) return null;
            t0 = Math.max(t0, r);
        } else {
            if (r < t0) return null;
            t1 = Math.min(t1, r);
        }
    }
    return [
        [a[0] + t0 * dx, a[1] + t0 * dy],
        [a[0] + t1 * dx, a[1] + t1 * dy],
    ];
}

/** 折线裁剪：逐段裁剪并按端点续接，断开处拆成多段 */
export function clipLine(line: LonLat[], bbox: Bbox): LonLat[][] {
    const parts: LonLat[][] = [];
    let current: LonLat[] = [];
    const flush = () => {
        if (current.length >= 2) parts.push(current);
        current = [];
    };
    for (let i = 1; i < line.length; i += 1) {
        const segment = clipSegment(line[i - 1], line[i], bbox);
        if (!segment) {
            flush();
            continue;
        }
        const [start, end] = segment;
        if (current.length && samePoint(current[current.length - 1], start)) {
            if (!samePoint(current[current.length - 1], end)) current.push(end);
        } else {
            flush();
            if (!samePoint(start, end)) current = [start, end];
        }
    }
    flush();
    return parts;
}

/** 闭合环裁剪（Sutherland-Hodgman 四边半平面裁剪），退化返回 null */
export function clipRing(ring: LonLat[], bbox: Bbox): LonLat[] | null {
    const closed = ring.length > 1 && samePoint(ring[0], ring[ring.length - 1]);
    let points = closed ? ring.slice(0, -1) : ring.slice();
    const [minX, minY, maxX, maxY] = bbox;
    const edges = [
        {
            inside: (p: LonLat) => p[0] >= minX,
            intersect: (a: LonLat, b: LonLat): LonLat => [
                minX,
                a[1] + ((b[1] - a[1]) * (minX - a[0])) / (b[0] - a[0]),
            ],
        },
        {
            inside: (p: LonLat) => p[0] <= maxX,
            intersect: (a: LonLat, b: LonLat): LonLat => [
                maxX,
                a[1] + ((b[1] - a[1]) * (maxX - a[0])) / (b[0] - a[0]),
            ],
        },
        {
            inside: (p: LonLat) => p[1] >= minY,
            intersect: (a: LonLat, b: LonLat): LonLat => [
                a[0] + ((b[0] - a[0]) * (minY - a[1])) / (b[1] - a[1]),
                minY,
            ],
        },
        {
            inside: (p: LonLat) => p[1] <= maxY,
            intersect: (a: LonLat, b: LonLat): LonLat => [
                a[0] + ((b[0] - a[0]) * (maxY - a[1])) / (b[1] - a[1]),
                maxY,
            ],
        },
    ];
    for (const edge of edges) {
        if (!points.length) break;
        const output: LonLat[] = [];
        let previous = points[points.length - 1];
        let previousInside = edge.inside(previous);
        for (const current of points) {
            const currentInside = edge.inside(current);
            if (currentInside !== previousInside) output.push(edge.intersect(previous, current));
            if (currentInside) output.push(current);
            previous = current;
            previousInside = currentInside;
        }
        points = output;
    }
    if (points.length < 3) return null;
    let area = 0;
    for (let i = 0; i < points.length; i += 1) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        area += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(area) <= 1e-14) return null;
    const out = points.slice();
    out.push(out[0]);
    return out;
}

/**
 * 按 WGS-84 bbox 裁剪单个要素。
 * 面要素只保留外环裁剪结果（高德面数据无洞）。
 */
export function clipFeatureToBbox(feature: any, bbox: Bbox): any | null {
    const geometry = feature.geometry;
    if (!geometry) return null;
    if (geometry.type === 'Point') {
        return insideBbox(geometry.coordinates as LonLat, bbox) ? feature : null;
    }
    if (geometry.type === 'LineString') {
        const parts = clipLine(geometry.coordinates as LonLat[], bbox);
        if (!parts.length) return null;
        return {
            ...feature,
            geometry: parts.length === 1
                ? { type: 'LineString', coordinates: parts[0] }
                : { type: 'MultiLineString', coordinates: parts },
        };
    }
    if (geometry.type === 'Polygon') {
        const exterior = clipRing((geometry.coordinates[0] || []) as LonLat[], bbox);
        return exterior
            ? { ...feature, geometry: { type: 'Polygon', coordinates: [exterior] } }
            : null;
    }
    return feature;
}
