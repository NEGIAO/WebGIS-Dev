import type { LabelSpec, PresentationOverride, ResolveContext, ResolvedPresentation, StyleDocument, SymbolSpec } from './types';
import { DEFAULT_LABEL, getPreset } from './presets';
import { evaluateExpression, readProperty } from './expressions';

/** 按属性值选择唯一分支；缺值始终使用defaultSymbol。 */
function resolveRule(document: StyleDocument, properties: Record<string, unknown>): PresentationOverride & { ruleId?: string } {
    const renderer = document.renderer;
    if (renderer.type === 'single') return {};
    if (renderer.type === 'unique') {
        const branch = renderer.values.find((entry) => entry.value === readProperty(properties, renderer.field));
        return branch ? { ...branch, ruleId: String(branch.value) } : { symbol: renderer.defaultSymbol };
    }
    if (renderer.type === 'class-breaks') {
        const value = readProperty(properties, renderer.field);
        if (typeof value !== 'number' || !Number.isFinite(value)) return { symbol: renderer.defaultSymbol };
        const index = renderer.breaks.findIndex((entry, position) => value >= entry.min && (value < entry.max || position === renderer.breaks.length - 1 && value === entry.max));
        return index < 0 ? { symbol: renderer.defaultSymbol } : { ...renderer.breaks[index], ruleId: String(index) };
    }
    const branch = renderer.rules.find((entry) => Boolean(evaluateExpression(entry.filter, properties)));
    return branch ? { ...branch, ruleId: branch.id } : { symbol: renderer.defaultSymbol };
}

/** 解析来源、规则、图层/要素覆盖及临时状态；返回完整独立对象。 */
export function resolvePresentation(document: StyleDocument, context: ResolveContext = {}): ResolvedPresentation {
    const preset = getPreset(document.preset.id, document.preset.mode === 'pinned' ? document.preset.version : undefined);
    const featureId = context.featureId ?? '';
    const storedSource = document.sourceStyles?.[featureId];
    const sourceSymbol = { ...context.sourceSymbol, ...storedSource?.symbol };
    const sourceLabel = { ...context.sourceLabel, ...storedSource?.label };
    const rule = resolveRule(document, context.properties ?? {});
    const feature = document.featureOverrides[featureId];
    let symbol: SymbolSpec = { ...preset.symbol };
    let label: LabelSpec = { ...preset.label };
    if (document.sourcePolicy !== 'replace') { symbol = { ...symbol, ...sourceSymbol }; label = { ...label, ...sourceLabel }; }
    symbol = { ...symbol, ...rule.symbol, ...document.symbolOverrides, ...feature?.symbol };
    label = { ...label, ...rule.label, ...document.label, ...feature?.label };
    if (document.sourcePolicy === 'preserve') {
        symbol = { ...symbol, ...sourceSymbol };
        const enabled = document.label.enabled ?? rule.label?.enabled ?? sourceLabel.enabled ?? label.enabled;
        label = { ...label, ...sourceLabel, ...document.label, enabled };
    }
    // 要素级显式定制是用户对该对象的明确意图，即便图层保留来源仍可局部覆盖。
    symbol = { ...symbol, ...feature?.symbol };
    label = { ...label, ...feature?.label };
    const intent = feature?.labelVisibility ?? rule.labelVisibility;
    if (intent === 'on') label.enabled = true;
    if (intent === 'off') label.enabled = false;
    switch (context.state) {
        case 'hover': symbol = { ...symbol, strokeWidth: Math.max(2.5, symbol.strokeWidth + 0.5), pointRadius: symbol.pointRadius + 1 }; break;
        case 'selected': symbol = { ...symbol, strokeColor: getPreset('selected').symbol.strokeColor, strokeWidth: Math.max(3, symbol.strokeWidth + 1), pointRadius: symbol.pointRadius + 2, casingWidth: Math.max(1.5, symbol.casingWidth) }; break;
        case 'editing': symbol = { ...symbol, strokeColor: getPreset('editing').symbol.strokeColor, lineDash: 'dash', strokeWidth: Math.max(2, symbol.strokeWidth) }; break;
        case 'sketch': symbol = { ...symbol, lineDash: 'dash', fillOpacity: Math.min(symbol.fillOpacity, 0.18) }; break;
        case 'invalid': symbol = { ...symbol, strokeColor: getPreset('invalid').symbol.strokeColor, lineDash: 'dash' }; break;
    }
    return { symbol, label, sourcePolicy: document.sourcePolicy, ...(rule.ruleId !== undefined ? { ruleId: rule.ruleId } : {}) };
}

/** KML/KMZ 常见空值字面量；取值层归一化为空。 */
const NULL_LABEL_LITERALS = /^<\s*null\s*>$|^null$|^undefined$/i;
const LABEL_FIELD_CANDIDATES = ['name', '名称', '名字', 'title', '标题', 'label', '标签', 'text', 'measureText', 'id'];
const INTERNAL_LABEL_FIELDS = new Set([
    'geometry', 'style', 'styleParams', 'drawType', 'drawingType', 'shapeType', 'measureType',
    'featureId', 'layerId', 'managedLayerId', 'parentId', '__proto__', 'constructor', 'prototype',
]);

function labelValueText(value: unknown): string {
    if (value === null || value === undefined || !['string', 'number', 'boolean'].includes(typeof value)) return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return '';
    if (typeof value === 'string' && NULL_LABEL_LITERALS.test(value.trim())) return '';
    const text = Array.from(String(value)).filter((char) => char.charCodeAt(0) >= 32 || char === '\t' || char === '\n' || char === '\r').join('');
    return text.trim() ? text : '';
}

/** 自动标注只选业务标量属性，跳过绘图元数据；字段名大小写兼容数据源。 */
export function pickAutomaticLabelField(properties: Record<string, unknown> = {}): string | undefined {
    const fields = Object.keys(properties).filter((field) => !field.startsWith('_') && !field.startsWith('$') && !field.startsWith('portrayal_') && !INTERNAL_LABEL_FIELDS.has(field));
    for (const candidate of LABEL_FIELD_CANDIDATES) {
        for (const field of fields) {
            if (field.toLowerCase() === candidate.toLowerCase() && labelValueText(readProperty(properties, field))) return field;
        }
    }
    return fields.find((field) => labelValueText(readProperty(properties, field)) !== '');
}

/** 单条属性记录是否存在可标注属性（与自动标注同判据：跳过内部绘制/样式元数据）。 */
export function hasLabelableAttribute(properties: Record<string, unknown> = {}): boolean {
    return pickAutomaticLabelField(properties) !== undefined;
}

/**
 * 图层级标注属性判据：只要整层任一要素存在可标注属性，即视为该层有标注属性。
 * 仅返回 false（整层所有数据都没有标注属性）时，调用方才允许用图层名兜底；
 * 部分要素有值、部分缺失的混合数据不得把缺失要素兜底成图层名。
 */
export function layerHasLabelAttributes(propertiesList: Iterable<Record<string, unknown>>): boolean {
    for (const properties of propertiesList) {
        if (hasLabelableAttribute(properties)) return true;
    }
    return false;
}

/** 属性优先；仅整层无标注属性（hasLabelAttributes 非 true）时才用图层名兜底；显式文字/字段/表达式仍优先，保留0/false。 */
export function getLabelText(
    label: Partial<LabelSpec>,
    properties: Record<string, unknown> = {},
    fallbackText = '',
    options: { hasLabelAttributes?: boolean } = {},
): string {
    let value: unknown;
    if (label.expression) value = evaluateExpression(label.expression, properties);
    else if (label.text) value = label.text;
    else if (label.field) value = readProperty(properties, label.field);
    else {
        const field = pickAutomaticLabelField(properties);
        if (field) value = readProperty(properties, field);
    }
    const text = labelValueText(value) || (options.hasLabelAttributes ? '' : labelValueText(fallbackText));
    const chars = Array.from(text); const maximum = Math.max(1, Math.floor(label.maxLength ?? DEFAULT_LABEL.maxLength));
    return chars.length > maximum ? `${chars.slice(0, Math.max(0, maximum - 1)).join('')}…` : text;
}

/** owner伴随文字层存在可见候选时保持开启；最终显隐仍按要素解析。 */
export function mayHaveVisibleLabels(document: StyleDocument): boolean {
    if (resolvePresentation(document).label.enabled) return true;
    if (Object.values(document.featureOverrides).some((entry) => entry.labelVisibility === 'on' || entry.label?.enabled === true)) return true;
    const renderer = document.renderer;
    const branches = renderer.type === 'single' ? [] : renderer.type === 'unique' ? renderer.values : renderer.type === 'class-breaks' ? renderer.breaks : renderer.rules;
    if (branches.some((entry) => entry.labelVisibility === 'on')) return true;
    if (document.label.enabled !== undefined) return false;
    if (document.sourcePolicy !== 'replace' && Object.values(document.sourceStyles || {}).some((entry) => entry.label?.enabled === true)) return true;
    return branches.some((entry) => entry.label?.enabled === true);
}

/** 从原始alpha计算最终alpha，调用方只传尚未通过原生图层opacity应用的因子。 */
export function composeOpacity(alpha: number, ...factors: number[]): number {
    return [alpha, ...factors].reduce((value, factor) => value * Math.min(1, Math.max(0, Number.isFinite(factor) ? factor : 1)), 1);
}

/** 标签可见意图与owner/尺度共同求交；不修改持久化的独立开关。 */
export function isLabelVisible(label: LabelSpec, context: { ownerVisible?: boolean; featureVisible?: boolean; roleVisible?: boolean; resolution?: number; distance?: number } = {}): boolean {
    if (!label.enabled || context.ownerVisible === false || context.featureVisible === false || context.roleVisible === false) return false;
    if (context.resolution !== undefined && (context.resolution < label.minResolution || context.resolution > label.maxResolution)) return false;
    return context.distance === undefined || context.distance >= label.nearDistance && context.distance <= label.farDistance;
}
