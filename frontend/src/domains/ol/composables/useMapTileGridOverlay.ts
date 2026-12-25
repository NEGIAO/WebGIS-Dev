/**
 * 功能名称：标准 XYZ 瓦片网格实时可视化控制器
 * 日    期：2026/11/30（V3.7.26：标签携带瓦片信息与实际请求 URL，接入属性查询面板）
 *
 * 职责：按「实际请求瓦片层级」绘制标准 XYZ 瓦片边界，逐瓦片在左上角标注
 *       z/x/y 与地面 m/px。高清渲染开启且视图处于非整数 zoom 时，
 *       底图实际请求 z+1 瓦片，网格同步按 z+1 划分。
 *       像元宽度优先取真实加载瓦片的图像宽度，未加载时回退 source 配置。
 *
 * 生命周期：开关关闭或组件卸载时移除图层与全部事件监听。
 * 定位：与经纬网同属系统级调试覆盖层，不纳入 TOC 数据源注册。
 */
import { watch, type Ref } from 'vue';
import type OlMap from 'ol/Map';
import Feature from 'ol/Feature';
import LineString from 'ol/geom/LineString';
import Point from 'ol/geom/Point';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { unByKey } from 'ol/Observable';
import { get as getProjection, toLonLat } from 'ol/proj';
import { Fill, Stroke, Style, Text } from 'ol/style';
import {
    DEFAULT_TILE_SIZE,
    MAX_OL_ZOOM,
    MIN_OL_ZOOM,
} from '@common/utils/viewScale/constants';
import { Z_BAND } from '@ol/layer/zIndexBands';
import {
    buildQueryEnvelope,
    registerQuerySource,
    type QueryResultEnvelope,
    type QuerySourceRegistration,
} from '@common/data-protocol/querySource';
import { tileHDRendering } from '@ol/basemap/basemapSystem';
import { apiGetHistoricalImageryLayers, type WaybackCatalogLayer } from '@/api/backend/historicalImagery';
import { resolveWaybackTileStatus } from './waybackTileStatus';
import {
    XYZ_HALF_WORLD,
    XYZ_WORLD_SIZE,
    formatResolution,
    tileCenterLonLat,
    tileRangeForExtent,
    tileResolutions,
    toTileZoom,
} from './tileGridMath';

/** 网格线：警示红细虚线（用户指定配色，V3.7.21 由青白改为红），只负责分区，不与底图影像争夺焦点 */
const GRID_LINE_STYLE = new Style({
    stroke: new Stroke({
        color: 'rgba(165, 13, 13, 0.4)',
        width: 1,
        lineDash: [3, 5],
    }),
});
/** 瓦片左上角 L 形角标：亮红短实线，负责定位，亮度高于虚线 */
const TICK_STYLE = new Style({
    stroke: new Stroke({ color: 'rgb(226, 3, 3)', width: 1.2 }),
});
/** 角标长度相对瓦片跨度比例 */
const TICK_RATIO = 0.08;
/** 标签样式缓存：key 含文本/颜色/字号，避免两行样式互相覆盖 */
const LABEL_STYLE_CACHE = new Map<string, Style>();
/** 缓存上限：瓦片编号随缩放/平移不断变化，无上限会线性累积 Style 对象 */
const LABEL_STYLE_CACHE_LIMIT = 4000;
/** 标签最小屏幕尺寸（像素）：低于该值不画文字，避免密集叠字或文字超出瓦片 */
const MIN_LABEL_TILE_PIXELS = 110;
/** 标签锚点相对瓦片跨度比例：约 6% 内缩，视觉上贴住左上角 */
const LABEL_INSET_RATIO = 0.06;
/** 两行标签的屏幕行距（像素） */
const LABEL_LINE_HEIGHT_PX = 12;
/** 第一行：标准 XYZ 编号（白色） */
const LABEL_COORD_FONT = '600 10px "Segoe UI", "Microsoft YaHei", sans-serif';
const LABEL_COORD_COLOR = '#f4fbff';
/** 第二行：分辨率（青色） */
const LABEL_RES_FONT = '500 9px "Segoe UI", "Microsoft YaHei", sans-serif';
const LABEL_RES_COLOR = '#7de0ff';
/** 文字描边：保证浅色/深色底图上均可读，替代矩形背景 */
const LABEL_HALO = new Stroke({ color: 'rgba(3, 12, 22, 0.88)', width: 2.4 });

/**
 * 构建无底色描边文字样式（左顶对齐）
 * @param text 标签文本
 * @param font 字体串
 * @param color 文字颜色
 * @returns OL 文本样式
 */
function labelStyle(text: string, font: string, color: string): Style {
    const key = `${font}|${color}|${text}`;
    const cached = LABEL_STYLE_CACHE.get(key);
    if (cached) return cached;
    const style = new Style({
        text: new Text({
            text,
            font,
            fill: new Fill({ color }),
            stroke: LABEL_HALO,
            textAlign: 'left',
            textBaseline: 'top',
        }),
    });
    if (LABEL_STYLE_CACHE.size >= LABEL_STYLE_CACHE_LIMIT) LABEL_STYLE_CACHE.clear();
    LABEL_STYLE_CACHE.set(key, style);
    return style;
}

/**
 * 判定当前实际请求的瓦片层级
 * 与 basemapLayerFactory.alwaysPickFinerZoom 同源：整数 zoom 取本层；
 * 非整数 zoom 且高清渲染开启（非注记源）取更细一级。
 * @param viewZoom 视图浮点 zoom
 * @param primarySource 主瓦片源（注记源 skipHighResTile=true 时不走高清策略）
 * @returns 实际请求层级
 */
function resolveRequestZoom(viewZoom: number, primarySource?: any): number {
    const rounded = Math.round(viewZoom);
    const isInteger = Math.abs(viewZoom - rounded) < 1e-6;
    const displayZ = isInteger ? rounded : toTileZoom(viewZoom);
    const hdActive = tileHDRendering.value && !primarySource?.skipHighResTile;
    const requestZ = isInteger || !hdActive ? displayZ : displayZ + 1;
    return Math.max(MIN_OL_ZOOM, Math.min(MAX_OL_ZOOM, requestZ));
}

/**
 * 解析瓦片的真实请求 URL（含代理/纠偏地址），供点击标签后跳转查看
 * @param source 瓦片源
 * @param z 实际请求层级
 * @param x 列号
 * @param y 行号
 * @param dpr 设备像素比
 * @returns 真实请求 URL；无法解析时返回空串
 */
function resolveTileUrl(source: any, z: number, x: number, y: number, dpr: number): string {
    try {
        const urlFunction = source?.getTileUrlFunction?.();
        if (typeof urlFunction !== 'function') return '';
        // OL 的 URL 函数以 [z,x,y] 定位 tileCoord：第 4 个坐标元素会改变多子域哈希；投影必须是对象
        const url = urlFunction([z, x, y], dpr, getProjection('EPSG:3857'));
        return typeof url === 'string' ? url : '';
    } catch {
        return '';
    }
}

/** Wayback 瓦片 URL → release 号（/tile/{release}/{z}/{y}/{x}） */
const WAYBACK_TILE_URL_RE = /maptiles\.arcgis\.com\/arcgis\/rest\/services\/world_imagery\/wmts\/[^/]+\/[^/]+\/mapserver\/tile\/(\d+)\//i;
/** 目录只拉一次：release → 快照条目；失败允许下次重试 */
let waybackCatalogPromise: Promise<Record<string, WaybackCatalogLayer>> | null = null;

/**
 * 读取 Wayback 目录并按 release 取快照条目（仅用系统自身后端，不访问官方 metadata）
 * @returns release → 快照条目
 */
function loadWaybackCatalog(): Promise<Record<string, WaybackCatalogLayer>> {
    if (!waybackCatalogPromise) {
        waybackCatalogPromise = apiGetHistoricalImageryLayers()
            .then((data) => {
                const map: Record<string, WaybackCatalogLayer> = {};
                for (const layer of data?.layers || []) {
                    if (layer?.layer_id) map[String(layer.layer_id)] = layer;
                }
                return map;
            })
            .catch(() => {
                waybackCatalogPromise = null;
                return {};
            });
    }
    return waybackCatalogPromise;
}

/**
 * 瓦片网格查询解析：从标签要素属性生成统一信封；
 * Wayback 瓦片仅追加“快照日期”与“真实拍摄日期限制说明”（不查询官方 metadata）。
 * @param source 注册项
 * @param ctx 点击上下文
 * @returns 查询信封（Promise）
 */
async function resolveTileGridQuery(
    source: QuerySourceRegistration,
    ctx: { feature?: any },
): Promise<QueryResultEnvelope | null> {
    const feature = ctx.feature;
    if (!feature?.get?.('tileGridInfo')) return null;
    const keys = ['瓦片编号', '实际层级', '瓦片像元', '地面分辨率', '瓦片地址'];
    const fields = keys
        .map((key) => ({
            key,
            label: key,
            value: feature.get(key),
            kind: key === '瓦片地址' ? ('url' as const) : ('text' as const),
        }))
        .filter((field) => field.value !== null && field.value !== undefined && field.value !== '');

    const tileUrl = String(feature.get('瓦片地址') || '');
    const releaseMatch = WAYBACK_TILE_URL_RE.exec(tileUrl);
    if (releaseMatch) {
        const release = releaseMatch[1];
        const catalog = await loadWaybackCatalog();
        const snapshot = catalog[release];

        // 瓦片请求若 301 跳转到别的 release，跳转目标就是该瓦片内容的“上线版本”。
        // ESRI 源站无 CORS，浏览器直连 HEAD 拿不到跳转结果；按项目约定统一走 CF Worker
        // `/api/wayback/resolve`（白名单 HEAD + 边缘缓存），前端只消费结构化 JSON。
        const probe = await resolveWaybackTileStatus(tileUrl);
        const canonicalRelease: string | null = !probe
            ? null
            : probe.status === 404
                ? null
                : probe.release || release;
        const live = canonicalRelease ? catalog[canonicalRelease] : null;

        // 官方 Wayback 查询链接：保留它真实的多参数结构（mapCenter / mode / active）
        const tileId = String(feature.get('瓦片编号') || '').split('/').map(Number);
        let officialUrl = 'https://livingatlas.arcgis.com/wayback/';
        if (tileId.length === 3 && tileId.every((n) => Number.isInteger(n))) {
            const [z, x, y] = tileId as [number, number, number];
            const [lon, lat] = tileCenterLonLat(z, x, y);
            officialUrl =
                `https://livingatlas.arcgis.com/wayback/#mapCenter=${lon.toFixed(5)}%2C${lat.toFixed(5)}%2C${z}` +
                `&mode=explore&active=${release}`;
        }

        const extra = [
            {
                key: '快照日期',
                label: '快照日期',
                value: snapshot?.date ? `${snapshot.date}（整版发布日期）` : '查询不到',
                kind: 'text' as const,
            },
            {
                key: '上线日期',
                label: '上线日期',
                value: !probe
                    ? '查询不到（边缘探测暂不可用，请稍后重试）'
                    : canonicalRelease
                        ? live?.date
                            ? `${live.date}（${live.code || canonicalRelease}）`
                            : `查询不到（版本 ${canonicalRelease} 未在目录中）`
                        : '查询不到（官方未返回可用瓦片信息）',
                kind: 'text' as const,
            },
            {
                key: '更新状态',
                label: '更新状态',
                value: canonicalRelease === release ? '本次更新' : canonicalRelease ? '沿用更早版本' : '查询不到',
                kind: 'text' as const,
            },
            {
                key: '官方查询网址',
                label: '官方查询网址',
                value: officialUrl,
                kind: 'url' as const,
            },
            {
                key: '说明',
                label: '说明',
                value: '本系统仅能提供整版快照日期与瓦片上线日期；真实拍摄日期需在官方 Wayback 页面按位置查询。若快照日期与上线日期不一致，说明该瓦片在本快照中未更新，快照日期对此瓦片无实际意义（整版中有该日期的瓦片，但不知道在哪里）。官方接口复杂且不稳定，本系统功能有限。',
                kind: 'text' as const,
            },
        ];
        fields.unshift(...extra);
        return buildQueryEnvelope(source, fields, { title: 'Wayback 瓦片信息' });
    }
    return buildQueryEnvelope(source, fields, { title: '标准 XYZ 瓦片信息' });
}

/**
 * 创建瓦片网格可视化控制器
 * @param mapInstance OL 地图实例 ref
 * @returns setActive / toggle / dispose
 */
export function useMapTileGridOverlay(mapInstance: Ref<OlMap | null | undefined>) {
    let layer: VectorLayer | null = null;
    let querySourceDispose: (() => void) | null = null;
    let active = false;
    let rafId = 0;
    /** 视图事件 key */
    let viewKeys: any[] = [];
    /** 高清开关 watch 停止函数 */
    let hdWatchStop: (() => void) | null = null;
    /** 每个 source 的 tileloadend 监听 key */
    const sourceKeys = new Map<object, any>();
    /** 图层集合 add/remove 监听 key */
    let collectionKeys: any[] = [];
    /** 每个图层的 source/visible 变化监听 key */
    const layerKeys = new Map<object, any[]>();
    /** 实测瓦片像元宽度（source → 像素宽度） */
    const observedPixelWidth = new WeakMap<object, number>();
    /** 最近一次有效像元宽度，作为源切换瞬间的回退 */
    let lastPixelWidth = DEFAULT_TILE_SIZE;
    /** 当前可见源：仅这些源的 tileloadend 可刷新回退宽度，避免切源后旧值残留 */
    let activeSources: any[] = [];

    /**
     * 取当前可见的栅格瓦片源（自上而下），排除矢量瓦片与调试图层
     * @param map OL 地图实例
     * @returns 可见瓦片源数组
     */
    function visibleTileSources(map: OlMap): any[] {
        const layers = map.getLayers().getArray().slice().reverse();
        return layers.filter((candidate: any) => {
            if (!(candidate instanceof TileLayer) || !candidate.getVisible()) return false;
            const source = candidate.getSource?.();
            return !!source && typeof source.getTilePixelRatio === 'function';
        }).map((candidate: any) => candidate.getSource());
    }

    /**
     * 主瓦片源：优先最上层非注记源（注记源不参与高清取上层策略）
     * @param sources 可见瓦片源
     * @returns 主瓦片源
     */
    function primarySourceOf(sources: any[]): any {
        return sources.find((source) => !source.skipHighResTile) ?? sources[0];
    }

    /**
     * 绑定 tileloadend 以读取真实瓦片像元宽度
     * @param sources 当前可见瓦片源
     */
    function bindSourceObservers(sources: any[]) {
        sources.forEach((source) => {
            if (sourceKeys.has(source)) return;
            const key = source.on('tileloadend', (event: any) => {
                const image = event?.tile?.getImage?.();
                const width = image?.naturalWidth || image?.width || image?.canvas?.width;
                if (Number.isFinite(width) && width >= 128 && width <= 4096) {
                    observedPixelWidth.set(source, width);
                    if (activeSources.includes(source)) {
                        lastPixelWidth = width;
                        if (active) schedule();
                    }
                }
            });
            sourceKeys.set(source, key);
        });
    }

    /**
     * 主动探测已加载中心瓦片的真实像元宽度。
     * 覆盖「瓦片先加载完成、之后才开启网格」导致 tileloadend 已错过的时序；
     * 每个 source 只探测一次，避免重复触发瓦片加载。
     * @param sources 可见瓦片源
     * @param z 实际请求层级
     * @param center 视图中心（EPSG:3857）
     * @param dpr 设备像素比
     */
    function probeLoadedPixelWidth(sources: any[], z: number, center: [number, number], dpr: number) {
        const span = XYZ_WORLD_SIZE / Math.pow(2, z);
        const tileX = Math.floor((center[0] + XYZ_HALF_WORLD) / span);
        const tileY = Math.floor((XYZ_HALF_WORLD - center[1]) / span);
        sources.forEach((source) => {
            if (observedPixelWidth.has(source) || typeof source.getTile !== 'function') return;
            try {
                // getTile 第 5 参数是 Projection 对象；传字符串会让 equivalent() 抛错并被下方 catch 吞掉
                const tile = source.getTile(z, tileX, tileY, dpr, getProjection('EPSG:3857'));
                const image = tile?.getImage?.();
                const width = image?.naturalWidth || image?.width || image?.canvas?.width;
                if (Number.isFinite(width) && width >= 128 && width <= 4096) {
                    observedPixelWidth.set(source, width);
                    if (activeSources.includes(source)) lastPixelWidth = width;
                }
            } catch {
                // 某些源的 getTile 不支持该层级/参数；保持原回退，不中断网格
            }
        });
    }

    /**
     * 绑定图层集合与 source/visible 变化：切源、显隐切换时立即重算网格
     * @param map OL 地图实例
     */
    function bindLayerListeners(map: OlMap) {
        const layers = map.getLayers();
        if (!collectionKeys.length) {
            collectionKeys = [layers.on('add', schedule), layers.on('remove', schedule)];
        }
        layers.getArray().forEach((candidate: any) => {
            if (layerKeys.has(candidate) || typeof candidate.on !== 'function') return;
            layerKeys.set(candidate, [
                candidate.on('change:source', schedule),
                candidate.on('change:visible', schedule),
            ]);
        });
    }

    /**
     * 清理已从地图移除的图层/瓦片源监听，防止切源后监听累积与旧源回写宽度
     * @param sources 当前可见瓦片源
     * @param layers 当前图层集合
     */
    function pruneObservers(sources: any[], layers: any[]) {
        const sourceSet = new Set(sources);
        sourceKeys.forEach((key, source) => {
            if (sourceSet.has(source)) return;
            unByKey(key);
            sourceKeys.delete(source);
        });
        const layerSet = new Set(layers);
        layerKeys.forEach((keys, candidate) => {
            if (layerSet.has(candidate)) return;
            keys.forEach((key) => unByKey(key));
            layerKeys.delete(candidate);
        });
    }

    /**
     * 判定当前生效的瓦片像元宽度：主源实测优先，其余源回退，最后用 256
     * @param sources 当前可见瓦片源
     * @param primary 主瓦片源
     * @returns 单个瓦片的像元宽度
     */
    function resolvePixelWidth(sources: any[], primary?: any): number {
        const ordered = primary ? [primary, ...sources.filter((source) => source !== primary)] : sources;
        // 第一轮：任意源的实测值都优先于配置回退
        for (const source of ordered) {
            const measured = observedPixelWidth.get(source);
            if (measured) return measured;
        }
        // 第二轮：配置像素比
        for (const source of ordered) {
            const ratio = source.getTilePixelRatio?.(
                typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
            );
            if (Number.isFinite(ratio) && ratio > 0) return DEFAULT_TILE_SIZE * ratio;
        }
        return lastPixelWidth || DEFAULT_TILE_SIZE;
    }

    /** 创建网格矢量图层（仅一次） */
    function ensureLayer(map: OlMap): VectorLayer {
        if (layer) return layer;
        const source = new VectorSource({ wrapX: false });
        layer = new VectorLayer({
            source,
            zIndex: Z_BAND.SYSTEM + 20,
            visible: true,
        });
        layer.set('tileGridDebugOverlay', true);
        map.addLayer(layer);

        // 注册期声明：瓦片网格标签是可查询系统源，点击时按注册表解析
        const descriptor: QuerySourceRegistration = {
            id: 'system:tile-grid',
            nodeId: 'system:tile-grid',
            kind: 'system',
            engine: 'ol',
            name: '瓦片网格',
            queryable: true,
            matcher: (ctx) => !!ctx.feature?.get?.('tileGridInfo'),
            resolve: () => null,
        };
        querySourceDispose = registerQuerySource({
            ...descriptor,
            resolve: (ctx) => resolveTileGridQuery(descriptor, ctx),
        });
        return layer;
    }

    /** 移除图层并清空要素 */
    function teardownVisuals() {
        const map = mapInstance.value;
        if (layer) {
            if (map) map.removeLayer(layer);
            layer.getSource()?.clear();
            layer = null;
        }
        querySourceDispose?.();
        querySourceDispose = null;
    }

    /** 解绑所有视图、图层、瓦片源与高清开关监听 */
    function unbindListeners() {
        viewKeys.forEach((key) => unByKey(key));
        viewKeys = [];
        collectionKeys.forEach((key) => unByKey(key));
        collectionKeys = [];
        layerKeys.forEach((keys) => keys.forEach((key) => unByKey(key)));
        layerKeys.clear();
        sourceKeys.forEach((key) => unByKey(key));
        sourceKeys.clear();
        hdWatchStop?.();
        hdWatchStop = null;
        activeSources = [];
    }

    /**
     * 重算网格与标签
     */
    function update() {
        if (!active) return;
        const map = mapInstance.value;
        if (!map) return;
        try {
            const view = map.getView();
            const size = map.getSize();
            if (!view || !size) return;

            const projection = view.getProjection?.();
            if (projection?.getCode?.() !== 'EPSG:3857') return;

            const sources = visibleTileSources(map);
            activeSources = sources;
            pruneObservers(sources, map.getLayers().getArray());
            bindSourceObservers(sources);
            bindLayerListeners(map);
            const primary = primarySourceOf(sources);
            const requestZ = resolveRequestZoom(view.getZoom?.() ?? 0, primary);
            const center = (view.getCenter?.() ?? [0, 0]) as [number, number];
            const extent = view.calculateExtent(size) as [number, number, number, number];

            // 先主动探测已加载瓦片，再按实测优先判定像元宽度
            const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
            probeLoadedPixelWidth(sources, requestZ, center, dpr);
            const pixelWidth = resolvePixelWidth(sources, primary);
            const range = tileRangeForExtent(extent, requestZ);

            const gridLayer = ensureLayer(map);
            const source = gridLayer.getSource();
            const features: any[] = [];

            if (range) {
                const viewResolution = view.getResolution?.() || 1;
                const showLabels = range.tileSpan / viewResolution >= MIN_LABEL_TILE_PIXELS;
                const [viewMinX, viewMinY, viewMaxX, viewMaxY] = extent;

                // 网格线只画视野内可见段：避免世界级长线在交点重复绘制产生亮点
                for (let x = range.minX; x <= range.maxX; x += 1) {
                    const lineX = -XYZ_HALF_WORLD + x * range.tileSpan;
                    const line = new Feature(new LineString([[lineX, viewMinY], [lineX, viewMaxY]]));
                    line.set('tileGridDebugOnly', true);
                    line.setStyle(GRID_LINE_STYLE);
                    features.push(line);
                }
                for (let y = range.minY; y <= range.maxY; y += 1) {
                    const lineY = XYZ_HALF_WORLD - y * range.tileSpan;
                    const line = new Feature(new LineString([[viewMinX, lineY], [viewMaxX, lineY]]));
                    line.set('tileGridDebugOnly', true);
                    line.setStyle(GRID_LINE_STYLE);
                    features.push(line);
                }

                const tickLength = range.tileSpan * TICK_RATIO;
                const inset = range.tileSpan * LABEL_INSET_RATIO;
                // 屏幕行距换算为地图单位：不同 zoom 下两行间距恒为 LABEL_LINE_HEIGHT_PX
                const lineHeightMap = viewResolution * LABEL_LINE_HEIGHT_PX;
                for (let x = range.minX; x <= range.maxX; x += 1) {
                    for (let y = range.minY; y <= range.maxY; y += 1) {
                        const left = -XYZ_HALF_WORLD + x * range.tileSpan;
                        const top = XYZ_HALF_WORLD - y * range.tileSpan;

                        // 左上角 L 形角标：始终显示，即使瓦片太小不足以放文字
                        const tickH = new Feature(new LineString([[left, top], [left + tickLength, top]]));
                        tickH.set('tileGridDebugOnly', true);
                        tickH.setStyle(TICK_STYLE);
                        features.push(tickH);
                        const tickV = new Feature(new LineString([[left, top], [left, top - tickLength]]));
                        tickV.set('tileGridDebugOnly', true);
                        tickV.setStyle(TICK_STYLE);
                        features.push(tickV);

                        if (!showLabels) continue;

                        const tileLatitude = toLonLat(
                            [left + range.tileSpan / 2, top - range.tileSpan / 2],
                            'EPSG:3857',
                        )[1];
                        const tileGround = tileResolutions(range.z, pixelWidth, tileLatitude).ground;
                        const anchorX = left + inset;
                        const anchorY = top - inset;
                        const tileUrl = resolveTileUrl(primary, range.z, x, y, dpr);
                        const tileInfo = {
                            tileGridInfo: true,
                            '瓦片编号': `${range.z}/${x}/${y}`,
                            '实际层级': range.z,
                            '瓦片像元': `${pixelWidth} × ${pixelWidth}`,
                            '地面分辨率': `${formatResolution(tileGround)} m/px`,
                            '瓦片地址': tileUrl || '—',
                        };

                        const coord = new Feature(new Point([anchorX, anchorY]));
                        coord.setProperties(tileInfo);
                        coord.setStyle(labelStyle(`${range.z}/${x}/${y}`, LABEL_COORD_FONT, LABEL_COORD_COLOR));
                        features.push(coord);

                        const res = new Feature(new Point([anchorX, anchorY - lineHeightMap]));
                        res.setProperties(tileInfo);
                        res.setStyle(labelStyle(`${formatResolution(tileGround)} m/px`, LABEL_RES_FONT, LABEL_RES_COLOR));
                        features.push(res);
                    }
                }
            }
            source?.clear(true);
            source?.addFeatures(features);
        } catch (error) {
            // 网格是诊断覆盖层，异常不得中断地图；但必须显式留痕，禁止静默降级
            console.warn('[TileGridOverlay] 更新失败：', error);
        }
    }

    /** rAF 节流调度 */
    function schedule() {
        if (!active || rafId) return;
        rafId = requestAnimationFrame(() => {
            rafId = 0;
            update();
        });
    }

    /** 绑定视图与高清开关监听 */
    function bindViewListeners() {
        const map = mapInstance.value;
        if (!map || viewKeys.length) return;
        const view = map.getView();
        if (!view) return;
        viewKeys = [
            view.on('change:center', schedule),
            view.on('change:resolution', schedule),
            map.on('change:size', schedule),
        ];
        hdWatchStop = watch(tileHDRendering, () => schedule());
    }

    /**
     * 设置开关状态
     * @param next 是否开启
     * @returns 设置后的状态
     */
    function setActive(next: boolean): boolean {
        active = !!next;
        if (!active) {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            unbindListeners();
            teardownVisuals();
            return active;
        }
        if (!mapInstance.value) return active;
        ensureLayer(mapInstance.value);
        bindViewListeners();
        schedule();
        return active;
    }

    /**
     * 地图实例延迟就绪补偿：图层面板可先于 bootstrap 渲染，
     * 此时 setActive(true) 只置状态；地图就绪后由本 watch 补建图层与监听。
     */
    const mapWatchStop = watch(mapInstance, (map) => {
        if (!map || !active) return;
        ensureLayer(map);
        bindViewListeners();
        schedule();
    });

    /** 切换开关状态 */
    function toggle(): boolean {
        return setActive(!active);
    }

    /** 地图实例重建时复位图层与监听，保留 mapWatchStop 以补偿后续就绪与开关切换 */
    function reset() {
        setActive(false);
    }

    /** 组件卸载：强制清理并停止 watcher */
    function dispose() {
        mapWatchStop();
        setActive(false);
    }

    return { setActive, toggle, reset, dispose };
}
