/**
 * 高德矢量要素的 WGS-84 bbox 安全多环裁剪。
 *
 * 功能：把点/线/面要素按请求框选（WGS-84 bbox）裁剪——框内点保留、跨界线裁到 bbox 边缘
 *   （可断成多段线）、跨界面走 SoS 多环半平面裁剪与孔洞差集（消除旧单环 Sutherland-Hodgman
 *   在凹面 U 型处产生的零宽桥自相交），输出规范 RFC 7946 `Polygon` 或 `MultiPolygon`。
 */

import {
    WGS_AREA_EPS,
    WGS_EPS,
    normalizeWgsPolygons,
    ringArea,
    samePoint as coreSamePoint,
    type PolygonRings,
    type Ring,
} from '../topology/planarRing';
import { clipPolygonToRect, clipRingToRectMulti } from '../topology/planarBoolean';

export type LonLat = [number, number];
export type Bbox = [number, number, number, number];

/** 判断点是否落在 bbox 内（含边界） */
export function insideBbox([x, y]: LonLat, [minX, minY, maxX, maxY]: Bbox): boolean {
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
}

/** 浮点等价点判定（去重/续接线段用） */
export function samePoint(a: LonLat, b: LonLat): boolean {
    return coreSamePoint(a, b, 1e-12);
}

/** Liang-Barsky 线段裁剪：返回 bbox 内线段端点，完全在外返回 null */
export function clipSegment(a: LonLat, b: LonLat, bbox: Bbox): [LonLat, LonLat] | null {
    const [minX, minY, maxX, maxY] = bbox;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    let t0 = 0;
    let t1 = 1;
    const edges: Array<[number, number]> = [
        [-dx, a[0] - minX],
        [dx, maxX - a[0]],
        [-dy, a[1] - minY],
        [dy, maxY - a[1]],
    ];
    for (const [p, q] of edges) {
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

/**
 * 兼容导出：闭合单环裁剪（底层走 SoS 多环裁剪，若分裂则返回面积最大环），退化返回 null。
 */
export function clipRing(ring: LonLat[], bbox: Bbox): LonLat[] | null {
    const [minX, minY, maxX, maxY] = bbox;
    const rings = clipRingToRectMulti(ring as Ring, minX, minY, maxX, maxY, WGS_EPS, WGS_AREA_EPS);
    if (!rings.length) return null;
    rings.sort((a, b) => ringArea(b) - ringArea(a));
    return rings[0];
}

/**
 * 按 WGS-84 bbox 安全裁剪单个要素（支持 Point / LineString / MultiLineString / Polygon / MultiPolygon）。
 */
export function clipFeatureToBbox(feature: any, bbox: Bbox): any | null {
    const geometry = feature.geometry;
    if (!geometry) return null;
    if (geometry.type === 'Point') {
        return insideBbox(geometry.coordinates as LonLat, bbox) ? feature : null;
    }
    if (geometry.type === 'LineString' || geometry.type === 'MultiLineString') {
        const lines: LonLat[][] =
            geometry.type === 'LineString'
                ? [geometry.coordinates as LonLat[]]
                : (geometry.coordinates as LonLat[][]);
        const parts = lines.flatMap((l) => clipLine(l, bbox));
        if (!parts.length) return null;
        return {
            ...feature,
            geometry:
                parts.length === 1
                    ? { type: 'LineString', coordinates: parts[0] }
                    : { type: 'MultiLineString', coordinates: parts },
        };
    }
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
        const polys: PolygonRings[] =
            geometry.type === 'Polygon'
                ? [geometry.coordinates as PolygonRings]
                : (geometry.coordinates as PolygonRings[]);
        const clipped = normalizeWgsPolygons(
            polys.flatMap((p) => clipPolygonToRect(p, bbox, WGS_EPS, WGS_AREA_EPS)),
        );
        if (!clipped.length) return null;
        return {
            ...feature,
            geometry:
                clipped.length === 1
                    ? { type: 'Polygon', coordinates: clipped[0] }
                    : { type: 'MultiPolygon', coordinates: clipped },
        };
    }
    return feature;
}
