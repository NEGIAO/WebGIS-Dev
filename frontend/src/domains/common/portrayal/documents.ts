import type { LabelSpec, LegacyStyleConfig, PresentationOverride, RendererSpec, SourcePolicy, StyleDocument, SymbolSpec } from './types';
import { getPreset } from './presets';
import { isSafeExpression } from './expressions';
import { MAX_UNIQUE_CLASSES } from './classification';

/** 无效表达配置以明确code拒绝，禁止静默写入不可执行的文档。 */
export class PortrayalValidationError extends Error {
    constructor(public readonly field: string, message: string) { super(`${field}: ${message}`); this.name = 'PortrayalValidationError'; }
}
const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
const symbolEnums: Record<string, readonly string[]> = {
    pointShape: ['circle', 'square', 'triangle', 'diamond', 'star'], lineDash: ['solid', 'dash', 'dot', 'dash-dot'],
    lineCap: ['round', 'butt', 'square'], lineJoin: ['round', 'bevel', 'miter'], fillPattern: ['solid', 'hatch', 'crosshatch', 'dots'],
    pointArchetype: ['dot', 'pin', 'diamond', 'badge'], pointEmblem: ['none', 'leaf', 'alert', 'node'],
};
const symbolRanges: Record<string, [number, number]> = {
    fillOpacity: [0, 1], strokeOpacity: [0, 1], strokeWidth: [0, 64], pointRadius: [0, 128],
    iconSize: [1, 256], rotation: [-360000, 360000], casingWidth: [0, 32],
};
const labelRanges: Record<string, [number, number]> = {
    fontSize: [6, 96], haloWidth: [0, 16], padding: [0, 64], paddingX: [0, 64], paddingY: [0, 64], borderWidth: [0, 16],
    borderRadius: [0, 999],
    offsetX: [-1024, 1024], offsetY: [-1024, 1024],
    repeat: [0, 10000], maxLength: [1, 4096], priority: [-1000000, 1000000], maxLabels: [0, 10000],
    minResolution: [0, Number.MAX_SAFE_INTEGER], maxResolution: [0, Number.MAX_SAFE_INTEGER],
    nearDistance: [0, 1000000000], farDistance: [0, 1000000000],
};

/** 将未知输入收窄为普通属性记录；拒绝对象原型注入键。 */
export function asRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    for (const key of Object.keys(value)) if (unsafe.has(key)) throw new PortrayalValidationError(key, '禁止原型字段');
    return value as Record<string, unknown>;
}

/** 深复制可序列化配置，避免共享引用和非JSON值进入快照。 */
export function cloneDocument(document: StyleDocument): StyleDocument { return JSON.parse(JSON.stringify(document)) as StyleDocument; }

/** 校验统一颜色形式；接受标准CSS颜色，拒绝CSS变量和可执行内容。 */
export function isValidColor(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > 128) return false;
    return /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|(?:rgb|rgba|hsl|hsla)\([\d\s.,%+\-/]+\)|transparent|black|white|red|green|blue|yellow|orange|purple|gray|grey|cyan|magenta|navy|teal|lime|maroon|olive|silver|aqua|fuchsia)$/i.test(value.trim());
}

/** 图标只允许浏览器图像资源；不接受javascript或任意HTML data URI。 */
export function isSafeIconUrl(value: string): boolean {
    return value === '' || value.length <= 2000000 && /^(?:https?:\/\/|blob:|data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]|\.?\.?\/|\/|[\w-]+\/)/i.test(value) && Array.from(value).every((char) => char.charCodeAt(0) >= 32);
}

/** 校验有限数值，保留显式0，不使用truthy回退。 */
function numberValue(value: unknown, field: string, range: [number, number]): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1]) throw new PortrayalValidationError(field, `需为${range[0]}至${range[1]}的有限数值`);
    return value;
}

/** 校验已提供的尺度边界；距离必须有正区间，避免 Cesium 延迟到渲染帧才抛错。 */
function validateLabelRanges(label: Partial<LabelSpec>): void {
    if (label.minResolution !== undefined && label.maxResolution !== undefined && label.minResolution > label.maxResolution) throw new PortrayalValidationError('label.maxResolution', '最大分辨率不能小于最小分辨率');
    if (label.nearDistance !== undefined && label.farDistance !== undefined && label.nearDistance >= label.farDistance) throw new PortrayalValidationError('label.farDistance', '最远距离必须大于最近距离');
}

/** 抽取并验证符号稀疏字段；null由合并层作为reset处理。 */
export function normalizeSymbol(value: unknown): Partial<SymbolSpec> {
    const record = asRecord(value); const output: Record<string, unknown> = {};
    for (const [field, input] of Object.entries(record)) {
        if (input === undefined || input === null) continue;
        if (field in symbolRanges) output[field] = numberValue(input, field, symbolRanges[field]);
        else if (field in symbolEnums) {
            if (typeof input !== 'string' || !symbolEnums[field].includes(input)) throw new PortrayalValidationError(field, '不支持的符号选项');
            output[field] = input;
        } else if (['fillColor', 'strokeColor', 'casingColor'].includes(field)) {
            if (!isValidColor(input)) throw new PortrayalValidationError(field, '无效颜色');
            output[field] = input;
        } else if (field === 'iconUrl') {
            if (typeof input !== 'string' || !isSafeIconUrl(input)) throw new PortrayalValidationError(field, '无效图像URL');
            output[field] = input;
        }
    }
    return output as Partial<SymbolSpec>;
}

/** 抽取并验证标签稀疏字段；文本为纯文字，长度有界。 */
export function normalizeLabel(value: unknown): Partial<LabelSpec> {
    const record = asRecord(value); const output: Record<string, unknown> = {};
    for (const [field, input] of Object.entries(record)) {
        if (input === undefined || input === null) continue;
        if (field in labelRanges) output[field] = numberValue(input, `label.${field}`, labelRanges[field]);
        else if (['enabled', 'backgroundEnabled', 'declutter', 'depthTest', 'scaleByDistance'].includes(field)) {
            if (typeof input !== 'boolean') throw new PortrayalValidationError(`label.${field}`, '需为布尔值');
            output[field] = input;
        } else if (['color', 'haloColor', 'backgroundColor', 'borderColor'].includes(field)) {
            // borderColor 的空串是模板契约中的「无边框」取值，渲染端本就按 falsy 跳过描边；
            // 其余颜色字段继续保持严格校验，不放宽 CSS 变量或脚本注入边界。
            const noBorder = field === 'borderColor' && input === '';
            if (!noBorder && !isValidColor(input)) throw new PortrayalValidationError(`label.${field}`, '无效颜色');
            output[field] = input;
        } else if (field === 'fontWeight' || field === 'placement') {
            const allowed = field === 'fontWeight' ? ['normal', 'bold'] : ['point', 'line'];
            if (typeof input !== 'string' || !allowed.includes(input)) throw new PortrayalValidationError(`label.${field}`, '不支持的选项');
            output[field] = input;
        } else if (['field', 'text', 'fontFamily'].includes(field)) {
            if (typeof input !== 'string' || input.length > (field === 'text' ? 4096 : 256) || unsafe.has(input)) throw new PortrayalValidationError(`label.${field}`, '无效或过长字符串');
            output[field] = input;
        } else if (field === 'expression') {
            if (!isSafeExpression(input)) throw new PortrayalValidationError('label.expression', '无效或超过预算的表达式');
            output[field] = JSON.parse(JSON.stringify(input)) as unknown;
        }
    }
    const label = output as Partial<LabelSpec>;
    validateLabelRanges(label);
    return label;
}

/** 校验单条要素或规则覆盖。 */
function normalizeOverride(value: unknown): PresentationOverride {
    const input = asRecord(value); const output: PresentationOverride = {};
    if (input.symbol !== undefined) output.symbol = normalizeSymbol(input.symbol);
    if (input.label !== undefined) output.label = normalizeLabel(input.label);
    if (input.labelVisibility !== undefined) {
        if (!['inherit', 'on', 'off'].includes(String(input.labelVisibility))) throw new PortrayalValidationError('labelVisibility', '无效可见意图');
        output.labelVisibility = input.labelVisibility as PresentationOverride['labelVisibility'];
    }
    return output;
}

/** 校验分类、分段与规则，数值分段无重叠且顺序固定。 */
export function normalizeRenderer(value: unknown): RendererSpec {
    const input = asRecord(value); const type = input.type ?? 'single';
    if (type === 'single') return { type };
    const defaultSymbol = input.defaultSymbol === undefined ? undefined : normalizeSymbol(input.defaultSymbol);
    if (type === 'unique') {
        if (typeof input.field !== 'string' || input.field.length > 256 || unsafe.has(input.field) || !Array.isArray(input.values) || input.values.length > MAX_UNIQUE_CLASSES) throw new PortrayalValidationError('renderer', '无效分类规则');
        return { type, field: input.field, defaultSymbol, values: input.values.map((item) => {
            const entry = asRecord(item);
            if (entry.value !== null && !['string', 'number', 'boolean'].includes(typeof entry.value) || typeof entry.value === 'number' && !Number.isFinite(entry.value)) throw new PortrayalValidationError('renderer.values', '分类键需为JSON标量');
            return { ...normalizeOverride(entry), value: entry.value as string | number | boolean | null, ...(typeof entry.title === 'string' ? { title: entry.title.slice(0, 256) } : {}) };
        }) };
    }
    if (type === 'class-breaks') {
        if (typeof input.field !== 'string' || unsafe.has(input.field) || !Array.isArray(input.breaks) || input.breaks.length > 128) throw new PortrayalValidationError('renderer', '无效分段规则');
        let previousMax = -Number.MAX_VALUE;
        const breaks = input.breaks.map((item) => {
            const entry = asRecord(item); const min = numberValue(entry.min, 'renderer.min', [-Number.MAX_VALUE, Number.MAX_VALUE]); const max = numberValue(entry.max, 'renderer.max', [-Number.MAX_VALUE, Number.MAX_VALUE]);
            if (max <= min || min < previousMax) throw new PortrayalValidationError('renderer.breaks', '分段需递增且不可重叠');
            previousMax = max;
            return { ...normalizeOverride(entry), min, max, ...(typeof entry.title === 'string' ? { title: entry.title.slice(0, 256) } : {}) };
        });
        return { type, field: input.field, defaultSymbol, breaks };
    }
    if (type === 'rules') {
        if (!Array.isArray(input.rules) || input.rules.length > 128) throw new PortrayalValidationError('renderer', '规则数超限');
        return { type, defaultSymbol, rules: input.rules.map((item, index) => {
            const entry = asRecord(item);
            if (!isSafeExpression(entry.filter)) throw new PortrayalValidationError(`renderer.rules.${index}`, '无效筛选表达式');
            return { ...normalizeOverride(entry), id: typeof entry.id === 'string' ? entry.id.slice(0, 256) : String(index), filter: JSON.parse(JSON.stringify(entry.filter)) as typeof entry.filter, ...(typeof entry.title === 'string' ? { title: entry.title.slice(0, 256) } : {}) };
        }) };
    }
    throw new PortrayalValidationError('renderer.type', '不支持的渲染器');
}

/** 将feature/source样式字典转成安全JSON记录，拒绝原型键。 */
function overrideMap(value: unknown): Record<string, PresentationOverride> {
    const entries = Object.entries(asRecord(value));
    if (entries.length > 100000) throw new PortrayalValidationError('featureOverrides', '要素覆盖数量超限');
    return Object.fromEntries(entries.map(([id, item]) => [id, normalizeOverride(item)]));
}

/** 兼容旧styleConfig、嵌套presentation和新文档，保留稀疏覆盖。 */
export function createStyleDocument(value?: unknown, presetId = 'default'): StyleDocument {
    const input = asRecord(value);
    if (input.presentation !== undefined) return createStyleDocument(input.presentation, presetId);
    if (input.schemaVersion !== undefined && input.schemaVersion !== 1) throw new PortrayalValidationError('schemaVersion', '不支持的未来或无效版本');
    const presetInput = asRecord(input.preset); const id = typeof presetInput.id === 'string' ? presetInput.id : presetId;
    const mode = presetInput.mode === 'pinned' ? 'pinned' : 'follow';
    let preset;
    try { preset = getPreset(id, mode === 'pinned' && typeof presetInput.version === 'number' ? presetInput.version : undefined); }
    catch (error) { throw new PortrayalValidationError('preset', error instanceof Error ? error.message : String(error)); }
    const policy = input.sourcePolicy ?? 'merge';
    if (!['preserve', 'merge', 'replace'].includes(String(policy))) throw new PortrayalValidationError('sourcePolicy', '不支持的来源策略');
    const symbols = input.schemaVersion === 1 ? normalizeSymbol(input.symbolOverrides) : normalizeSymbol(input);
    if (input.fillOpacityPct !== undefined && input.fillOpacity === undefined) symbols.fillOpacity = numberValue(input.fillOpacityPct, 'fillOpacityPct', [0, 100]) / 100;
    const label = normalizeLabel(input.label);
    if (typeof input.labelVisible === 'boolean' && label.enabled === undefined) label.enabled = input.labelVisible;
    if (typeof input.labelField === 'string' && label.field === undefined) label.field = input.labelField;
    // 稀疏图层值与所选预设一起校验；不将默认值固化进持久文档。
    validateLabelRanges({ ...preset.label, ...label });
    return {
        schemaVersion: 1, preset: { id: preset.id, version: preset.version, mode }, sourcePolicy: policy as SourcePolicy,
        renderer: normalizeRenderer(input.renderer), symbolOverrides: symbols, label,
        featureOverrides: overrideMap(input.featureOverrides),
        ...(input.sourceStyles !== undefined ? { sourceStyles: overrideMap(input.sourceStyles) } : {}),
    };
}

/** 合并稀疏对象；显式null删除覆盖，false/0/空字符串保留。 */
function mergeSparse(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const result = { ...base };
    for (const [key, value] of Object.entries(patch)) {
        if (unsafe.has(key)) throw new PortrayalValidationError(key, '禁止原型字段');
        if (value === null) delete result[key]; else if (value !== undefined) result[key] = value;
    }
    return result;
}

/** 合并用户操作；reset支持symbol.xxx/label.xxx及整类，presentation表示完整替换。 */
export function mergePresentation(document: StyleDocument, value: unknown): StyleDocument {
    const patch = asRecord(value);
    if (patch.presentation !== undefined) return createStyleDocument(patch.presentation);
    if (patch.schemaVersion !== undefined) return createStyleDocument(patch);
    const next = cloneDocument(document);
    const symbolPatch: Record<string, unknown> = { ...normalizeSymbol(patch), ...asRecord(patch.symbolOverrides), ...asRecord(patch.symbol) };
    for (const key of Object.keys(document.symbolOverrides)) if (patch[key] === null) symbolPatch[key] = null;
    next.symbolOverrides = normalizeSymbol(mergeSparse(next.symbolOverrides as Record<string, unknown>, symbolPatch));
    next.label = normalizeLabel(mergeSparse(next.label as Record<string, unknown>, asRecord(patch.label)));
    if (typeof patch.labelVisible === 'boolean') next.label.enabled = patch.labelVisible;
    if (typeof patch.labelField === 'string') next.label.field = patch.labelField;
    if (patch.fillOpacityPct !== undefined && patch.fillOpacity === undefined) next.symbolOverrides.fillOpacity = numberValue(patch.fillOpacityPct, 'fillOpacityPct', [0, 100]) / 100;
    if (patch.renderer !== undefined) next.renderer = normalizeRenderer(patch.renderer);
    if (patch.sourcePolicy !== undefined) next.sourcePolicy = patch.sourcePolicy as SourcePolicy;
    if (patch.preset !== undefined) next.preset = { ...next.preset, ...asRecord(patch.preset) } as StyleDocument['preset'];
    if (patch.featureOverrides !== undefined) {
        for (const [id, override] of Object.entries(asRecord(patch.featureOverrides))) {
            if (override === null) delete next.featureOverrides[id];
            else {
                const current = next.featureOverrides[id] ?? {}; const input = asRecord(override);
                next.featureOverrides[id] = normalizeOverride({ ...current, ...input,
                    symbol: mergeSparse(asRecord(current.symbol), asRecord(input.symbol)),
                    label: mergeSparse(asRecord(current.label), asRecord(input.label)),
                });
            }
        }
    }
    if (patch.sourceStyles !== undefined) next.sourceStyles = overrideMap(patch.sourceStyles);
    if (Array.isArray(patch.reset)) for (const field of patch.reset) {
        if (field === 'symbol') next.symbolOverrides = {};
        else if (field === 'label') next.label = {};
        else if (field === 'renderer') next.renderer = { type: 'single' };
        else if (typeof field === 'string' && field.startsWith('symbol.')) delete (next.symbolOverrides as Record<string, unknown>)[field.slice(7)];
        else if (typeof field === 'string' && field.startsWith('label.')) delete (next.label as Record<string, unknown>)[field.slice(6)];
    }
    return createStyleDocument(next);
}

/** 序列化时严格保留文档意图，不把resolved默认值写成显式覆盖。 */
export function serializePresentation(document: StyleDocument): string { return JSON.stringify(createStyleDocument(document)); }

/** 解析项目中的表达sidecar；未来版本明确拒绝。 */
export function deserializePresentation(value: string | unknown): StyleDocument { return createStyleDocument(typeof value === 'string' ? JSON.parse(value) as unknown : value); }

/** 为旧消费者提供兼容投影；新配置权威仍为presentation文档。 */
export function toLegacyStyleConfig(document: StyleDocument): LegacyStyleConfig {
    return { ...document.symbolOverrides, label: { ...document.label }, renderer: document.renderer, sourcePolicy: document.sourcePolicy, presentation: cloneDocument(document) };
}
