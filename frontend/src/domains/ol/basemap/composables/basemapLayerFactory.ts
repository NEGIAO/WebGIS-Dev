import TileLayer from 'ol/layer/Tile';
import VectorTileLayer from 'ol/layer/VectorTile';
import LayerGroup from 'ol/layer/Group';
import VectorTileSource from 'ol/source/VectorTile';
import { Circle as CircleStyle, Fill, Stroke, Style } from 'ol/style';
import { tileHDRendering } from '@ol/layer/composables/useTileHDRendering';
import { Z_BAND } from '@ol/layer/zIndexBands';
import { toLonLat } from 'ol/proj';
import {
    createSystemEnvelope,
    registerQuerySource,
} from '@common/data-protocol/querySource';
import {
    applyVectorTileServerStyleAsync,
    normalizeRasterDemSources,
    normalizeStyleFontNames,
    splitHillshadeStyle,
} from './vectorTileStyleAdapter';
import { abortTileSourceRequests } from '@ol/tile-source/tileLifecycle';

// Basemap layer factory helpers for raster vs vector tile sources.
const VECTOR_TILE_LAYER_KIND = 'vector-tile';
const RASTER_LAYER_KIND = 'raster';
const STYLE_GROUP_LAYER_KIND = 'style-group';

const vectorTileStyles: Record<string, Style> = {
    Point: new Style({
        image: new CircleStyle({
            radius: 3,
            fill: new Fill({ color: 'rgba(37, 99, 235, 0.85)' }),
            stroke: new Stroke({ color: '#ffffff', width: 1 }),
        }),
    }),
    MultiPoint: new Style({
        image: new CircleStyle({
            radius: 3,
            fill: new Fill({ color: 'rgba(37, 99, 235, 0.85)' }),
            stroke: new Stroke({ color: '#ffffff', width: 1 }),
        }),
    }),
    LineString: new Style({
        stroke: new Stroke({ color: 'rgba(34, 197, 94, 0.8)', width: 1.2 }),
    }),
    MultiLineString: new Style({
        stroke: new Stroke({ color: 'rgba(34, 197, 94, 0.8)', width: 1.2 }),
    }),
    Polygon: new Style({
        stroke: new Stroke({ color: 'rgba(14, 116, 144, 0.85)', width: 1 }),
        fill: new Fill({ color: 'rgba(14, 116, 144, 0.12)' }),
    }),
    MultiPolygon: new Style({
        stroke: new Stroke({ color: 'rgba(14, 116, 144, 0.85)', width: 1 }),
        fill: new Fill({ color: 'rgba(14, 116, 144, 0.12)' }),
    }),
    default: new Style({
        stroke: new Stroke({ color: 'rgba(100, 116, 139, 0.9)', width: 1 }),
        fill: new Fill({ color: 'rgba(148, 163, 184, 0.15)' }),
    }),
};

function resolveVectorTileStyle(feature: any) {
    const geometry = feature?.getGeometry?.();
    const type = geometry?.getType?.();
    return vectorTileStyles[type] || vectorTileStyles.default;
}

// Detect vector tile sources for layer selection.
export function isVectorTileSource(source: any) {
    return source instanceof VectorTileSource;
}

// Detect vector tile layers created by this factory.
export function isVectorTileLayer(layer: any) {
    return layer?.get?.('basemapLayerKind') === VECTOR_TILE_LAYER_KIND;
}

/** 无 definitionId 的临时矢量瓦片层（如卷帘对比层）需唯一 id，避免互相覆盖注册项 */
let anonymousVectorTileQuerySeq = 0;

/**
 * 为矢量瓦片图层注册查询能力：点击 MVT 要素时按注册源解析属性
 * @param layer 矢量瓦片图层
 * @param definitionId 底图定义 id
 */
function registerVectorTileQuerySource(layer: any, definitionId?: string) {
    // 同一 id 幂等覆盖：无定义 id 的卷帘/临时层必须各自独立，否则后者会顶掉前者的 matcher
    const id = definitionId
        ? `basemap:${definitionId}`
        : `basemap:vector-tile:${++anonymousVectorTileQuerySeq}`;
    const name = definitionId || '矢量瓦片';
    const unregister = registerQuerySource({
        id,
        nodeId: id,
        kind: 'vector',
        engine: 'ol',
        name,
        queryable: true,
        // 命中图层本身或其 source 一致的图层（样式组子图层）
        matcher: (ctx) => ctx.layer === layer
            || ctx.layer?.getSource?.() === layer.getSource?.()
            || (!!definitionId && ctx.layer?.get?.('definitionId') === definitionId),
        resolve: (ctx) => {
            const feature = ctx.feature;
            if (!feature) return null;
            const { geometry: _geometry, style: _style, ...props } = feature.getProperties();
            const payload: Record<string, any> = {};
            Object.entries(props).forEach(([key, value]) => {
                if (value === null || value === undefined || value === '') return;
                if (typeof value === 'object') return;
                payload[key] = value;
            });
            if (!Object.keys(payload).length) {
                payload['要素ID'] = feature.getId?.() ?? '—';
                payload['图层名称'] = name;
                if (ctx.coordinate?.every(Number.isFinite)) {
                    const [lon, lat] = toLonLat(ctx.coordinate);
                    payload['经度'] = Number(lon.toFixed(6));
                    payload['纬度'] = Number(lat.toFixed(6));
                }
            }
            return createSystemEnvelope(id, name, payload, name);
        },
    });
    layer.set('querySourceUnregister', unregister);
}

/**
 * 释放矢量瓦片图层的查询源注册：图层替换/卸载时必须调用，防止注册项随切源累积。
 * 注销函数幂等，重复调用无副作用。
 * @param layer 即将退出使用的矢量瓦片图层
 */
export function disposeVectorTileQuerySource(layer: any): void {
    const unregister = layer?.get?.('querySourceUnregister');
    if (typeof unregister !== 'function') return;
    unregister();
    layer.set('querySourceUnregister', null);
}

// Create a vector tile basemap layer with a safe default style.
export function createVectorTileBasemapLayer(source: any, options: any = {}) {
    const {
        visible = true,
        zIndex = Z_BAND.BASEMAP,
        opacity = 1,
        styleUrl,
        definitionId,
    } = options;

    const groupStyleUrl = styleUrl || (typeof source?.get === 'function' ? source.get('styleUrl') : source?.styleUrl);
    if (options.styleGroup && groupStyleUrl) {
        return createStyleGroupBasemapLayer(source, { ...options, styleUrl: groupStyleUrl });
    }

    const layer = new VectorTileLayer({
        source,
        visible,
        zIndex,
        opacity,
        declutter: true,
        style: resolveVectorTileStyle,
    });

    layer.set('basemapLayerKind', VECTOR_TILE_LAYER_KIND);
    layer.set('definitionId', definitionId);
    registerVectorTileQuerySource(layer, definitionId);

    // 渐进增强：异步拉取服务端样式（支持显式 styleUrl 或从 ArcGIS VectorTileServer 推导 root.json）
    // 并编译为 StyleFunction 应用；成功前/失败时保持上方通用兜底样式渲染，不阻塞不报错
    const explicitStyleUrl = styleUrl || (typeof source?.get === 'function' ? source.get('styleUrl') : source?.styleUrl);
    const explicitStyleSource = typeof source?.get === 'function' ? source.get('styleSource') : undefined;
    applyVectorTileServerStyleAsync(layer, source, resolveVectorTileStyle, explicitStyleUrl, explicitStyleSource);

    return layer;
}

// 多源样式图层组：由 ol-mapbox-style.apply 按样式 JSON 合成全部子图层。
export function isStyleGroupLayer(layer: any) {
    return layer?.get?.('basemapLayerKind') === STYLE_GROUP_LAYER_KIND;
}

/** 标记图层组已退出使用，中止样式拉取并递归释放全部子图层资源 */
export function disposeStyleGroupLayer(layer: any) {
    const isGroup = isStyleGroupLayer(layer) || typeof layer?.getLayers === 'function';
    if (!isGroup) return;
    if (isStyleGroupLayer(layer)) {
        layer.set('styleGroupActive', false);
    }
    const controller = layer.get?.('styleGroupAbortController');
    if (controller && typeof controller.abort === 'function') {
        try {
            controller.abort();
        } catch {
            /* ignore */
        }
        layer.set?.('styleGroupAbortController', null);
    }
    const collection = layer.getLayers?.();
    const children = collection?.getArray?.()?.slice?.() || [];
    children.forEach((child: any) => {
        if (!child) return;
        if (isStyleGroupLayer(child) || typeof child.getLayers === 'function') {
            disposeStyleGroupLayer(child);
        }
        disposeVectorTileQuerySource(child);
        const childSource = child.getSource?.();
        if (childSource) {
            try {
                abortTileSourceRequests(childSource);
            } catch {
                /* ignore */
            }
            if (typeof childSource.clear === 'function') {
                try {
                    childSource.clear();
                } catch {
                    /* ignore */
                }
            }
        }
        if (typeof child.setSource === 'function') {
            child.setSource(null);
        }
        if (typeof child.dispose === 'function') {
            child.dispose();
        }
    });
    collection?.clear?.();
}

/**
 * 创建多源样式图层组，并在官方合成失败时降级为单源矢量图层。
 *
 * @param source 主源（仅用于降级；成功时 apply 会按样式自行建源）
 * @param options visible/zIndex/opacity/styleUrl/styleSource/definitionId
 * @returns ol/layer/Group，元数据与 TOC 操作在异步合成期间即可用
 */
function createStyleGroupBasemapLayer(source: any, options: any = {}) {
    const {
        visible = true,
        zIndex = Z_BAND.BASEMAP,
        opacity = 1,
        styleUrl,
        styleSource,
        definitionId,
    } = options;

    const abortController = new AbortController();
    const group = new LayerGroup({ layers: [], visible, zIndex, opacity });
    group.set('basemapLayerKind', STYLE_GROUP_LAYER_KIND);
    group.set('definitionId', definitionId);
    group.set('styleUrl', styleUrl);
    group.set('styleSource', styleSource);
    group.set('styleGroupActive', true);
    group.set('styleGroupAbortController', abortController);

    const fallbackToSingleSource = (reason: any) => {
        if (!group.get('styleGroupActive') || abortController.signal.aborted) return;
        const layers = group.getLayers();
        if (layers.getLength() > 0) {
            // apply() 按 source 分批 finalize；后续源失败不应抹掉已合成的 hillshade / landcover
            console.warn('[basemapLayerFactory] 多源样式部分合成成功，保留已生成图层:', reason);
            return;
        }
        console.warn('[basemapLayerFactory] 多源样式合成失败，降级为单源矢量图层:', reason);
        layers.clear();
        layers.push(
            createVectorTileBasemapLayer(source, {
                visible: true,
                zIndex: 0,
                opacity: 1,
                styleUrl,
                styleGroup: false,
                definitionId,
            }),
        );
    };

    try {
        fetch(styleUrl, { credentials: 'omit', signal: abortController.signal })
            .then((resp) => {
                if (!resp.ok) throw new Error(`style http ${resp.status}`);
                return resp.json();
            })
            .then(async (styleJson) => {
                if (!group.get('styleGroupActive') || abortController.signal.aborted) return;
                // hillshade 单独合成：其他 source finalize 失败时不再连带丢失地形阴影
                // 字体名规范化：连字符族名（如 Americana-Italic）会被 mapbox-to-css-font
                // 误判为 font-style，拼出非法 shorthand 令 document.fonts.load() 抛 SyntaxError
                const fontNormalizedStyle = normalizeStyleFontNames(styleJson);
                const { hillshadeStyle, baseStyle, hillshadeIndex } = splitHillshadeStyle(fontNormalizedStyle);
                const normalizedHillshadeStyle = hillshadeStyle
                    ? await normalizeRasterDemSources(hillshadeStyle)
                    : null;
                const tasks: Promise<any>[] = [];
                const { apply: applyMapboxStyle } = await import('ol-mapbox-style');
                if (!group.get('styleGroupActive') || abortController.signal.aborted) return;
                // data:text/css 空样式：阻止 ol-mapbox-style 注入 @fontsource CDN（字体栈 URL 无效）
                const applyOptions = { styleUrl, webfonts: 'data:text/css,' };
                if (normalizedHillshadeStyle) {
                    tasks.push(applyMapboxStyle(group, normalizedHillshadeStyle, applyOptions));
                }
                tasks.push(applyMapboxStyle(group, baseStyle, applyOptions));

                const results = await Promise.allSettled(tasks);
                if (!group.get('styleGroupActive') || abortController.signal.aborted) return;

                // apply 是追加式；按官方样式层级把 hillshade 插回原索引
                if (hillshadeStyle && hillshadeIndex >= 0) {
                    const collection = group.getLayers();
                    const hillshadeIds = new Set(hillshadeStyle.layers.map((l: any) => l.id));
                    const hillshadeLayer = collection
                        .getArray()
                        .find((l: any) => (l.get?.('mapbox-layers') || []).some((id: string) => hillshadeIds.has(id)));
                    if (hillshadeLayer) {
                        collection.remove(hillshadeLayer);
                        collection.insertAt(Math.min(hillshadeIndex, collection.getLength()), hillshadeLayer);
                    }
                }

                const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
                if (rejected.length) {
                    console.warn(
                        '[basemapLayerFactory] 多源样式部分 source 合成失败，已保留成功图层:',
                        rejected.map((r) => r.reason),
                    );
                }
                if (group.getLayers().getLength() === 0) {
                    fallbackToSingleSource(rejected[0]?.reason);
                }
            })
            .catch(fallbackToSingleSource)
            .finally(() => {
                if (group.get('styleGroupAbortController') === abortController) {
                    group.set('styleGroupAbortController', null);
                }
            });
    } catch (error) {
        fallbackToSingleSource(error);
    }

    return group;
}

/**
 * 自定义 NearestDirectionFunction：非整数 zoom 一律取更高层级瓦片。
 *
 * OL 的 linearFindNearest 在 target 落在两个 resolution 之间时调用此函数：
 *   - high = 较粗一级的 resolution（低 zoom，如 z=14 的 resolution）
 *   - low  = 较细一级的 resolution（高 zoom，如 z=15 的 resolution）
 *   返回 > 0 → 取 high（coarser）；返回 <= 0 → 取 low（finer / 更高 zoom）
 *
 * 策略：只要 target 不精确命中整数级，始终返回 -1（取 finer），
 * 实现"任何非整数 zoom 一律向上取整为高清瓦片"。
 *
 * @type {import('ol/array.js').NearestDirectionFunction}
 */
function alwaysPickFinerZoom(target: any, high: any, low: any) {
    if (high === target || low === target) return 1;   // 精确命中整数级，用该级
    return -1;                                          // 介于两级之间，取更高层级
}

/**
 * 根据 tileHDRendering 开关，在 source 上设置 OL 内置的 zDirection 属性。
 *
 * OL 渲染器在 TileLayer.js 主渲染路径中读取 `tileSource.zDirection`，
 * 传给 `tileGrid.getZForResolution(resolution, direction)`。
 * 使用自定义 NearestDirectionFunction 而非固定 -1，
 * 因为 zDirection=-1 仅在 fractional zoom < ~0.415 时偏向上层，
 * z=14.5+ 时与默认行为无差异。自定义函数确保任何非整数 zoom 一律取上层。
 *
 * 构造期与切换期共用此函数，确保开关 flip 后重建的 source 与初始构造走同一套逻辑。
 *
 * @param {import('ol/source/Tile').default|null} rawSource 已套用 prioritizeTileSourceRequest 的 base source
 * @param {Object} [options] 可选配置；缩略 OverviewMap 可传 `{ disableHDOversampling: true }` 免超采
 * @returns {import('ol/source/Tile').default|null} 最终用于挂到 layer 的 source
 */
export function buildRasterBasemapSource(
    rawSource: any,
    options: { disableHDOversampling?: boolean } = {},
) {
    if (!rawSource) return null;
    if (!options.disableHDOversampling && tileHDRendering.value && !rawSource.skipHighResTile) {
        // 非整数 zoom 一律取上一层瓦片（z+1），瓦片数 ×4，清晰度提升
        // 注：注记图层 (category='label') 通过 createSource 设置 skipHighResTile=true
        //     跳过此优化，保持向下取整，避免注记文字在高清瓦片中显示过小。
        rawSource.zDirection = alwaysPickFinerZoom;
    }
    return rawSource;
}

// Create a raster tile basemap layer.
export function createRasterBasemapLayer(source: any, options: any = {}) {
    const {
        visible = true,
        zIndex = Z_BAND.BASEMAP,
        opacity = 1,
    } = options;

    const finalSource = buildRasterBasemapSource(source);

    const layer = new TileLayer({
        source: finalSource,
        visible,
        zIndex,
        opacity,
    });

    layer.set('basemapLayerKind', RASTER_LAYER_KIND);
    return layer;
}

// Create a basemap layer based on the provided source type.
export function createBasemapLayerFromSource(source: any, options: any = {}) {
    if (isVectorTileSource(source)) {
        return createVectorTileBasemapLayer(source, options);
    }

    return createRasterBasemapLayer(source, options);
}

/**
 * 将底图 source 类型安全地挂载到图层实例。
 *
 * 核心逻辑：OL 的 TileLayer 只能渲染 image 瓦片，VectorTileLayer 只能渲染
 * VectorTileSource 的要素瓦片，二者不可通过 setSource 互换（互换后渲染空白）。
 *
 * 处理策略：
 *   - source 类型与图层类型一致 → 轻量路径，直接 setSource（零开销）；
 *   - 不一致（如启动引导期 source=null 时以 TileLayer 占位，挂载期才产出
 *     VectorTileSource）→ 按旧图层 visible/zIndex/opacity 用工厂重建图层实例，
 *     由调用方负责在地图内替换并同步 instanceMap。
 *
 * @param {Object} options - 参数对象
 * @param {import('ol/layer/Base').default|null} options.layer - 当前图层实例
 * @param {import('ol/source/Tile').default|import('ol/source/VectorTile').default|null} options.source - 新 source（可先经 buildRasterBasemapSource 处理）
 * @param {import('ol/Map').default|null} [options.map] - 地图实例，用于类型不一致时替换图层；缺省时仅做轻量 setSource
 * @returns {import('ol/layer/Base').default|null} 重建后的新图层实例；未发生替换时返回 null
 */
export interface ApplyBasemapSourceOptions {
    layer: any;
    source: any;
    map?: any;
    visible?: boolean | null;
    zIndex?: number | null;
    opacity?: number | null;
    styleUrl?: string;
    styleSource?: string;
    styleGroup?: boolean;
    definitionId?: string;
}

export function applyBasemapSourceToLayer({
    layer,
    source,
    map = null,
    visible = null,
    zIndex = null,
    opacity = null,
    styleUrl,
    styleSource,
    styleGroup,
    definitionId,
}: ApplyBasemapSourceOptions) {
    if (!layer) return null;

    if (!source) {
        if (typeof layer.setSource === 'function') {
            layer.setSource(null);
        }
        return null;
    }

    const needVectorLayer = isVectorTileSource(source);
    const layerIsVector = isVectorTileLayer(layer);
    const layerIsStyleGroup = isStyleGroupLayer(layer);
    const needStyleGroupRebuild = !!styleGroup && !layerIsStyleGroup;

    // V3.7.17 Code Review：LayerGroup 没有 setSource，即使新旧 source 都是栅格也不能走轻量路径；
    // 否则定义从 mvt 切回栅格且调用方未带 styleGroup 时会抛 TypeError。
    if (needVectorLayer === layerIsVector && !layerIsStyleGroup && !needStyleGroupRebuild) {
        // 类型一致：轻量路径，直接换 source 即可
        layer.setSource(source);
        if (needVectorLayer) {
            // VectorTileSource 一定有 get()，故只走 getter 分支（原先的 source.styleUrl
            // 兜底是防御性死代码，该属性不在 OL 的 source 类型上）
            const explicitStyleUrl =
                typeof source?.get === 'function' ? source.get('styleUrl') : undefined;
            if (explicitStyleUrl) {
                const explicitStyleSource =
                    typeof source?.get === 'function' ? source.get('styleSource') : undefined;
                applyVectorTileServerStyleAsync(layer, source, resolveVectorTileStyle, explicitStyleUrl, explicitStyleSource);
            }
        }
        return null;
    }

    // 类型不一致：setSource 无法跨图层类型（TileLayer 挂 VectorTileSource 会渲染空白），
    // 必须整体重建图层实例，并继承旧图层的显示状态（或由调用方显式指定）
    const effectiveVisible = visible !== null ? visible : (typeof layer.getVisible === 'function' ? layer.getVisible() : true);
    const effectiveZIndex = zIndex !== null ? zIndex : (typeof layer.getZIndex === 'function' ? layer.getZIndex() : Z_BAND.BASEMAP);
    const effectiveOpacity = opacity !== null ? opacity : (typeof layer.getOpacity === 'function' ? (layer.getOpacity() ?? 1) : 1);

    // 多源样式元数据：调用方显式参数优先，其次继承旧图层组，最后回落 source 自带属性
    const wasStyleGroup = isStyleGroupLayer(layer);
    const inheritedStyleGroup = {
        styleGroup: styleGroup ?? (wasStyleGroup || undefined),
        styleUrl:
            styleUrl ||
            (wasStyleGroup ? layer.get('styleUrl') : undefined) ||
            (typeof source?.get === 'function' ? source.get('styleUrl') : undefined),
        styleSource:
            styleSource ||
            (wasStyleGroup ? layer.get('styleSource') : undefined) ||
            (typeof source?.get === 'function' ? source.get('styleSource') : undefined),
        definitionId: definitionId || layer.get?.('definitionId'),
    };
    disposeStyleGroupLayer(layer);
    // 旧层的查询注册随图层一起退出：否则切源后旧 matcher 仍驻留注册表并抢占点击
    disposeVectorTileQuerySource(layer);

    const nextLayer = createBasemapLayerFromSource(source, {
        ...inheritedStyleGroup,
        visible: effectiveVisible,
        zIndex: effectiveZIndex,
        opacity: effectiveOpacity,
    });

    // 地图内替换：移除旧图层、加入新图层（无 map 时由调用方自行挂载）
    if (map) {
        map.removeLayer(layer);
        map.addLayer(nextLayer);
    }

    return nextLayer;
}
