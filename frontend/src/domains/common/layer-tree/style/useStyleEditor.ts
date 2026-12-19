/** 样式表单只维护编辑意图；符号默认值、校验和引擎转换统一由 portrayal 提供。 */
import { ref } from 'vue';
import { getPreset, type LabelSpec, type LegacyStyleConfig, type ResolvedPresentation, type SymbolSpec } from '@common/portrayal';

export interface StyleTemplate { id: string; name: string; color: string }
export type StyleForm = Omit<SymbolSpec, 'fillOpacity' | 'strokeOpacity'> & {
    fillOpacityPct: number;
    strokeOpacityPct: number;
};
export type StylePayload = LegacyStyleConfig & { fillOpacityPct: number };

export const STYLE_TEMPLATES: StyleTemplate[] = [
    { id: 'eco_forest', name: '生态绿', color: '#2E9E6E' },
    { id: 'hydro_blue', name: '水系蓝', color: '#2B7BB9' },
    { id: 'alert_red', name: '预警红', color: '#D94848' },
    { id: 'alert_orange', name: '风险橙', color: '#E5802B' },
    { id: 'road_traffic', name: '交通黄', color: '#EBB328' },
    { id: 'infra_purple', name: '设施紫', color: '#7C5CBF' },
    { id: 'urban_gray', name: '工业灰', color: '#6E8296' },
    { id: 'future_cyan', name: '科技青', color: '#14A3A8' },
    { id: 'energy_pink', name: '电网粉', color: '#E86B9A' },
    { id: 'land_brown', name: '土地褐', color: '#C27D52' },
];

/** 转换已解析符号到UI百分比，不改变原文档的稀疏覆盖。 */
function toForm(symbol: SymbolSpec): StyleForm {
    const { fillOpacity, strokeOpacity, ...rest } = symbol;
    return { ...rest, fillOpacityPct: fillOpacity * 100, strokeOpacityPct: strokeOpacity * 100 };
}

/** 创建可读回真实配置的表单；buildPatch仅产出用户实际修改的字段。 */
export function useStyleEditor() {
    const preset = getPreset('draw');
    const styleForm = ref<StyleForm>(toForm(preset.symbol));
    const labelForm = ref<LabelSpec>({ ...preset.label });
    let baselineSymbol = JSON.stringify(styleForm.value);
    let baselineLabel = JSON.stringify(labelForm.value);

    /** 切换目标后从地图当前配置回填，不触发任何写入。 */
    function hydrate(resolved: ResolvedPresentation): void {
        styleForm.value = toForm(resolved.symbol);
        labelForm.value = { ...resolved.label };
        baselineSymbol = JSON.stringify(styleForm.value);
        baselineLabel = JSON.stringify(labelForm.value);
    }

    /** 保留旧绘制入口的完整载荷；新表达服务使用buildPatch稀疏提交。 */
    function buildStylePayload(): StylePayload {
        const { fillOpacityPct, strokeOpacityPct, ...symbol } = styleForm.value;
        return { ...symbol, fillOpacityPct, fillOpacity: fillOpacityPct / 100, strokeOpacity: strokeOpacityPct / 100, label: { ...labelForm.value } };
    }

    /** 比较UI与读回基线，0与false作为有效修改，省略字段继续继承预设。 */
    function buildPatch(): LegacyStyleConfig {
        const prior = JSON.parse(baselineSymbol) as StyleForm;
        const priorLabel = JSON.parse(baselineLabel) as LabelSpec;
        const symbol: Record<string, unknown> = {};
        for (const key of Object.keys(styleForm.value) as Array<keyof StyleForm>) {
            if (styleForm.value[key] !== prior[key]) symbol[key] = styleForm.value[key];
        }
        if ('fillOpacityPct' in symbol) { symbol.fillOpacity = Number(symbol.fillOpacityPct) / 100; delete symbol.fillOpacityPct; }
        if ('strokeOpacityPct' in symbol) { symbol.strokeOpacity = Number(symbol.strokeOpacityPct) / 100; delete symbol.strokeOpacityPct; }
        const label: Record<string, unknown> = {};
        for (const key of Object.keys(labelForm.value) as Array<keyof LabelSpec>) {
            if (JSON.stringify(labelForm.value[key]) !== JSON.stringify(priorLabel[key])) label[key] = labelForm.value[key];
        }
        return { ...symbol, ...(Object.keys(label).length ? { label } : {}) } as LegacyStyleConfig;
    }

    return { styleTemplates: STYLE_TEMPLATES, styleForm, labelForm, hydrate, buildStylePayload, buildPatch };
}
