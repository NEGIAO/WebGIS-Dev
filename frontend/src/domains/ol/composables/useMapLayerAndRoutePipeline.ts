/**
 * 功能名称：OpenLayers 业务矢量图层、要素操作、坐标转换、搜索与路径渲染管线
 * 说    明：从 MapContainer.ts 抽离受管图层注册、图层样式、公交换乘/驾车路线绘制与步骤交互、
 *           要素序列化与高亮、CRS 转换与重声明、搜索落图、空间分析、行政区划及延迟加载图层 API。
 */
import { onBeforeUnmount, ref, type Ref } from 'vue';
import { createStyleDocument, mayHaveVisibleLabels } from '@common/portrayal';
import { registerOlPresentationProjectCodec } from '@ol/services/portrayal/olPresentationProject';
import { registerOlTemplateShowcase } from '@ol/services/portrayal/olTemplateShowcase';
import { extractOlSourcePresentation } from '@ol/services/portrayal/olPresentationCompiler';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import type Map from 'ol/Map';
import type VectorSource from 'ol/source/Vector';

import { createLayerMetadataNormalizationFeature } from '@common/attribute/useLayerMetadataNormalization';
import { wgs84ToGcj02, gcj02ToWgs84 } from '@common/data-import/crs/coordTransform';
import { isVectorManagedLayer } from '@common/layer-tree/utils/vectorLayerGuard';
import { registerEngineHandlers } from '@common/layer-tree/actions/unifiedActionRouter';

import { createRouteStepInteraction } from '@ol/routing/renderers/useRouteStepInteraction';
import { createRouteInputOverlay } from '@ol/routing/renderers/useRouteInputOverlay';
import { createDistrictManagerFeature } from '@ol/spatial-analysis/composables/useDistrictManager';
import { createCoordinateSystemConversionFeature } from '@ol/utils/useCoordinateSystemConversion';
import { createLayerCrsRedeclareFeature } from '@ol/layer/composables/useLayerCrsRedeclare';
import { useCreateManagedVectorLayer } from '@ol/layer/composables/useCreateManagedVectorLayer';
import { createDeferredUserLayerApis } from '@ol/layer/composables/useDeferredUserLayerApis';
import { createManagedFeatureHighlightFeature } from '@ol/layer/feature/useManagedFeatureHighlight';
import { createManagedFeatureOperationsFeature } from '@ol/layer/feature/useManagedFeatureOperations';
import { createManagedFeatureSerializationFeature } from '@ol/layer/feature/useManagedFeatureSerialization';
import { createManagedLayerStyleFeature } from '@ol/layer/style/useManagedLayerStyle';
import { createUserLayerApiFacadeFeature } from '@ol/layer/composables/useUserLayerApiFacade';
import { useManagedLayerRegistry } from '@ol/layer/composables/useManagedLayerRegistry';
import { createMapSearchAndCoordinateInputFeature } from '@ol/search/composables/useMapSearchAndCoordinateInput';
import { INITIAL_VIEW } from '@ol/composables/useMapBootstrap';

import {
    SEARCH_AOI_STYLE,
    SEARCH_RESULT_STYLE,
    STYLE_TEMPLATES,
} from '@/constants';

export interface MapLayerAndRoutePipelineOptions {
    mapInstanceRef: Ref<Map | null>;
    selectedLayerRef: Ref<string>;
    layerListRef: Ref<any[]>;
    userDataLayers: any[];
    drawSource: VectorSource;
    userLocationSource?: VectorSource;
    busPickSource?: VectorSource;
    busRouteSource: VectorSource;
    busRouteManagedLayerIdRef: Ref<string | null>;
    getBusRouteLayer: () => any;
    tocStore: any;
    emit: (event: any, ...args: any[]) => void;
    message: any;
    refreshLayersState: () => void;
    setDrawStyle: (styleCfg: any) => void;
}

export function createMapLayerAndRoutePipeline(options: MapLayerAndRoutePipelineOptions) {
    const {
        mapInstanceRef,
        selectedLayerRef,
        layerListRef,
        userDataLayers,
        drawSource,
        userLocationSource,
        busPickSource,
        busRouteSource,
        busRouteManagedLayerIdRef,
        getBusRouteLayer,
        tocStore,
        emit,
        message,
        refreshLayersState,
        setDrawStyle,
    } = options;

    let routeBuilderApiPromise: Promise<any> | null = null;
    async function ensureRouteBuilderApi() {
        if (!routeBuilderApiPromise) {
            routeBuilderApiPromise = import('@ol/routing/utils/routePlanFeatures').catch((err) => {
                routeBuilderApiPromise = null;
                throw err;
            });
        }
        return routeBuilderApiPromise;
    }

    function resetRouteBuilderApiCache() {
        routeBuilderApiPromise = null;
    }

    const {
        createManagedLayerId,
        emitUserLayersChange,
        emitGraphicsOverview,
        refreshUserLayerZIndex,
        addManagedLayerRecord,
    } = useManagedLayerRegistry({
        emit,
        userDataLayers,
        drawSource,
        styleTemplates: STYLE_TEMPLATES,
        mapInstanceRef,
    });

    const {
        normalizeStyleConfig,
        createStyleFromConfig,
        mergeStyleConfig,
        buildManagedLayerStyle,
        buildGeometryStyle,
        buildLabelOnlyStyle,
        applyManagedLayerStyle,
    } = createManagedLayerStyleFeature({ styleTemplates: STYLE_TEMPLATES });

    // 路线已纳入统一符号系统，样式缓存由 useManagedLayerStyle 按文档与要素版本自失效，不再另持私有缓存。
    const clearRouteStepStyleCache = () => {};

    const routeStepFeature = createRouteStepInteraction({
        mapInstanceRef,
        routeSource: busRouteSource,
        getRouteLayer: getBusRouteLayer,
        ensureRouteBuilderApi,
    });

    const routeInputOverlay = createRouteInputOverlay({
        mapInstanceRef,
        ensureRouteBuilderApi,
        busPickSource,
    });

    const { ensureFeatureId, serializeManagedFeatures } =
        createManagedFeatureSerializationFeature();
    const { getFeatureRepresentativeLonLat, normalizeLayerMetadata } =
        createLayerMetadataNormalizationFeature();

    const { toggleLayerCRS, toggleSearchLayerCRS } =
        createCoordinateSystemConversionFeature({
            userDataLayers,
            message,
            wgs84ToGcj02,
            gcj02ToWgs84,
            isVectorManagedLayer,
            serializeManagedFeatures,
            normalizeLayerMetadata,
            getFeatureRepresentativeLonLat,
            emitUserLayersChange,
        });

    const { redeclareLayerCrs } = createLayerCrsRedeclareFeature({
        mapInstanceRef,
        userDataLayers,
        message,
        ensureFeatureId,
        serializeManagedFeatures,
        normalizeLayerMetadata,
        emitUserLayersChange,
    });

    const { createManagedVectorLayer } = useCreateManagedVectorLayer({
        mapInstanceRef,
        userDataLayers,
        styleHelpers: {
            normalizeStyleConfig,
            buildManagedLayerStyle,
            buildGeometryStyle,
            buildLabelOnlyStyle,
        },
        featureHelpers: { serializeManagedFeatures, ensureFeatureId },
        metadataHelpers: { normalizeLayerMetadata },
        registryHelpers: {
            createManagedLayerId,
            emitUserLayersChange,
            emitGraphicsOverview,
            refreshUserLayerZIndex,
        },
        styleTemplates: STYLE_TEMPLATES,
    });

    const searchFeature = createMapSearchAndCoordinateInputFeature({
        message,
        mapInstanceRef,
        createManagedVectorLayer,
        gcj02ToWgs84,
        searchResultStyle: SEARCH_RESULT_STYLE,
        searchAoiStyle: SEARCH_AOI_STYLE,
        userDataLayers,
        ensureFeatureId,
        serializeManagedFeatures,
        emitUserLayersChange,
        emitGraphicsOverview,
        onSearchPoiResolved: (payload: any) => emit('search-poi-selected', payload),
    });
    const unregisterProjectCodec = registerOlPresentationProjectCodec(userDataLayers, createManagedVectorLayer);
    onBeforeUnmount(unregisterProjectCodec);

    const {
        createManagedFeatureHighlightStyle,
        clearManagedFeatureHighlight,
        highlightManagedFeature,
        batchHighlightManagedFeatures,
        getCurrentHighlightedFeature,
        setCurrentHighlightedFeature,
    } = createManagedFeatureHighlightFeature({
        findManagedFeature: (layerId: string, featureId: any) => {
            const layerRecord = userDataLayers.find((item) => item.id === layerId);
            if (!layerRecord || !layerRecord.layer || !layerRecord.layer.getSource) return null;
            const source = layerRecord.layer.getSource();
            const normalizedId = String(featureId || '');
            return (
                source.getFeatureById(normalizedId) ||
                source
                    .getFeatures?.()
                    ?.find(
                        (feature: any) =>
                            String(feature?.getId?.() ?? feature?.get?.('_gid') ?? '') ===
                            normalizedId,
                    ) ||
                null
            );
        },
    });

    const { zoomToManagedFeature, findManagedFeature } = createManagedFeatureOperationsFeature({
        mapInstanceRef,
        userDataLayers,
        getCurrentHighlightedFeature,
        setCurrentHighlightedFeature,
        clearManagedFeatureHighlight,
        createManagedFeatureHighlightStyle,
        highlightManagedFeature,
    });

    // 惰性装配空间分析模块（避免 /home 首屏静态拉入后端分析 API 与 GeoJSON 序列化链路）
    let spatialAnalysisInstance: { runSpatialAnalysis: (...args: any[]) => any; dispose?: () => void } | null = null;
    let spatialAnalysisPromise: Promise<{ runSpatialAnalysis: (...args: any[]) => any; dispose?: () => void }> | null = null;
    const ensureSpatialAnalysis = () => {
        if (spatialAnalysisInstance) return Promise.resolve(spatialAnalysisInstance);
        spatialAnalysisPromise ??= import('@ol/spatial-analysis/composables/useSpatialAnalysis')
            .then(({ createSpatialAnalysisFeature }) => {
                spatialAnalysisInstance = (createSpatialAnalysisFeature as (opts: any) => any)({
                    createManagedVectorLayer,
                    emitGraphicsOverview,
                    emitUserLayersChange,
                    userDataLayers,
                    message,
                });
                return spatialAnalysisInstance!;
            })
            .catch((err) => {
                spatialAnalysisPromise = null;
                throw err;
            });
        return spatialAnalysisPromise;
    };
    const runSpatialAnalysis = async (...args: any[]) => {
        try {
            const api = await ensureSpatialAnalysis();
            return await api.runSpatialAnalysis(...args);
        } catch {
            message?.error?.('空间分析模块加载失败，请刷新页面重试');
            return undefined;
        }
    };
    onBeforeUnmount(() => {
        spatialAnalysisInstance?.dispose?.();
        spatialAnalysisInstance = null;
        spatialAnalysisPromise = null;
    });

    // 惰性装配路线渲染器（避免 /home 首屏静态拉入 routeDocument / portrayal 路线合并逻辑）
    let routeRenderingPromise: Promise<{ drawRoutePlan: (...args: any[]) => any }> | null = null;
    const ensureRouteRendering = () => {
        routeRenderingPromise ??= import('@ol/routing/renderers/useRouteRendering')
            .then(({ createRouteRenderingFeature }) =>
                createRouteRenderingFeature({
                    mapInstanceRef,
                    getBusRouteLayer,
                    busRouteSource,
                    resetRouteStepStates: routeStepFeature.resetRouteStepStates,
                    setStepGeometries: routeStepFeature.setStepGeometries,
                    ensureRouteBuilderApi,
                    userDataLayers,
                    addManagedLayerRecord,
                    busRouteManagedLayerIdRef,
                    serializeManagedFeatures,
                    emitUserLayersChange,
                    emitGraphicsOverview,
                }),
            )
            .catch((err) => {
                routeRenderingPromise = null;
                throw err;
            });
        return routeRenderingPromise;
    };
    const drawRoutePlan = async (...args: any[]) => {
        const api = await ensureRouteRendering();
        return api.drawRoutePlan(...args);
    };

    const locationManagedLayerIdRef = ref<string | null>(null);

    const {
        ensureLayerDataImportApi,
        ensureUserLayerActionsApi,
        setBaseLayerActive: setBaseLayerActiveDeferred,
        setLayerVisibility,
        zoomToUserLayer,
        viewUserLayer,
        disposeExtentOverlay,
    } = createDeferredUserLayerApis({
        mapInstanceRef,
        initialView: INITIAL_VIEW,
        drawSource,
        userDataLayers,
        addManagedLayerRecord,
        createManagedVectorLayer,
        styleTemplates: STYLE_TEMPLATES,
        onImportProgress: (payload: any) => emit('upload-progress-change', payload),
        refreshUserLayerZIndex,
        emitUserLayersChange,
        emitGraphicsOverview,
        mergeStyleConfig,
        applyManagedLayerStyle,
        setDrawStyle,
        layerListRef,
        selectedLayerRef,
        refreshLayersState,
        emitQueryResult: (payload: any) => emit('query-result', payload),
        isRouteManagedLayer: ({ layerId, removed }: { layerId: string; removed: any }) =>
            layerId === busRouteManagedLayerIdRef.value ||
            removed?.metadata?.category === 'bus-route' ||
            removed?.metadata?.category === 'drive-route' ||
            removed?.metadata?.category === 'route',
        onRouteManagedLayerRemoved: () => {
            busRouteManagedLayerIdRef.value = null;
            routeStepFeature.resetRouteStepStates();
            busRouteSource.clear();
        },
        isLocationManagedLayer: ({ layerId, removed }: { layerId: string; removed: any }) =>
            layerId === locationManagedLayerIdRef.value ||
            removed?.sourceType === 'location' ||
            removed?.metadata?.category === 'location',
        onLocationManagedLayerRemoved: () => {
            locationManagedLayerIdRef.value = null;
            userLocationSource?.clear?.();
        },
    });

    const userLayerFacade = createUserLayerApiFacadeFeature({
        ensureLayerDataImportApi,
        ensureUserLayerActionsApi,
    });

    const unregisterTemplateShowcase = registerOlTemplateShowcase({
        mapInstanceRef,
        userDataLayers,
        createManagedVectorLayer,
        removeUserLayer: (layerId: string) => userLayerFacade.removeUserLayer(layerId),
        zoomToUserLayer,
    });
    onBeforeUnmount(unregisterTemplateShowcase);

    const {
        focusDistrictByAdcode,
        setDistrictLayerVisibility,
        setDistrictLabelVisibility,
        removeDistrictLayer,
        disposeDistrictManager,
    } = createDistrictManagerFeature({
        mapInstance: mapInstanceRef,
        tocStore,
        userDataLayers,
        emitUserLayersChange,
        emitGraphicsOverview,
        serializeManagedFeatures,
    });

    /**
     * 二维标注开关（V3.7.21 纳入统一动作路由）
     *
     * 收敛前，标注开关在 Home 层直调容器并**特判行政区**，形成「托管图层 / 区划图层 /
     * 三维图层」三条互不相同的路径：三维无处理器直接失效，区划靠 Home 层分支续命。
     * 现统一为一条路由 + 一个处理器，区划差异在本处理器内部消化。
     *
     * 判据用 `tocStore` 元数据的 `sourceType`，而非图层是否在 `userDataLayers` 中：
     * 区划记录同样会入 `userDataLayers`，仅凭存在性无法区分两者。
     */
    registerEngineHandlers('ol', {
        setUserLayerLabelVisibility: ({
            layerId,
            visible,
        }: {
            layerId: string;
            visible: boolean;
        }) => {
            const meta = tocStore.getLayerMeta(layerId);
            const adcode = String(meta?.adcode || '').trim();
            if (String(meta?.sourceType || '') === 'district-boundary' && adcode) {
                // 区划名称文字烘焙在图层 style 函数内，无独立 labelLayer，
                // 必须走 DistrictManager 自持状态（详见 setDistrictLabelVisibility 注释）
                setDistrictLabelVisibility(adcode, !!visible);
                return true;
            }
            // 区划元数据缺 adcode 时回落到托管通道：直接 return true 会让用户
            // 「点了没反应」且无任何提示（§2.8 禁止静默降级）
            return userLayerFacade.setUserLayerLabelVisibility({ layerId, visible: !!visible });
        },
    });

    function resetManagedLayerIds() {
        locationManagedLayerIdRef.value = null;
        busRouteManagedLayerIdRef.value = null;
    }

    /**
     * 同步用户定位图层（GPS / IP）到 TOC 托管记录。
     * - 首次定位复用 addManagedLayerRecord 建档并保留原生蓝点/精度圈样式；
     * - 再次定位或用户在 TOC 移除后重新定位，保证图层回到地图并保持样式不丢失。
     */
    function syncUserLocationManagedLayer({
        source,
        lon,
        lat,
        accuracyMeters,
        address = '',
        features = [],
        metadataOnly = false,
        getUserLocationLayer,
        styles,
    }: {
        source: 'gps' | 'ip' | 'unknown';
        lon: number;
        lat: number;
        accuracyMeters: number;
        address?: string;
        features?: any[];
        metadataOnly?: boolean;
        getUserLocationLayer: () => any;
        styles: { userAccuracy: any; userPoint: any };
    }) {
        const map = mapInstanceRef.value;
        const userLayer = getUserLocationLayer?.();
        if (!map || !userLayer) return;

        const name =
            source === 'gps'
                ? '我的位置（系统定位）'
                : source === 'ip'
                  ? '我的位置（IP定位）'
                  : '我的位置';
        const metadata = {
            category: 'location',
            source,
            accuracyMeters: Math.round(accuracyMeters),
            longitude: Number(lon.toFixed(6)),
            latitude: Number(lat.toFixed(6)),
            address: String(address || '').trim(),
        };
        const serializedFeatures = serializeManagedFeatures(features, name);

        const managedItem = locationManagedLayerIdRef.value
            ? userDataLayers.find((item) => item.id === locationManagedLayerIdRef.value)
            : null;

        if (!managedItem) {
            if (metadataOnly) return;
            // 若此前在 TOC 中被移除，需恢复原始样式函数并重新挂回地图再建档
            userLayer.setStyle?.((feature: any) =>
                feature.get('type') === 'accuracy' ? styles.userAccuracy : styles.userPoint,
            );
            if (!map.getLayers().getArray().includes(userLayer)) {
                map.addLayer(userLayer);
            }
            userLayer.setVisible?.(true);
            locationManagedLayerIdRef.value = addManagedLayerRecord({
                name,
                type: 'point',
                sourceType: 'location',
                layer: userLayer,
                featureCount: features.length,
                features: serializedFeatures,
                styleConfig: null,
                metadata,
            });
            return;
        }

        managedItem.name = name;
        managedItem.featureCount = features.length;
        managedItem.features = serializedFeatures;
        managedItem.metadata = { ...(managedItem.metadata || {}), ...metadata };

        if (!metadataOnly) {
            managedItem.visible = true;
            userLayer.setVisible?.(true);
            const doc = createStyleDocument(managedItem.presentation || managedItem.styleConfig);
            managedItem.labelLayer?.setVisible?.(managedItem.visible && mayHaveVisibleLabels(doc));
            const originalFeatureStyles = managedItem.originalFeatureStyles || new WeakMap();
            const sourceStyles: Record<string, any> = {};
            for (const feature of features) {
                const orig =
                    feature.get?.('type') === 'accuracy' ? styles.userAccuracy : styles.userPoint;
                originalFeatureStyles.set(feature, orig);
                const extracted = extractOlSourcePresentation(orig);
                feature.set?.('_sourcePresentation', extracted, true);
                feature.setStyle?.(null);
                sourceStyles[getFeatureIdFromFeature(feature)] = extracted;
            }
            managedItem.originalFeatureStyles = originalFeatureStyles;
            if (managedItem.presentation) {
                managedItem.presentation.sourceStyles = {
                    ...(managedItem.presentation.sourceStyles || {}),
                    ...sourceStyles,
                };
            }
            userLayer.changed?.();
            managedItem.labelLayer?.changed?.();
        }

        emitUserLayersChange();
        emitGraphicsOverview();
    }

    return {
        emitUserLayersChange,
        emitGraphicsOverview,
        refreshUserLayerZIndex,
        syncUserLocationManagedLayer,
        resetManagedLayerIds,
        disposeExtentOverlay,
        createStyleFromConfig,
        mergeStyleConfig,
        applyManagedLayerStyle,
        clearRouteStepStyleCache,
        routeStepFeature,
        routeInputOverlay,
        resetRouteBuilderApiCache,
        serializeManagedFeatures,
        toggleLayerCRS,
        toggleSearchLayerCRS,
        redeclareLayerCrs,
        createManagedVectorLayer,
        searchFeature,
        clearManagedFeatureHighlight,
        highlightManagedFeature,
        batchHighlightManagedFeatures,
        getCurrentHighlightedFeature,
        setCurrentHighlightedFeature,
        zoomToManagedFeature,
        findManagedFeature,
        runSpatialAnalysis,
        drawRoutePlan,
        setBaseLayerActiveDeferred,
        setLayerVisibility,
        zoomToUserLayer,
        viewUserLayer,
        userLayerFacade,
        focusDistrictByAdcode,
        setDistrictLayerVisibility,
        setDistrictLabelVisibility,
        removeDistrictLayer,
        disposeDistrictManager,
    };
}
