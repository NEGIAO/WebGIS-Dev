/**
 * @file georefPromptPresets.ts
 * @description 影像坐标往返面板（GeorefStudio）「提示词方向」预设清单。
 *
 * 背景：外部平台编辑提示词的第 6 条「本次编辑任务」是唯一需要用户替换的部分，
 * 其余 1–5 条是保证「地理范围不变 / 分辨率不降 / 无边框水印 / 光照一致」的硬约束。
 * 但让用户自己写第 6 条门槛很高——多数人不知道多模态模型能吃哪些 GIS/RS 任务，
 * 也不知道该怎么描述才能让模型不重绘几何。本模块把常见方向固化为可一键切换的预设，
 * 每条只替换第 6 条任务描述，硬约束始终由 `georef.prompt` 统一拼装。
 *
 * 方向选取依据（AI 图像理解 × GIS/RS 的交叉能力）：
 *   重建类 —— 超分辨率重建（不改变语义，仅提升细节）；
 *   提取类 —— 道路 / 建筑 / 水体 / 植被（非目标区域置透明，产出可直接叠图的工作图层）；
 *   分类类 —— 地类语义分割上色（产出专题制图底图）；
 *   风格类 —— 整体风格化 / 地形晕渲（几何不变，仅改变表达）。
 *
 * 维护约定：新增方向只需在 `GEOREF_PROMPT_PRESETS` 追加一项，并在
 * `locales/{zh-CN,en-US}/misc.ts` 的 `georef.promptPreset` / `georef.promptTask` /
 * `georef.promptPresetHint` 三处补齐同名键即可，组件层无需改动。
 */
import type { Component } from 'vue';
import { Box, Brush, Building, Droplets, Mountain, Palette, Route, Sparkles, TreePine } from '@lucide/vue';

export type GeorefPromptPresetId =
    | 'superResolution'
    | 'roadExtract'
    | 'buildingExtract'
    | 'waterExtract'
    | 'vegetationExtract'
    | 'landCoverClassify'
    | 'styleTransfer'
    | 'terrainRelief'
    | 'vectorGeojson'
    | 'model3dBlender';

export interface GeorefPromptPreset {
    id: GeorefPromptPresetId;
    /** 芯片短文案（i18n key） */
    labelKey: string;
    /** 悬停说明（i18n key） */
    hintKey: string;
    /** 注入提示词第 6 条的任务描述（i18n key，支持 {w}/{h}/{ratio}/{res}/{gw}/{gh} 占位符） */
    taskKey: string;
    /** 芯片图标（Lucide 组件，随 currentColor 适配主题） */
    icon: Component;
}

/**
 * 提示词方向预设。首项为默认值（与旧版单提示词行为等价）。
 */
export const GEOREF_PROMPT_PRESETS: readonly GeorefPromptPreset[] = [
    {
        id: 'superResolution',
        labelKey: 'georef.promptPreset.superResolution',
        hintKey: 'georef.promptPresetHint.superResolution',
        taskKey: 'georef.promptTask.superResolution',
        icon: Sparkles,
    },
    {
        id: 'roadExtract',
        labelKey: 'georef.promptPreset.roadExtract',
        hintKey: 'georef.promptPresetHint.roadExtract',
        taskKey: 'georef.promptTask.roadExtract',
        icon: Route,
    },
    {
        id: 'buildingExtract',
        labelKey: 'georef.promptPreset.buildingExtract',
        hintKey: 'georef.promptPresetHint.buildingExtract',
        taskKey: 'georef.promptTask.buildingExtract',
        icon: Building,
    },
    {
        id: 'waterExtract',
        labelKey: 'georef.promptPreset.waterExtract',
        hintKey: 'georef.promptPresetHint.waterExtract',
        taskKey: 'georef.promptTask.waterExtract',
        icon: Droplets,
    },
    {
        id: 'vegetationExtract',
        labelKey: 'georef.promptPreset.vegetationExtract',
        hintKey: 'georef.promptPresetHint.vegetationExtract',
        taskKey: 'georef.promptTask.vegetationExtract',
        icon: TreePine,
    },
    {
        id: 'landCoverClassify',
        labelKey: 'georef.promptPreset.landCoverClassify',
        hintKey: 'georef.promptPresetHint.landCoverClassify',
        taskKey: 'georef.promptTask.landCoverClassify',
        icon: Palette,
    },
    {
        id: 'styleTransfer',
        labelKey: 'georef.promptPreset.styleTransfer',
        hintKey: 'georef.promptPresetHint.styleTransfer',
        taskKey: 'georef.promptTask.styleTransfer',
        icon: Brush,
    },
    {
        id: 'terrainRelief',
        labelKey: 'georef.promptPreset.terrainRelief',
        hintKey: 'georef.promptPresetHint.terrainRelief',
        taskKey: 'georef.promptTask.terrainRelief',
        icon: Mountain,
    },
    {
        id: 'vectorGeojson',
        labelKey: 'georef.promptPreset.vectorGeojson',
        hintKey: 'georef.promptPresetHint.vectorGeojson',
        taskKey: 'georef.promptTask.vectorGeojson',
        icon: Route,
    },
    {
        id: 'model3dBlender',
        labelKey: 'georef.promptPreset.model3dBlender',
        hintKey: 'georef.promptPresetHint.model3dBlender',
        taskKey: 'georef.promptTask.model3dBlender',
        icon: Box,
    },
] as const;

/** 默认方向：超分辨率重建（与历史单提示词一致）。 */
export const DEFAULT_GEOREF_PROMPT_PRESET_ID: GeorefPromptPresetId = 'superResolution';

/** 按 id 取预设；未知 id 回落到默认项，避免旧持久化值导致空提示词。 */
export function resolveGeorefPromptPreset(id: string | null | undefined): GeorefPromptPreset {
    return (
        GEOREF_PROMPT_PRESETS.find((preset) => preset.id === id) ||
        GEOREF_PROMPT_PRESETS.find((preset) => preset.id === DEFAULT_GEOREF_PROMPT_PRESET_ID) ||
        GEOREF_PROMPT_PRESETS[0]
    );
}
