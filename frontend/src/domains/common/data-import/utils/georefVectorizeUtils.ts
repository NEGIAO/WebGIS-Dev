/**
 * 影像矢量化前端纯工具函数（零地图引擎依赖、零硬编码 UI 色值）。
 * 负责色卡分组/合并/拆分、指定 RGB 规则解析与预设生成、请求配置组装、
 * 响应头统计解析与唯一值 StyleDocument 生成。
 */
import type {
    GeorefVectorizeClassStat,
    GeorefVectorizeConfig,
    GeorefVectorizeMode,
    GeorefVectorizePaletteItem,
} from '@/api/georef';
import { createStyleDocument, extractGeoJsonPresentation } from '@common/portrayal';
import { DEFAULT_OTHER_COLOR } from '@common/portrayal/classification';
import type { StyleDocument } from '@common/portrayal/types';
import type { ImportIntake } from '../importIntake';
import { LAND_COVER_FIXED_PALETTE, type SingleExtractColorSpec } from './georefPromptPresets';

/** 与后端 DEFAULT_COLOR_TOLERANCE 对齐（防止浅色底图建筑被邻近背景吞没） */
export const DEFAULT_VECTORIZE_COLOR_TOLERANCE = 22;
/** 指定 RGB 直提默认容差（兼顾 AI 高反差纯平涂色轻微 JPEG/编码色偏） */
export const DEFAULT_RGB_DIRECT_COLOR_TOLERANCE = 32;
/** 与后端 DEFAULT_SIMPLIFY_PX 对齐（亚像素保角平滑后的最终抽稀容差） */
export const DEFAULT_VECTORIZE_SIMPLIFY_PX = 1.1;
/** 指定 RGB 直提默认较轻抽稀容差 */
export const DEFAULT_RGB_DIRECT_SIMPLIFY_PX = 0.8;
/** 纯色地块实例默认参数（与后端 VectorizeConfig 对齐） */
export const DEFAULT_PARCEL_MIN_SATURATION = 120;
export const DEFAULT_PARCEL_FLAT_TOL = 12;
export const DEFAULT_PARCEL_BORDER_MAX_V = 55;
export const DEFAULT_PARCEL_BORDER_EXPAND_PX = 1;

/** 交互式色卡组（支持多个相近色块合并为一个语义类别） */
export interface VectorizeSwatchGroup {
    id: string;
    selected: boolean;
    classId: string;
    classCn: string;
    colors: string[];
    ratios: Record<string, number>;
    totalRatio: number;
    displayColor: string;
}

/** 指定 RGB 直提规则行 */
export interface DirectRgbRule {
    id: string;
    selected: boolean;
    classId: string;
    classCn: string;
    hex: string;
}

/** `restore-ready` 事件统一载荷（向后兼容栅格自动上图） */
export interface GeorefRestoreReadyPayload {
    blob: Blob;
    filename: string;
    kind?: 'raster' | 'geojson';
    presentation?: StyleDocument;
    intake: ImportIntake;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const SHORT_HEX_RE = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;

/** 归一 6 位 hex 色值；非法值回落 `DEFAULT_OTHER_COLOR`。 */
export function normalizeHexColor(raw: unknown): string {
    const text = String(raw || '').trim();
    if (HEX_COLOR_RE.test(text)) return text.toLowerCase();
    return DEFAULT_OTHER_COLOR;
}

/** 解析用户输入的 `#rrggbb` / `#rgb` / `r, g, b` / `rgb(r,g,b)` 为规范小写 `#rrggbb`。 */
export function parseRgbInput(raw: string): string | null {
    const text = String(raw || '').trim();
    if (!text) return null;
    if (HEX_COLOR_RE.test(text)) return text.toLowerCase();
    const shortMatch = text.match(SHORT_HEX_RE);
    if (shortMatch) {
        return `#${shortMatch[1]}${shortMatch[1]}${shortMatch[2]}${shortMatch[2]}${shortMatch[3]}${shortMatch[3]}`.toLowerCase();
    }
    const rgbMatch = text.match(/^(?:rgb\s*\(\s*)?(\d{1,3})\s*[\s,，]\s*(\d{1,3})\s*[\s,，]\s*(\d{1,3})\s*\)?$/i);
    if (!rgbMatch) return null;
    const channels = [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
    if (channels.some((ch) => !Number.isFinite(ch) || ch < 0 || ch > 255)) return null;
    return `#${channels.map((ch) => Math.round(ch).toString(16).padStart(2, '0')).join('')}`;
}

/** `#rrggbb` → `"r, g, b"` 展示串。 */
export function hexToRgbText(hex: string): string {
    const clean = normalizeHexColor(hex).slice(1);
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
}

/** 由 `LAND_COVER_FIXED_PALETTE` 生成 6 类指定 RGB 直提预设规则。 */
export function buildLandCoverDirectRgbRules(t: (key: string) => string): DirectRgbRule[] {
    return LAND_COVER_FIXED_PALETTE.map((entry, idx) => ({
        id: `rgb_lc_${idx + 1}_${entry.classId}`,
        selected: true,
        classId: entry.classId,
        classCn: t(entry.labelKey),
        hex: entry.hex.toLowerCase(),
    }));
}

/** 由单类提取 Chroma-Key 色规范生成 1 条预勾选的指定 RGB 直提规则。 */
export function buildSingleExtractDirectRgbRules(
    spec: SingleExtractColorSpec,
    t: (key: string) => string,
): DirectRgbRule[] {
    return [
        {
            id: `rgb_ex_${spec.classId}`,
            selected: true,
            classId: spec.classId,
            classCn: t(spec.classLabelKey),
            hex: spec.hex.toLowerCase(),
        },
    ];
}

/** 将 hex 颜色按比例压暗生成清晰描边色。 */
export function darkenHexColor(hex: string, factor = 0.72): string {
    const clean = normalizeHexColor(hex).slice(1);
    const clamp = (value: number) =>
        Math.max(0, Math.min(255, Math.round(value * factor)))
            .toString(16)
            .padStart(2, '0');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** 从预检主色色板初始化可交互色卡组；多色时默认取消勾选占比最大的背景色。 */
export function buildSwatchGroupsFromPalette(
    palette: GeorefVectorizePaletteItem[],
    classLabelPrefix = '类别',
): VectorizeSwatchGroup[] {
    if (!Array.isArray(palette) || !palette.length) return [];
    const seen = new Set<string>();
    const items: GeorefVectorizePaletteItem[] = [];
    for (const entry of palette) {
        const hex = normalizeHexColor(entry?.hex);
        if (seen.has(hex)) continue;
        seen.add(hex);
        items.push({ ...entry, hex });
    }
    return items.map((entry, idx) => {
        const classId = `class_${idx + 1}`;
        const ratio = Number.isFinite(entry.ratio) ? Math.max(0, entry.ratio) : 0;
        return {
            id: `sw_${idx + 1}_${entry.hex.slice(1)}`,
            selected: items.length === 1 ? true : idx > 0,
            classId,
            classCn: `${classLabelPrefix} ${idx + 1}`,
            colors: [entry.hex],
            ratios: { [entry.hex]: ratio },
            totalRatio: ratio,
            displayColor: entry.hex,
        };
    });
}

function sumRatios(colors: string[], ratios: Record<string, number>): number {
    let total = 0;
    for (const hex of colors) total += Number(ratios[hex]) || 0;
    return Number(total.toFixed(4));
}

/** 将 `sourceId` 色组全部色块归并入 `targetId` 色组。 */
export function mergeSwatchGroups(
    groups: VectorizeSwatchGroup[],
    sourceId: string,
    targetId: string,
): VectorizeSwatchGroup[] {
    if (!sourceId || !targetId || sourceId === targetId) return groups;
    const source = groups.find((item) => item.id === sourceId);
    const target = groups.find((item) => item.id === targetId);
    if (!source || !target) return groups;

    const mergedColors = [...target.colors];
    const mergedRatios: Record<string, number> = { ...target.ratios };
    for (const hex of source.colors) {
        if (!mergedColors.includes(hex)) {
            mergedColors.push(hex);
            mergedRatios[hex] = Number(source.ratios[hex]) || 0;
        }
    }

    return groups
        .filter((item) => item.id !== sourceId)
        .map((item) =>
            item.id === targetId
                ? {
                      ...item,
                      selected: true,
                      colors: mergedColors,
                      ratios: mergedRatios,
                      totalRatio: sumRatios(mergedColors, mergedRatios),
                      displayColor: target.displayColor || mergedColors[0],
                  }
                : item,
        );
}

/** 从多色组中拆分指定色块回独立色组。 */
export function splitColorFromGroup(
    groups: VectorizeSwatchGroup[],
    groupId: string,
    hex: string,
    classLabelPrefix = '类别',
): VectorizeSwatchGroup[] {
    const cleanHex = normalizeHexColor(hex);
    const index = groups.findIndex((item) => item.id === groupId);
    if (index < 0) return groups;
    const group = groups[index];
    if (group.colors.length <= 1 || !group.colors.includes(cleanHex)) return groups;

    const remainColors = group.colors.filter((item) => item !== cleanHex);
    const remainRatios: Record<string, number> = {};
    for (const item of remainColors) remainRatios[item] = Number(group.ratios[item]) || 0;
    const splitRatio = Number(group.ratios[cleanHex]) || 0;

    const usedIds = new Set(groups.map((item) => item.classId.trim()));
    let nextOrdinal = 1;
    while (usedIds.has(`class_${nextOrdinal}`)) {
        nextOrdinal += 1;
    }
    const updatedGroup: VectorizeSwatchGroup = {
        ...group,
        colors: remainColors,
        ratios: remainRatios,
        totalRatio: sumRatios(remainColors, remainRatios),
        displayColor: remainColors.includes(group.displayColor) ? group.displayColor : remainColors[0],
    };
    const detached: VectorizeSwatchGroup = {
        id: `sw_${Date.now()}_${cleanHex.slice(1)}`,
        selected: group.selected,
        classId: `class_${nextOrdinal}`,
        classCn: `${classLabelPrefix} ${nextOrdinal}`,
        colors: [cleanHex],
        ratios: { [cleanHex]: splitRatio },
        totalRatio: Number(splitRatio.toFixed(4)),
        displayColor: cleanHex,
    };

    const next = [...groups];
    next.splice(index, 1, updatedGroup, detached);
    return next;
}

/** 生成不重复的类别键。 */
function deduplicateClassId(raw: string, fallback: string, used: Set<string>): string {
    const base = raw.trim() || fallback;
    let classId = base;
    if (used.has(classId)) {
        let suffix = 2;
        while (used.has(`${base}_${suffix}`)) suffix += 1;
        classId = `${base}_${suffix}`;
    }
    used.add(classId);
    return classId;
}

function resolveTolerance(raw: number | string | null | undefined): number {
    const empty = raw === undefined || raw === null || String(raw).trim() === '';
    const num = empty ? Number.NaN : Number(raw);
    return Number.isFinite(num)
        ? Math.max(1, Math.min(200, num))
        : DEFAULT_VECTORIZE_COLOR_TOLERANCE;
}

/** 构造提交至 `/api/georef/vectorize` 的 JSON 配置（覆盖全部 4 种提取模式）。 */
export function buildVectorizeConfigPayload(input: {
    mode: GeorefVectorizeMode;
    alphaThreshold: number;
    alphaClassId: string;
    alphaClassCn: string;
    swatchGroups: VectorizeSwatchGroup[];
    directRgbRules?: DirectRgbRule[];
    parcelClassId?: string;
    parcelClassCn?: string;
    parcelMinSaturation?: number;
    parcelFlatTol?: number;
    parcelBorderMaxV?: number;
    parcelBorderExpandPx?: number;
    colorTolerance?: number | string | null;
    morphClean: boolean;
    smoothContour?: boolean;
    keepHoles: boolean;
    seamless?: boolean;
    minAreaM2: number;
    simplifyPx: number;
    connectivity: 4 | 8;
}): GeorefVectorizeConfig {
    const common = {
        morph_clean: Boolean(input.morphClean),
        smooth_contour: input.smoothContour !== false,
        keep_holes: Boolean(input.keepHoles),
        min_area_m2: Math.min(1e8, Math.max(0, Number(input.minAreaM2) || 0)),
        simplify_px: Math.max(0, Math.min(20, Number(input.simplifyPx) || 0)),
        connectivity: (input.connectivity === 4 ? 4 : 8) as 4 | 8,
    };

    if (input.mode === 'alpha') {
        const classId = input.alphaClassId.trim() || 'foreground';
        return {
            mode: 'alpha',
            alpha_threshold: Math.max(1, Math.min(255, Math.round(Number(input.alphaThreshold) || 128))),
            alpha_class_id: classId,
            alpha_class_cn: input.alphaClassCn.trim() || classId,
            ...common,
        };
    }

    if (input.mode === 'parcel_instances') {
        const classId = (input.parcelClassId || '').trim() || 'cropland';
        return {
            mode: 'parcel_instances',
            parcel_class_id: classId,
            parcel_class_cn: (input.parcelClassCn || '').trim() || classId,
            parcel_min_saturation: Math.max(0, Math.min(240, Math.round(Number(input.parcelMinSaturation ?? DEFAULT_PARCEL_MIN_SATURATION)))),
            parcel_flat_tol: Math.max(4, Math.min(80, Math.round(Number(input.parcelFlatTol ?? DEFAULT_PARCEL_FLAT_TOL)))),
            parcel_border_max_v: Math.max(0, Math.min(120, Math.round(Number(input.parcelBorderMaxV ?? DEFAULT_PARCEL_BORDER_MAX_V)))),
            parcel_border_expand_px: Math.max(0, Math.min(4, Math.round(Number(input.parcelBorderExpandPx ?? DEFAULT_PARCEL_BORDER_EXPAND_PX)))),
            ...common,
            morph_clean: false,
            connectivity: 4,
        };
    }

    if (input.mode === 'rgb_direct') {
        const usedClassIds = new Set<string>();
        const selectedRules = (input.directRgbRules || []).filter((rule) => rule.selected);
        const classes = selectedRules.map((rule, idx) => {
            const hex = normalizeHexColor(rule.hex);
            const classId = deduplicateClassId(rule.classId, `rgb_${idx + 1}`, usedClassIds);
            return {
                class_id: classId,
                class_cn: rule.classCn.trim() || classId,
                colors: [hex],
                display_color: hex,
            };
        });
        return {
            mode: 'rgb_direct',
            classes,
            background_colors: [],
            color_tolerance: resolveTolerance(input.colorTolerance),
            seamless: Boolean(input.seamless),
            ...common,
        };
    }

    const selectedGroups = input.swatchGroups.filter((group) => group.selected && group.colors.length > 0);
    const selectedColorSet = new Set<string>();
    const usedClassIds = new Set<string>();
    const classes = selectedGroups.map((group, idx) => {
        const colors = group.colors.map(normalizeHexColor);
        colors.forEach((hex) => selectedColorSet.add(hex));
        const classId = deduplicateClassId(group.classId, `class_${idx + 1}`, usedClassIds);
        return {
            class_id: classId,
            class_cn: group.classCn.trim() || classId,
            colors,
            display_color: normalizeHexColor(group.displayColor || colors[0]),
        };
    });

    const backgroundColorSet = new Set<string>();
    for (const group of input.swatchGroups) {
        if (group.selected) continue;
        for (const rawColor of group.colors) {
            const hex = normalizeHexColor(rawColor);
            if (!selectedColorSet.has(hex)) backgroundColorSet.add(hex);
        }
    }

    return {
        mode: 'color_classes',
        classes,
        background_colors: [...backgroundColorSet],
        color_tolerance: resolveTolerance(input.colorTolerance),
        seamless: Boolean(input.seamless),
        ...common,
    };
}

/** 解析响应头 `X-Georef-Vectorize-Classes`（URL 编码 JSON）。 */
export function parseVectorizeClassHeader(rawHeader: string | null | undefined): GeorefVectorizeClassStat[] {
    if (!rawHeader || typeof rawHeader !== 'string') return [];
    try {
        const decoded = decodeURIComponent(rawHeader);
        const parsed = JSON.parse(decoded);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((item) => item && typeof item === 'object' && typeof item.class === 'string')
            .map((item) => ({
                class: String(item.class),
                class_cn: String(item.class_cn || item.class),
                color: normalizeHexColor(item.color),
                count: Math.max(0, Number(item.count) || 0),
                area_m2: Math.max(0, Number(item.area_m2) || 0),
            }));
    } catch {
        return [];
    }
}

/** 基于类别统计生成唯一值分类渲染 `StyleDocument`。 */
export function buildVectorizedPresentation(
    classStats: GeorefVectorizeClassStat[],
): StyleDocument | undefined {
    if (!Array.isArray(classStats) || !classStats.length) return undefined;
    const seen = new Set<string>();
    const values = classStats
        .filter((item) => {
            if (!item.class || seen.has(item.class)) return false;
            seen.add(item.class);
            return true;
        })
        .map((item) => {
            const fillColor = normalizeHexColor(item.color);
            return {
                value: item.class,
                title: item.class_cn || item.class,
                symbol: {
                    fillColor,
                    strokeColor: darkenHexColor(fillColor),
                    fillOpacity: 1,
                    strokeOpacity: 1,
                    strokeWidth: 1.5,
                },
            };
        });
    if (!values.length) return undefined;

    return createStyleDocument({
        sourcePolicy: 'replace',
        renderer: {
            type: 'unique',
            field: 'class',
            values,
            defaultSymbol: {
                fillColor: DEFAULT_OTHER_COLOR,
                strokeColor: darkenHexColor(DEFAULT_OTHER_COLOR),
                fillOpacity: 1,
                strokeOpacity: 1,
                strokeWidth: 1.5,
            },
        },
        label: { enabled: false, field: 'class_cn' },
    });
}

/**
 * 从 GeoJSON 文本推导渲染 `StyleDocument`：
 * 优先委托 `extractGeoJsonPresentation`（原生识别每块异色的耕地地块 `fill`/`source_color`、
 * 以及类别统一样式的 `class` 唯一值），失败再按 `source_color` 兜底。
 */
export function buildVectorizedPresentationFromGeoJsonText(text: string): StyleDocument | undefined {
    try {
        const parsed = JSON.parse(text);
        const extracted = extractGeoJsonPresentation(parsed);
        if (extracted) return extracted;

        const features = Array.isArray(parsed?.features) ? parsed.features : [];
        const byClass = new Map<string, GeorefVectorizeClassStat>();
        for (const feature of features) {
            const props = feature?.properties;
            if (!props || typeof props.class !== 'string' || !props.class) continue;
            const area = Math.max(0, Number(props.area_m2) || 0);
            const existing = byClass.get(props.class);
            if (existing) {
                existing.count += 1;
                existing.area_m2 += area;
            } else {
                byClass.set(props.class, {
                    class: props.class,
                    class_cn: String(props.class_cn || props.class),
                    color: normalizeHexColor(props.source_color),
                    count: 1,
                    area_m2: area,
                });
            }
        }
        return buildVectorizedPresentation([...byClass.values()]);
    } catch {
        return undefined;
    }
}

/** 面积友好格式化（m² / ha / km²）。 */
export function formatAreaMetric(areaM2: number): string {
    const val = Number(areaM2);
    if (!Number.isFinite(val) || val < 0) return '0 m²';
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)} km²`;
    if (val >= 10_000) return `${Math.round(val).toLocaleString('en-US')} m² (${(val / 10_000).toFixed(2)} ha)`;
    return `${val.toFixed(1)} m²`;
}

/** 将 Step 2 提示词预设映射为 Alpha 前景默认语义类别。 */
export function resolveAlphaPresetDefaults(
    promptPresetId: string,
    t: (key: string) => string,
): { classId: string; classCn: string } | null {
    const mapping: Record<string, { classId: string; labelKey: string }> = {
        roadExtract: { classId: 'road', labelKey: 'georef.promptPreset.roadExtract' },
        buildingExtract: { classId: 'building', labelKey: 'georef.promptPreset.buildingExtract' },
        waterExtract: { classId: 'water', labelKey: 'georef.promptPreset.waterExtract' },
        vegetationExtract: { classId: 'vegetation', labelKey: 'georef.promptPreset.vegetationExtract' },
    };
    const hit = mapping[promptPresetId];
    if (!hit) return null;
    return { classId: hit.classId, classCn: t(hit.labelKey) };
}
