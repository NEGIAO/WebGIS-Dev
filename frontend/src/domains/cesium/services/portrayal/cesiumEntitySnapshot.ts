/** Cesium Entity 表达编译器的源属性快照、材质克隆与静态 SVG 图标生成辅助。 */
import type * as Cesium from 'cesium';
import {
    isSafeIconUrl, isValidColor,
    type LabelSpec, type PresentationOverride, type SymbolSpec,
} from '@common/portrayal';

export interface SourceGraphics {
    point?: Cesium.PointGraphics;
    billboard?: Cesium.BillboardGraphics;
    polygon?: Cesium.PolygonGraphics;
    polyline?: Cesium.PolylineGraphics;
    label?: Cesium.LabelGraphics;
    position?: Cesium.PositionProperty;
    portable: PresentationOverride;
}

export const generatedPositions = new WeakSet<Cesium.PositionProperty>();

/** 从 Property 取当前值仅用于可移植基线；原始动态 Property 另行保留。 */
export function propertyValue<T>(property: { getValue: (time: Cesium.JulianDate) => T } | undefined, time: Cesium.JulianDate): T | undefined {
    return property?.getValue(time);
}

/** 摘取可移植纯色/线宽；不将动态材质强行改成静态。 */
export function portableSource(C: typeof Cesium, entity: Cesium.Entity, time: Cesium.JulianDate): PresentationOverride {
    /** 限幅便携副本；原生 Property 继续保留，非有限数值不进入 sidecar。 */
    const bounded = (number: unknown, min: number, max: number): number | undefined =>
        typeof number === 'number' && Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : undefined;
    /** 只复制协议支持的 CSS 颜色，SDK 原始色不受影响。 */
    const portableColor = (c: Cesium.Color | undefined): string | undefined => {
        const css = c?.toCssColorString();
        return isValidColor(css) ? css : undefined;
    };
    const symbol: Partial<SymbolSpec> = {};
    const fill = entity.polygon?.material;
    if (fill instanceof C.ColorMaterialProperty && fill.isConstant) {
        const fillColor = propertyValue<Cesium.Color>(fill.color, time);
        if (fillColor) { symbol.fillColor = portableColor(fillColor); symbol.fillOpacity = 1; }
    }
    const stroke = entity.polyline?.material;
    if (stroke instanceof C.ColorMaterialProperty && stroke.isConstant) {
        const strokeColor = propertyValue<Cesium.Color>(stroke.color, time);
        if (strokeColor) symbol.strokeColor = portableColor(strokeColor);
    }
    const width = bounded(propertyValue<number>(entity.polyline?.width, time), 0, 64);
    if (width !== undefined) symbol.strokeWidth = width;
    if (entity.point) {
        const c = propertyValue<Cesium.Color>(entity.point.color, time);
        const size = propertyValue<number>(entity.point.pixelSize, time);
        if (c) symbol.fillColor = portableColor(c);
        if (size !== undefined) symbol.pointRadius = bounded(size / 2, 0, 128);
    }
    if (entity.billboard) {
        const image = entity.billboard.image?.getValue(time);
        if (typeof image === 'string' && isSafeIconUrl(image)) symbol.iconUrl = image;
        const bWidth = propertyValue<number>(entity.billboard.width, time);
        const scale = propertyValue<number>(entity.billboard.scale, time) ?? 1;
        if (bWidth !== undefined) symbol.iconSize = bounded(bWidth * scale, 1, 256);
        const rotation = propertyValue<number>(entity.billboard.rotation, time);
        if (rotation !== undefined) symbol.rotation = bounded(-rotation * 180 / Math.PI, -360000, 360000);
    }
    const label: Partial<LabelSpec> = {};
    if (entity.label) {
        const c = propertyValue<Cesium.Color>(entity.label.fillColor, time);
        const text = propertyValue<string>(entity.label.text, time);
        if (c) label.color = portableColor(c);
        if (typeof text === 'string') label.text = text.slice(0, 4096);
        label.enabled = entity.label.show?.isConstant === false || propertyValue<boolean>(entity.label.show, time) !== false;
        const font = propertyValue<string>(entity.label.font, time);
        const match = font?.match(/([\d.]+)px\s+(.+)$/);
        const scale = propertyValue<number>(entity.label.scale, time) ?? 1;
        if (match) {
            label.fontSize = bounded(Number(match[1]) * scale, 6, 96);
            const family = match[2].slice(0, 256);
            if (!['__proto__', 'prototype', 'constructor'].includes(family)) label.fontFamily = family;
            label.fontWeight = /(?:bold|[6-9]00)/.test(font || '') ? 'bold' : 'normal';
        }
        const halo = propertyValue<Cesium.Color>(entity.label.outlineColor, time);
        if (halo) label.haloColor = portableColor(halo);
        const haloWidth = propertyValue<number>(entity.label.outlineWidth, time);
        if (haloWidth !== undefined) label.haloWidth = bounded(haloWidth, 0, 16);
        const offset = propertyValue<Cesium.Cartesian2>(entity.label.pixelOffset, time);
        if (offset) { label.offsetX = bounded(offset.x, -1024, 1024); label.offsetY = bounded(offset.y, -1024, 1024); }
        const background = propertyValue<Cesium.Color>(entity.label.backgroundColor, time);
        if (background) label.backgroundColor = portableColor(background);
        const showBackground = propertyValue<boolean>(entity.label.showBackground, time);
        if (showBackground !== undefined) label.backgroundEnabled = showBackground;
    }
    return { symbol, label };
}

/** 保留原图形对象副本；重新编译从原始属性开始，避免 opacity 或状态反复累乘。 */
export function remember(C: typeof Cesium, entity: Cesium.Entity, time: Cesium.JulianDate): SourceGraphics {
    const result: SourceGraphics = {
        point: entity.point?.clone(), billboard: entity.billboard?.clone(), polygon: entity.polygon?.clone(),
        polyline: entity.polyline?.clone(), label: entity.label?.clone(), position: entity.position,
        portable: portableSource(C, entity, time),
    };
    if (result.polygon?.material) result.polygon.material = cloneMaterial(C, result.polygon.material);
    if (result.polyline?.material) result.polyline.material = cloneMaterial(C, result.polyline.material);
    return result;
}

/** 复制常见材质容器而保留原始动态颜色 Property，避免 opacity 改写来源容器。 */
export function cloneMaterial(C: typeof Cesium, material: Cesium.MaterialProperty): Cesium.MaterialProperty {
    if (material instanceof C.ColorMaterialProperty) return new C.ColorMaterialProperty(material.color);
    if (material instanceof C.PolylineDashMaterialProperty) return new C.PolylineDashMaterialProperty({ color: material.color, gapColor: material.gapColor, dashLength: material.dashLength, dashPattern: material.dashPattern });
    if (material instanceof C.PolylineOutlineMaterialProperty) return new C.PolylineOutlineMaterialProperty({ color: material.color, outlineColor: material.outlineColor, outlineWidth: material.outlineWidth });
    if (material instanceof C.ImageMaterialProperty) return new C.ImageMaterialProperty({ image: material.image, color: material.color, repeat: material.repeat, transparent: material.transparent });
    return material;
}

/** 只恢复表达属性；几何与贴地由业务/地形策略维护，不能被首次样式快照回滚。 */
export function restore(C: typeof Cesium, entity: Cesium.Entity, source: SourceGraphics, skipPolygonMaterial = false): void {
    const marker = entity.point || entity.billboard;
    const heightReference = marker?.heightReference;
    const disableDepthTestDistance = marker?.disableDepthTestDistance;
    const labelHeightReference = entity.label?.heightReference;
    entity.point = source.point?.clone(); entity.billboard = source.billboard?.clone();
    for (const graphics of [entity.point, entity.billboard]) if (graphics && marker) {
        graphics.heightReference = heightReference;
        graphics.disableDepthTestDistance = disableDepthTestDistance;
    }
    if (entity.polygon && source.polygon) {
        if (!skipPolygonMaterial) entity.polygon.material = source.polygon.material ? cloneMaterial(C, source.polygon.material) : new C.ColorMaterialProperty(C.Color.WHITE);
        entity.polygon.outline = source.polygon.outline;
        entity.polygon.outlineColor = source.polygon.outlineColor;
        entity.polygon.outlineWidth = source.polygon.outlineWidth;
    }
    if (entity.polyline && source.polyline) {
        entity.polyline.material = source.polyline.material ? cloneMaterial(C, source.polyline.material) : new C.ColorMaterialProperty(C.Color.WHITE);
        entity.polyline.width = source.polyline.width;
    }
    entity.label = source.label?.clone();
    if (entity.label) entity.label.heightReference = labelHeightReference;
    // 仅移除本编译器生成的标签锚点，保留外部更新的点位和动态 PositionProperty。
    if (entity.position && generatedPositions.has(entity.position)) entity.position = undefined;
}

/** SVG 属性转义，颜色和 URL 仍须通过共同协议校验。 */
export function xml(str: string): string {
    return str.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] || c);
}

/** 非圆点形使用静态矢量广告牌，避免引入额外符号库。 */
export function markerImage(symbol: SymbolSpec): string {
    const shapes: Record<SymbolSpec['pointShape'], string> = {
        circle: '<circle cx="16" cy="16" r="12"/>', square: '<rect x="4" y="4" width="24" height="24"/>',
        triangle: '<path d="M16 3L30 29H2Z"/>', diamond: '<path d="M16 2L30 16L16 30L2 16Z"/>',
        star: '<path d="M16 2L20 11L30 12L23 19L25 29L16 24L7 29L9 19L2 12L12 11Z"/>',
    };
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g fill="${xml(symbol.fillColor)}" fill-opacity="${symbol.fillOpacity}" stroke="${xml(symbol.strokeColor)}" stroke-width="${symbol.strokeWidth}" stroke-opacity="${symbol.strokeOpacity}">${shapes[symbol.pointShape]}</g></svg>`)}`;
}

/** 填充图案由图片材质平铺；图案不宣称具有固定地面米制间隔。 */
export function patternImage(symbol: SymbolSpec): string {
    const marks = symbol.fillPattern === 'dots' ? '<circle cx="8" cy="8" r="2"/>' : `<path d="M-4 4L4-4M0 16L16 0M12 20L20 12" fill="none"/>${symbol.fillPattern === 'crosshatch' ? '<path d="M0 0L16 16" fill="none"/>' : ''}`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${xml(symbol.fillColor)}" fill-opacity="${symbol.fillOpacity}"/><g fill="${xml(symbol.strokeColor)}" stroke="${xml(symbol.strokeColor)}" stroke-width="1">${marks}</g></svg>`)}`;
}
