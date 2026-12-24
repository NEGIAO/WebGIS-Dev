/**
 * 功能名称：HomeView TOC 图层、行政区边界与属性表动作分发 Composable
 * 说    明：承载行政区边界元数据判定、TOC 图层显隐/透明度/重命名/定位/移除、
 *           属性表要素聚焦/编辑/高亮、二维图层转三维导入及访问记录上报辅助。
 */
import { watch, type Ref } from 'vue';
import { apiLogVisit } from '@/api/backend';
import { sanitizeUrlParams } from '@common/url-state/urlParamSanitizer';
import {
    dispatchLayerAction,
    dispatchLayerActionAsync,
    lastDispatchError,
    resolveActionEngine,
} from '@common/layer-tree/actions/unifiedActionRouter';
import { buildLabelVisibilityPatch, updatePresentation } from '@common/portrayal';
import {
    RSVC_NODE_PREFIX,
    parseRsvcNodeId,
    unregisterRemoteService,
    setRemoteServiceVisible,
    setRemoteServiceSublayer,
    setRemoteServiceOpacity,
    setRemoteServiceSublayerOpacity,
    removeRemoteServiceSublayer,
} from '@common/basemap/remoteServices';
import { MAP_VIEW_CESIUM, MAP_VIEW_OL } from '@ol/url-state/useMapViewUrlState';
import { handleRemoteServiceAction } from '@common/basemap/remoteServiceTocActions';
import { findPresentationTarget, getPresentation } from '@common/portrayal';
import { fetchFileWithLoadingProgress } from '@common/data-import/fetchFileWithProgress';
import { useCesiumLayersStore } from '@cesium-domain/stores/cesiumLayers';
import { useDataImportCoordinator } from './useDataImportCoordinator';

export function useHomeTocAndAttributeActions({
    mapContainerRef,
    cesiumContainerRef,
    is3DMode,
    userLayers,
    baseLayers,
    toolboxOverview,
    setMapView,
    waitForAgentMapViewReady,
    message,
    t,
    attrStore,
    tocStore,
    layerStore,
}: {
    mapContainerRef: Ref<any>;
    cesiumContainerRef: Ref<any>;
    is3DMode: Ref<boolean>;
    userLayers: Ref<any[]>;
    baseLayers: Ref<any[]>;
    toolboxOverview: Ref<{ drawCount: number; uploadCount: number; layers: any[] }>;
    setMapView: (view: string, opts?: { writeUrl?: boolean }) => Promise<boolean>;
    waitForAgentMapViewReady: (view: string, opts?: { timeoutMs?: number }) => Promise<boolean>;
    message: any;
    t: (key: string, params?: Record<string, any>) => string;
    attrStore: any;
    tocStore: any;
    layerStore: any;
}) {
    const { importData: handleUploadData } = useDataImportCoordinator({
        getEngine: () => is3DMode.value ? 'cesium' : 'ol',
        loadingText: () => t('loading.gisImport'),
    });

    // 样式页「编辑目标」按当前视图引擎枚举：is3DMode 的权威来源是 URL view=，
    // 由 engineSwitch 在启动与切换时维护。同步到 layerStore.styleEngine，immediate
    // 覆盖「URL 直接以 view=cesium 打开」的首屏场景，避免编辑目标停留在 2D 口径。
    watch(
        is3DMode,
        (is3d) => layerStore.setStyleEngine?.(is3d ? 'cesium' : 'ol'),
        { immediate: true },
    );

    // ────────────────────────── 行政区边界图层元数据辅助 ──────────────────────────
    function getLayerMetaById(layerId: string) {
        const id = String(layerId || '').trim();
        if (!id) return null;
        return tocStore.getLayerMeta(id);
    }

    function isDistrictLayer(layerId: string): boolean {
        return String(getLayerMetaById(layerId)?.sourceType || '') === 'district-boundary';
    }

    function getDistrictMeta(layerId: string) {
        const meta = getLayerMetaById(layerId);
        if (!meta || String(meta.sourceType || '') !== 'district-boundary') return null;
        return meta;
    }

    function focusDistrictLayer(layerId: string): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.focusDistrictByAdcode?.({
            adcode: meta.adcode,
            name: meta.name,
            fit: true,
        });
        return true;
    }

    function handleDistrictLayerVisibility(layerId: string, visible: boolean): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.setDistrictLayerVisibility?.(meta.adcode, !!visible);
        return true;
    }

    function handleDistrictLayerRemove(layerId: string): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.removeDistrictLayer?.(meta.adcode);
        message.success(t('home.districtRemoved', { name: meta.name }));
        return true;
    }

    function syncDistrictLayerVisibility(layerId: string): void {
        const activeId = String(layerId || '').trim();
        const districtLayers = tocStore.layerMetadataList.filter(
            (meta: any) => String(meta.sourceType || '') === 'district-boundary',
        );
        if (!districtLayers.length) return;

        districtLayers.forEach((meta: any) => {
            const shouldShow = meta.id === activeId;
            if (meta.visible === shouldShow) return;
            tocStore.upsertLayerMeta({
                ...meta,
                visible: shouldShow,
            });
        });
    }

    // ────────────────────────── 数据导入 / TOC 图层操作 / 属性表转发 ──────────────────────────
    function handleToggleLayerVisibility({
        layerId,
        visible,
    }: {
        layerId: string;
        visible: boolean;
    }): void {
        if (String(layerId).startsWith(RSVC_NODE_PREFIX)) {
            const { serviceId, subLayerName } = parseRsvcNodeId(layerId);
            if (subLayerName) {
                setRemoteServiceSublayer(serviceId, subLayerName, !!visible);
            } else {
                setRemoteServiceVisible(serviceId, !!visible);
            }
            return;
        }
        if (isDistrictLayer(layerId)) {
            handleDistrictLayerVisibility(layerId, visible);
            return;
        }
        dispatchLayerAction({
            method: 'setUserLayerVisibility',
            payload: { layerId, visible },
            engine: resolveActionEngine(layerId),
        });
    }

    function handleChangeLayerOpacity({
        layerId,
        opacity,
    }: {
        layerId: string;
        opacity: number;
    }): void {
        if (String(layerId).startsWith(RSVC_NODE_PREFIX)) {
            const { serviceId, subLayerName } = parseRsvcNodeId(String(layerId));
            if (subLayerName) setRemoteServiceSublayerOpacity(serviceId, subLayerName, Number(opacity));
            else setRemoteServiceOpacity(serviceId, Number(opacity));
            return;
        }
        dispatchLayerAction({
            method: 'setUserLayerOpacity',
            payload: { layerId, opacity },
            engine: resolveActionEngine(layerId),
        });
    }

    /**
     * 栅格图层背景透明：设置 NoData 值（null = 清除）
     *
     * 仅 2D 栅格可用：3D 地形 / glTF 没有 NoData 语义，强行下发只会得到「引擎不支持」的噪音。
     */
    function handleSetLayerNodata({
        layerId,
        nodataValue,
    }: {
        layerId: string;
        nodataValue: string | null;
    }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('背景透明（NoData）仅支持二维栅格图层');
            return;
        }
        // 重建栅格数据源是异步且可能失败的（解码 / 视图校验失败）：
        // 必须把结果回传成提示，否则表现为「点了没反应也不报错」
        dispatchLayerActionAsync({
            method: 'setUserLayerNodata',
            payload: { layerId, nodataValue },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(
                    `背景透明（NoData）未生效：${error?.message || error || '未知原因'}`,
                );
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`背景透明（NoData）未生效：${result.message || result.code}`);
            }
        });
    }

    /**
     * 单波段栅格图层切换色带（二维 OL 走 setUserLayerColorRamp；三维由 cesiumTocActions 消费同名事件）
     */
    function handleSetLayerColorRamp({
        layerId,
        colorRamp,
    }: {
        layerId: string;
        colorRamp: string | null;
    }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('二维栅格色带切换仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'setUserLayerColorRamp',
            payload: { layerId, colorRamp },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(`栅格色带未生效：${error?.message || error || '未知原因'}`);
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`栅格色带未生效：${result.message || result.code}`);
            }
        });
    }

    /**
     * 计算并切换显示影像/瓦片图层边框
     */
    function handleToggleLayerExtent({ layerId }: { layerId: string }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('影像边框显示目前仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'toggleUserLayerExtent',
            payload: { layerId },
            engine,
        }).then(({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(
                    `计算影像边框失败：${error?.message || error || '未知原因'}`,
                );
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`计算影像边框失败：${result.message || result.code}`);
                return;
            }
            if (result?.visible) {
                const box = Array.isArray(result.extent4326) && result.extent4326.length >= 4
                    ? result.extent4326.slice(0, 4).map((v: number) => Number(v).toFixed(5)).join(', ')
                    : '';
                message?.success?.(box ? `已显示影像边框（WGS84: ${box}）` : '已显示影像边框');
            } else {
                message?.info?.('已隐藏影像边框');
            }
        });
    }

    /**
     * 把影像/瓦片图层的边框固化成面数据加入图层树（可再导出 GeoJSON/KML 等）。
     *
     * 与「显示影像边框」的区别：那个只是在地图上画个临时框，不可管理、不可导出；
     * 这里产出的是真正的业务图层，会进 TOC、参与图层显隐/样式/导出全链路。
     */
    function handleExportLayerExtent({ layerId }: { layerId: string }): void {
        const engine = resolveActionEngine(layerId);
        if (engine !== 'ol') {
            message.warning('边框导出目前仅支持二维图层');
            return;
        }
        dispatchLayerActionAsync({
            method: 'resolveUserLayerExtent4326',
            payload: { layerId },
            engine,
        }).then(async ({ handled, result, error }) => {
            if (!handled) {
                message?.error?.(`读取图层范围失败：${error?.message || error || '未知原因'}`);
                return;
            }
            if (result && result.success === false) {
                message?.error?.(`读取图层范围失败：${result.message || result.code}`);
                return;
            }
            const extent = Array.isArray(result?.extent4326) ? result.extent4326 : null;
            if (!extent || extent.length < 4) {
                message?.error?.('该图层暂无可用的地理范围');
                return;
            }
            const [minLon, minLat, maxLon, maxLat] = extent.slice(0, 4).map(Number);
            if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite) || maxLon <= minLon || maxLat <= minLat) {
                message?.error?.('该图层的地理范围无效');
                return;
            }

            const baseName = String(result?.name || layerId).trim() || 'layer';
            const geojson = {
                type: 'FeatureCollection',
                features: [
                    {
                        type: 'Feature',
                        properties: { name: `${baseName}-边框`, source: 'layer-extent' },
                        geometry: {
                            type: 'Polygon',
                            coordinates: [[
                                [minLon, minLat],
                                [maxLon, minLat],
                                [maxLon, maxLat],
                                [minLon, maxLat],
                                [minLon, minLat],
                            ]],
                        },
                    },
                ],
            };

            try {
                await mapContainerRef.value?.addUserDataLayer?.({
                    content: JSON.stringify(geojson),
                    type: 'geojson',
                    name: `${baseName}-边框.geojson`,
                });
                message?.success?.(`已把「${baseName}」的边框作为面图层加入图层树`);
            } catch (err: any) {
                message?.error?.(`加入图层树失败：${err?.message || err || '未知原因'}`);
            }
        });
    }

    function handleRenameLayer({
        layerId,
        newName,
    }: {
        layerId: string;
        newName: string;
    }): void {
        const id = String(layerId || '').trim();
        const name = String(newName || '').trim();
        if (!id || !name) return;
        if (handleRemoteServiceAction({ type: 'rename-layer', layerId: id, newName: name })) return;

        if (isDistrictLayer(id)) {
            tocStore.upsertLayerMeta({ id, name });
        }

        const dispatched = dispatchLayerAction({
            method: 'renameUserLayer',
            payload: { layerId: id, newName: name },
            engine: resolveActionEngine(id),
        });
        if (!dispatched) {
            layerStore.renameLayer(id, name);
        }
    }

    function handleZoomLayer(layerId: string): void {
        if (String(layerId).startsWith(RSVC_NODE_PREFIX)) {
            const { serviceId } = parseRsvcNodeId(layerId);
            if (is3DMode.value) {
                cesiumContainerRef.value?.zoomToRemoteService?.(serviceId);
            } else {
                mapContainerRef.value?.zoomToRemoteService?.(serviceId);
            }
            return;
        }
        if (focusDistrictLayer(layerId)) return;
        dispatchLayerAction({
            method: 'zoomToUserLayer',
            payload: { layerId },
            engine: resolveActionEngine(layerId),
        });
    }

    function handleViewLayer(layerId: string): void {
        if (focusDistrictLayer(layerId)) return;
        mapContainerRef.value?.viewUserLayer(layerId);
    }

    function handleRemoveLayer(layerId: string): void {
        if (String(layerId).startsWith(RSVC_NODE_PREFIX)) {
            const { serviceId, subLayerName } = parseRsvcNodeId(layerId);
            if (subLayerName) {
                removeRemoteServiceSublayer(serviceId, subLayerName);
            } else {
                unregisterRemoteService(serviceId);
            }
            return;
        }
        if (handleDistrictLayerRemove(layerId)) return;

        const dispatched = dispatchLayerAction({
            method: 'removeUserLayer',
            payload: { layerId },
            engine: resolveActionEngine(layerId),
        });
        if (!dispatched) {
            const reason = lastDispatchError?.message || String(lastDispatchError || '未知原因');
            message?.warning?.(
                `图层移除未被地图引擎处理：${layerId}（${reason}），请截图控制台 [ActionRouter] 日志`,
            );
            return;
        }
        layerStore.removeLayerById(layerId);
    }

    function handleEditLayer(layerId: string): void {
        mapContainerRef.value?.activateGeometryEditForLayer?.(layerId);
    }

    function handleReorderUserLayers(payload: any): void {
        mapContainerRef.value?.reorderUserLayers(payload);
    }

    function handleSoloLayer(layerId: string): void {
        mapContainerRef.value?.soloUserLayer(layerId);
        syncDistrictLayerVisibility(layerId);
    }

    function handleApplyStyleTemplate(payload: any): void {
        mapContainerRef.value?.applyStyleTemplate(payload);
    }

    function handleUpdateDrawStyle(styleConfig: any): void {
        mapContainerRef.value?.setDrawStyle(styleConfig);
    }

    function handleUpdateLayerStyle(payload: any): void {
        mapContainerRef.value?.setUserLayerStyle(payload);
    }

    function handleUpdateCesiumLayerStyle(payload: any): void {
        const id = String(payload?.id || '').trim();
        if (!id) return;
        const applied = cesiumContainerRef.value?.updateCesiumLayerStyle?.(
            id,
            payload?.styleConfig || {},
        );
        if (applied === false) message.warning(t('cesium.styleNotApplicable'));
    }

    function handleAttributeTableFocusFeature(payload: any): void {
        if (is3DMode.value) {
            cesiumContainerRef.value?.focusAttributeFeature?.(payload?.featureId);
            return;
        }
        mapContainerRef.value?.handleAttributeTableFocusFeature?.(payload);
    }

    function handleAttributeTableHighlightFeature(payload: any): void {
        mapContainerRef.value?.handleAttributeTableHighlightFeature?.(payload);
    }

    function handleAttributeTableCellEdit(payload: any): void {
        mapContainerRef.value?.handleAttributeTableCellEdit?.(payload);
    }

    function handleAttributeTableDeleteFeature(payload: any): void {
        mapContainerRef.value?.handleAttributeTableDeleteFeature?.(payload);
    }

    function handleHighlightAttributeFeature(payload: any): void {
        mapContainerRef.value?.highlightManagedFeature?.(payload);
    }

    function handleZoomAttributeFeature(payload: any): void {
        mapContainerRef.value?.zoomToManagedFeature?.(payload);
    }

    /**
     * 标注开关：经统一动作路由按引擎分发
     *
     * 图层树是双引擎共用的，节点 id 前缀即引擎归属。收敛前此处直调二维容器，
     * 三维节点被派给二维处理器后静默失败（三维处理表当时也没有该方法）；
     * 行政区则靠 Home 层特判续命，形成第三条路径。现统一为一条路由，
     * 区划差异下沉到二维处理器内部（见 useMapLayerAndRoutePipeline 注册处）。
     * @param payload.layerId 目标图层 id
     * @param payload.visible 是否显示标注
     */
    /**
     * TOC 右键「开启/关闭标注」。
     * 必须与样式页签开关走**同一个** updatePresentation 服务：历史上右键走
     * dispatchLayerAction + 异步 facade，异常被同步分发吞掉，且写入内容与
     * 样式面板不同源，表现为「右键点了没反应 / 两个入口状态不同步」。
     */
    async function handleToggleLayerLabelVisibility(payload: any): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;
        const visible = !!payload?.visible;

        if (handleRemoteServiceAction({ type: 'toggle-layer-label-visibility', layerId, visible })) return;

        const engine = resolveActionEngine(layerId) === 'cesium' ? 'cesium' : 'openlayers';
        const target = findPresentationTarget(layerId, engine);
        if (target) {
            const snapshot = getPresentation(target);
            const patch = { label: { ...buildLabelVisibilityPatch(snapshot?.document, visible), enabled: visible } };
            const result = await updatePresentation({
                target, patch,
                expectedRevision: snapshot?.revision,
                expectedBindingEpoch: snapshot?.bindingEpoch,
            });
            if (result.success) return; // 服务写入已带 refreshPresentation，TOC 节点随之更新。

            console.warn('[TOC] 标注开关写入表达失败，回落引擎通道:', result.message || result.code);
        }

        // 端口未注册（容器尚未挂载完成）时回落引擎通道，避免点了完全无反应。
        const consumed = dispatchLayerAction({
            method: 'setUserLayerLabelVisibility',
            payload: { layerId, visible },
            engine: resolveActionEngine(layerId),
        });
        if (!consumed) {
            mapContainerRef.value?.setUserLayerLabelVisibility?.({ layerId, visible });
        }
    }

    /**
     * 计算图层几何属性（面算面积、线算长度）
     *
     * 计算由引擎侧完成（需读图层要素），结果写入要素属性；此处负责提示与打开属性表，
     * 让用户立刻看到新增列，而不是只收到一条 toast。
     * @param payload.layerId 目标图层 id
     */
    async function handleCalcLayerGeometry(payload: any): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;

        if (is3DMode.value) {
            message.warning?.('三维图层暂不支持几何量算（矢量导入为只读）');
            return;
        }

        const layerName =
            (userLayers.value || []).find((item: any) => item.id === layerId)?.name || '';

        try {
            const result = await mapContainerRef.value?.calcLayerGeometry?.({ layerId });
            if (!result) {
                message.warning?.('地图尚未就绪');
                return;
            }
            if (result.success === false) {
                message.warning?.(result.message || '几何量算失败');
                return;
            }
            message.success?.(result.description || '几何属性已计算');
            // 计算完成后直接打开属性表：新列即本次结果，避免用户还要再点一次
            attrStore.openTable(layerId, layerName);
        } catch (error: any) {
            message.error?.(`几何量算失败：${error?.message || '未知错误'}`);
        }
    }

    function handleDrawPointByCoordinates(payload: any): void {
        if (is3DMode.value) {
            void (async () => {
                try {
                    const result = await cesiumContainerRef.value?.importCoordinatePoint?.(payload);
                    if (!result) {
                        message.warning?.('三维场景尚未就绪，请稍后重试');
                        return;
                    }
                    if (result.error) {
                        message.warning?.(result.error);
                        return;
                    }
                    if (result.success) message.success?.(`已绘制点位：${result.layerName}`);
                } catch (error) {
                    const detail = error instanceof Error ? error.message : '坐标落点失败';
                    message.warning?.(detail);
                }
            })();
            return;
        }
        mapContainerRef.value?.drawPointByCoordinatesInput(payload);
    }

    function handleDrawAmapAoiFromJson(payload: any): void {
        if (is3DMode.value) {
            void (async () => {
                try {
                    const result = await cesiumContainerRef.value?.importAmapAoiJson?.(payload);
                    if (!result) {
                        message.warning?.('三维场景尚未就绪，请稍后重试');
                        return;
                    }
                    if (result.error) {
                        message.warning?.(t('home.aoiParseFailedDetail', { detail: result.error }));
                        return;
                    }
                    if (result.success) message.success?.('解析成功！属性已同步至属性表');
                } catch (error) {
                    const detail = error instanceof Error ? error.message : t('home.aoiParseFailed');
                    message.warning?.(t('home.aoiParseFailedDetail', { detail }));
                }
            })();
            return;
        }
        try {
            mapContainerRef.value?.drawAmapAoiByDetailJsonInput?.(payload);
        } catch (error) {
            const detail = error instanceof Error ? error.message : t('home.aoiParseFailed');
            message.warning(t('home.aoiParseFailedDetail', { detail }));
        }
    }

    function handleToggleLayerCRS(payload: any): void {
        mapContainerRef.value?.toggleLayerCRS?.(payload);
    }

    function handleReprojectLayer(payload: any): void {
        const layerId = String(payload?.layerId || '').trim();
        const crs = String(payload?.crs || '').trim();
        if (!layerId || !crs) return;
        if (layerId.startsWith('cesium:')) {
            cesiumContainerRef.value?.redeclareLayerCrs?.({ layerId, crs });
            return;
        }
        mapContainerRef.value?.redeclareLayerCrs?.({ layerId, crs });
    }

    function handleExportLayerData(payload: any): void {
        mapContainerRef.value?.exportLayerCoordinates?.(payload);
    }

    /**
     * 二维图层一键导入三维引擎（TOC 右键 / 拖拽到三维容器共用）。
     * 支持：
     * - 矢量图层：GeoJSON 序列化 + 中立样式表达（原有链路）
     * - 地理配准 GeoTIFF：投递原始文件 / 原始字节 / 远程 URL（URL 走带进度遮罩下载）
     */
    async function handleImportOlLayerTo3D(payload: any = {}): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;

        // 切换引擎前保存中立表达：OL owner 可能随视图卸载，不能导入完成后再读取。
        const sourceTarget = findPresentationTarget(layerId, 'openlayers');
        const presentation = sourceTarget ? getPresentation(sourceTarget)?.document : undefined;

        // 优先走新的统一源数据导出；旧容器无该方法时回退矢量 GeoJSON 导出
        let transferSource: any =
            mapContainerRef.value?.exportUserLayerFor3D?.({ layerId }) || null;
        if (!transferSource) {
            const legacySnapshot = mapContainerRef.value?.exportUserLayerGeoJSON?.({ layerId });
            if (legacySnapshot?.text) {
                transferSource = {
                    kind: 'geojson',
                    name: legacySnapshot.name || 'layer',
                    text: legacySnapshot.text,
                };
            }
        }
        if (!transferSource) {
            message.warning('该图层暂不支持导入到 3D（缺少可用的源数据）');
            return;
        }

        let file: File;
        if (transferSource.kind === 'geojson') {
            const safeName =
                String(transferSource.name || 'layer').replace(/[\\/:*?"<>|]+/g, '_') || 'layer';
            file = new File([transferSource.text], `${safeName}.geojson`, {
                type: 'application/geo+json',
            });
        } else if (transferSource.kind === 'file') {
            if (!(transferSource.file instanceof Blob)) {
                message.warning('该图层暂不支持导入到 3D（原始文件不可用）');
                return;
            }
            file = transferSource.file as File;
            if (!/\.(tiff?)$/i.test(file.name || '')) {
                const safeName = String(transferSource.name || 'raster').replace(/[\\/:*?"<>|]+/g, '_') || 'raster';
                file = new File([file], `${safeName}.tif`, { type: 'image/tiff' });
            }
        } else if (transferSource.kind === 'url') {
            const safeName =
                String(transferSource.name || 'raster').replace(/[\\/:*?"<>|]+/g, '_') || 'raster';
            const filename = /\.(tiff?)$/i.test(safeName) ? safeName : `${safeName}.tif`;
            try {
                file = await fetchFileWithLoadingProgress(String(transferSource.url), filename, {
                    owner: 'cross-engine-to-3d',
                    label: '下载数据',
                    mimeType: 'image/tiff',
                });
            } catch (error: any) {
                if (error?.name !== 'AbortError') {
                    message.error(`读取栅格数据失败：${error?.message || error || '未知原因'}`);
                }
                return;
            }
        } else {
            message.warning('该图层暂不支持导入到 3D');
            return;
        }

        if (!is3DMode.value || !cesiumContainerRef.value) {
            const switched = await setMapView(MAP_VIEW_CESIUM);
            if (!switched) {
                message.error('3D 视图加载失败，无法导入该图层');
                return;
            }
        }

        const ready = await waitForAgentMapViewReady(MAP_VIEW_CESIUM, { timeoutMs: 30000 });
        if (!ready || !cesiumContainerRef.value) {
            message.error('3D 视图尚未就绪，请稍后重试');
            return;
        }

        await Promise.resolve(
            cesiumContainerRef.value?.importUserData?.({
                resources: [file],
                presentation: transferSource.kind === 'geojson' ? presentation : undefined,
            }),
        );
    }

    /**
     * 三维图层一键导入二维引擎（TOC 右键 / 拖拽到二维容器共用）。
     * - 矢量类：三维侧无头序列化为 GeoJSON + 中立样式表达，由二维导入管线重建
     * - GeoTIFF：回注导入时保留的原始文件
     */
    async function handleImportCesiumLayerTo2D(payload: any = {}): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;
        const rawId = layerId.startsWith('cesium:') ? layerId.slice('cesium:'.length) : layerId;
        if (!rawId) return;

        const cesiumStore = useCesiumLayersStore();
        const exported = cesiumStore.exportTo2D(rawId);
        if (!exported.ok) {
            if (exported.reason === 'no-adapter') {
                message.error('3D 视图尚未就绪，无法导出该图层');
            } else if (exported.reason === 'empty') {
                message.warning('该图层没有可导入到 2D 的数据');
            } else {
                message.warning('该图层暂不支持导入到 2D');
            }
            return;
        }

        const safeName =
            String(exported.name || 'layer').replace(/[\\/:*?"<>|]+/g, '_') || 'layer';
        let importPayload: Record<string, any>;
        if (exported.kind === 'geojson') {
            const record = cesiumStore.getRecord(rawId);
            importPayload = {
                content: exported.text,
                type: 'geojson',
                name: /\.geojson$/i.test(safeName) ? safeName : `${safeName}.geojson`,
                // 中立样式表达随数据一并投递，保证 3D → 2D 样式往返
                presentation: record?.presentation || null,
            };
        } else {
            const file = exported.file;
            let content: ArrayBuffer;
            try {
                content = await file.arrayBuffer();
            } catch (error: any) {
                message.error(`读取栅格数据失败：${error?.message || error || '未知原因'}`);
                return;
            }
            const filename = /\.(tiff?)$/i.test(file.name || '')
                ? file.name
                : `${safeName}.tif`;
            importPayload = {
                content,
                type: 'tif',
                name: filename,
                file: file instanceof File && file.name === filename
                    ? file
                    : new File([file], filename, { type: 'image/tiff' }),
            };
        }

        if (is3DMode.value || !mapContainerRef.value) {
            const switched = await setMapView(MAP_VIEW_OL);
            if (!switched) {
                message.error('2D 视图加载失败，无法导入该图层');
                return;
            }
        }
        const ready = await waitForAgentMapViewReady(MAP_VIEW_OL, { timeoutMs: 30000 });
        if (!ready || !mapContainerRef.value) {
            message.error('2D 视图尚未就绪，请稍后重试');
            return;
        }

        await mapContainerRef.value?.addUserDataLayer?.(importPayload);
    }

    function handleUserLayersChange(layers: any[]): void {
        userLayers.value = layers || [];
        layerStore.syncLayers(userLayers.value, toolboxOverview.value);
        attrStore.syncLayers(userLayers.value);
    }

    function handleBaseLayersChange(layers: any[]): void {
        baseLayers.value = layers || [];
    }

    function handleLayerSelected(layerId: string): void {
        // TOC 单击的活动层此前只活在 LayerPanel 本地，样式页拿不到；提升到 store
        // 供编辑目标跟随（合法性仍由 TOCStyleTab 按 editableLayers 判定）。
        layerStore.setActiveTocLayer(layerId);
        if (focusDistrictLayer(layerId)) return;
        // TOC 图层点击即展示该图层信息：复用统一查询信封
        mapContainerRef.value?.viewUserLayer?.(layerId);
    }

    /**
     * 查询结果信封的属性表联动：由 HomeView 在打开面板后调用
     * @param envelope 统一查询信封
     */
    function syncQueryResultSelection(envelope: any): void {
        const meta = envelope?.meta || {};
        if (
            meta.layerId &&
            meta.featureId &&
            attrStore.activeLayerId === String(meta.layerId)
        ) {
            attrStore.setSelectedFeature(String(meta.featureId));
        }
    }

    // ────────────────────────── 访问记录上报 ──────────────────────────
    async function buildVisitLogPayload() {
        const payload = {
            geo_permission: 'unknown',
            gps_lng: null as number | null,
            gps_lat: null as number | null,
            gps_accuracy: null as number | null,
            gps_timestamp: '',
            gps_error: '',
        };

        if (typeof window === 'undefined' || typeof navigator === 'undefined') {
            return payload;
        }

        if (!navigator.geolocation) {
            payload.geo_permission = 'unsupported';
            payload.gps_error = 'geolocation-not-supported';
            return payload;
        }

        try {
            if (navigator.permissions && typeof navigator.permissions.query === 'function') {
                const permissionStatus = await navigator.permissions.query({
                    name: 'geolocation',
                });
                payload.geo_permission = String(permissionStatus?.state || 'unknown');
            }
        } catch {
            // ignore permission API read errors
        }

        const shouldTryGps =
            payload.geo_permission === 'granted' ||
            payload.geo_permission === 'prompt' ||
            payload.geo_permission === 'unknown';

        if (!shouldTryGps) {
            return payload;
        }

        try {
            const position = await new Promise<GeolocationPosition>((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(resolve, reject, {
                    enableHighAccuracy: true,
                    timeout: 3500,
                    maximumAge: 60000,
                });
            });

            payload.geo_permission = 'granted';
            payload.gps_lng = Number(position?.coords?.longitude);
            payload.gps_lat = Number(position?.coords?.latitude);
            payload.gps_accuracy = Number(position?.coords?.accuracy);
            payload.gps_timestamp = new Date(position?.timestamp || Date.now()).toISOString();
        } catch (error: any) {
            const code = Number(error?.code || 0);
            if (code === 1) {
                payload.geo_permission = 'denied';
            }
            payload.gps_error = String(error?.message || `geolocation-error-${code}`).slice(0, 250);
        }

        return payload;
    }

    function syncVisitPosCodeToUrl(encodedPos: string, coordSource = 'unknown'): void {
        if (typeof window === 'undefined') return;

        const normalizedCode = String(encodedPos || '').trim() || '0';

        try {
            const hash = String(window.location.hash || '#/home');
            const hashWithoutSharp = hash.startsWith('#') ? hash.slice(1) : hash;
            const [hashPathRaw, hashQueryRaw = ''] = hashWithoutSharp.split('?');
            const hashPath = hashPathRaw || '/home';
            const normalizedHashPath = hashPath.startsWith('/') ? hashPath : `/${hashPath}`;
            const params = new URLSearchParams(hashQueryRaw);

            // 修复：必须按后端判定的坐标来源决定是否写 GPS 标记。
            // 仅看 geo_permission 会把「权限 granted 但 GPS 失败 → 后端回退 IP」误标为 gps。
            const isGpsSource = coordSource === 'gps';
            if (isGpsSource && normalizedCode !== '0') {
                params.set('p', normalizedCode);
                params.set('loc', 'gps');
            } else {
                // 定位失败/未授权不写占位值；但保留入口自动定位已写的 loc=ip，
                // 避免两个异步流程竞态把 IP 标记擦掉（GPS 优先级规则不变）。
                params.delete('p');
                if (params.get('loc') !== 'ip') params.delete('loc');
            }

            // 统一剔除其它占位参数（s=0 等），避免地址栏噪声
            sanitizeUrlParams(params);
            const nextHashQuery = params.toString();
            const nextHash = nextHashQuery
                ? `#${normalizedHashPath}?${nextHashQuery}`
                : `#${normalizedHashPath}`;

            const nextUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
            window.history.replaceState(window.history.state, '', nextUrl);
        } catch {
            // URL 写入失败时不阻断主流程
        }
    }

    async function executeVisitLogAsync(): Promise<void> {
        try {
            const visitPayload = await buildVisitLogPayload();
            const visitResponse = await apiLogVisit(visitPayload);
            const encodedPos = String(visitResponse?.data?.encoded_pos || '0');
            const coordSource = String(visitResponse?.data?.coord_source || 'unknown');
            syncVisitPosCodeToUrl(encodedPos, coordSource);
        } catch {
            // 访问记录失败不影响主页面使用
        }
    }

    return {
        handleUploadData,
        handleToggleLayerVisibility,
        handleChangeLayerOpacity,
        handleSetLayerNodata,
        handleSetLayerColorRamp,
        handleToggleLayerExtent,
        handleExportLayerExtent,
        handleRenameLayer,
        handleZoomLayer,
        handleViewLayer,
        handleRemoveLayer,
        handleEditLayer,
        handleReorderUserLayers,
        handleSoloLayer,
        handleApplyStyleTemplate,
        handleUpdateDrawStyle,
        handleUpdateLayerStyle,
        handleUpdateCesiumLayerStyle,
        handleAttributeTableFocusFeature,
        handleAttributeTableHighlightFeature,
        handleAttributeTableCellEdit,
        handleAttributeTableDeleteFeature,
        handleHighlightAttributeFeature,
        handleZoomAttributeFeature,
        handleToggleLayerLabelVisibility,
        handleCalcLayerGeometry,
        handleDrawPointByCoordinates,
        handleDrawAmapAoiFromJson,
        handleToggleLayerCRS,
        handleReprojectLayer,
        handleExportLayerData,
        handleImportOlLayerTo3D,
        handleImportCesiumLayerTo2D,
        handleUserLayersChange,
        handleBaseLayersChange,
        handleLayerSelected,
        syncQueryResultSelection,
        executeVisitLogAsync,
    };
}
