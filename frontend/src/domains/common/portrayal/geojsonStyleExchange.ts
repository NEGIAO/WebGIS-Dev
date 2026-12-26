/**
 * GeoJSON 符号系统交换（引擎中立）
 *
 * 职责：
 * - 导出：把统一 StyleDocument 解析后的 SymbolSpec 映射为标准 simplestyle 属性
 *   （fill / fill-opacity / stroke / stroke-opacity / stroke-width / marker-color / marker-size），
 *   并在 FeatureCollection 根对象可选内嵌 `webgisPresentation` sidecar 供本平台无损往返。
 * - 导入：按「webgisPresentation 无损 sidecar → class 唯一值（每类统一样式）→
 *   单属性色值唯一值（适配耕地地块每块异色）→ 逐要素 sourceStyles 兜底」四级优先级提取 StyleDocument。
 *
 * 边界：不持有 OL / Cesium 对象，纯数据操作。
 */

import { DEFAULT_OTHER_COLOR } from './classification';
import {
    createStyleDocument,
    deserializePresentation,
    isValidColor,
    serializePresentation,
} from './documents';
import { parseCssColor } from './kmlStyleExchange';
import { resolvePresentation } from './resolve';
import type { PresentationOverride, StyleDocument, SymbolSpec } from './types';

/** FeatureCollection 根对象内嵌完整 StyleDocument 的字段名（本平台无损往返锚点）。 */
export const GEOJSON_PRESENTATION_KEY = 'webgisPresentation';

/** 色彩属性唯一值推导候选顺序。 */
const UNIQUE_COLOR_FIELDS = ['fill', 'source_color', 'marker-color', 'stroke'] as const;

/** 将 CSS 颜色按比例压暗为 #rrggbb（缺省描边推导）。 */
function darkenColorHex(color: string, factor = 0.72): string {
    const parsed = parseCssColor(color);
    if (!parsed) return DEFAULT_OTHER_COLOR;
    const clamp = (value: number) =>
        Math.max(0, Math.min(255, Math.round(value * factor)))
            .toString(16)
            .padStart(2, '0');
    return `#${clamp(parsed.r)}${clamp(parsed.g)}${clamp(parsed.b)}`;
}

/** 解析有限数值（兼容字符串数值，如 KML ExtendedData 往返）。 */
function toFiniteNumber(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
}

/** 钳制数值到指定区间。 */
function clampRange(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/**
 * 把有效 SymbolSpec 映射为标准 simplestyle 属性对象。
 * @param symbol resolvePresentation 产出的符号定义
 * @param geometryType GeoJSON 几何类型（Polygon / LineString / Point 等）
 */
export function symbolToSimplestyleProperties(
    symbol: SymbolSpec,
    geometryType: string,
): Record<string, unknown> {
    const kind = String(geometryType || '');
    if (kind === 'LineString' || kind === 'MultiLineString') {
        return {
            stroke: symbol.strokeColor,
            'stroke-opacity': Number(clampRange(symbol.strokeOpacity, 0, 1).toFixed(3)),
            'stroke-width': Number(clampRange(symbol.strokeWidth, 0, 64).toFixed(2)),
        };
    }
    if (kind === 'Point' || kind === 'MultiPoint') {
        const radius = Number(symbol.pointRadius) || 6;
        const markerSize = radius <= 5 ? 'small' : radius >= 10 ? 'large' : 'medium';
        return {
            'marker-color': symbol.fillColor,
            'marker-size': markerSize,
            fill: symbol.fillColor,
            stroke: symbol.strokeColor,
        };
    }
    return {
        fill: symbol.fillColor,
        'fill-opacity': Number(clampRange(symbol.fillOpacity, 0, 1).toFixed(3)),
        stroke: symbol.strokeColor,
        'stroke-opacity': Number(clampRange(symbol.strokeOpacity, 0, 1).toFixed(3)),
        'stroke-width': Number(clampRange(symbol.strokeWidth, 0, 64).toFixed(2)),
    };
}

/**
 * 为导出的 GeoJSON FeatureCollection 写入 simplestyle 逐要素属性与可选 `webgisPresentation` sidecar。
 * 未提供 presentation 时原样返回。
 */
export function applyPresentationToGeoJsonFeatureCollection(
    fc: any,
    presentation: StyleDocument | null | undefined,
    options: { embedPresentation?: boolean; includeSimplestyle?: boolean } = {},
): any {
    if (!fc || typeof fc !== 'object' || !presentation) return fc;
    const includeSimplestyle = options.includeSimplestyle !== false;
    const embedPresentation = options.embedPresentation !== false;

    const features = Array.isArray(fc.features)
        ? fc.features.map((feature: any, index: number) => {
            if (!feature || typeof feature !== 'object') return feature;
            const rawProps = feature.properties && typeof feature.properties === 'object'
                ? feature.properties
                : {};
            const featureId = String(
                feature.id ?? rawProps.id ?? rawProps.ID ?? `f-${index + 1}`,
            );
            if (!includeSimplestyle) {
                return feature.id !== undefined ? feature : { ...feature, id: featureId };
            }
            const resolved = resolvePresentation(presentation, {
                featureId,
                properties: rawProps,
            });
            const styleProps = symbolToSimplestyleProperties(
                resolved.symbol,
                String(feature.geometry?.type || ''),
            );
            return {
                ...feature,
                id: featureId,
                properties: {
                    ...rawProps,
                    ...styleProps,
                },
            };
        })
        : fc.features;

    const next: Record<string, unknown> = {
        ...fc,
        ...(Array.isArray(fc.features) ? { features } : {}),
    };
    if (embedPresentation) {
        next[GEOJSON_PRESENTATION_KEY] = JSON.parse(serializePresentation(presentation));
    }
    return next;
}

/**
 * 解析单要素属性中的 simplestyle / 平台矢量化颜色属性。
 * 识别键：fill, fill-opacity, stroke, stroke-opacity, stroke-width, marker-color, marker-size,
 *        source_color, fillColor, strokeColor, color。
 * 无任何有效样式键时返回 null。
 */
export function parseFeatureSimplestyle(
    properties: Record<string, unknown> | null | undefined,
): Partial<SymbolSpec> | null {
    if (!properties || typeof properties !== 'object') return null;

    const symbol: Partial<SymbolSpec> = {};
    let matched = false;

    const rawFill = [
        properties.fill,
        properties.source_color,
        properties.fillColor,
        properties['marker-color'],
        properties.color,
    ].find((candidate) => isValidColor(candidate));
    if (typeof rawFill === 'string') {
        symbol.fillColor = rawFill.trim();
        matched = true;
    }

    const rawStroke = [properties.stroke, properties.strokeColor].find((candidate) => isValidColor(candidate));
    if (typeof rawStroke === 'string') {
        symbol.strokeColor = rawStroke.trim();
        matched = true;
    }

    const fillOpacity = toFiniteNumber(properties['fill-opacity']);
    if (fillOpacity !== undefined) {
        symbol.fillOpacity = clampRange(fillOpacity, 0, 1);
        matched = true;
    }

    const strokeOpacity = toFiniteNumber(properties['stroke-opacity']);
    if (strokeOpacity !== undefined) {
        symbol.strokeOpacity = clampRange(strokeOpacity, 0, 1);
        matched = true;
    }

    const strokeWidth = toFiniteNumber(properties['stroke-width']);
    if (strokeWidth !== undefined) {
        symbol.strokeWidth = clampRange(strokeWidth, 0, 64);
        matched = true;
    }

    const markerSize = String(properties['marker-size'] ?? '').trim().toLowerCase();
    if (markerSize === 'small') {
        symbol.pointRadius = 4;
        matched = true;
    } else if (markerSize === 'medium') {
        symbol.pointRadius = 6;
        matched = true;
    } else if (markerSize === 'large') {
        symbol.pointRadius = 10;
        matched = true;
    }

    if (!matched) return null;

    // 仅有填充色 / source_color 时自动补齐协调描边与满不透明度，保证导入可见且层次清晰
    if (symbol.fillColor) {
        if (!symbol.strokeColor) symbol.strokeColor = darkenColorHex(symbol.fillColor);
        if (symbol.fillOpacity === undefined) symbol.fillOpacity = 1;
        if (symbol.strokeOpacity === undefined) symbol.strokeOpacity = 1;
        if (symbol.strokeWidth === undefined) symbol.strokeWidth = 1.5;
    }
    return symbol;
}

/** 构造规范化默认符号（避免不同要素缺字段时风格漂移）。 */
function defaultSymbolFromOther(): Partial<SymbolSpec> {
    return {
        fillColor: DEFAULT_OTHER_COLOR,
        strokeColor: darkenColorHex(DEFAULT_OTHER_COLOR),
        fillOpacity: 1,
        strokeOpacity: 1,
        strokeWidth: 1.5,
    };
}

/** 规范化符号对象的稳定比较签名。 */
function symbolSignature(symbol: Partial<SymbolSpec>): string {
    return JSON.stringify([
        symbol.fillColor ?? '',
        symbol.fillOpacity ?? '',
        symbol.strokeColor ?? '',
        symbol.strokeOpacity ?? '',
        symbol.strokeWidth ?? '',
        symbol.pointRadius ?? '',
    ]);
}

interface ParsedStyledEntry {
    featureId: string;
    properties: Record<string, unknown>;
    symbol: Partial<SymbolSpec>;
    signature: string;
}

/** 尝试按单一字段构建 unique 渲染器；要求字段在全部带样式要素中非空、映射一致且基数 <= 256。 */
function tryBuildUniqueRenderer(
    entries: ParsedStyledEntry[],
    field: string,
    titleField?: string,
    labelField?: string,
): StyleDocument | null {
    const byValue = new Map<string, { symbol: Partial<SymbolSpec>; signature: string; title?: string }>();
    for (const entry of entries) {
        const rawValue = entry.properties[field];
        if (typeof rawValue !== 'string' || !rawValue.trim()) return null;
        const key = rawValue;
        const existing = byValue.get(key);
        if (existing) {
            if (existing.signature !== entry.signature) return null;
        } else {
            if (byValue.size >= 256) return null;
            const rawTitle = titleField ? entry.properties[titleField] : undefined;
            const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined;
            byValue.set(key, { symbol: entry.symbol, signature: entry.signature, title });
        }
    }
    if (!byValue.size) return null;
    const values = [...byValue.entries()].map(([value, info]) => ({
        value,
        ...(info.title ? { title: info.title } : {}),
        symbol: info.symbol,
    }));
    return createStyleDocument({
        sourcePolicy: 'replace',
        renderer: {
            type: 'unique',
            field,
            values,
            defaultSymbol: defaultSymbolFromOther(),
        },
        label: {
            enabled: false,
            ...(labelField ? { field: labelField } : {}),
        },
    });
}

/**
 * 从 GeoJSON 数据对象中提取 StyleDocument（支持 FeatureCollection 与单 Feature）。
 * 优先级：
 *   1. `webgisPresentation` 原生 sidecar（无损往返）
 *   2. `class` 唯一值渲染（如土地利用分类，每类样式一致）
 *   3. `fill` / `source_color` / `marker-color` / `stroke` 单属性唯一值（适配耕地地块每块异色）
 *   4. 逐要素 `sourceStyles` 兜底（>256 色或混合逐要素样式）
 * 无样式信息返回 null。
 */
export function extractGeoJsonPresentation(geojsonData: any): StyleDocument | null {
    if (!geojsonData || typeof geojsonData !== 'object') return null;

    // 优先级 1：本平台原生 StyleDocument sidecar
    const sidecar = geojsonData[GEOJSON_PRESENTATION_KEY];
    if (sidecar !== undefined && sidecar !== null) {
        try {
            return deserializePresentation(sidecar);
        } catch {
            /* 非法 sidecar 安全降级到 simplestyle 解析 */
        }
    }

    const features: any[] = Array.isArray(geojsonData.features)
        ? geojsonData.features
        : geojsonData.type === 'Feature'
            ? [geojsonData]
            : [];
    if (!features.length) return null;

    const styledEntries: ParsedStyledEntry[] = [];
    let hasClassCn = false;
    let hasParcelId = false;

    features.forEach((feature, index) => {
        if (!feature || typeof feature !== 'object') return;
        const props = feature.properties && typeof feature.properties === 'object'
            ? feature.properties
            : {};
        const symbol = parseFeatureSimplestyle(props);
        if (!symbol) return;
        if (typeof props.class_cn === 'string' && props.class_cn.trim()) hasClassCn = true;
        if (props.parcel_id !== undefined && props.parcel_id !== null) hasParcelId = true;
        const featureId = String(feature.id ?? props.id ?? props.ID ?? `f-${index + 1}`);
        styledEntries.push({
            featureId,
            properties: props,
            symbol,
            signature: symbolSignature(symbol),
        });
    });

    if (!styledEntries.length) return null;

    // 优先级 2：按 class 唯一值渲染（要求同 class 样式完全一致，如土地利用分类）
    const byClass = tryBuildUniqueRenderer(
        styledEntries,
        'class',
        hasClassCn ? 'class_cn' : undefined,
        hasClassCn ? 'class_cn' : 'class',
    );
    if (byClass) return byClass;

    // 优先级 3：按单一颜色字段唯一值渲染（耕地地块每块不同色可直接逐块上色并可编辑）
    const fallbackLabelField = hasClassCn ? 'class_cn' : hasParcelId ? 'parcel_id' : undefined;
    for (const colorField of UNIQUE_COLOR_FIELDS) {
        const byColor = tryBuildUniqueRenderer(styledEntries, colorField, undefined, fallbackLabelField);
        if (byColor) return byColor;
    }

    // 优先级 4：逐要素 sourceStyles 兜底（覆盖 >256 种颜色或每要素独立线宽/透明度组合）
    const sourceStyles: Record<string, PresentationOverride> = {};
    for (const entry of styledEntries) {
        sourceStyles[entry.featureId] = { symbol: entry.symbol };
    }
    return createStyleDocument({
        sourcePolicy: 'preserve',
        sourceStyles,
        label: { enabled: false },
    });
}
