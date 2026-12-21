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
    const ax = a[0];
    const ay = a[1];
    const dx = b[0] - ax;
    const dy = b[1] - ay;
    let t0 = 0;
    let t1 = 1;

    // x >= minX (p = -dx, q = ax - minX)
    if (dx === 0) {
        if (ax < minX || ax > maxX) return null;
    } else {
        let r = (minX - ax) / dx;
        if (dx > 0) {
            if (r > t1) return null;
            if (r > t0) t0 = r;
            r = (maxX - ax) / dx;
            if (r < t0) return null;
            if (r < t1) t1 = r;
        } else {
            if (r < t0) return null;
            if (r < t1) t1 = r;
            r = (maxX - ax) / dx;
            if (r > t1) return null;
            if (r > t0) t0 = r;
        }
    }

    // y >= minY, y <= maxY
    if (dy === 0) {
        if (ay < minY || ay > maxY) return null;
    } else {
        let r = (minY - ay) / dy;
        if (dy > 0) {
            if (r > t1) return null;
            if (r > t0) t0 = r;
            r = (maxY - ay) / dy;
            if (r < t0) return null;
            if (r < t1) t1 = r;
        } else {
            if (r < t0) return null;
            if (r < t1) t1 = r;
            r = (maxY - ay) / dy;
            if (r > t1) return null;
            if (r > t0) t0 = r;
        }
    }

    return [
        [ax + t0 * dx, ay + t0 * dy],
        [ax + t1 * dx, ay + t1 * dy],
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
    const ringLen = ring.length;
    if (ringLen < 3) return null;
    const closed = ringLen > 1 && samePoint(ring[0], ring[ringLen - 1]);
    const endIdx = closed ? ringLen - 1 : ringLen;
    if (endIdx < 3) return null;

    const [minX, minY, maxX, maxY] = bbox;
    let rMinX = ring[0][0];
    let rMaxX = rMinX;
    let rMinY = ring[0][1];
    let rMaxY = rMinY;
    for (let i = 1; i < endIdx; i += 1) {
        const px = ring[i][0];
        const py = ring[i][1];
        if (px < rMinX) rMinX = px;
        else if (px > rMaxX) rMaxX = px;
        if (py < rMinY) rMinY = py;
        else if (py > rMaxY) rMaxY = py;
    }
    // AABB 完全在框外直接丢弃
    if (rMaxX < minX || rMinX > maxX || rMaxY < minY || rMinY > maxY) return null;

    let points: LonLat[];
    if (rMinX >= minX && rMaxX <= maxX && rMinY >= minY && rMaxY <= maxY) {
        // AABB 完全在框内，跳过四边裁剪
        points = closed ? ring.slice(0, -1) : ring.slice();
    } else {
        points = closed ? ring.slice(0, -1) : ring.slice();
        let output: LonLat[] = [];
        // Left: x >= minX
        if (points.length) {
            let prev = points[points.length - 1];
            let prevIn = prev[0] >= minX;
            for (let i = 0; i < points.length; i += 1) {
                const curr = points[i];
                const currIn = curr[0] >= minX;
                if (currIn !== prevIn) {
                    output.push([minX, prev[1] + ((curr[1] - prev[1]) * (minX - prev[0])) / (curr[0] - prev[0])]);
                }
                if (currIn) output.push(curr);
                prev = curr;
                prevIn = currIn;
            }
            points = output;
        }
        // Right: x <= maxX
        if (points.length) {
            output = [];
            let prev = points[points.length - 1];
            let prevIn = prev[0] <= maxX;
            for (let i = 0; i < points.length; i += 1) {
                const curr = points[i];
                const currIn = curr[0] <= maxX;
                if (currIn !== prevIn) {
                    output.push([maxX, prev[1] + ((curr[1] - prev[1]) * (maxX - prev[0])) / (curr[0] - prev[0])]);
                }
                if (currIn) output.push(curr);
                prev = curr;
                prevIn = currIn;
            }
            points = output;
        }
        // Bottom: y >= minY
        if (points.length) {
            output = [];
            let prev = points[points.length - 1];
            let prevIn = prev[1] >= minY;
            for (let i = 0; i < points.length; i += 1) {
                const curr = points[i];
                const currIn = curr[1] >= minY;
                if (currIn !== prevIn) {
                    output.push([prev[0] + ((curr[0] - prev[0]) * (minY - prev[1])) / (curr[1] - prev[1]), minY]);
                }
                if (currIn) output.push(curr);
                prev = curr;
                prevIn = currIn;
            }
            points = output;
        }
        // Top: y <= maxY
        if (points.length) {
            output = [];
            let prev = points[points.length - 1];
            let prevIn = prev[1] <= maxY;
            for (let i = 0; i < points.length; i += 1) {
                const curr = points[i];
                const currIn = curr[1] <= maxY;
                if (currIn !== prevIn) {
                    output.push([prev[0] + ((curr[0] - prev[0]) * (maxY - prev[1])) / (curr[1] - prev[1]), maxY]);
                }
                if (currIn) output.push(curr);
                prev = curr;
                prevIn = currIn;
            }
            points = output;
        }
    }

    if (points.length < 3) return null;
    let area = 0;
    for (let i = 0; i < points.length; i += 1) {
        const a = points[i];
        const b = points[i + 1 === points.length ? 0 : i + 1];
        area += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(area) <= 1e-14) return null;
    points.push(points[0]);
    return points;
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
