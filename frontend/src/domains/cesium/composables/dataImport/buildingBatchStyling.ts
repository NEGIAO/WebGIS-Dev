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

export const BUILDING_MATERIAL_MODE_IDS: Readonly<Record<string, number>> = {
    none: 0,
    pureWhite: 1,
    baimo: 2,
    heightStyle: 3,
    gradient: 4,
};

export function resolveBuildingMaterialModeId(mode: string | null | undefined): number {
    const key = String(mode || 'none');
    return BUILDING_MATERIAL_MODE_IDS[key] ?? 0;
}

/** 扁平状态微抬升（米）：椭球 / 真地形下压平态防 z-fighting。 */
const FLAT_ROOF_LIFT_ELLIPSOID_METERS = 0.25;
const FLAT_ROOF_LIFT_TERRAIN_METERS = 0.65;
const FLOOR_HEIGHT_METERS = 3.2;

export const BUILDING_BATCH_VERTEX_SHADER = /* glsl */ `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec3 upDir;
in float extrudeHeight;
in float baseHeight;
in vec4 featureColor;
in float featureIdx;
in float batchId;

uniform float u_extrudeScale;
uniform float u_terrainActive;
uniform float u_terrainOffset;
uniform vec3 u_batchOriginHigh;

out vec3 v_normalEC;
out float v_isRoof;
out float v_isWall;
out vec4 v_color;
out float v_featureIdx;
out float v_absHeight;
out float v_featureHeight;
out float v_heightRatio;
out float v_wallX;

void main()
{
    vec4 p = czm_computePosition();
    float lift = (u_extrudeScale < 0.001)
        ? (u_terrainActive > 0.5 ? ${FLAT_ROOF_LIFT_TERRAIN_METERS.toFixed(2)} : ${FLAT_ROOF_LIFT_ELLIPSOID_METERS.toFixed(2)})
        : 0.0;
    float extH = extrudeHeight * u_extrudeScale;
    float h = baseHeight * u_terrainActive + u_terrainOffset + extH + lift;
    p.xyz += upDir * h;
    vec3 nWorld = normalize(normal);
    vec3 uWorld = normalize(upDir);
    float upDot = dot(nWorld, uWorld);
    v_isRoof = step(0.5, upDot);
    v_isWall = 1.0 - v_isRoof;
    v_normalEC = czm_normal * nWorld;
    v_color = featureColor;
    v_featureIdx = featureIdx;
    v_absHeight = extH;
    v_featureHeight = extrudeHeight;
    v_heightRatio = step(0.001, extrudeHeight);
    vec3 refAxis = abs(uWorld.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 east = normalize(cross(refAxis, uWorld));
    vec3 north = cross(uWorld, east);
    vec3 relPos = (position3DHigh - u_batchOriginHigh) + position3DLow;
    float useE = step(abs(dot(nWorld, north)), abs(dot(nWorld, east)));
    v_wallX = mix(dot(relPos, east), dot(relPos, north), useE);
    gl_Position = czm_modelViewProjectionRelativeToEye * p;
}
`;

export const BUILDING_BATCH_FRAGMENT_SHADER = /* glsl */ `
uniform vec4 u_color;
uniform float u_extrudeScale;
uniform float u_selectedFeatureIdx;
uniform vec4 u_highlightColor;
uniform float u_materialMode;
uniform float u_maxExtrudeHeight;

in vec3 v_normalEC;
in float v_isRoof;
in float v_isWall;
in vec4 v_color;
in float v_featureIdx;
in float v_absHeight;
in float v_featureHeight;
in float v_heightRatio;
in float v_wallX;

vec3 buildingHeightTier(float h) {
    if (h >= 80.0) return vec3(0.820, 0.286, 0.357);
    if (h >= 45.0) return vec3(0.929, 0.682, 0.286);
    if (h >= 24.0) return vec3(0.329, 0.596, 0.816);
    if (h >= 12.0) return vec3(0.478, 0.698, 0.776);
    return vec3(0.690, 0.788, 0.839);
}

vec3 buildingHeightGrad(float t) {
    vec3 c0 = vec3(0.24, 0.42, 0.68);
    vec3 c1 = vec3(0.32, 0.68, 0.74);
    vec3 c2 = vec3(0.93, 0.74, 0.34);
    vec3 c3 = vec3(0.84, 0.31, 0.34);
    return t < 0.33
        ? mix(c0, c1, t / 0.33)
        : (t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34));
}

void main()
{
    if (u_extrudeScale < 0.001 && v_isWall > 0.5) {
        discard;
    }
    vec3 n = normalize(v_normalEC);
    n = faceforward(n, vec3(0.0, 0.0, 1.0), -n);
    float ndl = max(dot(n, normalize(czm_lightDirectionEC)), 0.0);
    float baseShade = mix(0.64 + 0.32 * ndl, 0.82 + 0.18 * ndl, v_isRoof);
    float contactAo = mix(mix(0.84, 1.0, clamp(v_heightRatio, 0.0, 1.0)), 1.0, v_isRoof);
    float shade = baseShade * contactAo;

    vec3 baseRgb = v_color.rgb * u_color.rgb;
    if (u_extrudeScale > 0.5) {
        if (u_materialMode > 0.5 && u_materialMode < 1.5) {
            baseRgb = vec3(0.94, 0.95, 0.96);
        } else if (u_materialMode > 1.5 && u_materialMode < 2.5) {
            baseRgb = mix(vec3(0.91, 0.90, 0.88), vec3(0.84, 0.86, 0.88), v_isRoof);
            #if __VERSION__ >= 300
            if (v_isWall > 0.5) {
                float fx = v_wallX / 4.0;
                float fy = v_absHeight / 3.0;
                float fwx = max(fwidth(fx), 1e-4);
                float fwy = max(fwidth(fy), 1e-4);
                float fade = 1.0 - smoothstep(0.22, 0.60, max(fwx, fwy));
                vec2 cell = fract(vec2(fx, fy));
                float winX = step(0.16, cell.x) * step(cell.x, 0.84);
                float winY = step(0.24, cell.y) * step(cell.y, 0.80);
                float win = winX * winY * fade;
                vec3 glass = mix(vec3(0.41, 0.49, 0.58), vec3(0.56, 0.64, 0.72), smoothstep(0.24, 0.80, cell.y));
                float mullion = (1.0 - step(0.03, abs(cell.x - 0.5))) * win;
                glass = mix(glass, vec3(0.50, 0.55, 0.61), mullion);
                baseRgb = mix(baseRgb, glass, win);
                float slab = (1.0 - smoothstep(0.0, 0.06, min(cell.y, 1.0 - cell.y))) * fade;
                baseRgb *= (1.0 - 0.07 * slab);
            }
            #endif
        } else if (u_materialMode > 2.5 && u_materialMode < 3.5) {
            baseRgb = buildingHeightTier(v_featureHeight);
        } else if (u_materialMode > 3.5) {
            float t = clamp(v_absHeight / max(u_maxExtrudeHeight, 10.0), 0.0, 1.0);
            baseRgb = buildingHeightGrad(t);
        }
    }

    #if __VERSION__ >= 300
    if (u_materialMode < 0.5 && u_extrudeScale > 0.5 && v_isWall > 0.5) {
        float floorCoord = v_absHeight / ${FLOOR_HEIGHT_METERS.toFixed(1)};
        float fw = max(fwidth(floorCoord), 1e-4);
        float fade = 1.0 - smoothstep(0.22, 0.65, fw);
        float frac = abs(fract(floorCoord) - 0.5);
        float line = 1.0 - smoothstep(0.42, 0.5, frac);
        shade *= (1.0 - 0.035 * line * fade);
    }
    #endif

    vec3 lit = baseRgb * clamp(shade, 0.0, 1.06);
    float isSelected = (u_selectedFeatureIdx >= 0.0) ? (1.0 - step(0.5, abs(v_featureIdx - u_selectedFeatureIdx))) : 0.0;
    vec3 finalRgb = mix(lit, mix(lit, u_highlightColor.rgb, 0.55) * 1.08, isSelected);
    float finalAlpha = mix(u_color.a, max(u_color.a, 0.92), isSelected);
    out_FragColor = vec4(clamp(finalRgb, 0.0, 1.0), finalAlpha);
}
`;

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
