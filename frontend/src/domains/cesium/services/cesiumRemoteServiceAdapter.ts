/**
 * cesiumRemoteServiceAdapter.js
 * 在线服务注册表 → Cesium ImageryLayer 渲染适配器（与 OL 适配器同构）。
 *
 * 职责：watch 注册表 records，双向同步：
 * - 新增 → 按类型构建 Provider（WMS / WMTS 多子层 / ArcGIS 切片 / ArcGIS 动态 export）
 * - 更新 → 同步 show / alpha；渲染签名变化时重建 Provider
 * - 删除 → viewer.imageryLayers.remove
 * 叠放顺序：records 数组顺序即服务间叠放次序，整体位于当前底图之上。
 */

import { watch } from 'vue';
import { frameRectangle } from '../composables/camera/blenderFrameCamera';
import { registerRemoteServiceImportPort, type StagedRemoteService } from '@common/basemap/remoteServiceImport';
import { registerLayerHealth, normalizeImportError, type ImportContext } from '@common/data-import/pipeline';
import type { LayerHealthHandle } from '@common/data-import/pipeline/layerHealth';
import {
    useRemoteServices,
    effectiveRemoteSublayerOpacity,
    computeLayersParam,
    hasRenderableRemoteServiceContent,
    remoteServiceRecordForSublayer,
    renderSignature,
    usesPerSublayerRequests,
    visualOrderedSublayerIds,
    registerRsvcEngineApi,
    unregisterRsvcEngineApi,
    setRemoteServiceLabelVisible,
    type RemoteServiceRecord,
} from '@common/basemap/remoteServices';
import { buildArcgisExportTemplate } from '@common/basemap/wmsService';
import { createStyleDocument, mergePresentation, refreshPresentation, registerPresentationPort, type StyleDocument } from '@common/portrayal';
import { stripTrailingSlash } from '@/config/publicRuntime';
import { createCesiumLayerLabel } from './portrayal/cesiumLayerLabel';
import { isViewerAlive } from '../utils/viewerGuard';

const MERCATOR_HALF = 20037508.342789244;
// 容量上限由 zIndexBands 在线服务子带（100~149）约束，Cesium 侧无 zIndex 限制

/** bbox 占位符数值计算（北起 y） */
function bboxParts(z: number, x: number, y: number) {
    const extentSize = (2 * MERCATOR_HALF) / 2 ** z;
    const minx = -MERCATOR_HALF + x * extentSize;
    const maxx = minx + extentSize;
    const maxy = MERCATOR_HALF - y * extentSize;
    return { minx, miny: maxy - extentSize, maxx, maxy };
}

/** 记录 → 渲染签名：任一要素变化即重建 Provider（共享实现，见 remoteServices.ts） */

function buildProvider(Cesium: any, record: RemoteServiceRecord) {
    const endpoint = stripTrailingSlash(record.endpoint);
    const layersParam = computeLayersParam(record);

    // 标准 XYZ 瓦片（含 ArcGIS 行序 zyx 与 TMS 南起 y 反算）
    if (record.kind === 'xyz') {
        // UrlTemplateImageryProvider 按 {x}/{y} 具名 token 替换、与出现顺序无关，
        // zyx 模板 {z}/{y}/{x} 原样传入即可正确出图，禁止做占位符换位
        const rawUrl = String(record.url || endpoint || '');
        const scheme = record.yScheme || 'zxy';
        // Cesium 原生 token 是 {y}；把标准 TMS 的 {-y} 归一后由 customTags 做南起 Y 反算
        const url = scheme === 'tms' ? rawUrl.replace(/\{-y\}/gi, '{y}') : rawUrl;
        // tms：南起 y 反算经 customTags 覆盖 {y} token
        const tmsOptions = scheme === 'tms'
            ? { customTags: { y: (_tile: any, _x: number, y: number, level: number) => 2 ** level - 1 - Number(y) } }
            : {};
        return new Cesium.UrlTemplateImageryProvider({
            url,
            tilingScheme: new Cesium.WebMercatorTilingScheme(),
            maximumLevel: Number.isFinite(record.maxLevel) ? Number(record.maxLevel) : 22,
            enablePickFeatures: false,
            ...tmsOptions,
        });
    }

    // WMTS 1.0.0（Cesium 原生 Provider）；KVP GetTile 参数按 OGC 占位符显式构造。
    if (record.kind === 'wmts') {
        if (typeof Cesium.WebMapTileServiceImageryProvider !== 'function') return null;
        // V3.7.17：端点可能已带 token/key 等查询参数，必须用 & 追加，否则第二个 ? 会被吞进鉴权值。
        const querySeparator = endpoint.includes('?') ? '&' : '?';
        const wmtsUrl = /\{tilematrix\}/i.test(endpoint)
            ? endpoint
            : `${endpoint}${querySeparator}SERVICE=WMTS&REQUEST=GetTile&VERSION=${encodeURIComponent(String(record.version || '1.0.0'))}`
                + `&LAYER=${encodeURIComponent(layersParam)}&STYLE=${encodeURIComponent(String(record.style || 'default'))}`
                + `&TILEMATRIXSET=${encodeURIComponent(String(record.matrixSet || 'EPSG:3857'))}`
                + `&FORMAT=${encodeURIComponent(String(record.format || 'image/png'))}`
                + '&TILEMATRIX={TileMatrix}&TILEROW={TileRow}&TILECOL={TileCol}';
        return new Cesium.WebMapTileServiceImageryProvider({
            url: wmtsUrl,
            layer: layersParam,
            style: record.style || 'default',
            format: record.format || 'image/png',
            tileMatrixSetID: record.matrixSet || 'EPSG:3857',
            tilingScheme: new Cesium.WebMercatorTilingScheme(),
            maximumLevel: Number.isFinite(record.maxLevel) ? Number(record.maxLevel) : 22,
        });
    }

    // 标准 WMS
    if (record.kind === 'wms') {
        if (typeof Cesium.WebMapServiceImageryProvider !== 'function') return null;
        const version = String(record.version || '1.1.1');
        const parameters = {
            service: 'WMS',
            version,
            request: 'GetMap',
            styles: String((record as any).styles || ''),
            format: record.format || 'image/png',
            transparent: true,
            [version.startsWith('1.3') ? 'crs' : 'srs']: record.srs || 'EPSG:3857',
        };
        const geographic = /^(EPSG:)?(4326|4269|4258)$|^CRS:?84$/i.test(String(record.srs || ''));
        const tilingScheme = geographic && typeof Cesium.GeographicTilingScheme === 'function'
            ? new Cesium.GeographicTilingScheme()
            : new Cesium.WebMercatorTilingScheme();
        return new Cesium.WebMapServiceImageryProvider({
            url: endpoint,
            layers: layersParam,
            parameters,
            tilingScheme,
            enablePickFeatures: false,
        });
    }

    // ArcGIS 切片缓存
    if (record.tileMode === 'tiles') {
        return new Cesium.UrlTemplateImageryProvider({
            url: `${endpoint}/tile/{z}/{y}/{x}`,
            tilingScheme: new Cesium.WebMercatorTilingScheme(),
            maximumLevel: Number.isFinite(record.maxLevel) ? Number(record.maxLevel) : 24,
            enablePickFeatures: false,
        });
    }

    // ArcGIS 动态 export（拆分渲染时 sublayerId 非空：单子图层独立请求）
    const bareIds = layersParam.replace(/^show:/, '');
    const template = buildArcgisExportTemplate(
        { endpoint, format: record.format },
        bareIds,
    );
    return new Cesium.UrlTemplateImageryProvider({
        url: template,
        customTags: {
            minx: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).minx.toFixed(2),
            miny: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).miny.toFixed(2),
            maxx: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).maxx.toFixed(2),
            maxy: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).maxy.toFixed(2),
            w: () => '256',
            h: () => '256',
        },
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        maximumLevel: 24,
        enablePickFeatures: false,
    });
}

/** 单条 arcgis 动态子图层 → 独立 export Provider（每子图层一个请求） */
function buildSublayerProvider(Cesium: any, record: RemoteServiceRecord, sublayerId: string) {
    const template = buildArcgisExportTemplate(
        { endpoint: stripTrailingSlash(record.endpoint), format: record.format },
        sublayerId,
    );
    return new Cesium.UrlTemplateImageryProvider({
        url: template,
        customTags: {
            minx: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).minx.toFixed(2),
            miny: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).miny.toFixed(2),
            maxx: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).maxx.toFixed(2),
            maxy: (_: any, x: number, y: number, z: number) => bboxParts(z, x, y).maxy.toFixed(2),
            w: () => '256',
            h: () => '256',
        },
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        maximumLevel: 24,
        enablePickFeatures: false,
    });
}

export interface CesiumRemoteServiceAdapterDeps {
    getViewer: () => any;
    getCesium: () => any;
}

interface RemoteLayerHandleEntry {
    layers: any[];
    signature: string;
    split: boolean;
}

export function createCesiumRemoteServiceAdapter({ getViewer, getCesium }: CesiumRemoteServiceAdapterDeps) {
    const store = useRemoteServices();
    // recordId → { layers, signature, split }（单层为单元素数组，拆分渲染为子图层数组）
    const layerHandles = new Map<string, RemoteLayerHandleEntry>();
    const sublayerByHandle = new WeakMap<object, string>();
    let labelViewer: any;
    let labels: ReturnType<typeof createCesiumLayerLabel> | undefined;
    const labelIds = new Set<string>();
    const labelDocuments = new Map<string, StyleDocument>();
    const labelPorts = new Map<string, () => void>();
    const labelContexts = new Map<string, { id: string; name: string; visible: boolean; enabled: boolean; source: { entity: object; rectangle?: any } }>();

    const health = new Map<string, LayerHealthHandle>();
    const healthEntries = new Map<string, RemoteLayerHandleEntry>();

    /** Provider运行期失败归属于服务修订，卸载或替换后旧回调失效。 */
    function bindHealth(record: RemoteServiceRecord, entry: RemoteLayerHandleEntry): void {
        if (healthEntries.get(record.id) === entry) return;
        const removers: Array<() => void> = [];
        const handle = registerLayerHealth({ ownerId: `cesium:rsvc:${record.id}`, sceneId: 'cesium-main', engine: 'cesium',
            sourceRevision: entry.signature, displayName: record.title,
            dispose: () => removers.splice(0).forEach((remove) => remove()) });
        for (const layer of entry.layers) {
            const provider = layer.imageryProvider || layer.provider;
            const remove = provider?.errorEvent?.addEventListener?.((error: unknown) =>
                handle.report({ ...normalizeImportError(error), severity: 'error', resource: record.url }));
            if (typeof remove === 'function') removers.push(remove);
        }
        health.set(record.id, handle); healthEntries.set(record.id, entry);
    }

    /** 构造全部Provider后才发布，更新失败可恢复旧集合。 */
    async function stageRemoteService(record: RemoteServiceRecord, context: ImportContext): Promise<StagedRemoteService> {
        const viewer = getViewer?.(); const C = getCesium?.();
        if (!viewer?.imageryLayers || !C) throw Object.assign(new Error('三维地图尚未就绪'), { code: 'ENGINE_NOT_READY' });
        if (record.kind === 'vector-tile') throw Object.assign(new Error('三维视图不支持矢量瓦片'), { code: 'UNSUPPORTED_FORMAT' });
        const previous = layerHandles.get(record.id);
        const providers: Array<{ provider: any; id: string }> = [];
        const created: any[] = [];
        let published = false; let finished = false;
        const entry: RemoteLayerHandleEntry = { layers: created, signature: renderSignature(record), split: usesPerSublayerRequests(record) };
        const assertCurrent = () => { context.assertCurrent(); if (getViewer?.() !== viewer) throw Object.assign(new Error('三维场景已切换'), { code: 'SCENE_CHANGED' }); };
        const rollback = () => {
            if (finished) return;
            if (published && layerHandles.get(record.id) === entry) {
                if (previous) layerHandles.set(record.id, previous); else layerHandles.delete(record.id);
            }
            if (isViewerAlive(viewer)) {
                for (const layer of created) {
                    try { viewer.imageryLayers.remove(layer, true); } catch { /* ignore */ }
                }
            }
            for (const item of providers) if (!created.some((layer) => (layer.imageryProvider || layer.provider) === item.provider)) item.provider.destroy?.();
            finished = true;
        };
        context.defer(rollback);
        if (hasRenderableRemoteServiceContent(record)) {
            const ids = entry.split ? [...visualOrderedSublayerIds(record)].reverse() : [''];
            for (const id of ids) {
                const subRecord = id ? remoteServiceRecordForSublayer(record, id) : record;
                const provider = id && record.kind === 'arcgis' ? buildSublayerProvider(C, record, id) : buildProvider(C, subRecord);
                if (!provider) throw Object.assign(new Error('在线服务Provider不可用'), { code: 'PROVIDER_UNAVAILABLE' });
                providers.push({ provider, id });
            }
        }
        assertCurrent();
        return {
            publish() {
                assertCurrent(); published = true; layerHandles.set(record.id, entry);
                for (const item of providers) {
                    const layer = viewer.imageryLayers.addImageryProvider(item.provider);
                    created.push(layer); layer.show = record.visible !== false;
                    layer.alpha = item.id ? effectiveRemoteSublayerOpacity(record, item.id) : record.opacity;
                    if (item.id) sublayerByHandle.set(layer, item.id);
                }
            },
            rollback,
            finalize() {
                if (finished) return; finished = true;
                try {
                    if (isViewerAlive(viewer)) {
                        for (const layer of previous?.layers || []) {
                            try { viewer.imageryLayers.remove(layer, true); } catch { /* ignore */ }
                        }
                    }
                }
                finally { bindHealth(record, entry); }
                viewer.scene?.requestRender?.();
            },
        };
    }
    const unregisterImportPort = registerRemoteServiceImportPort({ engine: 'cesium', stage: stageRemoteService });

    function syncLabels(records: RemoteServiceRecord[]) {
        const viewer = getViewer?.(); const C = getCesium?.();
        if (!viewer?.entities || !C?.Entity || !C?.CallbackPositionProperty) return;
        if (!labels || labelViewer !== viewer) { labels?.dispose(); labels = createCesiumLayerLabel(C, viewer); labelViewer = viewer; }
        const nextIds = new Set<string>();
        const nextPorts = new Set<string>();
        for (const record of records) {
            if (record.kind === 'vector-tile') continue;
            const rectangle = record.geographicBbox ? C.Rectangle.fromDegrees(...record.geographicBbox) : undefined;
            const source = { entity: {}, rectangle };
            const candidates = [{ key: '', name: record.title, enabled: record.labelVisible === true },
                ...(record.sublayers || []).map((sub) => ({ key: sub.name, name: sub.label || sub.title || sub.name,
                    enabled: record.sublayerLabelVisibilities?.[sub.name] === true }))];
            const selected = new Set(visualOrderedSublayerIds(record));
            for (const candidate of candidates) {
                const id = `rsvc:${record.id}:annotation:${encodeURIComponent(candidate.key)}`;
                const layerId = `rsvc:${record.id}${candidate.key ? `:L:${encodeURIComponent(candidate.key)}` : ''}`;
                nextPorts.add(layerId);
                const previousEnabled = labelContexts.get(layerId)?.enabled;
                labelContexts.set(layerId, { id, name: candidate.name, visible: record.visible !== false && (!candidate.key || selected.has(candidate.key)), enabled: candidate.enabled, source });
                const readDocument = () => mergePresentation(labelDocuments.get(layerId) || createStyleDocument(), { label: { enabled: candidate.enabled } });
                if (!labelPorts.has(layerId)) labelPorts.set(layerId, registerPresentationPort({
                    target: { sceneId: 'cesium-main', engine: 'cesium', layerId },
                    capabilities: { renderer: 'remote', symbol: { support: 'unsupported', reason: '服务外观由服务端渲染，客户端只管理标注。' }, label: { support: 'native' },
                        linePlacement: { support: 'unsupported', reason: '在线服务使用单点标注。' }, declutter: { support: 'native' },
                        fillPattern: { support: 'unsupported' }, rules: { support: 'unsupported', reason: '服务未暴露客户端矢量要素。' }, fields: [] },
                    exists: () => labelContexts.has(layerId), read: () => mergePresentation(labelDocuments.get(layerId) || createStyleDocument(), { label: { enabled: labelContexts.get(layerId)?.enabled === true } }),
                    apply: (document, context) => {
                        const current = labelContexts.get(layerId);
                        const currentViewer = getViewer?.();
                        if (!current || !currentViewer) return false;
                        if (!context.preview) labelDocuments.set(layerId, document);
                        const enabled = document.label.enabled ?? current.enabled;
                        if (!context.preview) {
                            // 元数据回声不能在表达事务尚未完成时刷新revision，避免TARGET_STALE。
                            current.enabled = enabled;
                            setRemoteServiceLabelVisible(record.id, enabled, candidate.key);
                        }
                        labels!.apply(id, current.name, current.visible, document, current.source);
                        if (enabled) labelIds.add(id);
                        currentViewer.scene?.requestRender?.();
                        return true;
                    },
                }));
                if (previousEnabled !== undefined && previousEnabled !== candidate.enabled) {
                    refreshPresentation({ sceneId: 'cesium-main', engine: 'cesium', layerId }, readDocument());
                }
                if (!candidate.enabled && !labelDocuments.has(layerId)) continue;
                nextIds.add(id);
                labels.apply(id, candidate.name, record.visible !== false && (!candidate.key || selected.has(candidate.key)),
                    readDocument(), source);
            }
        }
        for (const id of labelIds) if (!nextIds.has(id)) labels.remove(id);
        for (const [id, dispose] of labelPorts) if (!nextPorts.has(id)) { dispose(); labelPorts.delete(id); labelDocuments.delete(id); labelContexts.delete(id); }
        labelIds.clear(); nextIds.forEach((id) => labelIds.add(id));
        viewer.scene?.requestRender?.();
    }

    /** 拆分渲染：每个勾选子图层一条 ImageryLayer，叠放次序由 imageryLayers 层序表达 */
    function createSplitEntry(Cesium: any, record: RemoteServiceRecord) {
        const viewer = getViewer?.();
        const orderedIds = visualOrderedSublayerIds(record);
        if (!viewer?.imageryLayers || !orderedIds.length) return [];
        // 视觉序 0（最上）最后 add → Cesium 后加者在上
        const orderedBottomFirst = [...orderedIds].reverse();
        const created: any[] = [];
        for (const subId of orderedBottomFirst) {
            let provider;
            try {
                provider = record.kind === 'wmts' || record.kind === 'wms'
                    ? buildProvider(Cesium, remoteServiceRecordForSublayer(record, subId))
                    : buildSublayerProvider(Cesium, record, subId);
            } catch (error) {
                for (const layer of created) viewer.imageryLayers.remove(layer, true);
                throw error;
            }
            if (!provider) { for (const layer of created) viewer.imageryLayers.remove(layer, true); throw new Error('在线服务Provider不可用'); }
            const imageryLayer = viewer.imageryLayers.addImageryProvider(provider);
            imageryLayer.show = record.visible !== false;
            imageryLayer.alpha = effectiveRemoteSublayerOpacity(record, subId);
            sublayerByHandle.set(imageryLayer, subId);
            created.push(imageryLayer);
        }
        return created;
    }

    function syncRecord(record: RemoteServiceRecord) {
        // 矢量瓦片（MVT/PBF）仅 OL 端支持，Cesium 无对应 ImageryProvider —— 显式跳过，
        // 防止落入下方 ArcGIS export 兜底分支拼出错误 URL。
        if (record.kind === 'vector-tile') return;
        const viewer = getViewer?.();
        const Cesium = getCesium?.();
        if (!viewer?.imageryLayers || !Cesium) return;

        let entry = layerHandles.get(record.id);
        const signature = renderSignature(record);
        const isSplit = usesPerSublayerRequests(record);

        // 隐藏或空子层选择时移除 Provider，避免只改 show 而继续保留下载与缓存
        if (!hasRenderableRemoteServiceContent(record)) {
            if (entry) {
                for (const layer of entry.layers) viewer.imageryLayers.remove(layer, true);
                layerHandles.delete(record.id);
                health.get(record.id)?.dispose(); health.delete(record.id); healthEntries.delete(record.id);
            }
            return;
        }

        const previous = entry && (entry.signature !== signature || entry.split !== isSplit) ? entry : undefined;
        if (previous) entry = undefined;

        if (!entry) {
            let layers;
            if (isSplit) {
                layers = createSplitEntry(Cesium, record);
                if (!layers.length) return;
            } else {
                let provider;
                try {
                    provider = buildProvider(Cesium, record);
                } catch (error) {
                    if (!health.has(record.id)) bindHealth(record, { layers: [], signature, split: isSplit });
                    health.get(record.id)?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url });
                    return;
                }
                if (!provider) return;
                const imageryLayer = viewer.imageryLayers.addImageryProvider(provider);
                imageryLayer.show = record.visible !== false;
                imageryLayer.alpha = Number.isFinite(record.opacity) ? record.opacity : 1;
                layers = [imageryLayer];
            }
            layerHandles.set(record.id, { layers, signature, split: isSplit });
            for (const oldLayer of previous?.layers || []) viewer.imageryLayers.remove(oldLayer, true);
            return;
        }

        for (const layer of entry.layers) {
            layer.show = record.visible !== false;
            const name = sublayerByHandle.get(layer);
            layer.alpha = name === undefined ? (Number.isFinite(record.opacity) ? record.opacity : 1)
                : effectiveRemoteSublayerOpacity(record, name);
        }
    }

    /**
     * 按记录数组顺序整体重排：尾→头逐个 raiseToTop，列表头部（TOC 上方）最后置顶 = 视觉上层，
     * 与 OL 端 zIndex 反向映射及用户图层/子图层排序惯例一致。
     * 拆分条目整组连续搬运，组内视觉次序保持不变。
     */
    function restack(records: RemoteServiceRecord[]) {
        const viewer = getViewer?.();
        if (!viewer?.imageryLayers) return;
        for (let i = records.length - 1; i >= 0; i--) {
            const entry = layerHandles.get(records[i].id);
            if (!entry) continue;
            // 组内自底向上逐个 raiseToTop，整组相对次序不变且位于当前最顶
            for (let j = 0; j < entry.layers.length; j++) {
                viewer.imageryLayers.raiseToTop(entry.layers[j]);
            }
        }
    }

    function reconcile(records: RemoteServiceRecord[]) {
        const viewer = getViewer?.();
        if (!viewer?.imageryLayers) return;

        const aliveIds = new Set(records.map((item) => item.id));
        for (const [id, entry] of layerHandles) {
            if (!aliveIds.has(id)) {
                for (const layer of entry.layers) {
                    viewer.imageryLayers.remove(layer, true);
                }
                layerHandles.delete(id);
                health.get(id)?.dispose(); health.delete(id); healthEntries.delete(id);
            }
        }
        records.forEach((record) => {
            try { syncRecord(record); const entry = layerHandles.get(record.id); if (entry) bindHealth(record, entry); }
            catch (error) { if (!health.has(record.id)) bindHealth(record, { layers: [], signature: renderSignature(record), split: false }); health.get(record.id)?.report({ ...normalizeImportError(error), severity: 'error', resource: record.url }); }
        });
        syncLabels(records);
        restack(records);
    }

    // 浅层摘要监听：移除 { deep: true }，仅显隐/透明度变更时增量更新对应 ImageryLayer，跳过 restack(raiseToTop) 与 syncLabels
    let lastOrderKey = '';
    const recordMetaMap = new Map<string, { visible: boolean; opacity: number; subOpacitySig: string; renderSig: string; labelSig: string; renderable: boolean }>();
    const snapshotRecordMeta = (record: RemoteServiceRecord) => ({
        visible: record.visible !== false,
        opacity: Number.isFinite(record.opacity) ? record.opacity : 1,
        subOpacitySig: record.sublayerOpacities ? JSON.stringify(record.sublayerOpacities) : '',
        renderSig: renderSignature(record),
        labelSig: `${record.labelVisible === true}|${record.title || ''}|${record.layerLabel || ''}|${(record.sublayers || []).map((s: any) => `${s.name}:${s.label || s.title || ''}`).join(',')}|${record.sublayerLabelVisibilities ? JSON.stringify(record.sublayerLabelVisibilities) : ''}`,
        renderable: hasRenderableRemoteServiceContent(record),
    });
    const buildRecordsDigest = (records: RemoteServiceRecord[]) =>
        records.map((r) => {
            const m = snapshotRecordMeta(r);
            return `${r.id}:${m.visible ? 1 : 0}:${m.opacity}:${m.subOpacitySig}:${m.renderSig}:${m.labelSig}:${m.renderable ? 1 : 0}`;
        }).join('||');
    const applyRecordsChange = (records: RemoteServiceRecord[]) => {
        const orderKey = records.map((r) => r.id).join('|');
        let needsFullReconcile = orderKey !== lastOrderKey || recordMetaMap.size !== records.length;
        const visualChanged: RemoteServiceRecord[] = [];
        const nextMap = new Map<string, ReturnType<typeof snapshotRecordMeta>>();
        for (const record of records) {
            const meta = snapshotRecordMeta(record);
            nextMap.set(record.id, meta);
            const prev = recordMetaMap.get(record.id);
            if (!prev || prev.renderSig !== meta.renderSig || prev.labelSig !== meta.labelSig || prev.renderable !== meta.renderable) {
                needsFullReconcile = true;
            } else if (prev.visible !== meta.visible || prev.opacity !== meta.opacity || prev.subOpacitySig !== meta.subOpacitySig) {
                visualChanged.push(record);
            }
        }
        lastOrderKey = orderKey;
        recordMetaMap.clear();
        nextMap.forEach((v, k) => recordMetaMap.set(k, v));
        if (!needsFullReconcile) {
            const viewer = getViewer?.();
            if (!viewer?.imageryLayers) return;
            for (const record of visualChanged) {
                const entry = layerHandles.get(record.id);
                if (!entry) {
                    reconcile(records);
                    return;
                }
                for (const layer of entry.layers) {
                    layer.show = record.visible !== false;
                    const name = sublayerByHandle.get(layer);
                    layer.alpha = name === undefined ? (Number.isFinite(record.opacity) ? record.opacity : 1)
                        : effectiveRemoteSublayerOpacity(record, name);
                }
            }
            if (visualChanged.length) viewer.scene?.requestRender?.();
            return;
        }
        reconcile(records);
    };

    let stopWatch: any = null;
    stopWatch = watch(
        () => buildRecordsDigest(store.records.value || []),
        () => applyRecordsChange(store.records.value || []),
        { immediate: true },
    );

    // viewer 就绪自愈：适配器可能在 viewer 创建前挂载（如引擎切换时序），
    // 直接执行一次 reconcile，并在外部重新创建适配器时自然对齐（避免死 non-reactive watch）。
    if (isViewerAlive(getViewer?.()) && getViewer?.()?.imageryLayers) {
        const records = store.records.value || [];
        lastOrderKey = records.map((r) => r.id).join('|');
        recordMetaMap.clear();
        records.forEach((r) => recordMetaMap.set(r.id, snapshotRecordMeta(r)));
        reconcile(records);
    }

    const adapter = {
        zoomTo(id: string | number) {
            return this.flyTo(id);
        },
        flyTo(id: string | number) {
            const viewer = getViewer?.();
            const Cesium = getCesium?.();
            const record = store.getRemoteService(String(id || '').replace('rsvc:', ''));
            if (!isViewerAlive(viewer) || !viewer?.camera || !Cesium?.Rectangle?.fromDegrees || !record?.geographicBbox) return false;
            const [w, s, e, n] = record.geographicBbox;
            return frameRectangle(viewer, Cesium, Cesium.Rectangle.fromDegrees(w, s, e, n), { duration: 1.2 });
        },
        dispose() {
            if (typeof stopWatch === 'function') stopWatch();
            unregisterRsvcEngineApi('cesium');
            unregisterImportPort();
            health.forEach((handle) => handle.dispose()); health.clear(); healthEntries.clear();
            const viewer = getViewer?.();
            if (isViewerAlive(viewer) && viewer?.imageryLayers) {
                for (const [, entry] of layerHandles) {
                    for (const layer of entry.layers) {
                        try {
                            viewer.imageryLayers.remove(layer, true);
                        } catch {
                            /* ignore */
                        }
                    }
                }
            }
            layerHandles.clear();
            labels?.dispose(); labelIds.clear();
            labelPorts.forEach((dispose) => dispose()); labelPorts.clear(); labelDocuments.clear(); labelContexts.clear();
        },
    };

    registerRsvcEngineApi('cesium', { zoomTo: (id) => adapter.zoomTo(id) });
    return adapter;
}
