/**
 * buildingBatchStyling.ts — 合批建筑按高度/用途自动分类设色与逐栋顶点色计算。
 *
 * 原则：
 * - 复用 `@common/portrayal` 的 `buildUniqueRuleDrafts`、`buildClassBreakDrafts`、
 *   `DEFAULT_OTHER_COLOR`、`resolvePresentation`，不在 `domains/cesium` 硬编码 6 位十六进制色值；
 * - 仅对直导 3D 且无 `webgisPresentation` sidecar 的大建筑图层生成自动主题 `StyleDocument`；
 * - 2D→3D 传递带 `importedPresentation` 时不覆盖用户既有样式意图。
 */

import {
    DEFAULT_OTHER_COLOR,
    buildClassBreakDrafts,
    buildUniqueRuleDrafts,
    resolvePresentation,
    type StyleDocument,
} from '@common/portrayal';
import { MAX_EXTRUDE_METERS } from './vectorExtrusion';

export const BUILDING_USAGE_FIELD_KEYS = [
    'usage',
    'use',
    'building_use',
    'building_type',
    'bldg_type',
    'landuse',
    'function',
    'category',
    'class',
    'type',
    'region_class',
    '用途',
    '建筑用途',
    '建筑类型',
    '类型',
    '分类',
] as const;

const MAX_THEME_SCAN_FEATURES = 4000;
const MIN_USAGE_COVERAGE = 0.4;
const MIN_USAGE_UNIQUE = 2;
const MAX_USAGE_UNIQUE = 12;
const MIN_HEIGHT_RANGE_METERS = 6;
const MIN_HEIGHT_DISTINCT = 3;

const USAGE_RANK = new Map<string, number>(
    BUILDING_USAGE_FIELD_KEYS.map((key, index) => [key.toLowerCase(), index]),
);

/** 判断 StyleDocument 是否需要逐栋顶点色（分类/规则/逐要素覆盖）。 */
export function isBuildingDocumentClassified(doc: StyleDocument | null | undefined): boolean {
    if (!doc) return false;
    return doc.renderer.type !== 'single' || Object.keys(doc.featureOverrides || {}).length > 0;
}

function toValidHeight(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 && num <= MAX_EXTRUDE_METERS ? num : null;
}

function parseUniqueScalar(value: string, valueType: 'string' | 'number' | 'boolean' | undefined): string | number | boolean {
    if (valueType === 'boolean') return value === 'true';
    if (valueType === 'number') {
        const n = Number(value);
        if (Number.isFinite(n)) return n;
    }
    return value;
}

/**
 * 为直导大建筑图层生成按用途（unique）或高度（class-breaks 5 级分位数）的自动主题 StyleDocument。
 * 不满足分类条件时原样返回 `basePresentation`。
 */
export function buildAutoBuildingThematicPresentation(
    basePresentation: StyleDocument,
    geojsonData: any,
    heightField: string,
): StyleDocument {
    const features: any[] = Array.isArray(geojsonData?.features) ? geojsonData.features : [];
    if (features.length < 3) return basePresentation;
    const sampleLimit = Math.min(features.length, MAX_THEME_SCAN_FEATURES);

    // 1) 优先探测建筑用途/类型字段（2..12 个唯一值且非空覆盖率 ≥ 40%）
    const usageCandidates = new Map<string, { rank: number; values: unknown[]; nonEmpty: number; uniques: Set<string> }>();
    for (let i = 0; i < sampleLimit; i += 1) {
        const props = features[i]?.properties;
        if (!props || typeof props !== 'object') continue;
        for (const key of Object.keys(props)) {
            const rank = USAGE_RANK.get(key.toLowerCase());
            if (rank === undefined) continue;
            let entry = usageCandidates.get(key);
            if (!entry) {
                entry = { rank, values: [], nonEmpty: 0, uniques: new Set() };
                usageCandidates.set(key, entry);
            }
            const raw = props[key];
            if (raw === null || raw === undefined || String(raw).trim() === '') continue;
            if (typeof raw === 'object') continue;
            entry.values.push(raw);
            entry.nonEmpty += 1;
            entry.uniques.add(String(raw));
        }
    }

    const bestUsage = [...usageCandidates.entries()]
        .filter(([, entry]) =>
            entry.nonEmpty / sampleLimit >= MIN_USAGE_COVERAGE
            && entry.uniques.size >= MIN_USAGE_UNIQUE
            && entry.uniques.size <= MAX_USAGE_UNIQUE,
        )
        .sort((a, b) => a[1].rank - b[1].rank || b[1].nonEmpty - a[1].nonEmpty)[0];

    if (bestUsage) {
        const [field, entry] = bestUsage;
        const draft = buildUniqueRuleDrafts(entry.values, 'pastel', { maxClasses: MAX_USAGE_UNIQUE });
        if (draft.rows.length >= MIN_USAGE_UNIQUE) {
            return {
                ...basePresentation,
                sourcePolicy: 'replace',
                renderer: {
                    type: 'unique',
                    field,
                    values: draft.rows.map((row) => ({
                        value: parseUniqueScalar(row.value, row.valueType),
                        title: row.title,
                        symbol: { fillColor: row.color, fillOpacity: 1, fillPattern: 'solid' },
                    })),
                    defaultSymbol: { fillColor: DEFAULT_OTHER_COLOR, fillOpacity: 1, fillPattern: 'solid' },
                },
                symbolOverrides: {
                    ...basePresentation.symbolOverrides,
                    fillOpacity: 1,
                    strokeOpacity: 1,
                    fillPattern: 'solid',
                },
            };
        }
    }

    // 2) 回退按高度 5 级分位数着色（需极差 ≥ 6m 且至少 3 个不同高度值）
    if (!heightField) return basePresentation;
    const heights: number[] = [];
    const distinct = new Set<number>();
    let minH = Infinity;
    let maxH = -Infinity;
    for (let i = 0; i < sampleLimit; i += 1) {
        const h = toValidHeight(features[i]?.properties?.[heightField]);
        if (h === null) continue;
        heights.push(h);
        if (distinct.size < MIN_HEIGHT_DISTINCT) distinct.add(Math.round(h * 100));
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
    }
    if (heights.length >= 3 && maxH - minH >= MIN_HEIGHT_RANGE_METERS && distinct.size >= MIN_HEIGHT_DISTINCT) {
        const draft = buildClassBreakDrafts(heights, 'quantile', 5, 'blues', { reverse: false });
        if (draft.rows.length >= 2) {
            return {
                ...basePresentation,
                sourcePolicy: 'replace',
                renderer: {
                    type: 'class-breaks',
                    field: heightField,
                    breaks: draft.rows.map((row) => ({
                        min: row.min,
                        max: row.max,
                        title: row.title,
                        symbol: { fillColor: row.color, fillOpacity: 1, fillPattern: 'solid' },
                    })),
                    defaultSymbol: { fillColor: DEFAULT_OTHER_COLOR, fillOpacity: 1, fillPattern: 'solid' },
                },
                symbolOverrides: {
                    ...basePresentation.symbolOverrides,
                    fillOpacity: 1,
                    strokeOpacity: 1,
                    fillPattern: 'solid',
                },
            };
        }
    }

    return basePresentation;
}

/** 根据 StyleDocument 逐栋计算紧凑 RGBA 顶点色缓冲（带 CSS 色值解析缓存）。 */
export function computeBuildingFeatureColors(
    features: any[],
    document: StyleDocument,
    Cesium: any,
): Uint8Array {
    const out = new Uint8Array(features.length * 4);
    const cache = new Map<string, [number, number, number]>();
    const fallback: [number, number, number] = [148, 163, 184];

    const parseRgb = (css: string): [number, number, number] => {
        const cached = cache.get(css);
        if (cached) return cached;
        let rgb = fallback;
        try {
            const c = Cesium?.Color?.fromCssColorString?.(css);
            if (c && Number.isFinite(c.red) && Number.isFinite(c.green) && Number.isFinite(c.blue)) {
                rgb = [
                    Math.min(255, Math.max(0, Math.round(c.red * 255))),
                    Math.min(255, Math.max(0, Math.round(c.green * 255))),
                    Math.min(255, Math.max(0, Math.round(c.blue * 255))),
                ];
            }
        } catch { /* fallback */ }
        cache.set(css, rgb);
        return rgb;
    };

    for (let i = 0; i < features.length; i += 1) {
        const f = features[i];
        const featureId = String(f?.id ?? `b_${i + 1}`);
        const props = f?.properties && typeof f.properties === 'object' ? f.properties : {};
        const css = resolvePresentation(document, { featureId, properties: props }).symbol.fillColor;
        const [r, g, b] = parseRgb(css);
        const oi = i * 4;
        out[oi] = r;
        out[oi + 1] = g;
        out[oi + 2] = b;
        out[oi + 3] = 255;
    }

    return out;
}
