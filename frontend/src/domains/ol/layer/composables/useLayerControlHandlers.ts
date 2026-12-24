/**
 * 图层控制面板事件处理库（Phase 21 - 性能优化版）
 *
 * 主要改进：
 * 1. 引入 AbortController 机制阻断无用的底图切片请求
 * 2. 优化并发槽位释放，解决国外底图加载导致的“卡死”问题
 */
import { watch } from 'vue';
import { executeImport, type ImportContext } from '@common/data-import/pipeline';
import { importRemoteService } from '@common/basemap/remoteServiceImport';
import { abortTileSourceRequests, buildRequestProxyUrl, looksLikeVectorTileUrl } from '@ol/tile-source/index';
import { ensureWmsServiceInfo, queryCandidateAtPoint } from '@common/basemap/wmsService';
import { composeIdentifyHeading } from '@common/basemap/identifyPresentation';
import { getQuerySource } from '@common/data-protocol/querySource';
import { detectTileYScheme, ensureWmtsServiceInfo } from '@common/basemap/xyzWmtsCapabilities';
import {
    useRemoteServices,
    commitRemoteServiceRecord,
    renderOrderedIds,
} from '@common/basemap/remoteServices';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import { samplePixelRadius } from '@common/compass/services/compassCanvasStyle';
import { fromLonLat, get as getProjection, transformExtent, toLonLat } from 'ol/proj';
import { unByKey } from 'ol/Observable';

/**
 * 判定本次地图点击是否已由罗盘消费，避免「点罗盘宫位 / 放置罗盘」同时触发地图属性查询。
 * - 放置模式：任意点击都用于罗盘定位，全部让路
 * - Vector：仅点击落在罗盘圆周内时让路，圆外仍可正常点查
 * - HUD：仅点击落在屏幕中央 HUD 占位内时让路
 */
export function shouldSkipIdentifyForCompass(map: any, evt: any): boolean {
    const compass = useCompassStore();
    if (!compass.enabled) return false;

    if (compass.placementMode) return true;

    if (compass.mode === 'hud') {
        const size = map?.getSize?.();
        const pixel = evt?.pixel;
        if (!Array.isArray(size) || size.length < 2 || !Array.isArray(pixel)) return true;
        const half = Number(compass.hudSizePx || 340) / 2 + 16;
        return Math.hypot(pixel[0] - size[0] / 2, pixel[1] - size[1] / 2) <= half;
    }

    if (compass.mode !== 'vector' || !compass.hasValidPosition) return false;

    const pixel = evt?.pixel;
    if (!Array.isArray(pixel)) return false;
    const projection = map?.getView?.()?.getProjection?.();
    const centerCoord = fromLonLat(
        [Number(compass.position.lng), Number(compass.position.lat)],
        projection,
    ) as [number, number];
    const centerPixel = map?.getPixelFromCoordinate?.(centerCoord);
    if (!Array.isArray(centerPixel)) return false;
    const radiusPx = samplePixelRadius(map, centerCoord, Number(compass.physicalRadiusMeters));
    if (!Number.isFinite(radiusPx)) return false;
    return Math.hypot(pixel[0] - centerPixel[0], pixel[1] - centerPixel[1]) <= radiusPx;
}

/** 图层控制处理器装配依赖（由 HomeView/图层树宿主注入） */
export interface LayerControlHandlersOptions {
    selectedLayerRef?: any;
    customMapUrlRef?: any;
    customMapStyleUrlRef?: any;
    layerListRef?: any;
    layerInstances?: any;
    refreshLayersState?: any;
    createAutoTileSourceFromUrl?: any;
    message?: any;
    mapInstanceRef?: any;
    emitBaseLayersChange?: any;
    /** 在线服务点查命中回调：({ title, attributes }) → HomeView 属性信息面板 */
    onIdentifyResult?: any;
    /** 抑制点查判定（绘制/测量/编辑/取点/关闭属性查询时返回 true） */
    shouldSuppressIdentify?: () => boolean;
    /** 属性查询开关 ref */
    isAttributeQueryEnabledRef?: any;
}

/** loadCustomMap 的参数载荷 */
export interface OgcServiceOptions {
    serviceType?: string;
    styles?: string;
    version?: string;
    crs?: string;
    infoFormat?: string;
    matrixSet?: string;
    format?: string;
    style?: string;
    yScheme?: 'zxy' | 'zyx' | 'tms';
}

export interface LoadCustomMapPayload {
    url?: string;
    wmsLayers?: string;
    customMapStyleUrl?: string;
    ogcOptions?: OgcServiceOptions;
}

/** handleLayerChange 的参数载荷 */
export interface LayerChangePayload {
    layerId?: string;
    customUrl?: string;
    customMapStyleUrl?: string;
    source?: string;
    wmsLayers?: string;
    ogcOptions?: OgcServiceOptions;
}

/** handleLayerOrderUpdate 的参数载荷 */
export interface LayerOrderUpdatePayload {
    type: 'reorder' | 'visibility' | 'opacity';
    dragIndex?: number;
    dropIndex?: number;
    layerId?: string;
    visible?: boolean;
    opacity?: number;
}

/** 同一在线服务地址的重复提交在此窗口内视为同一次加载（见 loadCustomMap）。 */
const CUSTOM_LOAD_DEDUPE_MS = 1500;
/** 在线服务端点探测超时；超时按「可达」处理，避免误杀慢速服务。 */
const SERVICE_PROBE_TIMEOUT_MS = 5000;

export function createLayerControlHandlers({
    selectedLayerRef,
    customMapUrlRef,
    customMapStyleUrlRef,
    layerListRef,
    layerInstances,
    refreshLayersState,
    createAutoTileSourceFromUrl,
    mapInstanceRef,
    emitBaseLayersChange,
    /** 在线服务点查命中回调：({ title, attributes }) → HomeView 属性信息面板 */
    onIdentifyResult,
    shouldSuppressIdentify,
    isAttributeQueryEnabledRef,
} = {} as LayerControlHandlersOptions) {
    /**
     * 【关键改动 1】：内部助手函数
     * 作用：在物理层面掐断指定图层正在进行的 HTTP 请求[cite: 2]
     */
    function stopLayerNetworkRequests(layerId: any) {
        if (!layerId || !layerInstances) return;
        const layer = layerInstances[layerId];
        const source = layer?.getSource?.();
        if (source) {
            // 立即停止所有 pending 的 fetch 请求，释放浏览器 6 个并发槽位[cite: 2]
            abortTileSourceRequests(source);
        }
    }

    // ========== 在线服务要素点查（结果上报 HomeView 属性信息面板，与上传图层共用同一 UI） ==========
    let arcgisIdentifyInfo: any = null; // 自定义底图流程的可查询服务（兼容保留）
    let identifyClickKey: any = null; // singleclick 监听句柄
    let identifyBoundMap: any = null;
    const remoteStore = useRemoteServices();
    // 在线服务加载去重状态：进行中的任务与近期成功结果（见 loadCustomMap）
    let inFlightCustomLoad: { key: string; promise: Promise<any> } | null = null;
    const recentCustomLoads = new Map<string, { at: number; result: any }>();

    /**
     * 收集可查询候选：自定义底图服务 + 注册表中可见且开放 Query 的全部服务。
     * 每个勾选的子图层展开为独立候选（精确 top:单层），并按视觉叠放序
     * （renderOrderedIds：头部=最上层）排序 —— 点击命中的第一组即用户看到的最上层要素。
     */
    function collectIdentifyCandidates() {
        const candidates = [];
        if (arcgisIdentifyInfo && selectedLayerRef?.value === 'custom') {
            candidates.push({ serviceTitle: arcgisIdentifyInfo.title || '自定义服务', info: arcgisIdentifyInfo });
        }
        for (const record of remoteStore.records.value) {
            if (!record.visible || !record.queryable) continue;
            if (record.kind === 'wms') {
                candidates.push({
                    serviceTitle: record.title || record.url,
                    info: { ...record, wms: true },
                });
                continue;
            }
            if (record.kind !== 'arcgis') continue;
            for (const name of renderOrderedIds(record)) {
                candidates.push({
                    serviceTitle: record.title || record.url,
                    info: { ...record, arcgis: true },
                    subLayerName: name,
                });
            }
        }
        return candidates;
    }

    // 点查序号：连续点击时仅最后一次点击允许上报，防止慢请求过期回填
    let identifySeq = 0;

    async function handleMapIdentify(evt: any) {
        if (isAttributeQueryEnabledRef && !isAttributeQueryEnabledRef.value) return;
        if (shouldSuppressIdentify?.()) return;
        if (shouldSkipIdentifyForCompass(mapInstanceRef?.value, evt)) return;
        const candidates = collectIdentifyCandidates();
        if (!candidates.length) return;
        const map = mapInstanceRef?.value;
        if (!map || !evt?.coordinate) return;

        const view = map.getView();
        const size = map.getSize();
        if (!size?.[0]) return;
        const lonLat = toLonLat(evt.coordinate, view.getProjection());
        let extentDeg: any[] = [];
        try {
            extentDeg = transformExtent(view.calculateExtent(size), view.getProjection(), 'EPSG:4326');
        } catch {
            /* 投影转换失败时留空 —— 仅 identify 回退路径消费 */
        }

        const seq = ++identifySeq;

        // 并发查询全部候选，统一归一化为 { candidate, hits:[{layerName,attributes}] }
        // 请求通道带硬超时 + 后端代理兜底（见 wmsService.requestServiceJson），
        // 保证 Promise 必然落地。
        const settled = await Promise.allSettled(
            candidates.map((candidate) =>
                queryCandidateAtPoint(
                    candidate,
                    lonLat as [number, number],
                    { extent: extentDeg, width: size[0], height: size[1] },
                    { buildProxyUrl: buildRequestProxyUrl },
                ),
            ),
        );

        // 过期响应（期间用户又点击了别处）直接丢弃
        if (seq !== identifySeq) return;

        // 失败诊断：逐候选输出原因（跨域/超时/HTTP 状态），便于现场定位
        settled.forEach((entry, index) => {
            if (entry.status === 'rejected') {
                console.warn(
                    '[Identify] 候选查询失败:',
                    candidates[index]?.subLayerName || candidates[index]?.serviceTitle || '(未知)',
                    '→',
                    entry.reason?.message,
                );
            }
        });

        // ── 只取视觉最上层有命中的候选的首条要素（与 ArcGIS Pro 行为一致）──
        // 命中即回调 onIdentifyResult 上报至左下角「属性信息」面板；
        // 无命中 / 全部失败不打扰用户（原因已进控制台）。
        for (const entry of settled) {
            if (entry.status !== 'fulfilled') continue;
            const { candidate, hits } = entry.value;
            const hit = hits?.[0];
            if (!hit) continue;
            const attributes = hit.attributes && Object.keys(hit.attributes).length
                ? hit.attributes
                : {
                    服务名称: candidate.serviceTitle || '在线服务',
                    图层名称: hit.layerName || '—',
                    提示: '该服务未返回可查询属性',
                };
            const registered = getQuerySource(`rsvc:${candidate.info?.id || ''}`);
            onIdentifyResult?.({
                title: composeIdentifyHeading(candidate.serviceTitle, hit.layerName),
                attributes,
                sourceId: registered?.id,
                sourceName: registered?.name || candidate.serviceTitle,
            });
            return;
        }
    }

    function unbindIdentifyListener() {
        if (identifyClickKey !== null) {
            unByKey(identifyClickKey);
            identifyClickKey = null;
        }
        identifyBoundMap = null;
    }

    function ensureIdentifyListener(map: any) {
        if (identifyBoundMap === map && identifyClickKey !== null) return;
        unbindIdentifyListener();
        if (!map) return;
        identifyClickKey = map.on('singleclick', handleMapIdentify);
        identifyBoundMap = map;
    }

    function bindArcgisIdentify(info: any) {
        arcgisIdentifyInfo = info;
        ensureIdentifyListener(mapInstanceRef?.value);
    }

    function disableArcgisIdentify() {
        arcgisIdentifyInfo = null;
    }

    // 点击查询监听常驻绑定：地图就绪即挂载，地图实例变更时解绑旧监听再绑定新地图。
    const stopMapWatch = mapInstanceRef
        ? watch(
              mapInstanceRef,
              (map) => {
                  ensureIdentifyListener(map);
              },
              { immediate: true },
          )
        : null;

    function dispose() {
        stopMapWatch?.();
        unbindIdentifyListener();
        arcgisIdentifyInfo = null;
    }

    /**
     * 将视图缩放到服务的地理范围（仅当服务声明了有效范围时生效）
     * @param {string} serviceUrl 服务 URL（元数据已在解析阶段缓存，此处零网络开销）
     * @returns {Promise<boolean>} 是否执行了定位
     */
    async function fitViewToServiceExtent(serviceUrl: any) {
        const map = mapInstanceRef?.value;
        if (!map || typeof map.getView !== 'function') return false;
        const view = map.getView();
        if (!view || typeof view.fit !== 'function') return false;

        const info = await ensureWmsServiceInfo(serviceUrl);
        const geo = info?.geographicBbox;
        if (!Array.isArray(geo) || geo.length !== 4 || !geo.every(Number.isFinite)) return false;

        let extent;
        try {
            extent = transformExtent(geo, 'EPSG:4326', view.getProjection());
        } catch {
            return false;
        }
        if (!Array.isArray(extent) || !extent.every(Number.isFinite)) return false;

        view.fit(extent, {
            size: map.getSize?.(),
            padding: [60, 60, 60, 60],
            maxZoom: 18,
            duration: 600,
        });
        return true;
    }

    /**
     * 应用底图选择
     */    function applyBasemapSelection(layerId: any) {
        const normalizedLayerId = String(layerId || '').trim();
        if (!normalizedLayerId || !selectedLayerRef) return;

        if (selectedLayerRef.value === normalizedLayerId) {
            return;
        }

        /**
         * 【关键改动 2】：先阻断，再切换
         * 如果不调用这一步，旧底图（如 Google）没加载完的瓦片会继续占用网络通道[cite: 2]
         */
        stopLayerNetworkRequests(selectedLayerRef.value);

        selectedLayerRef.value = normalizedLayerId;
    }

    /**
     * 加载自定义 URL 底图
     * @param {{ wmsLayers?: string }} [payload] WMS 可指定图层名（LAYERS）
     */
    async function loadCustomMap(payload: LoadCustomMapPayload = {}) {
        const requestedUrl = String(payload.url ?? customMapUrlRef?.value ?? '').trim();
        /**
         * 同一地址的重复提交必须收敛为一次任务。
         *
         * 背景：面板「加载」按钮与回车、以及面板事件经底图监听回流，都可能在同一地址上
         * 触发两次 loadCustomMap，表现为「成功提示弹两次 + 最近导入记录两条一样」。
         * 这里以「地址 + 样式地址 + 图层名」为签名去重：
         *  - 进行中：直接复用同一个 Promise，不产生第二个任务；
         *  - 刚成功（1.5s 内）：直接复用结果，服务已注册，重跑只会制造噪音。
         * 失败不缓存，用户可立即重试。
         */
        const dedupeKey = [
            requestedUrl,
            String(payload.customMapStyleUrl ?? customMapStyleUrlRef?.value ?? '').trim(),
            String(payload.wmsLayers ?? ''),
        ].join('|');
        if (inFlightCustomLoad?.key === dedupeKey) return inFlightCustomLoad.promise;
        const cached = recentCustomLoads.get(dedupeKey);
        if (cached && Date.now() - cached.at < CUSTOM_LOAD_DEDUPE_MS) return cached.result;

        const task = (async () => {
            // 探测结果只存在于任务作用域内；用对象持有以便在闭包外读取（避免 let 收窄误判）。
            const loaded: { value: { kind?: string; detail?: string; url?: string } | null } = { value: null };
            const result = await executeImport({ sceneId: 'ol-main', engine: 'ol',
                source: { kind: 'remote-service', name: requestedUrl },
                displayName: '在线服务导入' }, async (context) => {
                    loaded.value = await loadCustomMapInternal(payload, context);
                });
            if (result.success) {
                if (payload.url !== undefined && customMapUrlRef) customMapUrlRef.value = payload.url.trim();
                if (payload.customMapStyleUrl !== undefined && customMapStyleUrlRef) customMapStyleUrlRef.value = payload.customMapStyleUrl.trim();
                const latest = remoteStore.records.value.find((record) => record.url === String(payload.url ?? customMapUrlRef?.value ?? '').trim());
                if (latest) commitRemoteServiceRecord(latest);
            }
            // 保持重构前的返回契约：kind / detail / url 供调用方（customLoadResult）按识别类型做差异化处理。
            return { success: result.success, message: result.diagnostics.find((item) => item.severity === 'error')?.message || '在线服务已加载',
                layerId: 'custom', kind: loaded.value?.kind, detail: loaded.value?.detail,
                url: loaded.value?.url || requestedUrl, result };
        })();

        inFlightCustomLoad = { key: dedupeKey, promise: task };
        try {
            const value = await task;
            if (value?.success) recentCustomLoads.set(dedupeKey, { at: Date.now(), result: value });
            return value;
        } finally {
            if (inFlightCustomLoad?.promise === task) inFlightCustomLoad = null;
            const cutoff = Date.now() - CUSTOM_LOAD_DEDUPE_MS;
            for (const [key, entry] of recentCustomLoads) if (entry.at < cutoff) recentCustomLoads.delete(key);
        }
    }

    /**
     * 提交前确认在线服务端点真实可达。
     *
     * 背景：`createAutoTileSourceFromUrl` 只做**格式**识别——一个语法合法但主机不存在
     * 的 XYZ 模板会被判为有效服务并注册进 TOC，形成「坏节点 + 旧服务仍在」的幽灵条目。
     * WMS/WMTS 有 capabilities 请求兜底，XYZ/MVT 没有，故在此补一次瓦片探测。
     *
     * 判据刻意宽松：**只有网络层失败才拒绝**（DNS 不存在、连接被拒、TLS 失败）。
     * 任何 HTTP 响应都视为端点可达——层级越界、权限限制都可能返回 404/403，
     * 不足以证明服务不可用；超时同样放行（慢速 CDN 不应被误杀）。
     */
    async function assertServiceEndpointReachable(detected: any, normalizedUrl: string, context: ImportContext) {
        const kind = String(detected?.kind || '');
        if (!['xyz', 'non-standard-xyz', 'vector-tile'].includes(kind)) return;
        let tileUrl: string;
        try {
            const projection = getProjection('EPSG:3857');
            tileUrl = String(detected?.source?.getTileUrlFunction?.()?.([1, 0, 0], 1, projection) || '');
        } catch {
            tileUrl = '';
        }
        if (!tileUrl) return;
        context.assertCurrent();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), SERVICE_PROBE_TIMEOUT_MS);
        try {
            await fetch(tileUrl, { method: 'GET', signal: controller.signal, cache: 'no-store' });
        } catch (error: any) {
            // 自设超时：慢但可能有效，放行并留痕
            if (error?.name === 'AbortError') {
                console.warn('[RSVC] 端点探测超时，按可达处理:', tileUrl);
                return;
            }
            throw Object.assign(
                new Error(`服务地址不可达：${normalizedUrl}（${String(error?.message || error)}）`),
                { code: 'ENDPOINT_UNREACHABLE' },
            );
        } finally {
            clearTimeout(timer);
        }
        context.assertCurrent();
    }

    /** URL探测与准备失败保持向上抛出，旧服务由stage事务保留。 */
    async function loadCustomMapInternal(payload: LoadCustomMapPayload, context: ImportContext) {
        const normalizedUrl = String(payload.url ?? customMapUrlRef?.value ?? '').trim();
        if (!normalizedUrl) throw Object.assign(new Error('自定义图源 URL 为空'), { code: 'SOURCE_REQUIRED' });

        const preferredWmsLayers = String(payload?.wmsLayers || '').trim();
        const ogcOptions = payload?.ogcOptions || {};
        // 服务端样式 URL：优先本次提交的载荷，回退共享 ref（刷新后从 localStorage 恢复的场景）
        const styleUrl = String(
            payload?.customMapStyleUrl ?? customMapStyleUrlRef?.value ?? '',
        ).trim();


            const detected = await createAutoTileSourceFromUrl(normalizedUrl, {
                preferredLayers: preferredWmsLayers || undefined,
                // 强制 MVT 只依据「URL 自身的矢量特征」：.pbf/.mvt 后缀或 /mvt/ /vector/ /pbf/ 路径。
                // 不能用 styleUrl 是否存在来判定——它可能是上一次加载 MVT 后残留的持久化值，
                // 那样会把随后输入的普通栅格 XYZ/WMS 误判成 MVT 并套上不匹配的样式。
                // 无扩展名的二次封装 MVT（如 .../tdt-mvt/mvt/{z}/{x}/{y}）由 urlUtils 路径特征覆盖。
                forceVectorTile: looksLikeVectorTileUrl(normalizedUrl),
                // V3.7.17：高级参数里显式选择的服务类型优先于自动探测。
                forcedKind: (() => {
                    const kind = String(ogcOptions.serviceType || 'auto').trim().toLowerCase();
                    if (kind === 'mvt') return 'vector-tile';
                    return kind === 'xyz' || kind === 'wms' || kind === 'wmts' ? kind : undefined;
                })(),
            });

            context.defer(() => detected.source?.dispose?.());
            context.assertCurrent();
            await assertServiceEndpointReachable(detected, normalizedUrl, context);
            const kindTextMap: Record<string, string> = {
                xyz: '标准XYZ',
                'non-standard-xyz': '非标准XYZ',
                wms: 'WMS',
                wmts: 'WMTS',
                'vector-tile': '矢量切片',
            };

            const kindText = kindTextMap[detected.kind] || detected.kind || '未知图源';
            const successMessage = `自动识别图源: ${kindText}（${detected.detail}）`;
            context.message.info(successMessage);

            const isVectorTile = detected.kind === 'vector-tile';

            if (isVectorTile) {
                // MVT 注册进「在线服务」注册表（TOC 单节点 + 子层 = source-layer），
                // 由 olRemoteServiceAdapter 统一渲染；custom 底图实例退位，避免重复渲染。
                let sublayers: { name: string; title: string; label: string }[] = [];
                if (styleUrl) {
                    try {
                        const styleResp = await fetch(styleUrl);
                        const styleJson = styleResp.ok ? await styleResp.json() : null;
                        const names = new Set<string>();
                        for (const l of styleJson?.layers || []) {
                            if (l?.['source-layer']) names.add(String(l['source-layer']));
                        }
                        sublayers = [...names].map((n) => ({ name: n, title: n, label: n }));
                    } catch { /* 子层枚举失败时按无子层注册 */ }
                }
                await importRemoteService({
                    kind: 'vector-tile',
                    url: normalizedUrl,
                    endpoint: normalizedUrl,
                    title: `MVT · ${(() => { try { return new URL(normalizedUrl).host; } catch { return normalizedUrl; } })()}`,
                    selectedLayerId: '',
                    layerLabel: '',
                    layersParam: '',
                    sublayers,
                    styleUrl,
                    queryable: false,
                }, { engine: 'ol', context });
                context.message.info('已同步至图层面板「在线服务」分组', { duration: 2500 });
                retireCustomBasemapInstance();
            } else if (!['wms', 'wmts', 'xyz', 'non-standard-xyz'].includes(detected.kind)) {
                throw Object.assign(new Error('此地址不支持作为受管理在线服务'), { code: 'UNSUPPORTED_SOURCE' });
            }

            // 小范围服务：自动缩放到数据范围（元数据已缓存，此处近乎零开销）
            /**
             * 【渲染归属单一化】custom 底图实例退位：注册成功后由注册表 adapter 统一渲染
             * （在线服务子带 zIndex 100~149）。隐藏实例 + 清请求，并同步 layerList 状态
             * 防止后续 refreshLayersState 复活；非注册类型（非标准 XYZ/矢量切片）不调用。
             */
            function retireCustomBasemapInstance() {
                const customTarget = layerListRef?.value?.find((item: any) => item.id === 'custom');
                if (customTarget) customTarget.visible = false;
                const customInstance = layerInstances?.custom;
                if (customInstance?.setVisible) customInstance.setVisible(false);
                stopLayerNetworkRequests?.('custom');
            }

            if (detected.kind === 'wms') {
                const svcInfo = await ensureWmsServiceInfo(normalizedUrl);
                if (!svcInfo) throw Object.assign(new Error('无法读取 WMS 服务信息；请检查地址、网络或跨域设置后重试'), { code: 'SERVICE_METADATA_FAILED' });
                context.assertCurrent();
                // 常驻绑定点击监听：候选集合动态收集（注册表中任何可见+可查询服务都参与命中）
                bindArcgisIdentify(svcInfo);
                // 注册到「在线服务」注册表（TOC 统一管理；同 url+同图层去重更新）
                if (svcInfo?.arcgis || svcInfo?.source === 'capabilities' || svcInfo?.source === 'query') {
                    const matchedOption = svcInfo.layerOptions?.find(
                        (option) => option.name === preferredWmsLayers,
                    );
                    await importRemoteService({
                        kind: svcInfo.arcgis ? 'arcgis' : 'wms',
                        url: normalizedUrl,
                        endpoint: svcInfo.endpoint || normalizedUrl,
                        title: svcInfo.title || normalizedUrl,
                        selectedLayerId: preferredWmsLayers,
                        layerLabel: matchedOption?.title || '',
                        sublayers: (svcInfo.layerOptions || [])
                            .filter((option) => option.name && !option.name.includes(','))
                            .map((option) => ({ name: option.name, title: option.title, label: option.label })),
                        selectedIds: preferredWmsLayers ? preferredWmsLayers.split(',') : [],
                        layersParam: svcInfo.arcgis
                            ? preferredWmsLayers
                                ? `show:${preferredWmsLayers}`
                                : ''
                            : preferredWmsLayers || String(svcInfo.layers ?? ''),
                        tileMode: svcInfo.tileMode,
                        maxLevel: svcInfo.maxLevel,
                        format: svcInfo.format,
                        version: ogcOptions.version || svcInfo.version,
                        srs: ogcOptions.crs || svcInfo.srs,
                        styles: ogcOptions.styles || '',
                        infoFormat: ogcOptions.infoFormat || svcInfo.infoFormat,
                        featureCount: 10,
                        geographicBbox: svcInfo.geographicBbox as [number, number, number, number],
                        queryable: svcInfo.arcgis ? svcInfo.queryable === true : Boolean(svcInfo.infoFormat),
                    }, { engine: 'ol', context });
                    context.message.info('已同步至图层面板「在线服务」分组', { duration: 2500 });
                    retireCustomBasemapInstance();
                }
                let fitted = false;
                try { fitted = await fitViewToServiceExtent(normalizedUrl); } catch (error) { context.warning(error); }
                if (fitted) {
                    context.message.info('已定位到图层数据范围', { duration: 2500 });
                }
            } else if (detected.kind === 'wmts') {
                disableArcgisIdentify();
                const svcInfo = await ensureWmtsServiceInfo(normalizedUrl);
                if (svcInfo && svcInfo.layerOptions.length) {
                    const matchedOption = svcInfo.layerOptions.find(
                        (option: any) => option.name === preferredWmsLayers,
                    ) || svcInfo.layerOptions[0];
                    const selectedLayer = matchedOption.name;
                    await importRemoteService({
                        kind: 'wmts',
                        url: normalizedUrl,
                        endpoint: svcInfo.endpoint,
                        title: svcInfo.title,
                        selectedLayerId: selectedLayer,
                        layerLabel: matchedOption?.title || '',
                        sublayers: svcInfo.layerOptions,
                        selectedIds: [selectedLayer],
                        layersParam: selectedLayer,
                        matrixSet: ogcOptions.matrixSet || matchedOption?.matrixSet || svcInfo.matrixSet,
                        style: ogcOptions.style || matchedOption?.style || svcInfo.style || 'default',
                        format: ogcOptions.format || matchedOption?.format || svcInfo.format,
                        version: ogcOptions.version || svcInfo.version,
                        srs: ogcOptions.crs || matchedOption?.srs || svcInfo.srs,
                        queryable: false,
                    }, { engine: 'ol', context });
                    context.message.info('已同步至图层面板「在线服务」分组', { duration: 2500 });
                    retireCustomBasemapInstance();
                } else {
                    throw Object.assign(new Error('该 WMTS 服务未解析到可用图层，或缺少标准矩阵集'), { code: 'NO_LAYERS' });
                }
            } else if (detected.kind === 'xyz' || detected.kind === 'non-standard-xyz') {
                // 标准 XYZ 模板：注册进「在线服务」分组（行序自动判定，tms 需手动改 yScheme）
                disableArcgisIdentify();
                let title = normalizedUrl;
                try {
                    const parsed = new URL(normalizedUrl);
                    title = `XYZ · ${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
                } catch {
                    /* URL 解析失败时退回原始地址 */
                }
                await importRemoteService({
                    kind: 'xyz',
                    url: normalizedUrl,
                    endpoint: normalizedUrl,
                    title,
                    selectedLayerId: '',
                    layerLabel: '',
                    sublayers: [],
                    selectedIds: [],
                    layersParam: '',
                    yScheme: ogcOptions.yScheme || detectTileYScheme(normalizedUrl),
                    queryable: false,
                }, { engine: 'ol', context });
                context.message.info('已同步至图层面板「在线服务」分组', { duration: 2500 });
                retireCustomBasemapInstance();
            } else {
                // 未识别图源：custom 底图回退通道已移除，统一由下方判定拒绝并给出可见失败。
                disableArcgisIdentify();
            }

            detected.source?.dispose?.();
            if (!['xyz', 'non-standard-xyz', 'wms', 'wmts', 'vector-tile'].includes(detected.kind)) throw Object.assign(new Error('此地址未解析为受管理的在线服务'), { code: 'UNSUPPORTED_SOURCE' });
            return {
                success: true,
                message: successMessage,
                layerId: 'custom',
                kind: detected.kind,
                detail: detected.detail,
                url: normalizedUrl,
            };
    }

    /**
     * 统一接收图层切换与自定义 URL 加载
     */
    async function handleLayerChange(payload: LayerChangePayload = {}) {
        const nextLayerId = String(payload.layerId || '').trim();
        const normalizedCustomUrl = String(payload.customUrl || '').trim();
        const normalizedStyleUrl = String(payload.customMapStyleUrl || '').trim();
        let customLoadResult: any = null;

        const isCustomUrlSelection =
            payload.source === 'custom-url' || payload.source === 'catalog';

        if (isCustomUrlSelection && customMapUrlRef) {
            customLoadResult = await loadCustomMap({
                url: normalizedCustomUrl,
                wmsLayers: payload.wmsLayers,
                ogcOptions: payload.ogcOptions,
                customMapStyleUrl: payload.customMapStyleUrl !== undefined ? normalizedStyleUrl : undefined,
            });

            if (customLoadResult?.success === false) {
                return {
                    success: false,
                    message: customLoadResult.message,
                    layerId: 'custom',
                    customLoadResult,
                };
            }
        }

        const resolvedLayerId = isCustomUrlSelection ? 'custom' : nextLayerId;
        if (resolvedLayerId) {
            applyBasemapSelection(resolvedLayerId);
        }

        if (resolvedLayerId === 'custom' && customMapUrlRef?.value && !isCustomUrlSelection) {
            customLoadResult = await loadCustomMap({
                wmsLayers: payload.wmsLayers,
                ogcOptions: payload.ogcOptions,
                customMapStyleUrl:
                    payload.customMapStyleUrl !== undefined
                        ? normalizedStyleUrl
                        : customMapStyleUrlRef?.value,
            });
        }

        return {
            success: customLoadResult?.success ?? true,
            message: customLoadResult?.message || '图层状态已更新',
            layerId: resolvedLayerId || selectedLayerRef?.value || '',
            customUrl: resolvedLayerId === 'custom' ? String(customMapUrlRef?.value || '').trim() : '',
            customLoadResult,
        };
    }

    /**
     * 处理图层排序、可见性和透明度更新
     * [性能优化] 按操作类型走不同刷新路径，避免全量刷新
     */
    function handleLayerOrderUpdate(payload: LayerOrderUpdatePayload = { type: 'visibility' as const }) {
        const list = layerListRef?.value;
        if (!Array.isArray(list)) return;

        if (payload.type === 'reorder') {
            const dragIndex = Number(payload.dragIndex);
            const dropIndex = Number(payload.dropIndex);
            if (!Number.isInteger(dragIndex) || !Number.isInteger(dropIndex)) return;
            if (dragIndex < 0 || dropIndex < 0) return;
            if (dragIndex >= list.length || dropIndex >= list.length) return;
            if (dragIndex === dropIndex) return;

            const moved = list.splice(dragIndex, 1)[0];
            list.splice(dropIndex, 0, moved);
            // 排序需要全量刷新 zIndex
            refreshLayersState?.();
            return;
        }

        if (payload.type === 'visibility') {
            const target = list.find((item) => item.id === payload.layerId);
            if (!target) return;
            target.visible = !!payload.visible;

            // [Bug Fix] 当图层被设置为可见时，需要确保 source 已初始化。
            // 问题背景：switchLayerById 会调用 clearLayerSourceForced 清除非当前底图的 source，
            // 导致后续在面板中勾选图层时，即使设置了 visible = true，由于 source 已被清除，
            // 图层无法显示内容。
            // 解决方案：调用 refreshLayersState 确保所有图层的 source 被正确初始化，
            // 同时同步 zIndex 和可见性状态。
            if (target.visible) {
                refreshLayersState?.();
            } else if (payload.layerId) {
                // 只设置 OL 图层可见性，不遍历全部图层（隐藏时无需初始化 source）
                const layer = layerInstances?.[payload.layerId];
                layer?.setVisible?.(false);
            }
            // 通知底图面板状态变化
            emitBaseLayersChange?.();
            return;
        }

        if (payload.type === 'opacity') {
            const layerId = String(payload.layerId);
            const opacity = Number(payload.opacity);
            if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) return;

            const target = list.find((item) => item.id === layerId);
            if (!target) return;
            target.opacity = opacity;
            // 只设置 OL 图层透明度，最轻量路径
            const layer = layerInstances?.[layerId];
            layer?.setOpacity?.(opacity);
        }
    }

    return {
        loadCustomMap,
        handleLayerChange,
        handleLayerOrderUpdate,
        dispose,
    };
}
