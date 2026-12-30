/**
 * vectorBatchHelpers.ts — vectorPrimitiveBatch 纯函数辅助工具（符号解析、颜色/属性构造、坐标与矩形计算）。
 */

import { forgePointSymbol, resolvePresentation, type PointMarkerArchetype, type StyleDocument, type SymbolSpec } from '@common/portrayal';
import { EARTH_DEG_TO_RAD } from './buildingBatchGeometry';
import type { GroundRectBounds } from './vectorBatchGeometry';

export const FALLBACK_SYMBOL: SymbolSpec = {
    fillColor: 'rgb(56, 189, 248)', fillOpacity: 0.45, strokeColor: 'rgb(2, 132, 199)', strokeOpacity: 0.9, strokeWidth: 2,
    pointRadius: 6, pointShape: 'circle', iconUrl: '', iconSize: 20, rotation: 0, lineDash: 'solid',
    lineCap: 'round', lineJoin: 'round', casingColor: 'rgb(15, 23, 42)', casingWidth: 0, fillPattern: 'solid',
    pointArchetype: 'dot', pointEmblem: 'none',
};

export const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

export const destroySafe = (item: any) => {
    if (item && !item.isDestroyed?.()) item.destroy?.();
};

export const isClassified = (doc: StyleDocument | null | undefined) =>
    !!doc && (doc.renderer.type !== 'single' || Object.keys(doc.featureOverrides || {}).length > 0);

export const baseSym = (doc: StyleDocument | null | undefined): SymbolSpec =>
    (doc ? resolvePresentation(doc).symbol : FALLBACK_SYMBOL);

export const featSym = (doc: StyleDocument | null | undefined, featureId: string, properties: Record<string, unknown>): SymbolSpec =>
    (doc ? resolvePresentation(doc, { featureId, properties }).symbol : FALLBACK_SYMBOL);

export function makeColor(Cesium: any, cssColor: string, alpha: number): any {
    const a = clamp01(alpha);
    const base = Cesium.Color?.fromCssColorString?.(cssColor);
    if (base && typeof base.withAlpha === 'function') return base.withAlpha(a);
    if (base && typeof Cesium.Color === 'function') return new Cesium.Color(base.red, base.green, base.blue, a);
    return typeof Cesium.Color === 'function' ? new Cesium.Color(0.22, 0.74, 0.97, a) : { red: 0.22, green: 0.74, blue: 0.97, alpha: a };
}

export function makeColorAttr(Cesium: any, css: string, alpha: number) {
    return typeof Cesium.ColorGeometryInstanceAttribute?.fromColor === 'function'
        ? { color: Cesium.ColorGeometryInstanceAttribute.fromColor(makeColor(Cesium, css, alpha)) }
        : undefined;
}

export function useBillboardMode(Cesium: any, sym: SymbolSpec): boolean {
    if (typeof Cesium.PointPrimitiveCollection !== 'function' || sym.iconUrl) return true;
    const arch = String(sym.pointArchetype ?? '');
    return Boolean(arch && arch !== 'circle' && arch !== 'dot');
}

export const toArchetype = (raw: unknown): PointMarkerArchetype =>
    (raw === 'pin' || raw === 'diamond' || raw === 'badge' ? raw : 'dot');

export function toHaloCss(Cesium: any, cssColor: string): string {
    const c = Cesium.Color?.fromCssColorString?.(cssColor);
    return c ? `rgba(${Math.round(c.red * 255)}, ${Math.round(c.green * 255)}, ${Math.round(c.blue * 255)}, 0.28)` : 'rgba(56, 189, 248, 0.28)';
}

export function toDegreesArray(Cesium: any, pts: Array<[number, number]> | Array<[number, number, number]>, useHeights = false): any {
    if (useHeights) {
        const flat: number[] = [];
        for (const p of pts) flat.push(p[0], p[1], (p as [number, number, number])[2] ?? 0);
        if (typeof Cesium.Cartesian3?.fromDegreesArrayHeights === 'function') return Cesium.Cartesian3.fromDegreesArrayHeights(flat);
    } else if (typeof Cesium.Cartesian3?.fromDegreesArray === 'function') {
        const flat: number[] = [];
        for (const p of pts) flat.push(p[0], p[1]);
        return Cesium.Cartesian3.fromDegreesArray(flat);
    }
    return pts.map((p) => Cesium.Cartesian3.fromDegrees(p[0], p[1], useHeights ? ((p as [number, number, number])[2] ?? 0) : 0));
}

export function inferGeomType(p: number, l: number, g: number): string {
    const kinds = [p > 0 ? 'Point' : '', l > 0 ? 'LineString' : '', g > 0 ? 'Polygon' : ''].filter(Boolean);
    return kinds.length === 1 ? kinds[0] : 'GeometryCollection';
}

export function resolveInstanceRect(geometry: any, outer: Array<[number, number]>): GroundRectBounds {
    const rect = geometry?.rectangle;
    if (
        rect
        && Number.isFinite(rect.west)
        && Number.isFinite(rect.south)
        && Number.isFinite(rect.east)
        && Number.isFinite(rect.north)
    ) {
        return { west: rect.west, south: rect.south, east: rect.east, north: rect.north };
    }
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < outer.length; i += 1) {
        const lng = outer[i][0];
        const lat = outer[i][1];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
    }
    return {
        west: minLng * EARTH_DEG_TO_RAD,
        south: minLat * EARTH_DEG_TO_RAD,
        east: maxLng * EARTH_DEG_TO_RAD,
        north: maxLat * EARTH_DEG_TO_RAD,
    };
}

export function buildPolygonHierarchy(Cesium: any, outer: Array<[number, number]>, holes: Array<Array<[number, number]>>): any {
    const outerPos = toDegreesArray(Cesium, outer);
    return typeof Cesium.PolygonHierarchy === 'function'
        ? new Cesium.PolygonHierarchy(outerPos, holes.map((h) => new Cesium.PolygonHierarchy(toDegreesArray(Cesium, h))))
        : { positions: outerPos };
}

export function resolveBillboardImage(Cesium: any, sym: SymbolSpec, cache: Map<string, string>): string {
    if (sym.iconUrl) return sym.iconUrl;
    const symArch = toArchetype(sym.pointArchetype);
    const symSize = Math.max(14, Math.round(sym.iconSize || (sym.pointRadius || 6) * 2));
    const symStroke = Math.max(1, sym.strokeWidth || 1.5);
    const key = `${symArch}|${sym.fillColor}|${sym.strokeColor}|${symStroke}|${symSize}|${sym.pointEmblem ?? 'none'}`;
    let cached = cache.get(key);
    if (!cached) {
        cached = forgePointSymbol({
            archetype: symArch, fillColor: sym.fillColor, strokeColor: sym.strokeColor,
            strokeWidth: symStroke, haloColor: toHaloCss(Cesium, sym.fillColor),
            sizePx: symSize, emblem: sym.pointEmblem,
        }).dataUrl;
        cache.set(key, cached);
    }
    return cached;
}
