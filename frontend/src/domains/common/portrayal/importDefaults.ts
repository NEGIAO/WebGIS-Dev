/** 文件导入与业务绘制默认策略：KML/KMZ/CZML 保留源样式，其余随机（防连续重复）选用 9 套图形模板 + 4 套标注模板。 */
import { createStyleDocument } from './documents';
import {
    CARTOGRAPHIC_FONT_PRESETS,
    CARTOGRAPHIC_LABEL_TEMPLATES,
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    computeSafePointLabelOffset,
    getCartographicFontPreset,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    type CartographicFontId,
    type LabelPresetId,
} from './symbolTemplates';
import type { SourcePolicy, StyleDocument } from './types';

let lastSymbolTemplateId = '';
let lastLabelPresetId: LabelPresetId | '' = '';
let lastFontPresetId: CartographicFontId | '' = '';

/** 根据稳定数据键确定性挑选 9 套精修模板之一（保留供需要可重复映射的调用方）。 */
export function pickCartographicTemplateId(key: string): string {
    let hash = 2166136261;
    for (const char of String(key || 'import')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return CARTOGRAPHIC_SYMBOL_TEMPLATES[(hash >>> 0) % CARTOGRAPHIC_SYMBOL_TEMPLATES.length].id;
}

/** 从 9 套精修点线面模板中随机抽取一套（保证连续两次抽取不重复）。 */
export function pickRandomSymbolTemplateId(): string {
    const pool = CARTOGRAPHIC_SYMBOL_TEMPLATES.filter((item) => item.id !== lastSymbolTemplateId);
    const list = pool.length ? pool : CARTOGRAPHIC_SYMBOL_TEMPLATES;
    const picked = list[Math.floor(Math.random() * list.length)].id;
    lastSymbolTemplateId = picked;
    return picked;
}

/** 从 4 套标准标注模板中随机抽取一套（保证连续两次抽取不重复）。 */
export function pickRandomLabelPresetId(): LabelPresetId {
    const pool = CARTOGRAPHIC_LABEL_TEMPLATES.filter((item) => item.id !== lastLabelPresetId);
    const list = pool.length ? pool : CARTOGRAPHIC_LABEL_TEMPLATES;
    const picked = list[Math.floor(Math.random() * list.length)].id;
    lastLabelPresetId = picked;
    return picked;
}

/** 从 6 套制图字体中随机抽取一套（保证连续两次抽取不重复）。 */
export function pickRandomFontPresetId(): CartographicFontId {
    const pool = CARTOGRAPHIC_FONT_PRESETS.filter((item) => item.id !== lastFontPresetId);
    const list = pool.length ? pool : CARTOGRAPHIC_FONT_PRESETS;
    const picked = list[Math.floor(Math.random() * list.length)].id;
    lastFontPresetId = picked;
    return picked;
}

/** 构造基于指定精修点线面模板 + 可选标注模板/字体的中立 StyleDocument。 */
export function createTemplatePresentation(
    templateId: string,
    options: {
        sourcePolicy?: SourcePolicy;
        labelEnabled?: boolean;
        labelPresetId?: LabelPresetId;
        fontId?: CartographicFontId;
        labelField?: string;
        labelText?: string;
    } = {},
): StyleDocument {
    const template = getCartographicSymbolTemplate(templateId);
    const labelOverrides: Record<string, unknown> = {};
    if (options.labelPresetId) {
        const labelTpl = getCartographicLabelTemplate(options.labelPresetId);
        const safeOffset = computeSafePointLabelOffset(template.point, labelTpl);
        Object.assign(labelOverrides, labelTpl.label, {
            depthTest: false,
            offsetX: safeOffset.offsetX,
            offsetY: safeOffset.offsetY,
            ...(labelTpl.label.backgroundEnabled ? {
                borderColor: labelTpl.borderColor,
                borderWidth: labelTpl.borderWidth,
                paddingX: labelTpl.paddingX,
                paddingY: labelTpl.paddingY,
            } : {}),
        });
        // 标注模板的 enabled 只是预览配方，不能决定新建图层显隐；此处删除，缺省由下方 labelEnabled 决定（默认关闭）。
        delete labelOverrides.enabled;
    }
    if (options.fontId) {
        labelOverrides.fontFamily = getCartographicFontPreset(options.fontId).fontFamily;
    }
    if (options.labelEnabled !== undefined) labelOverrides.enabled = options.labelEnabled;
    if (options.labelField !== undefined) labelOverrides.field = options.labelField;
    if (options.labelText !== undefined) labelOverrides.text = options.labelText;

    return createStyleDocument(
        {
            sourcePolicy: options.sourcePolicy ?? 'replace',
            ...(Object.keys(labelOverrides).length ? { label: labelOverrides } : {}),
        },
        `template:${template.id}`,
    );
}

/**
 * 构造标注开关用的完整 label 覆盖。
 * 核心逻辑：样式表单的 buildPatch 只提交相对 hydrate 基线的 diff，单开开关只产出
 * { label: { enabled: true } }；KML/KMZ 来源 Text 自带的 offset/背景会继续生效，
 * 把文字画在不可见位置。因此必须一次性写完整字体/光晕/底板/内边距/安全偏移。
 * 配方来源以「当前文档已有 label」为准，模板只兜底缺失字段：这样关/开标注不会把
 * 用户已选的胶囊底板/圆角/字体冲成固定光晕模板；无文档配置（KML 无 sidecar）时
 * 仍回退到默认模板，保留原先「开关后立即出字」的修复。
 * @param document 当前文档（用于继承已有标注配方，undefined 时全走默认模板）
 * @param visible 目标显隐（强制覆盖文档原值）
 * @param presetId 兜底标注模板（默认浅底光晕）
 */
export function buildLabelVisibilityPatch(
    document: StyleDocument | undefined,
    visible: boolean,
    presetId?: LabelPresetId,
): Record<string, unknown> {
    const current = document?.label ?? {};
    const shouldRandomize = visible && !presetId && !current.fontFamily;
    const tpl = getCartographicLabelTemplate(
        presetId ?? (shouldRandomize ? pickRandomLabelPresetId() : 'carto_light_halo'),
    );
    const fallbackFontFamily = shouldRandomize
        ? getCartographicFontPreset(pickRandomFontPresetId()).fontFamily
        : tpl.label.fontFamily;
    return {
        ...tpl.label,
        ...current,
        fontFamily: current.fontFamily || fallbackFontFamily,
        enabled: visible,
        field: current.field ?? '',
        // 空边框色是「无边框」契约值，用 ?? 保留；其它边框字段缺省时才回退模板。
        borderColor: current.borderColor ?? tpl.borderColor,
        borderWidth: current.borderWidth ?? tpl.borderWidth,
        paddingX: current.paddingX ?? tpl.paddingX,
        paddingY: current.paddingY ?? tpl.paddingY,
    };
}

/** 随机组合一套图形符号模板（9 选 1）、标准标注模板（4 选 1）与制图字体（6 选 1），供绘制、标注、导入统一调用。 */
export function createRandomTemplatePresentation(options: {
    sourcePolicy?: SourcePolicy;
    labelEnabled?: boolean;
    labelField?: string;
    labelText?: string;
} = {}): StyleDocument {
    return createTemplatePresentation(pickRandomSymbolTemplateId(), {
        sourcePolicy: options.sourcePolicy ?? 'replace',
        labelPresetId: pickRandomLabelPresetId(),
        fontId: pickRandomFontPresetId(),
        labelEnabled: options.labelEnabled,
        labelField: options.labelField ?? '',
        labelText: options.labelText,
    });
}

/** 导入默认表达：KML/KMZ/CZML 默认保留源样式，其余无自带样式的矢量每次导入随机分配精修图形与标注模板。 */
export function createImportPresentation(format: string, _key = ''): StyleDocument {
    if (/^(kml|kmz|czml)$/i.test(format)) return createStyleDocument({ sourcePolicy: 'preserve' }, 'import');
    return createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: false });
}
