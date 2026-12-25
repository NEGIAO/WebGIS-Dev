/**
 * 功能名称：HomeView TOC 图层、行政区边界与属性表动作分发 Composable
 * 说    明：聚合行政区边界、栅格/边框动作、跨引擎互导与访问上报子模块，
 *           对外保持统一入参与 37 个返回动作契约。
 */
import { watch, type Ref } from 'vue';
import {
    dispatchLayerAction,
    lastDispatchError,
    resolveActionEngine,
} from '@common/layer-tree/actions/unifiedActionRouter';
import {
    buildLabelVisibilityPatch,
    findPresentationTarget,
    getPresentation,
    updatePresentation,
} from '@common/portrayal';
import {
    RSVC_NODE_PREFIX,
    parseRsvcNodeId,
    removeRemoteServiceSublayer,
    setRemoteServiceOpacity,
    setRemoteServiceSublayer,
    setRemoteServiceSublayerOpacity,
    setRemoteServiceVisible,
    unregisterRemoteService,
} from '@common/basemap/remoteServices';
import { handleRemoteServiceAction } from '@common/basemap/remoteServiceTocActions';
import { useDataImportCoordinator } from './useDataImportCoordinator';
import { useHomeCrossEngineTransfer } from './useHomeCrossEngineTransfer';
import { useHomeDistrictActions } from './useHomeDistrictActions';
import { useHomeRasterAndExtentActions } from './useHomeRasterAndExtentActions';
import { executeVisitLogAsync } from './useHomeVisitLogger';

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

    watch(
        is3DMode,
        (is3d) => layerStore.setStyleEngine?.(is3d ? 'cesium' : 'ol'),
        { immediate: true },
    );

    const {
        isDistrictLayer,
        focusDistrictLayer,
        handleDistrictLayerVisibility,
        handleDistrictLayerRemove,
        syncDistrictLayerVisibility,
    } = useHomeDistrictActions({ mapContainerRef, tocStore, message, t });

    const {
        handleSetLayerNodata,
        handleSetLayerColorRamp,
        handleToggleLayerExtent,
        handleExportLayerExtent,
    } = useHomeRasterAndExtentActions({ mapContainerRef, message });

    const {
        handleImportOlLayerTo3D,
        handleImportCesiumLayerTo2D,
    } = useHomeCrossEngineTransfer({
        mapContainerRef,
        cesiumContainerRef,
        is3DMode,
        setMapView,
        waitForAgentMapViewReady,
        message,
    });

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
                target,
                patch,
                expectedRevision: snapshot?.revision,
                expectedBindingEpoch: snapshot?.bindingEpoch,
            });
            if (result.success) return;

            console.warn('[TOC] 标注开关写入表达失败，回落引擎通道:', result.message || result.code);
        }

        const consumed = dispatchLayerAction({
            method: 'setUserLayerLabelVisibility',
            payload: { layerId, visible },
            engine: resolveActionEngine(layerId),
        });
        if (!consumed) {
            mapContainerRef.value?.setUserLayerLabelVisibility?.({ layerId, visible });
        }
    }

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
            message.warning?.(t('home.aoiParseFailedDetail', { detail }));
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

    function handleUserLayersChange(layers: any[]): void {
        userLayers.value = layers || [];
        layerStore.syncLayers(userLayers.value, toolboxOverview.value);
        attrStore.syncLayers(userLayers.value);
    }

    function handleBaseLayersChange(layers: any[]): void {
        baseLayers.value = layers || [];
    }

    function handleLayerSelected(layerId: string): void {
        layerStore.setActiveTocLayer(layerId);
        if (focusDistrictLayer(layerId)) return;
        mapContainerRef.value?.viewUserLayer?.(layerId);
    }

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
