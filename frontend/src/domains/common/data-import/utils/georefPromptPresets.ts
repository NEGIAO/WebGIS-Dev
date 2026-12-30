/**
 * @file georefPromptPresets.ts
 * @description 影像坐标往返面板（GeorefStudio）「提示词方向」预设与标准 RGB 色表单一事实来源。
 *
 * 维护约定：新增方向只需在 `GEOREF_PROMPT_PRESETS` 追加一项，并在
 * `locales/{zh-CN,en-US}/misc.ts` 的 `georef.promptPreset` / `georef.promptTask` /
 * `georef.promptPresetHint` 三处补齐同名键即可。
 */
import type { Component } from 'vue';
import {
    Box,
    Brush,
    Building,
    Droplets,
    LayoutGrid,
    Mountain,
    Palette,
    Route,
    Sparkles,
    TreePine,
} from '@lucide/vue';

export type GeorefPromptPresetId =
    | 'superResolution'
    | 'croplandParcel'
    | 'roadExtract'
    | 'buildingExtract'
    | 'waterExtract'
    | 'vegetationExtract'
    | 'landCoverClassify'
    | 'styleTransfer'
    | 'terrainRelief'
    | 'model3dBlender';

export type GeorefPromptCategory = 'preserve' | 'overlay' | 'segment' | 'stylize' | 'model3d';

/** 单类原位高反差 Chroma-Key 提取色规范（Step 2 提示词、预览条与 Step 4 指定 RGB 直提共用单一事实来源） */
export interface SingleExtractColorSpec {
    classId: string;
    classLabelKey: string;
    colorNameKey: string;
    hex: string;
    rgb: readonly [number, number, number];
}

export interface GeorefPromptPreset {
    id: GeorefPromptPresetId;
    /** 芯片短文案（i18n key） */
    labelKey: string;
    /** 悬停说明（i18n key） */
    hintKey: string;
    /** 注入提示词第 5 条的任务描述（i18n key，支持 {w}/{h}/{ratio}/{res}/{gw}/{gh}/{tw}/{th}/{landCoverPalette}/{extractColor} 占位符） */
    taskKey: string;
    /** 模式类别（驱动基础提示词第 4 条 {modeRule}，避免不同任务之间自相矛盾） */
    category: GeorefPromptCategory;
    /** 注入基础提示词第 4 条的模式专属视觉约束（i18n key） */
    modeRuleKey: string;
    /** 单类提取任务的高反差 Chroma-Key 目标色（仅 4 类单目标提取预设携带） */
    extractColor?: SingleExtractColorSpec;
    /** 芯片图标（Lucide 组件，随 currentColor 适配主题） */
    icon: Component;
}

/** 固定 RGB 分类配色条目（Step 2 提示词与 Step 4 指定 RGB 直提共用单一事实来源） */
export interface LandCoverColorEntry {
    classId: string;
    labelKey: string;
    hex: string;
    rgb: readonly [number, number, number];
}

function rgbTupleToHex(rgb: readonly [number, number, number]): string {
    return `#${rgb.map((ch) => Math.max(0, Math.min(255, Math.round(ch))).toString(16).padStart(2, '0')).join('')}`;
}

function makeLandCoverColor(
    classId: string,
    labelKey: string,
    rgb: readonly [number, number, number],
): LandCoverColorEntry {
    return { classId, labelKey, rgb, hex: rgbTupleToHex(rgb) };
}

function makeExtractColor(
    classId: string,
    classLabelKey: string,
    colorNameKey: string,
    rgb: readonly [number, number, number],
): SingleExtractColorSpec {
    return { classId, classLabelKey, colorNameKey, rgb, hex: rgbTupleToHex(rgb) };
}

/** 4 类单目标原位提取高反差 Chroma-Key 色表（两两欧氏距离 ≥127，远超自然影像与 color_tolerance=32） */
export const SINGLE_EXTRACT_COLOR_MAP: Record<
    'roadExtract' | 'buildingExtract' | 'waterExtract' | 'vegetationExtract',
    SingleExtractColorSpec
> = {
    roadExtract: makeExtractColor('road', 'georef.landCoverClass.road', 'georef.extractColorName.magenta', [255, 0, 255]),
    buildingExtract: makeExtractColor('building', 'georef.landCoverClass.building', 'georef.extractColorName.hotPink', [255, 0, 128]),
    waterExtract: makeExtractColor('water', 'georef.landCoverClass.water', 'georef.extractColorName.cyan', [0, 255, 255]),
    vegetationExtract: makeExtractColor('vegetation', 'georef.landCoverClass.forest', 'georef.extractColorName.neonGreen', [0, 255, 64]),
};

/** 土地利用分类 6 类高区分度固定 RGB 配色表（与 zh-CN/en-US `landCoverClassify` 提示词由 builder 动态同步） */
export const LAND_COVER_FIXED_PALETTE: readonly LandCoverColorEntry[] = [
    makeLandCoverColor('cropland', 'georef.landCoverClass.cropland', [250, 204, 21]),
    makeLandCoverColor('forest', 'georef.landCoverClass.forest', [34, 197, 94]),
    makeLandCoverColor('water', 'georef.landCoverClass.water', [37, 99, 235]),
    makeLandCoverColor('building', 'georef.landCoverClass.building', [239, 68, 68]),
    makeLandCoverColor('road', 'georef.landCoverClass.road', [168, 85, 247]),
    makeLandCoverColor('bare_soil', 'georef.landCoverClass.bareSoil', [217, 119, 6]),
] as const;

/** 耕地地块提取示例纯色色板（供 Step 2 直观展示「每块高饱和异色 + 黑边闭合」示意） */
export const CROPLAND_PARCEL_SAMPLE_COLORS: readonly string[] = (
    [
        [34, 197, 94],
        [249, 115, 22],
        [6, 182, 212],
        [234, 179, 8],
        [168, 85, 247],
        [239, 68, 68],
        [59, 130, 246],
        [236, 72, 153],
    ] as const
).map(rgbTupleToHex);

/** 提示词方向预设。首项为默认值。 */
export const GEOREF_PROMPT_PRESETS: readonly GeorefPromptPreset[] = [
    {
        id: 'superResolution',
        labelKey: 'georef.promptPreset.superResolution',
        hintKey: 'georef.promptPresetHint.superResolution',
        taskKey: 'georef.promptTask.superResolution',
        category: 'preserve',
        modeRuleKey: 'georef.promptModeRule.preserve',
        icon: Sparkles,
    },
    {
        id: 'croplandParcel',
        labelKey: 'georef.promptPreset.croplandParcel',
        hintKey: 'georef.promptPresetHint.croplandParcel',
        taskKey: 'georef.promptTask.croplandParcel',
        category: 'overlay',
        modeRuleKey: 'georef.promptModeRule.overlay',
        icon: LayoutGrid,
    },
    {
        id: 'roadExtract',
        labelKey: 'georef.promptPreset.roadExtract',
        hintKey: 'georef.promptPresetHint.roadExtract',
        taskKey: 'georef.promptTask.roadExtract',
        category: 'overlay',
        modeRuleKey: 'georef.promptModeRule.overlay',
        extractColor: SINGLE_EXTRACT_COLOR_MAP.roadExtract,
        icon: Route,
    },
    {
        id: 'buildingExtract',
        labelKey: 'georef.promptPreset.buildingExtract',
        hintKey: 'georef.promptPresetHint.buildingExtract',
        taskKey: 'georef.promptTask.buildingExtract',
        category: 'overlay',
        modeRuleKey: 'georef.promptModeRule.overlay',
        extractColor: SINGLE_EXTRACT_COLOR_MAP.buildingExtract,
        icon: Building,
    },
    {
        id: 'waterExtract',
        labelKey: 'georef.promptPreset.waterExtract',
        hintKey: 'georef.promptPresetHint.waterExtract',
        taskKey: 'georef.promptTask.waterExtract',
        category: 'overlay',
        modeRuleKey: 'georef.promptModeRule.overlay',
        extractColor: SINGLE_EXTRACT_COLOR_MAP.waterExtract,
        icon: Droplets,
    },
    {
        id: 'vegetationExtract',
        labelKey: 'georef.promptPreset.vegetationExtract',
        hintKey: 'georef.promptPresetHint.vegetationExtract',
        taskKey: 'georef.promptTask.vegetationExtract',
        category: 'overlay',
        modeRuleKey: 'georef.promptModeRule.overlay',
        extractColor: SINGLE_EXTRACT_COLOR_MAP.vegetationExtract,
        icon: TreePine,
    },
    {
        id: 'landCoverClassify',
        labelKey: 'georef.promptPreset.landCoverClassify',
        hintKey: 'georef.promptPresetHint.landCoverClassify',
        taskKey: 'georef.promptTask.landCoverClassify',
        category: 'segment',
        modeRuleKey: 'georef.promptModeRule.segment',
        icon: Palette,
    },
    {
        id: 'styleTransfer',
        labelKey: 'georef.promptPreset.styleTransfer',
        hintKey: 'georef.promptPresetHint.styleTransfer',
        taskKey: 'georef.promptTask.styleTransfer',
        category: 'stylize',
        modeRuleKey: 'georef.promptModeRule.stylize',
        icon: Brush,
    },
    {
        id: 'terrainRelief',
        labelKey: 'georef.promptPreset.terrainRelief',
        hintKey: 'georef.promptPresetHint.terrainRelief',
        taskKey: 'georef.promptTask.terrainRelief',
        category: 'preserve',
        modeRuleKey: 'georef.promptModeRule.preserve',
        icon: Mountain,
    },
    {
        id: 'model3dBlender',
        labelKey: 'georef.promptPreset.model3dBlender',
        hintKey: 'georef.promptPresetHint.model3dBlender',
        taskKey: 'georef.promptTask.model3dBlender',
        category: 'model3d',
        modeRuleKey: 'georef.promptModeRule.model3d',
        icon: Box,
    },
] as const;

/** 默认方向：超分辨率重建。 */
export const DEFAULT_GEOREF_PROMPT_PRESET_ID: GeorefPromptPresetId = 'superResolution';

/** 一键全流程中默认自动衔接第 4 步矢量化的语义提取/分类预设集合 */
export const AUTO_VECTORIZE_PRESET_IDS: ReadonlySet<GeorefPromptPresetId> = new Set<GeorefPromptPresetId>([
    'croplandParcel',
    'landCoverClassify',
    'roadExtract',
    'buildingExtract',
    'waterExtract',
    'vegetationExtract',
]);

/** 判断预设是否应在默认一键模式下自动开启矢量化 */
export function isAutoVectorizePromptPreset(id: string | null | undefined): boolean {
    return Boolean(id && AUTO_VECTORIZE_PRESET_IDS.has(id as GeorefPromptPresetId));
}

/** 一键全流程支持的 9 项栅格 AI 任务（排除 3D Blender） */
export const ONE_CLICK_PROMPT_PRESETS: readonly GeorefPromptPreset[] =
    GEOREF_PROMPT_PRESETS.filter((preset) => preset.id !== 'model3dBlender');

/** 按 id 取预设；未知 id 回落到默认项，避免旧持久化值导致空提示词。 */
export function resolveGeorefPromptPreset(id: string | null | undefined): GeorefPromptPreset {
    return (
        GEOREF_PROMPT_PRESETS.find((preset) => preset.id === id) ||
        GEOREF_PROMPT_PRESETS.find((preset) => preset.id === DEFAULT_GEOREF_PROMPT_PRESET_ID) ||
        GEOREF_PROMPT_PRESETS[0]
    );
}
