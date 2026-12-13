/**
 * 引擎中立 KML 样式解析模块
 * 职责：解析 KML 中的 PolyStyle、LineStyle、IconStyle 等样式定义，
 * 输出可序列化的来源定义与统一 PresentationOverride；不持有 SDK 对象。
 *
 * 支持特性：
 * - PolyStyle: fill、outline、color 转换
 * - LineStyle: color、width 转换
 * - IconStyle: href、scale 转换
 * - 内联样式与 styleUrl 引用的解析
 * - KML color 格式（AABBGGRR）转换为 CSS 格式（#RRGGBB）
 * - 鲁棒性处理：降级方案、默认值、错误捕获
 */

import type { PresentationOverride } from '@common/portrayal/types';

/**
 * KML color 格式转换器
 * KML 使用 AABBGGRR 格式（alpha + BGR）
 * 需转换为 RGBA 十进制格式用于 CSS
 *
 * @param {string} kmlColor - KML 格式颜色（如 "7D0080FF"）
 * @returns {object|null} { r, g, b, a, css, hex } 或 null（无效输入）
 */
export function parseKmlColor(kmlColor: any) {
    if (!kmlColor || typeof kmlColor !== 'string') {
        return null;
    }

    const hex = String(kmlColor).trim().replace(/^#/, '').toUpperCase();

    // KML color 应为 8 位十六进制（AABBGGRR）
    if (!/^[0-9A-F]{8}$/.test(hex)) {
        return null;
    }

    try {
        // 提取各分量
        const alpha = parseInt(hex.substring(0, 2), 16); // AA
        const blue = parseInt(hex.substring(2, 4), 16);  // BB
        const green = parseInt(hex.substring(4, 6), 16); // GG
        const red = parseInt(hex.substring(6, 8), 16);   // RR

        // 转换为 0-1 范围的 alpha 值
        const alphaDecimal = alpha / 255;

        // CSS hex 格式（#RRGGBB）
        const cssHex = `#${red.toString(16).padStart(2, '0')}${green
            .toString(16)
            .padStart(2, '0')}${blue.toString(16).padStart(2, '0')}`.toUpperCase();

        // RGBA CSS 字符串
        const cssRgba = `rgba(${red}, ${green}, ${blue}, ${alphaDecimal.toFixed(2)})`;

        return {
            r: red,
            g: green,
            b: blue,
            a: alphaDecimal,
            css: cssRgba,
            hex: cssHex,
            kml: kmlColor,
        };
    } catch (err) {
        console.warn(`[kmlStyleParser] KML 颜色解析失败: ${kmlColor}`, err);
        return null;
    }
}

/**
 * 移除 KML 默认命名空间，确保 querySelectorAll 能正确匹配元素
 * 当 KML 声明 xmlns="http://www.opengis.net/kml/2.2" 时，
 * CSS 选择器无法匹配命名空间内的元素，需先移除默认命名空间
 *
 * @param {string} kmlText - 原始 KML 文本
 * @returns {string} 移除默认命名空间后的 KML 文本
 */
export function stripKmlDefaultNamespace(kmlText: any) {
    return String(kmlText)
        .replace(/\s+xmlns\s*=\s*(['"])http:\/\/www\.opengis\.net\/kml\/2\.2\1/gi, '')
        .replace(/\s+xmlns:gx\s*=\s*(['"]).*?\1/gi, '')
        .replace(/\s+xmlns:xsi\s*=\s*(['"]).*?\1/gi, '')
        .replace(/\s+xsi:schemaLocation\s*=\s*(['"]).*?\1/gi, '');
}

export function normalizeStyleUrl(rawValue: any) {
    const text = String(rawValue || '').trim();
    if (!text) return '';
    const hashIndex = text.lastIndexOf('#');
    const fragment = hashIndex >= 0 ? text.slice(hashIndex + 1) : text;
    return fragment.replace(/^#/, '').trim();
}

/**
 * 从 KML XML 文本中提取样式定义
 * 支持两种方式：
 * 1. 内联样式 (<Placemark><Style>...</Style></Placemark>)
 * 2. 引用样式 (<Placemark><styleUrl>#styleName</styleUrl></Placemark>)
 *
 * @param {string} kmlText - KML 内容
 * @returns {Map<string, object>} styleId -> styleDefinition 的映射表
 */
export function extractKmlStyleDefinitions(kmlText: any) {
    const styleMap = new Map();

    if (!kmlText || typeof kmlText !== 'string') {
        return styleMap;
    }

    try {
        const normalizedKml = stripKmlDefaultNamespace(kmlText);
        const xmlDoc = new DOMParser().parseFromString(normalizedKml, 'text/xml');

        // 检查解析错误
        if (xmlDoc.documentElement.tagName === 'parsererror') {
            console.warn('[kmlStyleParser] KML XML 解析失败');
            return styleMap;
        }

        // 提取全局 Style 定义 (<Style id="..."></Style>)
        const styleElements = xmlDoc.querySelectorAll('Style[id], [id] > Style');
        styleElements.forEach((styleEl) => {
            const styleId = styleEl.getAttribute('id') || styleEl.parentElement?.getAttribute('id');
            if (!styleId) return;

            const styleDef = parseKmlStyleElement(styleEl);
            if (styleDef) {
                styleMap.set(styleId, styleDef);
            }
        });

        // 提取 StyleMap 定义 (<StyleMap id="..."><Pair>...</Pair></StyleMap>)
        const styleMapElements = xmlDoc.querySelectorAll('StyleMap[id]');
        styleMapElements.forEach((smEl) => {
            const smId = smEl.getAttribute('id');
            if (!smId) return;

            // StyleMap 的 normal pair 优先
            const normalPair = Array.from(smEl.querySelectorAll('Pair')).find((pair) => pair.querySelector('key')?.textContent?.trim() === 'normal') || smEl.querySelector('Pair');
            if (normalPair) {
                const styleUrl = normalPair.querySelector('styleUrl');
                if (styleUrl) {
                    const refId = normalizeStyleUrl(styleUrl.textContent || '');
                    if (refId && styleMap.has(refId)) {
                        styleMap.set(smId, styleMap.get(refId));
                        return;
                    }
                }
                const inlineStyle = normalPair.querySelector('Style');
                if (inlineStyle) {
                    const styleDef = parseKmlStyleElement(inlineStyle);
                    if (styleDef) {
                        styleMap.set(smId, styleDef);
                    }
                }
            }
        });

    } catch (err) {
        console.warn('[kmlStyleParser] 样式定义提取失败', err);
    }

    return styleMap;
}

/**
 * 解析单个 Style 元素
 * 提取 PolyStyle、LineStyle、IconStyle 等
 *
 * @param {Element} styleEl - Style DOM 元素
 * @returns {object|null} 样式定义对象
 */
export function parseKmlStyleElement(styleEl: any) {
    if (!styleEl || styleEl.nodeType !== 1) {
        return null;
    }

    try {
        const styleDef = {
            poly: parseKmlPolyStyle(styleEl.querySelector('PolyStyle')),
            line: parseKmlLineStyle(styleEl.querySelector('LineStyle')),
            icon: parseKmlIconStyle(styleEl.querySelector('IconStyle')),
            label: parseKmlLabelStyle(styleEl.querySelector('LabelStyle')),
        };

        // 只有至少包含一个有效样式定义才返回
        return styleDef.poly || styleDef.line || styleDef.icon || styleDef.label ? styleDef : null;
    } catch (err) {
        console.warn('[kmlStyleParser] Style 元素解析异常', err);
        return null;
    }
}

/**
 * 解析 PolyStyle 元素
 * 提取 fill、outline、color 属性
 *
 * @param {Element} polyEl - PolyStyle 元素
 * @returns {object|null} { fill, outline, color, colorParsed }
 */
function parseKmlPolyStyle(polyEl: any) {
    if (!polyEl) return null;

    try {
        const fill = polyEl.querySelector('fill')?.textContent?.trim();
        const outline = polyEl.querySelector('outline')?.textContent?.trim();
        const colorText = polyEl.querySelector('color')?.textContent?.trim();

        const colorParsed = colorText ? parseKmlColor(colorText) : null;

        return {
            fill: fill == null ? true : fill === '1' || fill === 'true',
            outline: outline == null ? true : outline !== '0' && outline !== 'false',
            color: colorText || null,
            colorParsed,
        };
    } catch (err) {
        console.warn('[kmlStyleParser] PolyStyle 解析失败', err);
        return null;
    }
}

/**
 * 解析 LineStyle 元素
 * 提取 color、width 属性
 *
 * @param {Element} lineEl - LineStyle 元素
 * @returns {object|null} { color, colorParsed, width }
 */
function parseKmlLineStyle(lineEl: any) {
    if (!lineEl) return null;

    try {
        const colorText = lineEl.querySelector('color')?.textContent?.trim();
        const widthText = lineEl.querySelector('width')?.textContent?.trim();

        const colorParsed = colorText ? parseKmlColor(colorText) : null;
        const width = widthText ? Math.max(0, parseFloat(widthText)) : 1;

        return {
            color: colorText || null,
            colorParsed,
            width: Number.isFinite(width) ? width : 1,
        };
    } catch (err) {
        console.warn('[kmlStyleParser] LineStyle 解析失败', err);
        return null;
    }
}

/**
 * 解析 IconStyle 元素
 * 提取 href、scale 属性
 *
 * @param {Element} iconEl - IconStyle 元素
 * @returns {object|null} { href, scale }
 */
function parseKmlIconStyle(iconEl: any) {
    if (!iconEl) return null;

    try {
        const iconHref = iconEl.querySelector('Icon href')?.textContent?.trim() ||
                        iconEl.querySelector('Icon > href')?.textContent?.trim();
        const scaleText = iconEl.querySelector('scale')?.textContent?.trim();

        const scale = scaleText ? Math.max(0, parseFloat(scaleText)) : 1;
        const colorText = iconEl.querySelector('color')?.textContent?.trim();
        const headingText = iconEl.querySelector('heading')?.textContent?.trim();
        const hotSpot = iconEl.querySelector('hotSpot');

        return {
            href: iconHref || null,
            scale: Number.isFinite(scale) ? scale : 1,
            colorParsed: colorText ? parseKmlColor(colorText) : null,
            heading: Number.isFinite(Number(headingText)) ? Number(headingText) : 0,
            hotSpot: hotSpot ? {
                x: Number(hotSpot.getAttribute('x') ?? .5), y: Number(hotSpot.getAttribute('y') ?? 0),
                xunits: hotSpot.getAttribute('xunits') ?? 'fraction', yunits: hotSpot.getAttribute('yunits') ?? 'fraction',
            } : null,
        };
    } catch (err) {
        console.warn('[kmlStyleParser] IconStyle 解析失败', err);
        return null;
    }
}

/** 解析 KML LabelStyle 的颜色与缩放；scale=0 是来源关闭标签的明确意图。 */
function parseKmlLabelStyle(labelEl: Element | null) {
    if (!labelEl) return null;
    const colorText = labelEl.querySelector('color')?.textContent?.trim();
    const raw = labelEl.querySelector('scale')?.textContent?.trim();
    const scale = raw === undefined || raw === '' ? 1 : Number(raw);
    return { colorParsed: colorText ? parseKmlColor(colorText) : null, scale: Number.isFinite(scale) ? Math.max(0, scale) : 1 };
}

/** 将 KML 来源定义映射到双引擎可移植字段；原生锚点等扩展由引擎适配器保留。 */
export function kmlStyleToPresentation(styleDef: any, name = ''): PresentationOverride {
    const symbol: NonNullable<PresentationOverride['symbol']> = { fillColor: 'white', fillOpacity: 1, strokeColor: 'white', strokeOpacity: 1, strokeWidth: 1, pointRadius: 6 };
    const label: NonNullable<PresentationOverride['label']> = { enabled: styleDef?.label?.scale !== 0, text: String(name), field: 'name', color: 'white' };
    const poly = styleDef?.poly;
    const line = styleDef?.line;
    const icon = styleDef?.icon;
    if (poly) {
        if (poly.colorParsed) { symbol.fillColor = poly.colorParsed.hex; symbol.fillOpacity = poly.colorParsed.a; }
        if (!poly.fill) symbol.fillOpacity = 0;
        if (!poly.outline) symbol.strokeWidth = 0;
    }
    if (line) {
        if (line.colorParsed) { symbol.strokeColor = line.colorParsed.hex; symbol.strokeOpacity = line.colorParsed.a; }
        if (poly?.outline !== false) symbol.strokeWidth = line.width;
    }
    if (icon) {
        if (icon.href) { symbol.iconUrl = icon.href; symbol.iconSize = Math.max(1, Math.min(256, 24 * icon.scale)); }
        symbol.rotation = icon.heading;
        symbol.pointRadius = Math.min(128, 6 * icon.scale);
        if (icon.colorParsed) { symbol.fillColor = icon.colorParsed.hex; symbol.fillOpacity = icon.colorParsed.a; }
        if (icon.scale === 0) symbol.fillOpacity = 0;
    }
    if (styleDef?.label) {
        label.fontSize = Math.max(6, Math.min(96, 13 * styleDef.label.scale));
        if (styleDef.label.colorParsed) label.color = styleDef.label.colorParsed.css;
    }
    return { symbol, label };
}

/**
 * 从 Placemark 中提取内联样式或 styleUrl 引用
 *
 * @param {Element} placemarkEl - Placemark 元素
 * @param {Map} globalStyles - 全局样式映射表
 * @returns {object|null} 样式定义或 null
 */
export function extractPlacemarkStyle(placemarkEl: any, globalStyles = new Map()) {
    if (!placemarkEl) return null;

    try {
        // 优先尝试内联样式
        const inlineStyle = placemarkEl.querySelector('Style');
        if (inlineStyle) {
            const styleDef = parseKmlStyleElement(inlineStyle);
            if (styleDef) return styleDef;
        }

        // 其次尝试 styleUrl 引用
        const styleUrlEl = placemarkEl.querySelector('styleUrl');
        if (styleUrlEl) {
            const styleUrl = normalizeStyleUrl(styleUrlEl.textContent || '');
            if (styleUrl && globalStyles.has(styleUrl)) {
                return globalStyles.get(styleUrl);
            }
        }

        return null;
    } catch (err) {
        console.warn('[kmlStyleParser] Placemark 样式提取失败', err);
        return null;
    }
}
