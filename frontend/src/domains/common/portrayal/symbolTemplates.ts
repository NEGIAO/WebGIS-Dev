/**
 * 制图级默认符号模板（9 套点+线+面复合配方）与标准标注组合模板（4 套）
 *
 * 职责：
 * - 提供与 TOCStyleTab 色板缩略所见即所得一致的 9 套「点 + 线 + 面」复合符号模板；
 * - 提供适配浅色电子底图与深色卫星影像底图的 4 套中英文混排标注模板；
 * - 提供点符号外缘安全偏移计算函数，确保标注严禁压住点符号圆心。
 */

import type { LabelSpec, LineDash } from './types';
import {
    measurePointSymbolLayout,
    type ForgedPointSymbolSpec,
    type PointBadgeEmblem,
    type PointMarkerArchetype,
} from './symbolForge';

type RgbTuple = readonly [number, number, number];

/** 由 RGB 通道合成标准 #RRGGBB 字符串，供双引擎与表单控件统一消费。 */
function rgbHex([r, g, b]: RgbTuple): string {
    const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** 由 RGB 通道与透明度合成标准 rgba(...) 字符串。 */
function rgbaCss([r, g, b]: RgbTuple, alpha: number): string {
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export type CartographicFontId = 'sans' | 'times' | 'arial' | 'serif' | 'kai' | 'mono';

export interface CartographicFontPreset {
    id: CartographicFontId;
    name: string;
    enName: string;
    description: string;
    fontFamily: string;
}

/** 6 套中英文混排系统安全字体栈（含 Times New Roman / Arial / Segoe UI / 宋体 / 楷体 / 等宽）。 */
export const CARTOGRAPHIC_FONT_PRESETS: readonly CartographicFontPreset[] = Object.freeze([
    {
        id: 'sans',
        name: '现代黑体 · Segoe',
        enName: 'Segoe / Sans',
        description: '电子地图通用：Segoe UI / Inter + 苹方 / 微软雅黑',
        fontFamily: '"Segoe UI", "Inter", "Roboto", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
    },
    {
        id: 'times',
        name: '新罗马 · Times',
        enName: 'Times New Roman',
        description: '学术/制图经典衬线：Times New Roman + 宋体',
        fontFamily: '"Times New Roman", "Times", "Songti SC", "SimSun", "STSong", serif',
    },
    {
        id: 'arial',
        name: '英文无衬线 · Arial',
        enName: 'Arial / Helvetica',
        description: '欧美英文地图常用：Arial / Helvetica + 微软雅黑',
        fontFamily: '"Arial", "Helvetica Neue", "Helvetica", "PingFang SC", "Microsoft YaHei", sans-serif',
    },
    {
        id: 'serif',
        name: '制图宋体 · Georgia',
        enName: 'Georgia / Serif',
        description: '地形/水系专题：Georgia + 宋体 / 思源宋体',
        fontFamily: '"Georgia", "Songti SC", "SimSun", "Noto Serif CJK SC", serif',
    },
    {
        id: 'kai',
        name: '人文楷体 · Palatino',
        enName: 'Palatino / Kai',
        description: '文旅/景区注记：Palatino + 楷体 / 华文楷体',
        fontFamily: '"Palatino Linotype", "Book Antiqua", "Kaiti SC", "KaiTi", "STKaiti", serif',
    },
    {
        id: 'mono',
        name: '等宽数据 · Consolas',
        enName: 'Consolas / Mono',
        description: '量测/编号/坐标 HUD：Cascadia / Consolas + 微软雅黑',
        fontFamily: '"Cascadia Mono", "Consolas", "Courier New", "Microsoft YaHei", monospace',
    },
]);

/** 按 ID 查找字体方案，缺省回退现代黑体。 */
export function getCartographicFontPreset(id?: string): CartographicFontPreset {
    return CARTOGRAPHIC_FONT_PRESETS.find((item) => item.id === id) ?? CARTOGRAPHIC_FONT_PRESETS[0];
}

/** 中英文混排安全字体栈（默认现代黑体，兼容既有导出）。 */
export const CARTO_FONT_STACK = CARTOGRAPHIC_FONT_PRESETS[0].fontFamily;

export interface CompositeLineSpec {
    strokeColor: string;
    strokeOpacity: number;
    strokeWidth: number;
    casingColor: string;
    casingWidth: number;
    lineDash: LineDash;
    lineCap: 'round' | 'butt' | 'square';
    lineJoin: 'round' | 'bevel' | 'miter';
}

export interface CompositePolygonSpec {
    fillColor: string;
    fillOpacity: number;
    fillPattern?: 'solid' | 'hatch' | 'crosshatch' | 'dots';
    strokeColor: string;
    strokeOpacity: number;
    strokeWidth: number;
    casingColor: string;
    casingWidth: number;
    lineDash: LineDash;
}

export interface CartographicSymbolTemplate {
    /** 模板唯一 ID（与 TOCStyleTab 色板模板 ID 对齐） */
    id: string;
    /** 中文展示名称 */
    name: string;
    /** 英文展示名称（中英混排预览与国际化） */
    enName: string;
    /** 适用专题场景简介 */
    category: string;
    /** TOC 色板主色（所见即所得） */
    swatchColor: string;
    /** 推荐默认标注模板 ID */
    recommendedLabelId: LabelPresetId;
    /** 点符号高清 Canvas 2D 配方 */
    point: ForgedPointSymbolSpec;
    /** 线符号（主线 + 外衬线 + 线型）配方 */
    line: CompositeLineSpec;
    /** 面符号（透底填充 + 高对比边界 + 衬线）配方 */
    polygon: CompositePolygonSpec;
}

export type LabelPresetId =
    | 'carto_light_halo'
    | 'imagery_dark_halo'
    | 'pill_light_card'
    | 'pill_dark_hud';

export interface CartographicLabelTemplate {
    id: LabelPresetId;
    name: string;
    enName: string;
    /** 推荐适配的底图明暗主题 */
    basemapTone: 'light' | 'dark';
    /** 模板默认搭配的字体方案 ID */
    fontId: CartographicFontId;
    /** 视觉风格说明 */
    description: string;
    /** 胶囊/卡片边框颜色（无底板时为空字符串） */
    borderColor: string;
    /** 胶囊/卡片边框宽度（px） */
    borderWidth: number;
    /** 胶囊/卡片水平内边距（px） */
    paddingX: number;
    /** 胶囊/卡片垂直内边距（px） */
    paddingY: number;
    /** 标注核心规格（兼容既有 LabelSpec） */
    label: LabelSpec;
}

const WHITE: RgbTuple = [255, 255, 255];
const SLATE_900: RgbTuple = [15, 23, 42];
const SLATE_800: RgbTuple = [30, 41, 59];
const SLATE_50: RgbTuple = [248, 250, 252];

/** 构造点符号规格的辅助工厂，保证 9 套模板参数结构一致且无缺漏。 */
function makePoint(
    archetype: PointMarkerArchetype,
    fill: RgbTuple,
    stroke: RgbTuple,
    sizePx: number,
    options: { strokeWidth?: number; haloAlpha?: number; emblem?: PointBadgeEmblem; inner?: RgbTuple } = {},
): ForgedPointSymbolSpec {
    return {
        archetype,
        fillColor: rgbHex(fill),
        strokeColor: rgbHex(stroke),
        strokeWidth: options.strokeWidth ?? 2,
        haloColor: rgbaCss(fill, options.haloAlpha ?? 0.28),
        sizePx,
        emblem: options.emblem ?? 'none',
        innerColor: options.inner ? rgbaCss(options.inner, 0.94) : rgbaCss(WHITE, 0.95),
    };
}

/** 9 套制图级「点 + 线 + 面」复合符号模板（与 TOCStyleTab 色板主色一致）。 */
export const CARTOGRAPHIC_SYMBOL_TEMPLATES: readonly CartographicSymbolTemplate[] = Object.freeze([
    {
        id: 'eco_forest',
        name: '生态绿',
        enName: 'Eco Forest',
        category: '生态保护 / 绿地公园（点阵）',
        swatchColor: rgbHex([46, 158, 110]),
        recommendedLabelId: 'carto_light_halo',
        point: makePoint('badge', [46, 158, 110], WHITE, 26, { emblem: 'leaf', haloAlpha: 0.30 }),
        line: {
            strokeColor: rgbHex([31, 122, 83]),
            strokeOpacity: 1,
            strokeWidth: 2.2,
            casingColor: rgbaCss([240, 253, 244], 0.92),
            casingWidth: 0.9,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([46, 158, 110]),
            fillOpacity: 0.62,
            fillPattern: 'dots',
            strokeColor: rgbHex([27, 102, 71]),
            strokeOpacity: 0.95,
            strokeWidth: 1.1,
            casingColor: rgbaCss([240, 253, 244], 0.85),
            casingWidth: 0.6,
            lineDash: 'solid',
        },
    },
    {
        id: 'hydro_blue',
        name: '水系蓝',
        enName: 'Hydro Blue',
        category: '河湖水系 / 水利设施（净面）',
        swatchColor: rgbHex([43, 123, 185]),
        recommendedLabelId: 'carto_light_halo',
        point: makePoint('pin', [43, 123, 185], WHITE, 28, { haloAlpha: 0.28 }),
        line: {
            strokeColor: rgbHex([31, 102, 158]),
            strokeOpacity: 1,
            strokeWidth: 2.5,
            casingColor: rgbHex([232, 244, 252]),
            casingWidth: 1.0,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([43, 123, 185]),
            fillOpacity: 0.72,
            fillPattern: 'solid',
            strokeColor: rgbHex([23, 78, 120]),
            strokeOpacity: 0.96,
            strokeWidth: 1.0,
            casingColor: rgbaCss([232, 244, 252], 0.88),
            casingWidth: 0.6,
            lineDash: 'solid',
        },
    },
    {
        id: 'alert_red',
        name: '预警红',
        enName: 'Alert Red',
        category: '应急预警 / 禁行管控（斜纹）',
        swatchColor: rgbHex([217, 72, 72]),
        recommendedLabelId: 'pill_dark_hud',
        point: makePoint('badge', [217, 72, 72], WHITE, 28, { strokeWidth: 2.2, emblem: 'alert', haloAlpha: 0.36 }),
        line: {
            strokeColor: rgbHex([181, 48, 48]),
            strokeOpacity: 1,
            strokeWidth: 2.4,
            casingColor: rgbaCss(WHITE, 0.94),
            casingWidth: 1.0,
            lineDash: 'dash',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([217, 72, 72]),
            fillOpacity: 0.54,
            fillPattern: 'hatch',
            strokeColor: rgbHex([153, 38, 38]),
            strokeOpacity: 0.98,
            strokeWidth: 1.8,
            casingColor: rgbaCss(WHITE, 0.92),
            casingWidth: 0.8,
            lineDash: 'dash',
        },
    },
    {
        id: 'alert_orange',
        name: '风险橙',
        enName: 'Risk Orange',
        category: '施工区 / 风险监测（网格）',
        swatchColor: rgbHex([229, 128, 43]),
        recommendedLabelId: 'carto_light_halo',
        point: makePoint('diamond', [229, 128, 43], WHITE, 24, { haloAlpha: 0.32 }),
        line: {
            strokeColor: rgbHex([196, 98, 20]),
            strokeOpacity: 1,
            strokeWidth: 2.2,
            casingColor: rgbHex([255, 247, 237]),
            casingWidth: 0.9,
            lineDash: 'dash-dot',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([229, 128, 43]),
            fillOpacity: 0.56,
            fillPattern: 'crosshatch',
            strokeColor: rgbHex([163, 78, 14]),
            strokeOpacity: 0.96,
            strokeWidth: 1.5,
            casingColor: rgbaCss(WHITE, 0.78),
            casingWidth: 0,
            lineDash: 'dash-dot',
        },
    },
    {
        id: 'road_traffic',
        name: '交通黄',
        enName: 'Traffic Amber',
        category: '道路干线 / 交通枢纽（双边）',
        swatchColor: rgbHex([235, 179, 40]),
        recommendedLabelId: 'pill_light_card',
        point: makePoint('dot', [235, 179, 40], [90, 62, 5], 22, { strokeWidth: 2.2, haloAlpha: 0.32, inner: [90, 62, 5] }),
        line: {
            strokeColor: rgbHex([235, 179, 40]),
            strokeOpacity: 1,
            strokeWidth: 2.8,
            casingColor: rgbHex([90, 62, 5]),
            casingWidth: 1.1,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([235, 179, 40]),
            fillOpacity: 0.68,
            fillPattern: 'solid',
            strokeColor: rgbHex([138, 96, 8]),
            strokeOpacity: 0.96,
            strokeWidth: 1.7,
            casingColor: rgbaCss([74, 52, 6], 0.52),
            casingWidth: 0.8,
            lineDash: 'solid',
        },
    },
    {
        id: 'infra_purple',
        name: '设施紫',
        enName: 'Infra Purple',
        category: '市政管网 / 公共设施（点线）',
        swatchColor: rgbHex([124, 92, 191]),
        recommendedLabelId: 'carto_light_halo',
        point: makePoint('badge', [124, 92, 191], WHITE, 26, { emblem: 'node', haloAlpha: 0.30 }),
        line: {
            strokeColor: rgbHex([100, 70, 166]),
            strokeOpacity: 1,
            strokeWidth: 2.1,
            casingColor: rgbaCss([245, 243, 255], 0.92),
            casingWidth: 0.9,
            lineDash: 'dash',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([124, 92, 191]),
            fillOpacity: 0.60,
            fillPattern: 'dots',
            strokeColor: rgbHex([76, 51, 130]),
            strokeOpacity: 0.95,
            strokeWidth: 1.3,
            casingColor: rgbaCss(WHITE, 0.78),
            casingWidth: 0,
            lineDash: 'dot',
        },
    },
    {
        id: 'urban_gray',
        name: '工业灰',
        enName: 'Urban Slate',
        category: '建成区 / 工业园区 / 平面轮廓',
        swatchColor: rgbHex([110, 130, 150]),
        recommendedLabelId: 'pill_light_card',
        point: makePoint('diamond', [82, 102, 122], WHITE, 24, { haloAlpha: 0.28 }),
        line: {
            strokeColor: rgbHex([68, 86, 104]),
            strokeOpacity: 1,
            strokeWidth: 1.8,
            casingColor: rgbaCss(WHITE, 0.92),
            casingWidth: 0.7,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([110, 130, 150]),
            fillOpacity: 0.76,
            fillPattern: 'solid',
            strokeColor: rgbHex([51, 71, 91]),
            strokeOpacity: 0.96,
            strokeWidth: 0.9,
            casingColor: rgbaCss(WHITE, 0.78),
            casingWidth: 0,
            lineDash: 'solid',
        },
    },
    {
        id: 'future_cyan',
        name: '科技青',
        enName: 'Future Cyan',
        category: '传感物联网 / 智慧设施（斜纹）',
        swatchColor: rgbHex([20, 163, 168]),
        recommendedLabelId: 'imagery_dark_halo',
        point: makePoint('dot', [20, 163, 168], WHITE, 22, { strokeWidth: 2.2, haloAlpha: 0.36 }),
        line: {
            strokeColor: rgbHex([14, 131, 136]),
            strokeOpacity: 1,
            strokeWidth: 2.2,
            casingColor: rgbHex([224, 247, 250]),
            casingWidth: 0.9,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([20, 163, 168]),
            fillOpacity: 0.58,
            fillPattern: 'hatch',
            strokeColor: rgbHex([12, 102, 107]),
            strokeOpacity: 0.96,
            strokeWidth: 1.4,
            casingColor: rgbaCss([224, 247, 250], 0.9),
            casingWidth: 0.6,
            lineDash: 'solid',
        },
    },
    {
        id: 'land_brown',
        name: '土地褐',
        enName: 'Land Terracotta',
        category: '权属宗地 / 地质土壤 / 高不透体块',
        swatchColor: rgbHex([194, 125, 82]),
        recommendedLabelId: 'carto_light_halo',
        point: makePoint('pin', [194, 125, 82], WHITE, 28, { haloAlpha: 0.28 }),
        line: {
            strokeColor: rgbHex([146, 86, 50]),
            strokeOpacity: 1,
            strokeWidth: 2.0,
            casingColor: rgbHex([253, 246, 240]),
            casingWidth: 0.8,
            lineDash: 'solid',
            lineCap: 'round',
            lineJoin: 'round',
        },
        polygon: {
            fillColor: rgbHex([194, 125, 82]),
            fillOpacity: 0.88,
            fillPattern: 'solid',
            strokeColor: rgbHex([125, 71, 40]),
            strokeOpacity: 0.95,
            strokeWidth: 0.9,
            casingColor: rgbaCss([253, 246, 240], 0.8),
            casingWidth: 0,
            lineDash: 'solid',
        },
    },
]);

/** 4 套标准「标注文本」组合模板（兼顾浅色电子图与深色卫星影像，各配不同制图字体与清晰大字号）。 */
export const CARTOGRAPHIC_LABEL_TEMPLATES: readonly CartographicLabelTemplate[] = Object.freeze([
    {
        id: 'carto_light_halo',
        name: '浅底光晕 · 黑体',
        enName: 'Light Halo · Sans',
        basemapTone: 'light',
        fontId: 'sans',
        description: '适配浅色电子图：16px 现代黑体加粗 + 3.5px 纯白强光晕，清晰不遮挡底图道路',
        borderColor: '',
        borderWidth: 0,
        paddingX: 0,
        paddingY: 0,
        label: {
            enabled: true,
            field: 'name',
            text: '',
            fontFamily: getCartographicFontPreset('sans').fontFamily,
            fontSize: 16,
            fontWeight: 'bold',
            color: rgbHex(SLATE_800),
            haloColor: rgbHex(WHITE),
            haloWidth: 3.5,
            backgroundColor: rgbaCss(WHITE, 0.9),
            backgroundEnabled: false,
            padding: 5,
            offsetX: 0,
            offsetY: -26,
            placement: 'point',
            repeat: 0,
            maxLength: 64,
            declutter: true,
            priority: 10,
            maxLabels: 500,
            minResolution: 0,
            maxResolution: Number.MAX_SAFE_INTEGER,
            nearDistance: 0,
            farDistance: 2000000,
            depthTest: false,
            scaleByDistance: true,
        },
    },
    {
        id: 'imagery_dark_halo',
        name: '影像光晕 · Times',
        enName: 'Dark Halo · Times',
        basemapTone: 'dark',
        fontId: 'times',
        description: '适配卫星影像与专题注记：16px Times New Roman + 4px 深墨蓝光晕，暗底轮廓锐利',
        borderColor: '',
        borderWidth: 0,
        paddingX: 0,
        paddingY: 0,
        label: {
            enabled: true,
            field: 'name',
            text: '',
            fontFamily: getCartographicFontPreset('times').fontFamily,
            fontSize: 16,
            fontWeight: 'bold',
            color: rgbHex(SLATE_50),
            haloColor: rgbHex(SLATE_900),
            haloWidth: 4,
            backgroundColor: rgbaCss(SLATE_900, 0.85),
            backgroundEnabled: false,
            padding: 5,
            offsetX: 0,
            offsetY: -26,
            placement: 'point',
            repeat: 0,
            maxLength: 64,
            declutter: true,
            priority: 10,
            maxLabels: 500,
            minResolution: 0,
            maxResolution: Number.MAX_SAFE_INTEGER,
            nearDistance: 0,
            farDistance: 2000000,
            depthTest: false,
            scaleByDistance: true,
        },
    },
    {
        id: 'pill_light_card',
        name: '浅色胶囊 · 楷体',
        enName: 'Light Pill · Kai',
        basemapTone: 'light',
        fontId: 'kai',
        description: '适配文旅/园区标牌：13.5px 人文楷体 + 94% 磨砂白玻璃胶囊 + 0.85px 发丝边框，零光晕锐利字形',
        borderColor: rgbaCss(SLATE_900, 0.12),
        borderWidth: 0.85,
        paddingX: 10,
        paddingY: 3.5,
        label: {
            enabled: true,
            field: 'name',
            text: '',
            fontFamily: getCartographicFontPreset('kai').fontFamily,
            fontSize: 13.5,
            fontWeight: 'bold',
            color: rgbHex(SLATE_800),
            haloColor: rgbaCss(WHITE, 0),
            haloWidth: 0,
            backgroundColor: rgbaCss(WHITE, 0.94),
            backgroundEnabled: true,
            borderRadius: 999,
            padding: 5,
            offsetX: 0,
            offsetY: -26,
            placement: 'point',
            repeat: 0,
            maxLength: 64,
            declutter: true,
            priority: 20,
            maxLabels: 500,
            minResolution: 0,
            maxResolution: Number.MAX_SAFE_INTEGER,
            nearDistance: 0,
            farDistance: 2000000,
            depthTest: false,
            scaleByDistance: true,
        },
    },
    {
        id: 'pill_dark_hud',
        name: '深色胶囊 · 等宽',
        enName: 'Dark HUD · Mono',
        basemapTone: 'dark',
        fontId: 'mono',
        description: '适配影像与工程标牌：13px 等宽数据体 + 88% 深岩黑玻璃胶囊 + 0.85px 柔光边框，零光晕锐利字形',
        borderColor: rgbaCss(SLATE_50, 0.20),
        borderWidth: 0.85,
        paddingX: 10,
        paddingY: 3.5,
        label: {
            enabled: true,
            field: 'name',
            text: '',
            fontFamily: getCartographicFontPreset('mono').fontFamily,
            fontSize: 13,
            fontWeight: 'bold',
            color: rgbHex(SLATE_50),
            haloColor: rgbaCss(SLATE_900, 0),
            haloWidth: 0,
            backgroundColor: rgbaCss(SLATE_900, 0.88),
            backgroundEnabled: true,
            borderRadius: 999,
            padding: 5,
            offsetX: 0,
            offsetY: -26,
            placement: 'point',
            repeat: 0,
            maxLength: 64,
            declutter: true,
            priority: 20,
            maxLabels: 500,
            minResolution: 0,
            maxResolution: Number.MAX_SAFE_INTEGER,
            nearDistance: 0,
            farDistance: 2000000,
            depthTest: false,
            scaleByDistance: true,
        },
    },
]);

/** 按 ID 查找复合符号模板，缺省回退至第一套（eco_forest）。 */
export function getCartographicSymbolTemplate(id: string): CartographicSymbolTemplate {
    return CARTOGRAPHIC_SYMBOL_TEMPLATES.find((item) => item.id === id) ?? CARTOGRAPHIC_SYMBOL_TEMPLATES[0];
}

/** 按 ID 查找标注组合模板，缺省回退至浅底光晕标准。 */
export function getCartographicLabelTemplate(id: string): CartographicLabelTemplate {
    return CARTOGRAPHIC_LABEL_TEMPLATES.find((item) => item.id === id) ?? CARTOGRAPHIC_LABEL_TEMPLATES[0];
}

/**
 * 计算点符号外缘安全偏移（屏幕坐标系：X 向右，Y 向下，向上偏为负值）。
 * 核心逻辑：以点符号顶部外缘距离 + 文字半高 + 呼吸间距计算，确保严禁压住点圆心或针头。
 *
 * @param point 点符号配方
 * @param labelTemplate 标注模板
 * @returns 安全屏幕偏移 { offsetX, offsetY }
 */
export function computeSafePointLabelOffset(
    point: ForgedPointSymbolSpec,
    labelTemplate: CartographicLabelTemplate,
): { offsetX: number; offsetY: number } {
    const layout = measurePointSymbolLayout(point);
    const textHalfHeight = Math.ceil(labelTemplate.label.fontSize * 0.65)
        + (labelTemplate.label.backgroundEnabled ? labelTemplate.paddingY + labelTemplate.borderWidth : 0);
    const breathingGap = 6;
    return {
        offsetX: 0,
        offsetY: -(layout.topClearancePx + textHalfHeight + breathingGap),
    };
}
