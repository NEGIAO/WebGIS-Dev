/**
 * olRemoteServiceAdapter.js
 * 在线服务注册表 → OL 图层渲染适配器。
 *
 * 职责：watch 注册表 records，双向同步图层生命周期：
 * - 新增记录 → 按类型构建 source（WMS TileWMS / ArcGIS 切片 XYZ / ArcGIS 动态 export XYZ）
 * - 更新记录 → 同步 visible / opacity / zIndex（在线服务子带 100~149，见 zIndexBands）
 * - 删除记录 → 移除地图图层并清理本地句柄
 *
 * 由 MapContainer 挂载；flyTo 供 TOC「缩放到范围」动作调用。
 */

import { watch } from 'vue';
import { registerRemoteServiceImportPort, type StagedRemoteService } from '@common/basemap/remoteServiceImport';
import { executeImport, registerLayerHealth, normalizeImportError, type ImportContext } from '@common/data-import/pipeline';
import type { LayerHealthHandle } from '@common/data-import/pipeline/layerHealth';
import type { RemoteServiceRecord } from '@common/basemap/remoteServices';
// ⚠️ 必须用子路径导入，禁止 `import { XYZ } from 'ol/source'`。
// `ol/source` 是桶入口：生产构建能 tree-shake，但 **dev 下 Vite 会把整个 ol/source
// 预打包成一个 deps 文件**，其中包含 `ol/source/GeoTIFF` → 进而静态引入 geotiff(~309 kB)。
// 后果是进入 OL 约 680ms 时就会请求 geotiff，而这条路径只用到 XYZ 瓦片源。
// 改为子路径后，dev 只会预打包 ol/source/XYZ，GeoTIFF 源不再进入首屏模块图。
import XYZ from 'ol/source/XYZ.js';
import WMTS, { optionsFromCapabilities } from 'ol/source/WMTS';
import WMTSCapabilities from 'ol/format/WMTSCapabilities';
import TileLayer from 'ol/layer/Tile';
import { transformExtent } from 'ol/proj';
import VectorTileLayer from 'ol/layer/VectorTile';
import { createStyleDocument, mergePresentation, refreshPresentation } from '@common/portrayal';
import { createOlLayerLabelOverlay } from './portrayal/olLayerLabelOverlay';
import { createManagedLayerStyleFeature } from '@ol/layer/style/useManagedLayerStyle';
import { bindOlPresentation } from './portrayal/olPresentationBinding';
import {
    useRemoteServices,
    computeLayersParam,
    effectiveSelectedIds,
    effectiveRemoteSublayerOpacity,
    hasRenderableRemoteServiceContent,
    remoteServiceRecordForSublayer,
    renderSignature,
    usesPerSublayerRequests,
    visualOrderedSublayerIds,
    registerRsvcEngineApi,
    unregisterRsvcEngineApi,
    setRemoteServiceLabelVisible,
} from '@common/basemap/remoteServices';
import { detectTileYScheme } from '@common/basemap/xyzWmtsCapabilities';
import { buildArcgisExportTemplate, renderArcgisTileUrl } from '@common/basemap/wmsService';
import {
    createTileWmsSource,
    createVectorTileSourceFromUrl,
    normalizeWmtsOptionsProtocol,
    resolveVectorTileUrl,
    toOlProjection,
    abortTileSourceRequests,
} from '@ol/tile-source/index';
import { Z_BAND } from '@ol/layer/zIndexBands';

const REMOTE_CAPACITY = 50; // 在线服务子带容量上限（100~149），见 zIndexBands 注释

// WMTS Capabilities 只缓存成功解析的文档；进行中的请求属于各自任务，取消不能污染重试。
const wmtsCapsCache = new Map();
const wmtsPending = new Set(); // `${recordId}:${signature}` 防重复异步建源

function stripTrailingSlash(value: any) {
    return String(value || '').replace(/\/+$/, '');
}

/**
 * 记录 → OL Source（与自定义底图构建逻辑同源）
 * @returns {ol.Source|null} xyz/wms/arcgis 返回同步构建的源；wmtS 返回 null（走异步 buildWmtsSourceAsync）
 */
function buildSourceForRecord(record: any) {
    const selected = computeLayersParam(record);

    // 标准 XYZ 瓦片（含 ArcGIS 行序 zyx 与 TMS 南起 y 反算）
    if (record.kind === 'xyz') {
        let template = String(record.endpoint || record.url || '');
        const scheme = record.yScheme || detectTileYScheme(template);
        // OL 的 XYZ 源对 {z}{x}{y} 占位符的出现顺序不敏感，zyx 无需换位；
        // 仅 tms 需要 {y} → {-y}（OL 原生支持南起 y 反算占位符）
        if (scheme === 'tms') template = template.replace(/\{y\}/g, '{-y}');
        return new XYZ({
            url: template,
            maxZoom: Number.isFinite(record.maxLevel) ? Number(record.maxLevel) : 22,
            transition: 0,
            crossOrigin: 'anonymous',
        });
    }

    if (record.kind === 'arcgis') {
        if (record.tileMode === 'tiles') {
            return new XYZ({
                url: `${stripTrailingSlash(record.endpoint)}/tile/{z}/{y}/{x}`,
                maxZoom: Number.isFinite(record.maxLevel) ? Number(record.maxLevel) : 22,
                transition: 0,
            });
        }
        // 动态 export：按瓦片坐标填充米制 bbox（模板由 common 构建器产出）
        // computeLayersParam 产出带 "show:" 前缀，模板内部会再拼一次前缀，须先剥除
        const template = buildArcgisExportTemplate(
            { endpoint: record.endpoint, format: record.format },
            selected.replace(/^show:/, ''),
        );
        return new XYZ({
            tileUrlFunction: (tileCoord) => renderArcgisTileUrl(template, tileCoord[0], tileCoord[1], tileCoord[2]),
            maxZoom: 24,
            transition: 0,
        });
    }

    // 标准 WMS
    const version = String(record.version || '1.1.1');
    const params: { LAYERS: string; STYLES: string; FORMAT: string; TRANSPARENT: string; VERSION: string; CRS?: any; SRS?: any } = {
        LAYERS: selected,
        STYLES: String(record.styles || ''),
        FORMAT: String(record.format || 'image/png'),
        TRANSPARENT: 'true',
        VERSION: version,
    };
    if (version === '1.3.0') params.CRS = String(record.srs || 'EPSG:3857');
    else params.SRS = String(record.srs || 'EPSG:3857');

    return createTileWmsSource({
        url: stripTrailingSlash(record.endpoint),
        params,
        projection: toOlProjection(record.srs),
    });
}

const wmtsParser = new WMTSCapabilities();

/** 拉取并解析 WMTS Capabilities；每个导入独立响应取消，缓存仅保存成功文档。 */
async function fetchWmtsDoc(record: any, signal?: AbortSignal) {
    const base = stripTrailingSlash(record.endpoint || record.url);
    const version = String(record.version || '1.0.0');
    const capsUrl = `${base}?SERVICE=WMTS&VERSION=${version}&REQUEST=GetCapabilities`;
    if (wmtsCapsCache.has(capsUrl)) return wmtsCapsCache.get(capsUrl);
    const request = new AbortController();
    const abortFromTask = () => request.abort(signal?.reason);
    if (signal?.aborted) abortFromTask();
    else signal?.addEventListener('abort', abortFromTask, { once: true });
    const timeout = setTimeout(() => request.abort(new DOMException('WMTS Capabilities 请求超时', 'TimeoutError')), 10000);
    try {
        const response = await fetch(capsUrl, { signal: request.signal });
        if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, url: capsUrl });
        const document = wmtsParser.read(await response.text());
        if (signal?.aborted) throw signal.reason ?? new DOMException('WMTS 请求已取消', 'AbortError');
        wmtsCapsCache.set(capsUrl, document);
        return document;
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abortFromTask);
    }
}

/**
 * 异步构建 WMTS 源：Capabilities 解析后经 optionsFromCapabilities 构建，
 * 校验矩阵集投影与视图投影匹配（非匹配则沿 3857 系候选链回退）。
 * @returns {Promise<ol.source.WMTS>}
 */
async function buildWmtsSourceAsync(record: any, map: any, signal?: AbortSignal) {
    const doc = await fetchWmtsDoc(record, signal);
    const viewProj = map.getView()?.getProjection();
    const candidates = [record.matrixSet, 'EPSG:3857', 'urn:ogc:def:crs:EPSG::3857', 'GoogleMapsCompatible']
        .filter(Boolean);
    let lastError: any = null;
    for (const matrixSet of candidates) {
        try {
            const options = optionsFromCapabilities(doc, {
                layer: computeLayersParam(record),
                matrixSet,
            });
            if (!options) continue;
            const protocol = /^https:\/\//i.test(record.endpoint || record.url || '') ? 'https:' : '';
            const normalizedOptions = normalizeWmtsOptionsProtocol(options, protocol);
            // ProjectionLike = Projection | string：字符串本身就是编码，直接取用
            const rawProjection = normalizedOptions.projection;
            const srcProjCode =
                typeof rawProjection === 'string'
                    ? rawProjection
                    : rawProjection?.getCode?.() || '';
            const viewCode = viewProj?.getCode?.() || '';
            // 投影匹配：视图无投影信息时放行；否则要求代码一致或同为 3857 系
            if (viewCode && !/3857/.test(srcProjCode) && srcProjCode !== viewCode) {
                lastError = new Error(`矩阵集 ${matrixSet} 投影 ${srcProjCode} 与视图 ${viewCode} 不匹配`);
                continue;
            }
            normalizedOptions.transition = 0;
            normalizedOptions.crossOrigin = 'anonymous';
            return new WMTS(normalizedOptions);
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('WMTS 无可用 TileMatrixSet');
}

export function createOlRemoteServiceAdapter({ mapInstanceRef }: { mapInstanceRef: any }) {
    const store = useRemoteServices();
    const layerMap = new Map(); // recordId → ol Layer
    const signatureMap = new Map(); // recordId → renderSignature
    const labels = new Map<string, any>();
    const applyLabelStyle = createManagedLayerStyleFeature().applyManagedLayerStyle;

    /** 服务属性不可枚举时，在声明范围中心显示服务或子图层名称。 */
    const health = new Map<string, LayerHealthHandle>();
    const healthEntries = new Map<string, any>();

    /** 每个服务修订只发一次流式失败提醒，移除图层即解除监听。 */
    function bindHealth(record: RemoteServiceRecord, entry: any): void {
        if (healthEntries.get(record.id) === entry) return;
        const layers: any[] = Array.isArray(entry) ? entry : [entry];
        const removers: Array<() => void> = [];
        const handle = registerLayerHealth({ ownerId: `ol:rsvc:${record.id}`, sceneId: 'ol-main', engine: 'ol',
            sourceRevision: renderSignature(record), displayName: record.title,
            dispose: () => removers.splice(0).forEach((remove) => remove()) });
        for (const layer of layers.filter(Boolean)) {
            const source = layer.getSource?.();
            const onError = () => handle.report({ code: 'TILE_LOAD_FAILED', message: '瓦片请求失败，请检查数据源', resource: record.url });
            source?.on?.('tileloaderror', onError);
            source?.on?.('imageloaderror', onError);
            removers.push(() => { source?.un?.('tileloaderror', onError); source?.un?.('imageloaderror', onError); });
        }
        health.set(record.id, handle);
        healthEntries.set(record.id, entry);
    }

    /** 释放暂存或旧句柄，不改动当前已交换的服务索引。 */
    function destroyLayers(map: any, entry: any): void {
        for (const layer of (Array.isArray(entry) ? entry : [entry]).filter(Boolean)) {
            abortTileSourceRequests(layer.getSource?.());
            map?.removeLayer(layer);
            layer.dispose?.();
        }
    }

    /** 完整等待WMTS/MVT源与样式；成功前旧图层继续提供渲染。 */
    async function stageRemoteService(record: RemoteServiceRecord, context: ImportContext): Promise<StagedRemoteService> {
        const map = mapInstanceRef?.value;
        if (!map) throw Object.assign(new Error('二维地图尚未就绪'), { code: 'ENGINE_NOT_READY' });
        const staged: any[] = [];
        let published = false;
        let finished = false;
        const previous = layerMap.get(record.id);
        const previousSignature = signatureMap.get(record.id);
        const ensureCurrent = () => { context.assertCurrent(); if (mapInstanceRef.value !== map) throw Object.assign(new Error('地图已切换'), { code: 'SCENE_CHANGED' }); };
        const rollback = () => {
            if (finished) return;
            if (published && layerMap.get(record.id) === staged) {
                if (previous) layerMap.set(record.id, previous); else layerMap.delete(record.id);
                if (previousSignature) signatureMap.set(record.id, previousSignature); else signatureMap.delete(record.id);
            }
            destroyLayers(map, staged);
            finished = true;
        };
        context.defer(rollback);
        if (hasRenderableRemoteServiceContent(record)) {
            if (record.kind === 'vector-tile') {
                const layer = new VectorTileLayer({ visible: record.visible !== false, opacity: record.opacity, declutter: true });
                staged.push(layer);
                const tileUrl = await resolveVectorTileUrl(record.endpoint || record.url);
                ensureCurrent();
                layer.setSource(createVectorTileSourceFromUrl(tileUrl));
                if (record.styleUrl) {
                    const response = await fetch(record.styleUrl, { signal: context.signal });
                    if (!response.ok) throw Object.assign(new Error(`样式请求失败 HTTP ${response.status}`), { status: response.status, url: record.styleUrl });
                    const style = await response.json();
                    const { applyStyle } = await import('ol-mapbox-style');
                    ensureCurrent();
                    await applyStyle(layer, style, { updateSource: false, styleUrl: record.styleUrl });
                    ensureCurrent();
                    const allowed = new Set(effectiveSelectedIds(record));
                    const baseStyle = layer.getStyle();
                    if (typeof baseStyle === 'function' && record.sublayers.length) layer.setStyle((feature: any, resolution: number) => {
                        const sourceLayer = feature.get?.('layer');
                        return allowed.size && (sourceLayer == null || allowed.has(String(sourceLayer))) ? baseStyle(feature, resolution) : undefined;
                    });
                }
            } else {
                const ids = usesPerSublayerRequests(record) ? visualOrderedSublayerIds(record) : [''];
                for (const id of ids) {
                    const subRecord = id ? remoteServiceRecordForSublayer(record, id) : record;
                    const source = record.kind === 'wmts' ? await buildWmtsSourceAsync(subRecord, map, context.signal)
                        : record.kind === 'arcgis' && id ? buildArcgisSublayerSource(record, id) : buildSourceForRecord(subRecord);
                    context.defer(() => source.dispose?.());
                    ensureCurrent();
                    const layer = new TileLayer({ source, visible: record.visible !== false,
                        opacity: id ? effectiveRemoteSublayerOpacity(record, id) : record.opacity,
                        properties: { remoteServiceId: record.id, ...(id ? { rsvcSublayerId: id } : {}) } });
                    staged.push(layer);
                }
            }
        }
        ensureCurrent();
        return {
            publish() {
                ensureCurrent();
                published = true;
                layerMap.set(record.id, staged);
                signatureMap.set(record.id, renderSignature(record));
                for (const layer of staged) map.addLayer(layer);
            },
            rollback,
            finalize() {
                if (finished) return;
                finished = true;
                try { if (previous) destroyLayers(map, previous); }
                finally { bindHealth(record, staged); }
            },
        };
    }
    const pendingRebuilds = new Map<string, string>();
    /** 被动恢复和TOC重建也复用准备事务，避免旧图层先被销毁。 */
    function rebuildAsync(record: RemoteServiceRecord): void {
        const signature = renderSignature(record);
        if (pendingRebuilds.get(record.id) === signature) return;
        pendingRebuilds.set(record.id, signature);
        if (!health.has(record.id)) bindHealth(record, []);
        const map = mapInstanceRef.value;
        void executeImport({ engine: 'ol', sceneId: 'ol-main', source: { kind: 'remote-rebuild' }, displayName: record.title,
            feedback: { kind: 'inline', consume: (result) => {
                if (result.status === 'failed') for (const diagnostic of result.diagnostics.filter((entry) => entry.severity === 'error'))
                    health.get(record.id)?.report({ ...diagnostic, severity: 'error', resource: record.url });
                return true;
            } },
            isCurrent: () => mapInstanceRef.value === map && !!store.getRemoteService(record.id)
                && renderSignature(store.getRemoteService(record.id)!) === signature && hasRenderableRemoteServiceContent(store.getRemoteService(record.id)!) }, async (context) => {
                const staged = await stageRemoteService(record, context);
                context.assertCurrent(); staged.publish();
                context.commit({ engine: 'ol', sceneId: 'ol-main', layerId: `rsvc:${record.id}`, tocNodeId: `rsvc:${record.id}` });
                staged.finalize();
            }).finally(() => { if (pendingRebuilds.get(record.id) === signature) pendingRebuilds.delete(record.id); });
    }
    const unregisterImportPort = registerRemoteServiceImportPort({ engine: 'ol', stage: stageRemoteService });

    function reconcileLabels(records: any[]): void {
        const map = mapInstanceRef?.value;
        if (!map) return;
        const alive = new Set<string>();
        for (const record of records) {
            const candidates = [{ key: '', name: record.title || record.layerLabel },
                ...(record.sublayers || []).map((sub: any) => ({ key: String(sub.name), name: sub.label || sub.title || sub.name }))];
            for (const candidate of candidates) {
                const id = `rsvc:${record.id}${candidate.key ? `:L:${encodeURIComponent(candidate.key)}` : ''}`;
                const visible = candidate.key ? record.sublayerLabelVisibilities?.[candidate.key] : record.labelVisible;
                alive.add(id);
                let item = labels.get(id);
                if (!item) {
                    item = { id, name: candidate.name, layer: {}, _labelOnlyOverlay: true, autoLabel: true, labelVisible: false,
                        presentation: createStyleDocument({ label: { enabled: false } }), _portrayalMap: map };
                    labels.set(id, item);
                    const owned = item;
                    bindOlPresentation(item, () => labels.has(id), (target) => {
                        if (target.presentation?.label?.enabled && !target.labelLayer) createOlLayerLabelOverlay(target, map);
                        applyLabelStyle(target);
                    }, () => setRemoteServiceLabelVisible(record.id, owned.labelVisible === true, candidate.key));
                }
                item.name = String(candidate.name || record.id);
                item.visible = hasRenderableRemoteServiceContent(record) && (!candidate.key || effectiveSelectedIds(record).includes(candidate.key));
                const metadataChanged = item.presentation.label.enabled !== (visible === true);
                item.presentation = mergePresentation(item.presentation, { label: { enabled: visible === true } });
                item.metadata = { sourceExtent: record.geographicBbox, sourceProjection: 'EPSG:4326' };
                if (visible !== true) {
                    if (item.labelLayer) map.removeLayer(item.labelLayer);
                    item.labelLayer = undefined;
                    item._labelAnchorSource = undefined;
                    item._updateLabelAnchor = undefined;
                    if (metadataChanged) refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: id }, item.presentation);
                    continue;
                }
                if (!item.labelLayer) createOlLayerLabelOverlay(item, map);
                item.labelLayer.setOpacity(candidate.key ? effectiveRemoteSublayerOpacity(record, candidate.key) : record.opacity ?? 1);
                applyLabelStyle(item);
                if (metadataChanged) refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: id }, item.presentation);
            }
        }
        for (const [id, item] of labels) if (!alive.has(id)) {
            item._disposePresentation?.();
            if (item.labelLayer) map.removeLayer(item.labelLayer);
            labels.delete(id);
        }
    }

    /** WMTS 异步建源调度：按服务签名 + Identifier 去重，迟到结果不得挂到已卸载图层 */
    function scheduleWmtsSource(record: any, sourceKey: string, layer: any, ownerSignature = sourceKey) {
        const key = `${record.id}:${sourceKey}`;
        if (wmtsPending.has(key)) return;
        wmtsPending.add(key);
        const map = mapInstanceRef?.value;
        buildWmtsSourceAsync(record, map)
            .then((source) => {
                const entry = layerMap.get(record.id);
                const layerIsAlive = entry === layer || (Array.isArray(entry) && entry.includes(layer));
                if (layerIsAlive && signatureMap.get(record.id) === ownerSignature) {
                    layer.setSource(source);
                    healthEntries.delete(record.id);
                    bindHealth(record, entry);
                } else {
                    abortTileSourceRequests(source);
                }
            })
            .catch((error) => {
                const handle = health.get(record.id);
                handle?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url });
            })
            .finally(() => wmtsPending.delete(key));
    }

    /** 单条 arcgis 动态子图层 → export XYZ source（每子图层独立请求） */
    function buildArcgisSublayerSource(record: any, sublayerId: string | number) {
        const template = buildArcgisExportTemplate(
            { endpoint: record.endpoint, format: record.format },
            String(sublayerId),
        );
        return new XYZ({
            tileUrlFunction: (tileCoord) => renderArcgisTileUrl(template, tileCoord[0], tileCoord[1], tileCoord[2]),
            maxZoom: 24,
            transition: 0,
        });
    }

    /**
     * 构建 MVT 矢量瓦片图层（kind==='vector-tile'）。
     * - 瓦片 URL 走 resolveVectorTileUrl（OpenFreeMap planet 无版本戳 → /latest/ 稳定别名）
     * - 样式走 ol-mapbox-style.applyStyle(updateSource:false)，与 custom 底图同源
     * - 子层显隐：applyStyle 后包裹 style function，过滤掉未勾选 source-layer 的要素
     * 异步步骤（URL resolve / style fetch）用 signature 校验，防止过期结果覆盖。
     */
    function buildVectorTileLayer(record: any, signature: string) {
        const styleUrl = String(record.styleUrl || '').trim();
        // 用 effectiveSelectedIds 而非裸 selectedIds：未触碰选择集时按「默认全选」消费，
        // 与 TOC 勾选态一致。hasDeclaredSublayers 用于区分「未声明子层（全渲染）」与
        // 「声明了但全取消（全隐藏）」——后者裸集合为空，不能因 size=0 短路成全渲染。
        const allowed = new Set<string>(effectiveSelectedIds(record));
        const hasDeclaredSublayers = !!(record.sublayers && record.sublayers.length);
        const layer = new VectorTileLayer({
            visible: record.visible !== false,
            opacity: Number.isFinite(record.opacity) ? record.opacity : 1,
            zIndex: 0, // 由 syncRecord 统一设置 bandZIndex
            declutter: true,
        });
        layer.set('basemapLayerKind', 'vector-tile');

        const isCurrent = () =>
            layerMap.get(record.id) === layer && signatureMap.get(record.id) === signature;

        // 串行：先解析瓦片 URL 设置 source，再拉样式 applyStyle，最后包裹过滤函数
        resolveVectorTileUrl(String(record.endpoint || record.url || ''))
            .then(async (tileUrl) => {
                if (!isCurrent()) return;
                layer.setSource(createVectorTileSourceFromUrl(tileUrl));
                if (!styleUrl) return;
                const resp = await fetch(styleUrl);
                const styleJson = resp.ok ? await resp.json() : null;
                if (!isCurrent() || !styleJson) return;
                // 背景色：与 vectorTileStyleAdapter 一致，避免海洋/背景镂空透明
                const bgLayer = Array.isArray(styleJson.layers)
                    ? styleJson.layers.find((l: any) => l.type === 'background')
                    : null;
                const bgColor = bgLayer?.paint?.['background-color'];
                if (bgColor && typeof layer.setBackground === 'function') {
                    layer.setBackground(bgColor);
                }
                const { applyStyle } = await import('ol-mapbox-style');
                await applyStyle(layer, styleJson, { updateSource: false, styleUrl });
                if (!isCurrent()) return;
                const baseStyle = layer.getStyle();
                if (typeof baseStyle !== 'function') return;
                // 按勾选的 source-layer 过滤：
                // - 声明了子层但全取消（allowed 为空）→ 全部隐藏（避免 size=0 短路成全渲染）
                // - 未声明子层 → 不过滤，整层渲染
                layer.setStyle((feature: any, resolution: number) => {
                    if (hasDeclaredSublayers && allowed.size === 0) return undefined;
                    const sourceLayer =
                        typeof feature?.get === 'function' ? feature.get('layer') : undefined;
                    if (sourceLayer != null && allowed.size && !allowed.has(String(sourceLayer))) {
                        return undefined;
                    }
                    return baseStyle(feature, resolution);
                });
            })
            .catch((error) => health.get(record.id)?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url }));
        return layer;
    }

    /** zIndex：records 头部（TOC 列表上方）= 视觉上层，反向映射 */
    function bandZIndex(index: number, recordsCount: number) {
        return Z_BAND.REMOTE_SERVICES + Math.min(recordsCount - 1 - index, REMOTE_CAPACITY - 1);
    }

    /** 拆分子图层层序：按实际数量在服务子带内分配唯一小数值，头部 = 视觉上层 */
    function splitZIndex(bandValue: number, visualIndex: number, total: number) {
        const safeTotal = Math.max(1, total);
        return bandValue + 0.5 + ((safeTotal - 1 - visualIndex) / safeTotal) * 0.5;
    }

    /** 卸载图层并中止其 source 请求；异步建源通过 layerMap 身份检查自动失效 */
    function disposeEntry(recordId: string, entry: any) {
        const map = mapInstanceRef?.value;
        const layers = Array.isArray(entry) ? entry : [entry];
        layers.filter(Boolean).forEach((layer) => {
            try {
                abortTileSourceRequests(layer.getSource?.());
            } catch {
                /* best-effort：卸载仍须继续 */
            }
            map?.removeLayer(layer);
        });
        layerMap.delete(recordId);
        signatureMap.delete(recordId);
        health.get(recordId)?.dispose(); health.delete(recordId); healthEntries.delete(recordId);
    }

    /**
     * 同步单条记录的图层集合。
     * layerMap 值：常规 kind = 单条 Layer；WMS / ArcGIS 动态 / WMTS = Layer[]（每勾选子图层一条）。
     * 两类拆分服务均需由客户端 zIndex 表达 TOC 叠放次序；签名变化时整组移除重建。
     */
    function syncRecord(record: any, index: number, recordsCount: number) {
        const map = mapInstanceRef?.value;
        if (!map) return;
        const signature = renderSignature(record);
        let entry = layerMap.get(record.id);

        // 服务隐藏或子层无有效选择：不保留空 WMS/MVT source，统一卸载并中止请求
        if (!hasRenderableRemoteServiceContent(record)) {
            if (entry) disposeEntry(record.id, entry);
            return;
        }

        if ((!entry || signatureMap.get(record.id) !== signature) && (record.kind === 'wmts' || record.kind === 'vector-tile')) {
            rebuildAsync(record);
            return;
        }
        // 同步source也先完整构造再交换；构造异常保持旧句柄。
        const previous = entry && signatureMap.get(record.id) !== signature ? entry : undefined;
        if (previous) entry = undefined;
        const completeSwap = () => { if (previous) destroyLayers(map, previous); };

        if (!entry) {
            // WMS / ArcGIS 动态 / WMTS：每个勾选子图层独立请求 + 独立 zIndex
            if (usesPerSublayerRequests(record)) {
                const orderedIds = visualOrderedSublayerIds(record);
                if (!orderedIds.length) return;
                const sublayerRecords = orderedIds.map((subId) => remoteServiceRecordForSublayer(record, subId));
                const layers = orderedIds.map((subId, visualIndex) => new TileLayer({
                    // WMTS 先落无源占位层，Capabilities 就绪后按 Identifier 分别 setSource
                    source: record.kind === 'wmts' ? undefined
                        : record.kind === 'wms' ? buildSourceForRecord(sublayerRecords[visualIndex])
                            : buildArcgisSublayerSource(record, subId),
                    visible: record.visible !== false,
                    opacity: effectiveRemoteSublayerOpacity(record, subId),
                    zIndex: splitZIndex(bandZIndex(index, recordsCount), visualIndex, orderedIds.length),
                    properties: { remoteServiceId: record.id, rsvcSublayerId: subId },
                }));
                layers.forEach((layer) => map.addLayer(layer));
                layerMap.set(record.id, layers);
                signatureMap.set(record.id, signature);
                completeSwap();
                if (record.kind === 'wmts') {
                    layers.forEach((layer, visualIndex) => {
                        scheduleWmtsSource(
                            sublayerRecords[visualIndex],
                            `${signature}:${orderedIds[visualIndex]}`,
                            layer,
                            signature,
                        );
                    });
                }
                return;
            }
            // WMTS 建源是异步的：先落无源占位图层，Capabilities 就绪后 setSource
            if (record.kind === 'wmts') {
                const layer = new TileLayer({
                    visible: record.visible !== false,
                    opacity: Number.isFinite(record.opacity) ? record.opacity : 1,
                    zIndex: bandZIndex(index, recordsCount),
                    properties: { remoteServiceId: record.id },
                });
                map.addLayer(layer);
                layerMap.set(record.id, layer);
                signatureMap.set(record.id, signature);
                completeSwap();
                scheduleWmtsSource(record, signature, layer);
                return;
            }
            // MVT 矢量瓦片：VectorTileLayer + 服务端样式 + source-layer 过滤
            if (record.kind === 'vector-tile') {
                const layer = buildVectorTileLayer(record, signature);
                layer.setZIndex(bandZIndex(index, recordsCount));
                map.addLayer(layer);
                layerMap.set(record.id, layer);
                signatureMap.set(record.id, signature);
                completeSwap();
                return;
            }
            let source;
            try {
                source = buildSourceForRecord(record);
            } catch (error) {
                if (!health.has(record.id)) bindHealth(record, previous || []);
                health.get(record.id)?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url });
                return;
            }
            const layer = new TileLayer({
                source,
                visible: record.visible !== false,
                opacity: Number.isFinite(record.opacity) ? record.opacity : 1,
                zIndex: bandZIndex(index, recordsCount),
                properties: { remoteServiceId: record.id },
            });
            map.addLayer(layer);
            layerMap.set(record.id, layer);
            signatureMap.set(record.id, signature);
            completeSwap();
            return;
        }

        // 已有图层集合：仅同步显隐 / 透明度 / zIndex（签名变化已在上方整体重建）
        (Array.isArray(entry) ? entry : [entry]).forEach((layer, splitIndex) => {
            if (layer.getVisible() !== record.visible) layer.setVisible(record.visible !== false);
            const opacity = Array.isArray(entry)
                ? effectiveRemoteSublayerOpacity(record, String(layer.get('rsvcSublayerId')))
                : Number.isFinite(record.opacity) ? record.opacity : 1;
            if (Math.abs((layer.getOpacity() ?? 1) - opacity) > 0.001) {
                layer.setOpacity(opacity);
            }
            const targetZIndex = Array.isArray(entry)
                ? splitZIndex(bandZIndex(index, recordsCount), splitIndex, entry.length)
                : bandZIndex(index, recordsCount);
            if (layer.getZIndex() !== targetZIndex) layer.setZIndex(targetZIndex);
        });
    }

    function reconcile(records: any) {
        const map = mapInstanceRef?.value;
        if (!map) return;

        const aliveIds = new Set(records.map((item: any) => item.id));
        for (const [id, entry] of layerMap) {
            if (!aliveIds.has(id)) disposeEntry(id, entry);
        }
        records.forEach((record: any, index: number) => {
            try {
                syncRecord(record, index, records.length);
                const entry = layerMap.get(record.id);
                if (entry) bindHealth(record, entry);
            } catch (error) { health.get(record.id)?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url }); }
        });
        reconcileLabels(records);
    }

    // 双 watch 生命周期：地图就绪补挂 + 注册表记录同步，dispose 时一并停止
    const stopWatches: any[] = [];
    // 地图就绪补挂：adapter 在 setup 阶段创建（早于 onMounted 中 new Map），
    // records watch 的首次执行必然 no-op；刷新页面后 localStorage 恢复的服务
    // 若无此回调将永远不会上图。地图实例就绪时主动补一次 reconcile。
    stopWatches.push(watch(mapInstanceRef, (map) => {
        if (map) reconcile(store.records.value || []);
    }));
    stopWatches.push(watch(
        () => store.records.value,
        (next) => reconcile(next || []),
        { deep: true, immediate: true },
    ));

    const adapter = {
        /** TOC「缩放到范围」：定位到服务声明的地理范围（入参为 serviceId，不含 rsvc: 前缀） */
        zoomTo(id: any) {
            const map = mapInstanceRef?.value;
            const record = store.getRemoteService(String(id || ''));
            if (!map || !record?.geographicBbox) return false;
            const view = map.getView();
            try {
                view.fit(transformExtent(record.geographicBbox, 'EPSG:4326', view.getProjection()), {
                    size: map.getSize?.(),
                    padding: [60, 60, 60, 60],
                    maxZoom: 18,
                    duration: 600,
                });
                return true;
            } catch {
                return false;
            }
        },
        dispose() {
            stopWatches.forEach((stop) => {
                if (typeof stop === 'function') stop();
            });
            stopWatches.length = 0;
            unregisterRsvcEngineApi('ol');
            unregisterImportPort();
            health.forEach((handle) => handle.dispose()); health.clear(); healthEntries.clear();
            const map = mapInstanceRef?.value;
            if (!map) return;
            for (const [id, entry] of layerMap) disposeEntry(id, entry);
            layerMap.clear();
            signatureMap.clear();
            for (const item of labels.values()) {
                item._disposePresentation?.();
                if (item.labelLayer) map.removeLayer(item.labelLayer);
            }
            labels.clear();
        },
    };

    // 注册引擎定位 API：TOC「缩放至图层」经 rsvcEngineApi 分发到本适配器
    registerRsvcEngineApi('ol', { zoomTo: (id) => adapter.zoomTo(id) });
    return adapter;
}
