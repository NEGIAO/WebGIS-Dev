import type { LabelSpec, LineDash, PortrayalPreset, SymbolSpec } from './types';
import {
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    computeSafePointLabelOffset,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
} from './symbolTemplates';

/** 地图符号默认值；与面板CSS主题解耦，避免不同渲染器读取CSS变量。 */
export const DEFAULT_SYMBOL: Readonly<SymbolSpec> = Object.freeze({
    fillColor: '#2980b9', fillOpacity: 0.24, strokeColor: '#2473a6', strokeOpacity: 1,
    strokeWidth: 2, pointRadius: 5, pointShape: 'circle', iconUrl: '', iconSize: 24,
    rotation: 0, lineDash: 'solid', lineCap: 'round', lineJoin: 'round',
    casingColor: '#ffffff', casingWidth: 0, fillPattern: 'solid',
});

/** 字段标签默认配方；背景与halo分别配置，默认不穿透地形。 */
export const DEFAULT_LABEL: Readonly<LabelSpec> = Object.freeze({
    enabled: false, field: '', text: '', fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    fontSize: 13, fontWeight: 'normal', color: '#23364d', haloColor: '#ffffff', haloWidth: 2.5,
    backgroundColor: 'rgba(255,255,255,0.88)', backgroundEnabled: false, padding: 4, borderRadius: 0,
    offsetX: 0, offsetY: -12, placement: 'point', repeat: 0, maxLength: 80,
    declutter: true, priority: 0, maxLabels: 500, minResolution: 0, maxResolution: Number.MAX_SAFE_INTEGER,
    nearDistance: 0, farDistance: 10000000, depthTest: true, scaleByDistance: true,
});

const drawTpl = getCartographicSymbolTemplate('eco_forest');
const drawLabelTpl = getCartographicLabelTemplate(drawTpl.recommendedLabelId);
const measureLabelTpl = getCartographicLabelTemplate('pill_dark_hud');
const routeTpl = getCartographicSymbolTemplate('hydro_blue');
const routeLabelTpl = getCartographicLabelTemplate(routeTpl.recommendedLabelId);

const definitions: ReadonlyArray<{ id: string; title: string; symbol?: Partial<SymbolSpec>; label?: Partial<LabelSpec> }> = [
    { id: 'default', title: '默认' },
    {
        id: 'import',
        title: '导入数据',
        symbol: {
            pointArchetype: 'badge',
            pointEmblem: 'node',
            iconSize: 24,
            casingWidth: 1.4,
        },
        label: {
            ...getCartographicLabelTemplate('carto_light_halo').label,
            enabled: false,
            depthTest: false,
            offsetY: -22,
        },
    },
    {
        id: 'draw',
        title: '绘制',
        symbol: {
            ...drawTpl.polygon,
            ...drawTpl.line,
            fillColor: drawTpl.polygon.fillColor,
            fillOpacity: drawTpl.polygon.fillOpacity,
            pointArchetype: drawTpl.point.archetype,
            pointEmblem: drawTpl.point.emblem ?? 'none',
            iconSize: drawTpl.point.sizePx,
        },
        label: {
            ...drawLabelTpl.label,
            enabled: false,
            depthTest: false,
            offsetY: computeSafePointLabelOffset(drawTpl.point, drawLabelTpl).offsetY,
        },
    },
    {
        id: 'measure',
        title: '测量',
        symbol: { fillColor: '#f59e0b', strokeColor: '#d97706', fillOpacity: 0.16, pointArchetype: 'dot', iconSize: 18 },
        label: {
            ...measureLabelTpl.label,
            enabled: true,
            borderColor: measureLabelTpl.borderColor,
            borderWidth: measureLabelTpl.borderWidth,
            paddingX: measureLabelTpl.paddingX,
            paddingY: measureLabelTpl.paddingY,
            offsetY: -20,
            priority: 100,
            depthTest: false,
        },
    },
    {
        id: 'route',
        title: '路线',
        symbol: {
            strokeColor: '#2563eb',
            strokeWidth: 4,
            casingColor: routeTpl.line.casingColor,
            casingWidth: 1.5,
            pointArchetype: 'dot',
            iconSize: 20,
        },
        label: {
            ...routeLabelTpl.label,
            enabled: false,
            offsetY: -20,
            priority: 30,
            depthTest: false,
        },
    },
    { id: 'selected', title: '选中', symbol: { strokeColor: '#f59e0b', strokeWidth: 3, casingWidth: 1.5, pointRadius: 7 } },
    { id: 'editing', title: '编辑', symbol: { strokeColor: '#a855f7', lineDash: 'dash' } },
    { id: 'invalid', title: '无效', symbol: { strokeColor: '#dc2626', lineDash: 'dash' } },
];
const presets = new Map<string, PortrayalPreset>();
for (const item of definitions) {
    presets.set(item.id, { id: item.id, title: item.title, version: 1, symbol: { ...DEFAULT_SYMBOL, ...item.symbol }, label: { ...DEFAULT_LABEL, ...item.label } });
}
for (const template of CARTOGRAPHIC_SYMBOL_TEMPLATES) {
    const labelTpl = getCartographicLabelTemplate(template.recommendedLabelId);
    const safeOffset = computeSafePointLabelOffset(template.point, labelTpl);
    presets.set(`template:${template.id}`, {
        id: `template:${template.id}`,
        title: template.name,
        version: 1,
        symbol: {
            ...DEFAULT_SYMBOL,
            ...template.polygon,
            ...template.line,
            fillColor: template.polygon.fillColor,
            fillOpacity: template.polygon.fillOpacity,
            pointShape: template.point.archetype === 'diamond' ? 'diamond' : 'circle',
            pointArchetype: template.point.archetype,
            pointEmblem: template.point.emblem ?? 'none',
            iconSize: template.point.sizePx,
            pointRadius: Math.max(5, Math.round(template.point.sizePx / 4)),
        },
        label: {
            ...labelTpl.label,
            enabled: false,
            depthTest: false,
            offsetX: safeOffset.offsetX,
            offsetY: safeOffset.offsetY,
            ...(labelTpl.label.backgroundEnabled ? {
                borderColor: labelTpl.borderColor,
                borderWidth: labelTpl.borderWidth,
                paddingX: labelTpl.paddingX,
                paddingY: labelTpl.paddingY,
            } : {}),
        },
    });
}

/** 读取一份独立预设副本；不返回可被调用方污染的共享对象。 */
export function getPreset(id = 'default', version?: number): PortrayalPreset {
    const preset = presets.get(id) ?? presets.get('default')!;
    if (version !== undefined && version !== preset.version) throw new Error(`PRESET_VERSION_UNSUPPORTED: ${id}@${version}`);
    return { ...preset, symbol: { ...preset.symbol }, label: { ...preset.label } };
}

/** 列出可供编辑器选择的预设；每项都是副本。 */
export function listPresets(): PortrayalPreset[] {
    return [...presets.keys()].map((id) => getPreset(id));
}

/** 根据稳定数据键分配可预测的颜色，重复导入不会随机换色。 */
export function deterministicColor(key: string): string {
    const palette = ['#2980b9', '#27ae60', '#9b59b6', '#e67e22', '#16a085', '#c0392b', '#a16946', '#3466bc'];
    let hash = 2166136261;
    for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return palette[(hash >>> 0) % palette.length];
}

/** 用语义线型映射屏幕像素段长；Cesium适配器需进一步映射位模式。 */
export function getDashArray(dash: LineDash): number[] | undefined {
    switch (dash) {
        case 'dash': return [10, 6];
        case 'dot': return [2, 5];
        case 'dash-dot': return [10, 5, 2, 5];
        default: return undefined;
    }
}
