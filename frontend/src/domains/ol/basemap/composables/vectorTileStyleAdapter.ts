/**
 * vectorTileStyleAdapter.js
 *
 * [作用] 矢量瓦片服务端样式适配器：将 ArcGIS VectorTileServer 下发的 Mapbox 样式
 *        （resources/styles/root.json）编译为 OpenLayers StyleFunction。
 * [特点] 零依赖轻量实现；解析期一次性编译缓存样式对象，渲染期仅做 filter 求值。
 * [边界] 支持 line / fill / circle 三类基础 paint 属性与简单 filter 表达式；
 *        symbol / text（需 sprite + glyphs 字体管线）与 paint 表达式（interpolate 等）
 *        不支持——对应样式条目跳过、要素回退通用兜底样式，保证不丢要素。
 *        line-offset（OL Stroke 无对应能力）忽略。
 *
 * [适用] 系统当前唯一矢量瓦片：HENU 边界（vector_henu_border_pbf）。
 *        未来接入复杂样式服务时建议引入 ol-mapbox-style。
 */

import { Stroke, Fill, Style, Circle as CircleStyle } from 'ol/style';

/** 样式请求超时（ms）：超时/失败一律静默回退兜底样式 */
const STYLE_FETCH_TIMEOUT_MS = 8000;

/**
 * 连字符字体族名 → 空格分隔，规避 mapbox-to-css-font 的解析缺陷。
 *
 * 背景：ol-mapbox-style 13.9.0 用 mapbox-to-css-font 把 Mapbox `text-font`
 * 转为 CSS font shorthand。该库的 italicRE 分支对 `Americana-Italic` 这类
 * 无空格的连字符名，会把整个 token 误判为 font-style（大小写不匹配导致
 * replace 失效），拼出 `Americana-Italic 400 16px "Americana-Italic"`，
 * 被 document.fonts.load() 判为非法 shorthand 并抛 SyntaxError。
 *
 * 仅处理白名单后缀；大小写保持原样，不改变字体族本身。
 */
const FONT_STYLE_SUFFIXES = ['Bold-Italic', 'Italic', 'Bold', 'Regular', 'Medium', 'Light'] as const;

function normalizeFontNameToken(token: string): string {
    for (const suffix of FONT_STYLE_SUFFIXES) {
        const marker = `-${suffix}`;
        if (token.toLowerCase().endsWith(marker.toLowerCase()) && token.length > marker.length) {
            const family = token.slice(0, -marker.length);
            // 复合后缀拆成独立 token：Americana-Bold-Italic → Americana Bold Italic
            // mapbox-to-css-font 按空格拆 token，逐个识别 Bold(700)/Italic(style)。
            const styleTokens = suffix.split('-').join(' ');
            return `${family} ${styleTokens}`;
        }
    }
    return token;
}

/**
 * 递归规范化样式 JSON 中的 text-font 值（字符串 / 数组 / Mapbox 表达式）。
 *
 * 只改 `text-font` 键下的字符串 token；其它字段（如 layer.id、source-layer）不碰。
 * 返回新对象，不修改入参。
 *
 * @param styleJson Mapbox/MapLibre 样式对象
 * @returns 规范化后的样式对象（无 text-font 时原样返回）
 */
export function normalizeStyleFontNames(styleJson: any): any {
    if (!styleJson || typeof styleJson !== 'object') return styleJson;

    const normalizeValue = (value: any): any => {
        if (typeof value === 'string') return normalizeFontNameToken(value);
        if (Array.isArray(value)) return value.map(normalizeValue);
        return value;
    };

    const layers = Array.isArray(styleJson.layers) ? styleJson.layers : null;
    if (!layers) return styleJson;

    let changed = false;
    const nextLayers = layers.map((layer: any) => {
        const layout = layer?.layout;
        if (!layout || !('text-font' in layout)) return layer;
        const normalized = normalizeValue(layout['text-font']);
        if (JSON.stringify(normalized) === JSON.stringify(layout['text-font'])) return layer;
        changed = true;
        return { ...layer, layout: { ...layout, 'text-font': normalized } };
    });

    return changed ? { ...styleJson, layers: nextLayers } : styleJson;
}

/**
 * 从瓦片 URL 模板推导 ArcGIS VectorTileServer 的样式地址。
 *
 * ArcGIS 约定：`.../VectorTileServer/tile/{z}/{y}/{x}.pbf`
 *           → `.../VectorTileServer/resources/styles/root.json`
 *
 * @param {string} tileUrlTemplate - 矢量瓦片 URL 模板
 * @returns {string|null} 样式 root.json 地址；非 VectorTileServer 模板返回 null
 */
export function deriveArcgisVectorTileStyleUrl(tileUrlTemplate: any) {
    const url = String(tileUrlTemplate || '');
    const marker = /VectorTileServer/i.exec(url);
    if (!marker) return null;
    return `${url.slice(0, marker.index + marker[0].length)}/resources/styles/root.json`;
}

/**
 * 宽松相等：MVT 二进制瓦片中属性常以 string 编码（如 _symbol: "0"），而样式 JSON 中
 * filter 多为数值字面量；类型不同但字符串化相等时视为命中，对齐 Mapbox legacy filter
 * 的宽松语义，避免类型编码差异导致样式不命中。
 * 刻意不用 JS `==`（规避 `0 == ""` 陷阱）：仅做字符串化比较，null/undefined 不参与。
 *
 * @param {unknown} a - 要素属性值
 * @param {unknown} b - filter 字面量
 * @returns {boolean} 是否宽松相等
 */
function looseEquals(a: any, b: any) {
    if (a === b) return true;
    if (a == null || b == null) return false;
    return String(a) === String(b);
}

/**
 * 最小化 Mapbox filter 表达式求值。
 *
 * 支持：== / != / < / <= / > / >= / all / any / none；
 * 未知操作符宽松放行（返回 true），避免因表达式增强导致要素整体消失。
 *
 * @param {Array} filter - Mapbox filter 表达式，如 ["==", "_symbol", 0]
 * @param {Object} props - 要素属性集
 * @returns {boolean} 要素是否命中该样式条目
 */
export function matchesMapboxFilter(filter: any, props: any): any {
    if (!Array.isArray(filter) || filter.length === 0) return true;
    const [op, ...args] = filter;

    switch (op) {
        case '==':
            return looseEquals(props[args[0]], args[1]);
        case '!=':
            return !looseEquals(props[args[0]], args[1]);
        case '<':
        case '<=':
        case '>':
        case '>=': {
            const a = Number(props[args[0]]);
            const b = Number(args[1]);
            if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
            if (op === '<') return a < b;
            if (op === '<=') return a <= b;
            if (op === '>') return a > b;
            return a >= b;
        }
        case 'has':
            return props[args[0]] !== undefined && props[args[0]] !== null;
        case '!has':
            return props[args[0]] === undefined || props[args[0]] === null;
        case 'in':
            return args.slice(1).some((val) => looseEquals(props[args[0]], val));
        case '!in':
            return !args.slice(1).some((val) => looseEquals(props[args[0]], val));
        case 'all':
            return args.every((sub) => matchesMapboxFilter(sub, props));
        case 'any':
            return args.some((sub) => matchesMapboxFilter(sub, props));
        case 'none':
            return !args.some((sub) => matchesMapboxFilter(sub, props));
        default:
            // 未知操作符（如 in / has 等）宽松放行，交由兜底样式保证可见性
            return true;
    }
}

/**
 * 解析 paint 常量值；表达式（数组形式，如 interpolate/step）不支持时返回 null。
 *
 * @param {unknown} value - paint 属性原始值
 * @returns {unknown|null} 常量值；表达式返回 null
 */
function constantPaintValue(value: any) {
    if (Array.isArray(value)) return null; // 表达式不支持
    return value ?? null;
}

/**
 * 将 '#rrggbb' 颜色与不透明度合成为 rgba 字符串（fill-opacity 需要）。
 *
 * @param {string} color - 十六进制颜色
 * @param {number} opacity - 不透明度 0~1
 * @returns {string} rgba 颜色串
 */
function withOpacity(color: any, opacity: number) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(color || '').trim());
    if (!m) return color;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
}

/**
 * 将单条样式图层编译为 OL Style 对象数组（通常 1 条；解析失败返回空数组并跳过）。
 *
 * @param {Object} styleLayer - root.json layers 数组条目
 * @returns {Array<import('ol/style/Style').default>} 编译产物
 */
function compileStyleLayer(styleLayer: any) {
    const paint = styleLayer?.paint || {};
    const layout = styleLayer?.layout || {};
    const styles = [];

    if (styleLayer.type === 'line') {
        const color = constantPaintValue(paint['line-color']);
        const width = constantPaintValue(paint['line-width']);
        // line-dasharray 本身就是数组常量（非表达式），不能走 constantPaintValue 的数组过滤；
        // 但需排除表达式形态（嵌套数组/非数值元素），否则 map(Number) 产出 NaN 污染 Stroke.lineDash
        const dashRaw = paint['line-dasharray'];
        const dash =
            Array.isArray(dashRaw) &&
            dashRaw.length > 0 &&
            dashRaw.every((v) => !Array.isArray(v) && Number.isFinite(Number(v)))
                ? dashRaw.map(Number)
                : undefined;
        if (color == null || width == null) return [];
        styles.push(
            new Style({
                stroke: new Stroke({
                    color: String(color),
                    width: Number(width),
                    lineDash: dash,
                    lineCap: layout['line-cap'] === 'round' ? 'round' : 'butt',
                    lineJoin: layout['line-join'] === 'round' ? 'round' : 'miter',
                    // 注：line-offset OL Stroke 无对应能力，忽略（晕线改为居中绘制）
                }),
            }),
        );
        return styles;
    }

    if (styleLayer.type === 'fill') {
        const color = constantPaintValue(paint['fill-color']);
        const opacity = constantPaintValue(paint['fill-opacity']);
        if (color == null) return [];
        const finalColor =
            typeof opacity === 'number' ? withOpacity(String(color), opacity) : String(color);
        styles.push(new Style({ fill: new Fill({ color: finalColor }) }));
        return styles;
    }

    if (styleLayer.type === 'circle') {
        const radius = constantPaintValue(paint['circle-radius']);
        const color = constantPaintValue(paint['circle-color']);
        const strokeColor = constantPaintValue(paint['circle-stroke-color']);
        const strokeWidth = constantPaintValue(paint['circle-stroke-width']);
        if (radius == null && color == null) return [];
        styles.push(
            new Style({
                image: new CircleStyle({
                    radius: radius == null ? 4 : Number(radius),
                    fill: color != null ? new Fill({ color: String(color) }) : undefined,
                    stroke:
                        strokeColor != null
                            ? new Stroke({
                                  color: String(strokeColor),
                                  width: strokeWidth == null ? 1 : Number(strokeWidth),
                              })
                            : undefined,
                }),
            }),
        );
        return styles;
    }

    // symbol / background / raster / fill-extrusion：不支持，返回空跳过
    // （symbol 需 sprite 精灵图 + glyphs 字体 pbf 管线，超出轻量适配器边界）
    return [];
}

/**
 * 将服务端样式 JSON 编译为 OL StyleFunction。
 *
 * 编译期：按 source-layer 分组缓存各条目的 { filter, styles }；
 * 渲染期：要素按其 'layer' 属性（OL MVT 默认 source-layer 存储键）查找条目，
 *        依序求值 filter，命中即收集样式（多条叠加，还原 Mapbox 的叠层绘制次序）；
 *        未命中任何条目的要素回退通用兜底样式，保证不丢要素。
 *
 * @param {Object} styleJson - root.json 解析对象
 * @param {Function} [fallbackStyleFn] - 未命中要素的兜底样式函数
 * @param {string} [sourceId] - 多源样式中只编译该源的图层；缺省编译全部
 * @returns {Function|null} OL 样式函数；样式 JSON 非法时返回 null
 */
export function createVectorTileStyleFunction(styleJson: any, fallbackStyleFn?: any, sourceId?: string) {
    const styleLayers = Array.isArray(styleJson?.layers) ? styleJson.layers : [];

    // 按 source-layer 分组的编译缓存（依序叠加，与 Mapbox 绘制次序一致）
    const entriesBySourceLayer = new Map();
    for (const sl of styleLayers) {
        // 多源样式必须按源过滤，避免把 landcover / hillshade 的 source-layer 误套到主源瓦片
        if (sourceId && sl?.source && sl.source !== sourceId) continue;
        const sourceLayer = sl?.['source-layer'];
        if (!sourceLayer) continue; // background 等无 source-layer 条目跳过
        const styles = compileStyleLayer(sl);
        if (!styles.length) continue; // 不支持类型/表达式，编译期剔除
        if (!entriesBySourceLayer.has(sourceLayer)) {
            entriesBySourceLayer.set(sourceLayer, []);
        }
        entriesBySourceLayer.get(sourceLayer).push({
            filter: sl.filter,
            styles,
            minzoom: typeof sl.minzoom === 'number' ? sl.minzoom : null,
            maxzoom: typeof sl.maxzoom === 'number' ? sl.maxzoom : null,
        });
    }

    return function vectorTileStyleFn(feature: any, resolution?: number) {
        const props = typeof feature?.getProperties === 'function' ? feature.getProperties() : {};
        const sourceLayer = props.layer;
        const entries = sourceLayer != null ? entriesBySourceLayer.get(sourceLayer) : null;

        if (entries && entries.length) {
            const zoom = typeof resolution === 'number' && resolution > 0
                ? Math.round(Math.log2(156543.03392804097 / resolution))
                : null;
            const matched = [];
            for (const entry of entries) {
                if (zoom !== null) {
                    if (entry.minzoom !== null && zoom < entry.minzoom) continue;
                    if (entry.maxzoom !== null && zoom > entry.maxzoom) continue;
                }
                if (matchesMapboxFilter(entry.filter, props)) {
                    matched.push(...entry.styles);
                }
            }
            if (matched.length) return matched;
        }

        // 未命中（source-layer 不在样式内 / filter 全不中）→ 通用兜底样式保证可见
        return typeof fallbackStyleFn === 'function' ? fallbackStyleFn(feature) : null;
    };
}

/**
 * 确定 MapLibre 样式中应与当前瓦片源绑定的 sourceId。
 *
 * 优先级：显式声明 > 瓦片 URL 中的 /data/<tileset>/ 推断 > 首个矢量源。
 * 显式声明存在但样式中无此源时按无效处理，回落到推断逻辑。
 *
 * @param {Object} styleJson - 已解析的 MapLibre 样式
 * @param {string} tileUrl - 当前瓦片 URL 模板
 * @param {string} [explicitSource] - 定义层声明的源名
 * @returns {string|null} 可用 sourceId；raster-only 样式返回 null
 */
function resolveStyleSourceId(styleJson: any, tileUrl: string, explicitSource?: string): string | null {
    const sources = styleJson?.sources && typeof styleJson.sources === 'object' ? styleJson.sources : {};
    const layers = Array.isArray(styleJson?.layers) ? styleJson.layers : [];

    if (explicitSource && sources[explicitSource]) return explicitSource;

    const tileset = /\/data\/([^/?]+)\//.exec(String(tileUrl || ''))?.[1];
    if (tileset) {
        const inferred = Object.keys(sources).find(
            (key) => key === tileset || String(sources[key]?.url || '').includes(`/data/${tileset}.json`),
        );
        if (inferred) return inferred;
    }

    // 无矢量源（如 watercolor 的 raster-only 样式）不得取 layers.find(...).source，避免 TypeError
    const firstVector = layers.find((layer: any) => layer?.source && sources[layer.source]?.type === 'vector');
    return firstVector?.source || null;
}

/**
 * 将 hillshade 图层从 MapLibre 样式中拆出，避免其他 source 失败时连带丢失地形阴影。
 *
 * @param {Object} styleJson - 已解析的 MapLibre 样式
 * @returns {{hillshadeStyle: Object|null, baseStyle: Object, hillshadeIndex: number}}
 *          hillshadeStyle 仅含 hillshade 层与其依赖源；baseStyle 为剔除 hillshade 后的样式
 */
export function splitHillshadeStyle(styleJson: any) {
    const layers = Array.isArray(styleJson?.layers) ? styleJson.layers : [];
    const hillshadeLayers = layers.filter((layer: any) => layer?.type === 'hillshade');
    if (!hillshadeLayers.length) {
        return { hillshadeStyle: null, baseStyle: styleJson, hillshadeIndex: -1 };
    }

    const hillshadeSources = new Set(hillshadeLayers.map((layer: any) => layer.source));
    const sources = styleJson?.sources && typeof styleJson.sources === 'object' ? styleJson.sources : {};
    const hillshadeSourceEntries = Object.fromEntries(
        Object.entries(sources).filter(([key]) => hillshadeSources.has(key)),
    );
    const baseSourceEntries = Object.fromEntries(
        Object.entries(sources).filter(([key]) => !hillshadeSources.has(key)),
    );

    return {
        hillshadeStyle: {
            ...styleJson,
            sources: hillshadeSourceEntries,
            layers: hillshadeLayers,
        },
        baseStyle: {
            ...styleJson,
            sources: baseSourceEntries,
            layers: layers.filter((layer: any) => layer?.type !== 'hillshade'),
        },
        hillshadeIndex: layers.findIndex((layer: any) => layer?.type === 'hillshade'),
    };
}

/**
 * 将 raster-dem 源的远程 TileJSON 内联，并显式固定样式声明的 tileSize。
 *
 * ol-mapbox-style 13.9.0 的 sourceOptionsFromTileJSON 用 `tileJSON.tileSize`（缺省 512）
 * 计算瓦片网格；Stadia terrarium 的 TileJSON 未声明 tileSize，样式里声明的 256 因此被忽略，
 * 导致 DEM 瓦片按 512 网格请求（坐标翻倍、404）。内联 tiles + tileSize 可绕开该缺陷。
 *
 * @param {Object} style - 待修正的 MapLibre 样式
 * @returns {Promise<Object>} 修正后的样式（无 raster-dem 源时原样返回）
 */
export async function normalizeRasterDemSources(style: any) {
    const sources = style?.sources && typeof style.sources === 'object' ? { ...style.sources } : {};
    const demEntries = Object.entries(sources).filter(
        ([, src]: [string, any]) => src?.type === 'raster-dem' && src?.url && !src?.tiles,
    );
    if (!demEntries.length) return style;

    await Promise.all(
        demEntries.map(async ([key, src]: [string, any]) => {
            try {
                const resp = await fetch(src.url, { credentials: 'omit' });
                if (!resp.ok) return;
                const tileJson = await resp.json();
                const tileSize = Number(src.tileSize || tileJson.tileSize || 256);
                sources[key] = {
                    ...src,
                    url: undefined,
                    tiles: Array.isArray(tileJson.tiles) ? tileJson.tiles : [],
                    tileSize,
                    minzoom: tileJson.minzoom ?? src.minzoom,
                    maxzoom: tileJson.maxzoom ?? src.maxzoom,
                };
            } catch {
                // 获取失败时保留原 url，由 ol-mapbox-style 走原路径
            }
        }),
    );

    return { ...style, sources };
}

/**
 * 异步拉取矢量瓦片服务端样式并应用到图层（渐进增强）。
 *
 * 流程：从 source 的瓦片 URL 模板推导 root.json 地址 → 带超时 fetch →
 *       编译为 StyleFunction → layer.setStyle()。
 * 任何异常（非 ArcGIS 服务 / 网络失败 / JSON 解析失败 / 超时）均静默降级：
 * 图层保持创建时的通用兜底样式，不影响可用性。
 *
 * @param {import('ol/layer/VectorTile').default} layer - 目标矢量瓦片图层
 * @param {import('ol/source/VectorTile').default} source - 图层 source（取 URL 模板用）
 * @param {Function} fallbackStyleFn - 兜底样式函数（未命中要素的回退）
 * @param {string} [explicitStyleUrl] - 显式样式地址
 * @param {string} [explicitStyleSource] - 多源样式中显式绑定的源名
 */
const styleFetchControllers = new WeakMap<object, AbortController>();

export function applyVectorTileServerStyleAsync(
    layer: any,
    source: any,
    fallbackStyleFn?: any,
    explicitStyleUrl?: string,
    explicitStyleSource?: string,
) {
    const urls = typeof source?.getUrls === 'function' ? source.getUrls() : [];
    const sourceStyleUrl = typeof source?.get === 'function' ? source.get('styleUrl') : source?.styleUrl;
    const sourceStyleSource = typeof source?.get === 'function' ? source.get('styleSource') : source?.styleSource;
    const styleUrl = explicitStyleUrl || sourceStyleUrl || deriveArcgisVectorTileStyleUrl(urls[0] || '');
    if (!styleUrl) return;

    if (layer && typeof layer === 'object') {
        const previousController = styleFetchControllers.get(layer);
        if (previousController) previousController.abort();
    }
    const controller = new AbortController();
    if (layer && typeof layer === 'object') {
        styleFetchControllers.set(layer, controller);
    }
    const isStale = () => controller.signal.aborted || layer?.getSource?.() !== source;
    const timeoutId = setTimeout(() => controller.abort(), STYLE_FETCH_TIMEOUT_MS);

    fetch(styleUrl, { signal: controller.signal, credentials: 'omit' })
        .then((resp) => {
            if (!resp.ok) throw new Error(`style http ${resp.status}`);
            return resp.json();
        })
        .then(async (styleJson) => {
            if (isStale()) return;
            // 1. 设置背景色（例如天地图海蓝 background-color: rgba(170, 198, 238, 1)）
            // VectorTileLayer 支持 setBackground，确保海洋背景面不出现镂空透明
            const bgLayer = Array.isArray(styleJson?.layers)
                ? styleJson.layers.find((l: any) => l.type === 'background')
                : null;
            const bgColor = bgLayer?.paint?.['background-color'];
            if (bgColor && typeof layer.setBackground === 'function') {
                layer.setBackground(bgColor);
            }

            // 2. 解析绑定源：多源样式必须显式指定，否则 applyStyle 会选中第一个矢量源并错配瓦片
            const sourceId = resolveStyleSourceId(styleJson, urls[0] || '', explicitStyleSource || sourceStyleSource);

            // 3. 方案 B：使用官方 ol-mapbox-style 渲染全量 Mapbox 样式（529 层，含 symbol/text/雪碧图/表达式）
            try {
                // updateSource: false 保持现有 VectorTileSource 的 URL 与 MVT 解码配置
                // 字体名规范化：避免连字符族名（如 Americana-Italic）被 mapbox-to-css-font
                // 误判为 font-style，导致 document.fonts.load() 抛 SyntaxError（unhandled rejection）
                const { applyStyle } = await import('ol-mapbox-style');
                if (isStale()) return;
                await applyStyle(layer, normalizeStyleFontNames(styleJson), {
                    updateSource: false,
                    styleUrl,
                    // 禁用 ol-mapbox-style 自动注入的 @fontsource CDN CSS：
                    // 它会把字体栈（如 "pt-sans-bold, inter"）当作单一字体名拼出无效 URL
                    webfonts: 'data:text/css,',
                    ...(sourceId ? { source: sourceId } : {}),
                });
                return;
            } catch (olmsErr) {
                if (isStale()) return;
                console.warn('[vectorTileStyleAdapter] ol-mapbox-style 渲染异常，降级回退到内置解析器:', olmsErr);
            }

            if (isStale()) return;
            // 4. 降级回退路径：内置轻量样式编译器
            console.warn(
                '[vectorTileStyleAdapter] 完整 MapLibre 样式渲染失败，降级为轻量解析器；symbol/text/sprite/glyph 可能不完整。',
            );
            const styleFn = createVectorTileStyleFunction(styleJson, fallbackStyleFn, sourceId || undefined);
            if (styleFn && !isStale()) layer.setStyle(styleFn);
        })
        .catch(() => {
            // 静默降级：保持兜底样式
        })
        .finally(() => {
            clearTimeout(timeoutId);
            if (layer && typeof layer === 'object' && styleFetchControllers.get(layer) === controller) {
                styleFetchControllers.delete(layer);
            }
        });
}
