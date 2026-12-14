/**
 * KML 样式交换（引擎中立）
 *
 * 职责：
 * - 导出：把统一 SymbolSpec / LabelSpec 映射为标准 KML 2.2 样式 XML
 *   （IconStyle / LineStyle / PolyStyle / LabelStyle），供 Google Earth / QGIS /
 *   ArcGIS Earth 等第三方软件直接读取颜色、宽度、填充、图标与标签。
 * - 往返：Document 级 ExtendedData 内嵌完整 StyleDocument JSON（sidecar），
 *   本系统再导入时据此精确复现可编辑符号系统（renderer 规则、逐要素覆盖、
 *   线虚线、外衬、填充图案、标注底板等标准 KML 无法表达的扩展字段）。
 *
 * 边界：不持有 OL / Cesium 对象，纯数据与 XML 文本操作。
 * 颜色口径与导入侧 `data-import/parsers/kmlStyleParser.ts` 保持一致（AABBGGRR）。
 */

import type { LabelSpec, StyleDocument, SymbolSpec } from './types';
import { deserializePresentation, serializePresentation } from './documents';
import { stripKmlDefaultNamespace } from '@common/data-import/parsers/kmlStyleParser';

/** Document 级 ExtendedData 中承载 StyleDocument 的 Data 名称（往返锚点）。 */
export const KML_PRESENTATION_DATA_NAME = 'webgisPresentation';

/** 解析结果：0-255 RGB + 0-1 alpha。 */
interface ParsedColor { r: number; g: number; b: number; a: number }

const NAMED_COLORS: Record<string, string> = {
    black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#008000',
    blue: '#0000FF', yellow: '#FFFF00', orange: '#FFA500', purple: '#800080',
    gray: '#808080', grey: '#808080', cyan: '#00FFFF', magenta: '#FF00FF',
    navy: '#000080', teal: '#008080', lime: '#00FF00', maroon: '#800000',
    olive: '#808000', silver: '#C0C0C0', aqua: '#00FFFF', fuchsia: '#FF00FF',
    transparent: '#000000',
};

/**
 * 功能：解析常见 CSS 颜色为 RGB + alpha。
 * 参数：color —— 协议接受的十六进制、rgb(a)、hsl(a)、transparent 与基础命名色。
 * 返回：ParsedColor；无法解析返回 null。
 */
export function parseCssColor(color: unknown): ParsedColor | null {
    let text = String(color ?? '').trim().toLowerCase();
    if (!text) return null;
    if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    if (NAMED_COLORS[text]) text = NAMED_COLORS[text];

    if (text.startsWith('#')) {
        let hex = text.slice(1);
        if (/^[0-9a-f]{3,4}$/.test(hex)) hex = Array.from(hex, (char) => char + char).join('');
        if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) return null;
        return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1 };
    }

    const match = text.match(/^(rgba?|hsla?)\(([^)]+)\)$/);
    if (!match) return null;
    // 兼容逗号式 rgba 与 CSS 空格式 rgb(... / alpha)，斜线不再被误作 alpha 数值。
    const sections = match[2].split('/');
    if (sections.length > 2) return null;
    const parts = sections[0].trim().split(/[\s,]+/).filter(Boolean);
    const rawAlpha = sections[1]?.trim() ?? (parts.length === 4 ? parts.pop() : undefined);
    if (parts.length !== 3 || [...parts, ...(rawAlpha === undefined ? [] : [rawAlpha])].some((part) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(part))) return null;
    const alpha = rawAlpha === undefined ? 1 : parseFloat(rawAlpha) / (rawAlpha.endsWith('%') ? 100 : 1);
    if (match[1].startsWith('rgb')) {
        const channels = parts.map((part) => parseFloat(part) * (part.endsWith('%') ? 255 / 100 : 1));
        return { r: clampByte(channels[0]), g: clampByte(channels[1]), b: clampByte(channels[2]), a: clamp01(alpha) };
    }
    if (parts[0].endsWith('%') || !parts[1].endsWith('%') || !parts[2].endsWith('%')) return null;
    const hue = ((parseFloat(parts[0]) % 360) + 360) % 360;
    const saturation = clamp01(parseFloat(parts[1]) / 100);
    const lightness = clamp01(parseFloat(parts[2]) / 100);
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const secondary = chroma * (1 - Math.abs((hue / 60) % 2 - 1));
    const offset = lightness - chroma / 2;
    const rgb = hue < 60 ? [chroma, secondary, 0] : hue < 120 ? [secondary, chroma, 0]
        : hue < 180 ? [0, chroma, secondary] : hue < 240 ? [0, secondary, chroma]
        : hue < 300 ? [secondary, 0, chroma] : [chroma, 0, secondary];
    return { r: clampByte((rgb[0] + offset) * 255), g: clampByte((rgb[1] + offset) * 255), b: clampByte((rgb[2] + offset) * 255), a: clamp01(alpha) };
}

function clampByte(value: number): number { return Math.max(0, Math.min(255, Math.round(value))); }
function clamp01(value: number): number { return Math.max(0, Math.min(1, value)); }
function toHex2(value: number): string { return clampByte(value).toString(16).padStart(2, '0').toUpperCase(); }

/**
 * 功能：CSS 颜色 + 独立透明度 → KML AABBGGRR（alpha 在前，BGR 在后）。
 * 参数：color —— CSS 颜色；opacity —— 0-1 额外透明度因子（与颜色自身 alpha 相乘）。
 * 返回：8 位大写十六进制；无法解析时回退不透明白色 `FFFFFFFF`。
 */
export function cssColorToKml(color: unknown, opacity = 1): string {
    const parsed = parseCssColor(color) ?? { r: 255, g: 255, b: 255, a: 1 };
    const alpha = clamp01(parsed.a * clamp01(opacity));
    return `${toHex2(alpha * 255)}${toHex2(parsed.b)}${toHex2(parsed.g)}${toHex2(parsed.r)}`;
}

/**
 * 功能：CSS 颜色 + 透明度 → rgba() 字符串（供 Canvas 图标渲染复用）。
 * 参数：color —— CSS 颜色；alpha —— 0-1。
 * 返回：rgba(r, g, b, a)；无法解析回退白色。
 */
export function cssColorWithAlpha(color: unknown, alpha: number): string {
    const parsed = parseCssColor(color) ?? { r: 255, g: 255, b: 255, a: 1 };
    return `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${clamp01(parsed.a * alpha).toFixed(3)})`;
}

/** 几何大类：决定写哪些 KML 样式子元素。 */
export type KmlGeometryKind = 'point' | 'line' | 'polygon' | 'mixed';

/** buildKmlStyleInnerXml 选项。 */
export interface KmlStyleOptions {
    geometryKind: KmlGeometryKind;
    /** 图标 href（KMZ 相对路径或 http(s) 外链）；缺省不写 Icon href。 */
    iconHref?: string;
    /** 图标缩放（缺省按 pointRadius/6 推导）。 */
    iconScale?: number;
    /** 图标锚点（fraction，KML hotSpot 以左下为原点：y = 1 - anchorY）。 */
    hotSpot?: { x: number; y: number };
    /** 图标已烘焙符号颜色/alpha，使用白色调制，防止第三方软件重复乘色。 */
    bakedIcon?: boolean;
}

/**
 * 功能：由有效符号/标注生成单个 <Style> 的内部 XML（不含 <Style> 包裹）。
 * 参数：symbol / label —— resolvePresentation 的有效结果；options —— 几何大类与图标信息。
 * 返回：IconStyle / LineStyle / PolyStyle / LabelStyle 拼接文本。
 * 核心逻辑：与导入侧 kmlStyleToPresentation 同口径——
 *   icon.scale = pointRadius/6、label.scale = fontSize/13、heading = rotation，
 *   保证「导出→第三方→本系统」颜色/尺寸/标签语义一致。
 */
export function buildKmlStyleInnerXml(symbol: SymbolSpec, label: LabelSpec, options: KmlStyleOptions): string {
    const kind = options.geometryKind;
    const parts: string[] = [];

    if (kind === 'point' || kind === 'mixed') {
        const scale = Number.isFinite(options.iconScale) ? Number(options.iconScale) : Math.max(0.1, Math.min(8, symbol.pointRadius / 6));
        const iconLines = [
            `        <color>${options.bakedIcon ? 'FFFFFFFF' : cssColorToKml(symbol.fillColor, symbol.fillOpacity)}</color>`,
            `        <scale>${formatNumber(scale)}</scale>`,
            `        <heading>${formatNumber(symbol.rotation || 0)}</heading>`,
        ];
        if (options.iconHref) {
            iconLines.push('        <Icon>');
            iconLines.push(`          <href>${escapeXml(options.iconHref)}</href>`);
            iconLines.push('        </Icon>');
            if (options.hotSpot) {
                iconLines.push(`        <hotSpot x="${formatNumber(options.hotSpot.x)}" y="${formatNumber(1 - options.hotSpot.y)}" xunits="fraction" yunits="fraction"/>`);
            }
        }
        parts.push(`      <IconStyle>\n${iconLines.join('\n')}\n      </IconStyle>`);
    }

    if (kind === 'line' || kind === 'polygon' || kind === 'mixed') {
        parts.push(
            `      <LineStyle>\n        <color>${cssColorToKml(symbol.strokeColor, symbol.strokeOpacity)}</color>\n        <width>${formatNumber(symbol.strokeWidth)}</width>\n      </LineStyle>`,
        );
    }

    if (kind === 'polygon' || kind === 'mixed') {
        const fillOn = symbol.fillOpacity > 0 ? 1 : 0;
        const outlineOn = symbol.strokeWidth > 0 ? 1 : 0;
        parts.push(
            `      <PolyStyle>\n        <color>${cssColorToKml(symbol.fillColor, symbol.fillOpacity)}</color>\n        <fill>${fillOn}</fill>\n        <outline>${outlineOn}</outline>\n      </PolyStyle>`,
        );
    }

    // 标签：关闭时 scale=0（导入侧据此判定来源关闭标签），开启时按 fontSize/13 缩放。
    const labelScale = label.enabled ? Math.max(0.1, Math.min(4, (label.fontSize || 13) / 13)) : 0;
    parts.push(
        `      <LabelStyle>\n        <color>${cssColorToKml(label.color, 1)}</color>\n        <scale>${formatNumber(labelScale)}</scale>\n      </LabelStyle>`,
    );

    return parts.join('\n');
}

/** 数值格式化：去掉多余尾零，最多 6 位小数。 */
export function formatNumber(value: number): string {
    if (!Number.isFinite(value)) return '0';
    return String(Number(value.toFixed(6)));
}

/** XML 文本转义（name / description / href / value 必须转义）。 */
export function escapeXml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * 功能：把完整 StyleDocument 序列化为 Document 级 ExtendedData sidecar XML。
 * 参数：document —— 权威符号文档。
 * 返回：<ExtendedData>…</ExtendedData> 文本；document 为空返回空串。
 */
export function buildPresentationSidecarXml(document: StyleDocument | null | undefined): string {
    if (!document) return '';
    const json = serializePresentation(document);
    return `    <ExtendedData>\n      <Data name="${KML_PRESENTATION_DATA_NAME}">\n        <value>${escapeXml(json)}</value>\n      </Data>\n    </ExtendedData>`;
}

/**
 * 功能：从 KML 文本提取本系统写入的 StyleDocument sidecar。
 * 参数：kmlText —— 原始 KML（可含默认命名空间 / kml: 前缀）。
 * 返回：校验通过的 StyleDocument；无 sidecar 或非法返回 null（调用方回退标准样式导入）。
 * 核心逻辑：移除默认命名空间后按 Data name 精确匹配，JSON 经 deserializePresentation 校验。
 */
export function extractKmlPresentationDocument(kmlText: unknown): StyleDocument | null {
    if (!kmlText || typeof kmlText !== 'string') return null;
    try {
        const normalized = stripKmlDefaultNamespace(kmlText);
        const xml = new DOMParser().parseFromString(normalized, 'text/xml');
        if (xml.documentElement.tagName === 'parsererror') return null;
        const dataNodes = Array.from(xml.querySelectorAll('Data'));
        for (const node of dataNodes) {
            if (node.getAttribute('name') !== KML_PRESENTATION_DATA_NAME) continue;
            const value = node.querySelector('value')?.textContent || '';
            if (!value.trim()) continue;
            return deserializePresentation(JSON.parse(value) as unknown);
        }
        return null;
    } catch {
        return null;
    }
}

/* ------------------------------------------------------------------------ *
 * 导入管线传递：解析出的 StyleDocument 随 features 数组交给图层创建入口。
 * 用 WeakMap 而非数组自有属性，避免污染要素集合 / 被序列化带出。
 * ------------------------------------------------------------------------ */
const presentationByFeatures = new WeakMap<object, StyleDocument>();

/** 登记某批 features 对应的来源符号文档（KML/KMZ 解析后调用）。 */
export function rememberKmlPresentation(features: object, document: StyleDocument): void {
    if (features && document) presentationByFeatures.set(features, document);
}

/** 取出并保留登记（图层创建入口读取）；无登记返回 null。 */
export function takeKmlPresentation(features: object): StyleDocument | null {
    return (features && presentationByFeatures.get(features)) || null;
}
