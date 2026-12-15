/** OpenLayers 表达编译器：中立符号/文本转 Canvas Style 与 WebGL flat style。 */
import { asArray } from 'ol/color';
import { Circle as CircleStyle, Fill, Icon, RegularShape, Stroke, Style, Text } from 'ol/style';
import type { FlatStyle } from 'ol/style/flat';
import type Geometry from 'ol/geom/Geometry';
import Point from 'ol/geom/Point';
import type { LabelSpec, PresentationOverride, ResolvedPresentation, SymbolSpec } from '@common/portrayal/types';
import { forgePillLabel, forgePointSymbol, getDashArray } from '@common/portrayal';
import { isSafeIconUrl } from '@common/portrayal/documents';

const patternCache = new Map<string, CanvasPattern>();

/** 合成颜色自身 alpha 和样式 alpha；图层/父组 opacity 由 OL 原生层负责，避免双乘。 */
export function olColorWithOpacity(color: string, opacity = 1): string {
    try {
        const [r, g, b, a = 1] = asArray(color);
        return `rgba(${r},${g},${b},${a * opacity})`;
    } catch {
        return `rgba(47,125,60,${opacity})`;
    }
}

/** 将来源颜色转换成可序列化颜色，仅接收实际颜色值，保留动态渐变在原生句柄中。 */
function readColor(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && value.length >= 3) {
        return `rgba(${value[0]},${value[1]},${value[2]},${value[3] ?? 1})`;
    }
    return undefined;
}

/** 从来源 Style 抽取中立可移植字段，供 source sidecar 与跨渲染路径恢复。 */
export function extractOlSourcePresentation(value: Style | Style[] | null | undefined): PresentationOverride {
    const first = Array.isArray(value) ? value[0] : value;
    if (!first) return {};
    const fill = readColor(first.getFill()?.getColor());
    const stroke = first.getStroke();
    const strokeColor = readColor(stroke?.getColor());
    const image = first.getImage();
    const text = first.getText();
    // 原生来源可以超出便携协议预算；只限制 sidecar，不修改原生 SDK 样式。
    const bounded = (input: unknown, minimum: number, maximum: number): number | undefined =>
        typeof input === 'number' && Number.isFinite(input) ? Math.min(maximum, Math.max(minimum, input)) : undefined;
    const symbol: Partial<SymbolSpec> = {};
    if (fill) { symbol.fillColor = fill; symbol.fillOpacity = 1; }
    if (strokeColor) symbol.strokeColor = strokeColor;
    const strokeWidth = bounded(stroke?.getWidth(), 0, 64);
    if (strokeWidth !== undefined) symbol.strokeWidth = strokeWidth;
    if (image instanceof CircleStyle) {
        const radius = bounded(image.getRadius(), 0, 128);
        if (radius !== undefined) symbol.pointRadius = radius;
        const imageFill = readColor(image.getFill()?.getColor());
        if (imageFill) symbol.fillColor = imageFill;
    } else if (image instanceof Icon) {
        const src = image.getSrc();
        // Canvas/图像句柄的运行时缓存键并非可移植 URL，留在原生 Style 中。
        if (src && isSafeIconUrl(src)) symbol.iconUrl = src;
        const width = bounded(image.getWidth(), 1, 256);
        if (width !== undefined) symbol.iconSize = width;
    }
    const rotation = bounded(image ? image.getRotation() * 180 / Math.PI : undefined, -360000, 360000);
    if (rotation !== undefined) symbol.rotation = rotation;
    const label: Partial<LabelSpec> = {};
    if (text) {
        label.enabled = text.getScale() !== 0;
        const fillColor = readColor(text.getFill()?.getColor());
        const haloColor = readColor(text.getStroke()?.getColor());
        if (fillColor) label.color = fillColor;
        if (haloColor) label.haloColor = haloColor;
        const font = text.getFont();
        const size = font?.match(/(\d+(?:\.\d+)?)px/);
        const scale = text.getScaleArray()[0];
        const fontSize = bounded(size ? Number(size[1]) * scale : undefined, 6, 96);
        if (fontSize !== undefined) label.fontSize = fontSize;
        if (scale === 0) label.enabled = false;
        if (font) label.fontFamily = font.replace(/^.*?\d+(?:\.\d+)?px\s*/, '');
        if (font?.includes('bold')) label.fontWeight = 'bold';
        const haloWidth = bounded(text.getStroke()?.getWidth(), 0, 16);
        if (haloWidth !== undefined) label.haloWidth = haloWidth;
        const offsetX = bounded(text.getOffsetX(), -1024, 1024);
        const offsetY = bounded(text.getOffsetY(), -1024, 1024);
        if (offsetX !== undefined) label.offsetX = offsetX;
        if (offsetY !== undefined) label.offsetY = offsetY;
        label.placement = text.getPlacement();
        const repeat = bounded(text.getRepeat(), 0, 10000);
        if (repeat !== undefined) label.repeat = repeat;
        const background = readColor(text.getBackgroundFill()?.getColor());
        if (background) { label.backgroundColor = background; label.backgroundEnabled = true; }
        const content = text.getText();
        if (typeof content === 'string' && content.trim()) label.text = content;
    }
    return { symbol, label };
}

/** 以有界缓存生成纹理填充；无 DOM 的测试环境保持纯色可执行。 */
function patternedFill(symbol: SymbolSpec): string | CanvasPattern {
    const color = olColorWithOpacity(symbol.fillColor, symbol.fillOpacity);
    if (symbol.fillPattern === 'solid' || typeof document === 'undefined') return color;
    const key = `${symbol.fillPattern}:${color}:${symbol.strokeColor}`;
    const cached = patternCache.get(key);
    if (cached) return cached;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 12;
    const ctx = canvas.getContext('2d');
    if (!ctx) return color;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 12, 12);
    ctx.strokeStyle = olColorWithOpacity(symbol.strokeColor, symbol.fillOpacity);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = 1;
    if (symbol.fillPattern === 'dots') {
        ctx.beginPath(); ctx.arc(6, 6, 1.3, 0, Math.PI * 2); ctx.fill();
    } else {
        ctx.beginPath(); ctx.moveTo(-3, 3); ctx.lineTo(9, 15); ctx.moveTo(3, -3); ctx.lineTo(15, 9);
        if (symbol.fillPattern === 'crosshatch') { ctx.moveTo(-3, 9); ctx.lineTo(9, -3); ctx.moveTo(3, 15); ctx.lineTo(15, 3); }
        ctx.stroke();
    }
    const pattern = ctx.createPattern(canvas, 'repeat');
    if (!pattern) return color;
    if (patternCache.size >= 64) patternCache.delete(patternCache.keys().next().value!);
    patternCache.set(key, pattern);
    return pattern;
}

/** 编译点图形，统一屏幕尺寸与顺时针旋转，图标加载由 OL 原生资源缓存管理。 */
function compileImage(symbol: SymbolSpec) {
    const fill = new Fill({ color: olColorWithOpacity(symbol.fillColor, symbol.fillOpacity) });
    const stroke = new Stroke({ color: olColorWithOpacity(symbol.strokeColor, symbol.strokeOpacity), width: symbol.strokeWidth });
    const rotation = symbol.rotation * Math.PI / 180;
    if (symbol.iconUrl) return new Icon({ src: symbol.iconUrl, width: symbol.iconSize, rotation, crossOrigin: 'anonymous' });
    if (symbol.pointArchetype) {
        const forged = forgePointSymbol({
            archetype: symbol.pointArchetype,
            emblem: symbol.pointEmblem ?? 'none',
            fillColor: symbol.fillColor,
            strokeColor: '#FFFFFF',
            strokeWidth: Math.min(3, Math.max(1.5, symbol.strokeWidth || 2)),
            haloColor: olColorWithOpacity(symbol.fillColor, 0.28),
            sizePx: symbol.iconSize || Math.max(18, symbol.pointRadius * 3.5),
        });
        if (forged.dataUrl) {
            return new Icon({
                src: forged.dataUrl,
                width: forged.width,
                height: forged.height,
                anchor: [forged.anchorX, forged.anchorY],
                anchorXUnits: 'fraction',
                anchorYUnits: 'fraction',
                rotation,
            });
        }
    }
    if (symbol.pointShape === 'circle') return new CircleStyle({ radius: symbol.pointRadius, fill, stroke, rotation });
    const points = symbol.pointShape === 'triangle' ? 3 : symbol.pointShape === 'star' ? 5 : 4;
    return new RegularShape({ points, radius: symbol.pointRadius, radius2: symbol.pointShape === 'star' ? symbol.pointRadius * .45 : undefined,
        angle: symbol.pointShape === 'square' ? Math.PI / 4 : 0, rotation, fill, stroke });
}

/** 编译可叠加的面/线/点符号；外衬为同一要素的第二个 Style，不创建新业务对象。 */
export function compileOlGeometry(resolved: ResolvedPresentation): Style[] {
    const symbol = resolved.symbol;
    const stroke = new Stroke({ color: olColorWithOpacity(symbol.strokeColor, symbol.strokeOpacity), width: symbol.strokeWidth,
        lineDash: getDashArray(symbol.lineDash), lineCap: symbol.lineCap, lineJoin: symbol.lineJoin });
    const result: Style[] = [];
    if (symbol.casingWidth > 0) result.push(new Style({ stroke: new Stroke({ color: symbol.casingColor,
        width: symbol.strokeWidth + symbol.casingWidth * 2, lineCap: symbol.lineCap, lineJoin: symbol.lineJoin }) }));
    result.push(new Style({ fill: new Fill({ color: patternedFill(symbol) }), stroke, image: compileImage(symbol) }));
    return result;
}

/** 计算面内、线中点等文字锚点；MultiGeometry 每个业务要素默认只标一次。 */
export function olLabelGeometry(feature: { getGeometry?: () => Geometry | undefined }, placement: LabelSpec['placement']): Geometry | undefined {
    const geometry = feature.getGeometry?.();
    if (!geometry || placement === 'line') return geometry;
    const geom = geometry as Geometry & {
        getInteriorPoint?: () => Geometry; getInteriorPoints?: () => { getPoints: () => Point[] };
        getCoordinateAt?: (fraction: number) => number[]; getLineStrings?: () => Array<{ getCoordinateAt: (f: number) => number[] }>;
        getPoints?: () => Point[];
    };
    if (geom.getInteriorPoint) return geom.getInteriorPoint();
    if (geom.getInteriorPoints) return geom.getInteriorPoints().getPoints()[0];
    if (geom.getCoordinateAt) return new Point(geom.getCoordinateAt(.5));
    if (geom.getLineStrings) {
        const line = geom.getLineStrings()[0];
        return line ? new Point(line.getCoordinateAt(.5)) : undefined;
    }
    if (geom.getPoints) return geom.getPoints()[0];
    return geometry;
}

/** 编译独立文本 Style；enabled/尺度/预算在调用方合成，避免绕过图层显隐。 */
export function compileOlLabel(label: LabelSpec, text: string): Style {
    const padX = label.paddingX ?? label.padding;
    const padY = label.paddingY ?? label.padding;
    return new Style({ geometry: (feature) => olLabelGeometry(feature as { getGeometry: () => Geometry | undefined }, label.placement),
        text: new Text({ text, font: `${label.fontWeight} ${label.fontSize}px ${label.fontFamily}`,
            fill: new Fill({ color: label.color }), stroke: new Stroke({ color: label.haloColor, width: label.haloWidth }),
            backgroundFill: label.backgroundEnabled && label.placement === 'point' ? new Fill({ color: label.backgroundColor }) : undefined,
            backgroundStroke: label.backgroundEnabled && label.placement === 'point' && label.borderColor && (label.borderWidth ?? 0) > 0
                ? new Stroke({ color: label.borderColor, width: label.borderWidth }) : undefined,
            padding: [padY, padX, padY, padX], offsetX: label.offsetX, offsetY: label.offsetY,
            placement: label.placement, repeat: label.placement === 'line' && label.repeat > 0 ? label.repeat : undefined,
            overflow: false, textAlign: 'center', declutterMode: label.declutter ? 'declutter' : 'none' }) });
}

/**
 * 编译圆角胶囊标牌 Style（SymbolForge 位图，含底板与文字）。
 * 核心逻辑：OL Text 的 backgroundFill 恒为直角矩形，故圆角底板改由高清位图承载；
 * 仅点锚点且开启底板、圆角 > 0 时生效，其余情况返回 null 由调用方回退 compileOlLabel。
 * @param label 解析后的标注规格
 * @param text 标注文本
 * @returns 胶囊 Style；不适用圆角时返回 null
 */
export function compileOlPillLabel(label: LabelSpec, text: string): Style | null {
    if (!label.backgroundEnabled || label.placement !== 'point' || !(Number(label.borderRadius) > 0) || !text) return null;
    const pill = forgePillLabel({
        text, fontFamily: label.fontFamily, fontSize: label.fontSize, fontWeight: label.fontWeight,
        textColor: label.color, backgroundColor: label.backgroundColor,
        borderColor: label.borderColor ?? '', borderWidth: label.borderWidth ?? 0,
        paddingX: label.paddingX ?? label.padding, paddingY: label.paddingY ?? label.padding,
        haloColor: label.haloColor, haloWidth: label.haloWidth, borderRadius: label.borderRadius,
    });
    if (!pill.dataUrl) return null;
    return new Style({
        geometry: (feature) => olLabelGeometry(feature as { getGeometry: () => Geometry | undefined }, label.placement),
        image: new Icon({ src: pill.dataUrl, width: pill.width, height: pill.height,
            anchor: [0.5, 0.5], anchorXUnits: 'fraction', anchorYUnits: 'fraction',
            // OL Icon.offset 是精灵图子区域裁剪偏移，不是位置偏移；位置偏移必须用 displacement。
            displacement: [label.offsetX, -label.offsetY], declutterMode: label.declutter ? 'declutter' : 'none' }),
    });
}

/** 按规格选择胶囊位图或原生文字 Style；调用方无需关心圆角分支。 */
export function compileOlLabelAuto(label: LabelSpec, text: string): Style {
    return compileOlPillLabel(label, text) ?? compileOlLabel(label, text);
}

/**
 * 将来源 OL 原生 Style（含 KML 内联 PolyStyle/LineStyle）转成中立符号字段，
 * 供大数据图层走 WebGL flat 通道在 GPU 批量绘制。图标/图案/虚线/多描边等
 * WebGL 无法等价表达的样式返回 null，由调用方回退 Canvas 保留完整语义。
 */
export function nativeOlStylesToSymbol(value: Style | Style[] | null | undefined, geometryType?: string): Partial<SymbolSpec> | null {
    if (!value) return {};
    const list = (Array.isArray(value) ? value : [value]).filter(Boolean);
    const symbol: Partial<SymbolSpec> = {};
    let paintedStyles = 0;
    for (const style of list) {
        const fill = style.getFill?.();
        const stroke = style.getStroke?.();
        const image = style.getImage?.();
        if (!fill && !stroke && !image) continue;
        if (image) {
            // KML 解析器会为面/线样式挂上默认图钉 Icon；非点要素的图片样式不参与渲染，直接忽略。
            const nonPointGeometry = geometryType !== undefined && geometryType !== 'Point' && geometryType !== 'MultiPoint';
            if (!nonPointGeometry) {
                if (!(image instanceof CircleStyle)) return null;
                const radius = image.getRadius();
                if (!Number.isFinite(radius)) return null;
                const imageFill = readColor(image.getFill()?.getColor());
                const imageStroke = readColor(image.getStroke()?.getColor());
                const imageWidth = image.getStroke()?.getWidth();
                if (imageFill === undefined) return null;
                symbol.pointRadius = radius;
                symbol.fillColor = imageFill;
                symbol.fillOpacity = 1;
                if (imageStroke !== undefined) symbol.strokeColor = imageStroke;
                if (typeof imageWidth === 'number' && Number.isFinite(imageWidth)) symbol.strokeWidth = imageWidth;
                paintedStyles++;
                continue;
            }
        }
        paintedStyles++;
        if (fill) {
            const color = readColor(fill.getColor());
            if (color === undefined) return null;
            symbol.fillColor = color;
            symbol.fillOpacity = 1;
        }
        if (stroke) {
            const dash = stroke.getLineDash?.();
            if (dash && dash.length) return null;
            const color = readColor(stroke.getColor());
            const width = stroke.getWidth();
            if (color === undefined && !(typeof width === 'number' && width === 0)) return null;
            if (color !== undefined) symbol.strokeColor = color;
            if (typeof width === 'number' && Number.isFinite(width)) symbol.strokeWidth = width;
        }
    }
    // 同一要素存在多组几何描边/填充时 Canvas 会叠加绘制，WebGL flat 无法表达。
    if (paintedStyles > 1) return null;
    return symbol;
}

/** WebGL 使用逐要素预解析属性，支持分类规则，不把 Canvas Style 函数传入 WebGL。 */
export function compileOlWebGLStyle(): FlatStyle {
    return {
        'fill-color': ['get', 'portrayal_Fill'], 'stroke-color': ['get', 'portrayal_Stroke'],
        'stroke-width': ['get', 'portrayal_Width'], 'circle-radius': ['get', 'portrayal_Radius'],
        'circle-fill-color': ['get', 'portrayal_PointFill'], 'circle-stroke-color': ['get', 'portrayal_Stroke'],
        'circle-stroke-width': ['get', 'portrayal_Width'],
    };
}

/** 释放应用级纹理缓存，地图实例卸载时调用，不保留离屏 Canvas。 */
export function clearOlPresentationResources(): void { patternCache.clear(); }
