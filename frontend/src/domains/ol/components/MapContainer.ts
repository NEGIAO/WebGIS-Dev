/**
 * 功能名称：OpenLayers 二维地图主容器组件逻辑层
 * 说    明：采用视图层（MapContainer.vue）与逻辑层（MapContainer.ts）分离范式；
 *           具体业务拆解至 domains/ol/composables/*（useMapBasemapPipeline、useMapLayerAndRoutePipeline、
 *           useMapBootstrap、useMapDrawingActions、useMapContainerActions 等），
 *           本文件仅承担依赖装配、状态聚合与统一对外接口暴露。
 */
import {
    defineAsyncComponent,
    defineComponent,
    onUnmounted,
    ref,
    shallowRef,
    watch,
    type ExtractPropTypes,
    type Ref,
    type SetupContext,
} from 'vue';
import { storeToRefs } from 'pinia';
import 'ol/ol.css';
import { registerImportPort } from '@common/data-import/pipeline';
import type Map from 'ol/Map';
import VectorSource from 'ol/source/Vector';

import { isDisplayableField } from '@common/data-protocol/querySource';
import { useSharedCustomBasemapUrl } from '@common/basemap/useSharedCustomBasemapUrl';
import { setCapabilitiesProxyBuilder } from '@common/basemap/capabilitiesProxy';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { useGisDropZone } from '@common/data-import/useGisDropZone';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import { useUserLocation } from '@common/map-view/useUserLocation';
import { getRuntimeMapTokensSync } from '@common/services/runtimeMapTokens';
import { compassBgVars } from '@common/compass/utils/compassStyleUtils';
import { registerMapEngineAdapter, unregisterMapEngineAdapter } from '@common/map-adapter';
import { OpenLayersAdapter } from '@ol/adapter';
import { createLayerControlHandlers } from '@ol/layer/composables/useLayerControlHandlers';
import { createOlRemoteServiceAdapter } from '@ol/services/olRemoteServiceAdapter';
import { createMapEventHandlers } from '@ol/composables/useMapEventHandlers';
import { createMapInteractionPickers } from '@ol/composables/useMapInteractionPickers';
import { createMapUIEventHandlers } from '@ol/composables/useMapUIEventHandlers';
import { useMapTileGridOverlay } from '@ol/composables/useMapTileGridOverlay';
import { INITIAL_VIEW, useMapBootstrap } from '@ol/composables/useMapBootstrap';
import { createMapDrawingActions } from '@ol/composables/useMapDrawingActions';
import { createMapContainerActions } from '@ol/composables/useMapContainerActions';
import { createMapBasemapPipeline } from '@ol/composables/useMapBasemapPipeline';
import { createMapLayerAndRoutePipeline } from '@ol/composables/useMapLayerAndRoutePipeline';
import { buildRequestProxyUrl } from '@ol/tile-source/tileLifecycle';

const createAutoTileSourceFromUrlLazy = async (
    ...args: Parameters<typeof import('@ol/tile-source/autoTileSource').createAutoTileSourceFromUrl>
) => {
    const { createAutoTileSourceFromUrl } = await import('@ol/tile-source/autoTileSource');
    return createAutoTileSourceFromUrl(...args);
};

import { defineResilientAsync } from '@common/utils/defineResilientAsync';
import { resolvePresetLayerIds } from '@ol/basemap/constants/basemapResolver';
import MapControlsBar from './MapControlsBar.vue';
import GisDropOverlay from '@common/components/GisDropOverlay.vue';

const LayerControlPanel = defineResilientAsync(() => import('@ol/layer/components/LayerControlPanel.vue'), {
    label: '图层控制面板加载失败，请检查网络后重试',
    minHeight: 36,
    variant: 'map-control',
});
const FengShuiCompassSvg = defineAsyncComponent(() => import('@common/compass/svg/feng-shui-compass-svg.vue'));
const PalaceExplanationPanel = defineAsyncComponent(() => import('@common/compass/components/PalaceExplanationPanel.vue'));
const MapSwipeController = defineAsyncComponent(() => import('./MapSwipeController.vue'));

import {
    DEFAULT_BASEMAP_PRESET_ID,
    createLayerConfigs,
    createMapStylesObject,
} from '@/constants';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import { useLayerStore } from '@common/layer-tree/stores/useLayerStore';
import { useTOCStore } from '@common/layer-tree/stores/useTOCStore';
import { useUrlParamStore } from '@common/url-state/stores/useUrlParamStore';

// 一、Emits
type EmitsType = {
    'location-change': [payload?: any];
    'map-click': [payload?: any];
    'search-poi-selected': [payload?: any];
    'coordinate-jump': [payload?: any];
    'update-news-image': [payload?: any];
    'query-result': [payload?: any];
    'user-layers-change': [payload?: any];
    'graphics-overview': [payload?: any];
    'base-layers-change': [payload?: any];
    'upload-progress-change': [payload?: any];
    'upload-data': [payload?: any];
    /** TOC 三维图层拖拽到二维地图容器：请求把该三维图层导入到二维引擎 */
    'drop-cesium-layer': [payload?: any];
    'map-core-ready': [];
    'map-core-failed': [payload?: any];
    'view-sync': [payload?: any];
};

// 二、Props
const propDefine = {
    urlSyncEnabled: {
        type: Boolean,
        default: true,
    },
} as const;

export type MapContainerProps = ExtractPropTypes<typeof propDefine>;

// 三、组件注册入口
export default defineComponent({
    name: 'MapContainer',
    components: {
        GisDropOverlay,
        MapSwipeController,
        LayerControlPanel,
        FengShuiCompassSvg,
        PalaceExplanationPanel,
        MapControlsBar,
    },
    props: propDefine,
    emits: [
        'location-change',
        'map-click',
        'search-poi-selected',
        'coordinate-jump',
        'update-news-image',
        'query-result',
        'user-layers-change',
        'graphics-overview',
        'base-layers-change',
        'upload-progress-change',
        'upload-data',
        'drop-cesium-layer',
        'map-core-ready',
        'map-core-failed',
        'view-sync',
    ],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

// 四、组件实例
export class Instance {
    // ── Stores / i18n / 辅助 ──
    public t!: (key: string, params?: Record<string, any>) => string;
    public compassStore = useCompassStore();
    public layerStore = useLayerStore();
    public selectedPalace!: Ref<any>;
    public compassBgVars = compassBgVars;

    // ── 核心 Refs ──
    public mapContainerRef = ref<HTMLElement | null>(null);
    public mapRef = ref<HTMLElement | null>(null);
    public mapInstance = shallowRef<Map | null>(null);
    public selectedLayer = ref<string>(DEFAULT_BASEMAP_PRESET_ID);
    public customMapUrl!: Ref<string>;
    public customMapStyleUrl!: Ref<string>;
    public customLoadSuccessSeq = ref(0);
    public showDynamicSplitLines = ref(false);
    /** 标准 XYZ 瓦片网格覆盖层开关（图层面板按钮驱动） */
    public showTileGridOverlay = ref(false);
    public basemapCircuitOpen = ref(false);
    public currentZoom = ref(17);
    public currentCoordinate = ref<{ lng: number; lat: number } | null>(null);
    public isDomestic = ref(true);
    public isReverseGeocodePickMode = ref(false);
    public tiandituTk!: Ref<string>;
    public layerList!: Ref<any[]>;
    public mapContainerRect!: Ref<any>;

    // ── 拖拽上传 / 图层拖拽 ──
    public isMapUploadDragging!: Ref<boolean>;
    public mapUploadDragKind!: Ref<'file' | 'layer' | ''>;
    public handleMapUploadDragEnter!: (e: DragEvent) => void;
    public handleMapUploadDragOver!: (e: DragEvent) => void;
    public handleMapUploadDragLeave!: (e: DragEvent) => void;
    public handleMapUploadDrop!: (e: DragEvent) => void;

    // ── 卷帘交互 ──
    public mapContainerSwipeEnabled?: boolean;
    public enableBasemapSwipe!: (...args: any[]) => any;
    public handleSwipePositionUpdate!: (...args: any[]) => any;
    public handleSwipeModeUpdate!: (...args: any[]) => any;
    public handleSwipeClose!: (...args: any[]) => any;

    // ── 底图与图层管理回调（模板 + 暴露） ──
    public handleLayerChange!: (payload: any) => Promise<any>;
    public handleLayerOrderUpdate!: (...args: any[]) => any;
    public handleLayerContextAction!: (...args: any[]) => any;
    public handleResetBasemapChain!: () => void;
    public handleCloseExplanation!: () => void;
    public handleToggleGraticule!: (...args: any[]) => any;
    public handleToggleTileGrid!: (...args: any[]) => any;
    public handleSearchJump!: (...args: any[]) => any;
    public resetView!: () => void;
    public zoomToUser!: (opts?: any) => Promise<any>;
    public handleLocateMe!: () => Promise<any>;
    public handleJumpToCoordinates!: (...args: any[]) => any;

    // ── defineExpose 对外完整能力 ──
    public updateViewByParams!: (...args: any[]) => any;
    public locateAddress!: (...args: any[]) => any;
    public addUserDataLayer!: (...args: any[]) => any;
    public exportUserLayerGeoJSON!: (payload?: { layerId?: string }) => any;
    public exportUserLayerFor3D!: (payload?: { layerId?: string }) => any;
    public exportUserLayerRasterSource!: (payload?: { layerId?: string }) => any;
    public activateInteraction!: (type: string) => void;
    public clearInteractions!: () => void;
    public getCurrentLocation!: (...args: any[]) => any;
    public startBusPointPick!: (...args: any[]) => any;
    /** 启动天气取点（V3.7.26）：下一次 singleclick 优先消费并 resolve 经纬度 */
    public startWeatherPointPick!: () => Promise<{ lng: number; lat: number }>;
    /** 取消进行中的天气取点（V3.7.26） */
    public cancelWeatherPointPick!: () => boolean;
    /** 清除天气取点标记（V3.7.26） */
    public clearWeatherPickMarker!: () => void;
    /** 统一路线规划：绘制一个方案（V3.7.54，取代原公交 / 驾车两套入口） */
    public drawRoutePlan!: (...args: any[]) => any;
    public zoomToRouteStep!: (...args: any[]) => any;
    public previewRouteStep!: (...args: any[]) => any;
    public clearRouteStepPreview!: (...args: any[]) => any;
    public syncRouteOverlays!: (...args: any[]) => any;
    public setDrawStyle!: (styleCfg: any) => void;
    public updateDrawingStyleParams!: (stylePatch?: Record<string, any>) => void;
    public deleteSelectedDrawingFeature!: (...args: any[]) => any;
    public updateSelectedDrawingStyle!: (...args: any[]) => any;
    public activateGeometryEditForLayer!: (layerId?: string) => boolean;
    public setUserLayerStyle!: (...args: any[]) => any;
    public applyStyleTemplate!: (...args: any[]) => any;
    public setUserLayerVisibility!: (...args: any[]) => any;
    public setUserLayerOpacity!: (...args: any[]) => any;
    /** 栅格背景透明：设置 NoData 值（null = 清除） */
    public setUserLayerNodata!: (...args: any[]) => any;
    public setUserLayerColorRamp!: (...args: any[]) => any;
    public toggleUserLayerExtent!: (...args: any[]) => any;
    public resolveUserLayerExtent4326!: (...args: any[]) => any;
    public listExtentSources!: (...args: any[]) => any;
    public setUserLayerLabelVisibility!: (...args: any[]) => any;
    /** 计算图层几何属性（面算面积、线算长度），结果写入要素属性 */
    public calcLayerGeometry!: (...args: any[]) => any;
    public setBaseLayerActive!: (layerId: string) => Promise<void>;
    public setLayerVisibility!: (...args: any[]) => any;
    public zoomToUserLayer!: (...args: any[]) => any;
    public zoomToManagedFeature!: (...args: any[]) => any;
    public removeUserLayer!: (...args: any[]) => any;
    public reorderUserLayers!: (...args: any[]) => any;
    public handleAttributeTableFocusFeature!: (...args: any[]) => any;
    public handleAttributeTableHighlightFeature!: (...args: any[]) => any;
    public handleAttributeTableCellEdit!: (...args: any[]) => any;
    public handleAttributeTableDeleteFeature!: (...args: any[]) => any;
    public soloUserLayer!: (...args: any[]) => any;
    public renameUserLayer!: (layerId: string, newName: string) => boolean;
    public viewUserLayer!: (...args: any[]) => any;
    public zoomToGraphics!: () => void;
    public focusDistrictByAdcode!: (...args: any[]) => any;
    public setDistrictLayerVisibility!: (...args: any[]) => any;
    public setDistrictLabelVisibility!: (...args: any[]) => any;
    public removeDistrictLayer!: (...args: any[]) => any;
    public drawPointByCoordinatesInput!: (...args: any[]) => any;
    public drawAmapAoiByDetailJsonInput!: (...args: any[]) => any;
    public addSearchResultLayer!: (...args: any[]) => any;
    public toggleLayerCRS!: (...args: any[]) => any;
    public toggleSearchLayerCRS!: (...args: any[]) => any;
    public redeclareLayerCrs!: (...args: any[]) => any;
    public exportLayerCoordinates!: (payload: any) => void;
    public runSpatialAnalysis!: (...args: any[]) => any;
    public getMapExtent!: () => any;
    public getCurrentViewState!: () => any;
    public isStartupViewSettled!: () => boolean;
    public syncViewFromCesium!: (...args: any[]) => any;
    public getMapSize!: () => any;
    public getOlView!: () => any;
    public updateSize!: () => void;
    public setCustomBasemapByUrl!: (url: string) => Promise<any>;
    public zoomToRemoteService!: (id: string) => any;

    constructor(props: MapContainerProps, ctx: SetupContext<EmitsType>) {
        const message = useMessage();
        const { t } = useLocale();
        this.t = t;
        const emit = ctx.emit as (event: any, ...args: any[]) => void;

        const attrStore = useAttrStore();
        const urlParamStore = useUrlParamStore();
        const tocStore = useTOCStore();
        const { selectedPalace } = storeToRefs(this.compassStore);
        this.selectedPalace = selectedPalace;

        this.handleCloseExplanation = () => {
            this.compassStore.setSelectedPalace(null);
        };

        let TIANDITU_TK = getRuntimeMapTokensSync().tiandituTk;
        const tiandituTk = ref(TIANDITU_TK);
        this.tiandituTk = tiandituTk;
        let OVITAL_TDTKEY = getRuntimeMapTokensSync().ovitalTdtkey;
        const ovitalTdtkey = ref(OVITAL_TDTKEY);
        let HENU_ARCGIS_TOKEN = getRuntimeMapTokensSync().henuArcgisToken;
        const henuArcgisToken = ref(HENU_ARCGIS_TOKEN);

        const { customBasemapUrl: customMapUrl, customMapStyleUrl } = useSharedCustomBasemapUrl();
        this.customMapUrl = customMapUrl;
        this.customMapStyleUrl = customMapStyleUrl;

        const LAYER_CONFIGS = createLayerConfigs(TIANDITU_TK, OVITAL_TDTKEY, '', HENU_ARCGIS_TOKEN);
        const layerConfigById = new globalThis.Map<string, any>();
        for (const cfg of LAYER_CONFIGS) {
            if (cfg?.id != null) layerConfigById.set(String(cfg.id), cfg);
        }
        const layerList = ref(
            LAYER_CONFIGS.map((cfg: any) => ({
                id: cfg.id,
                name: cfg.name,
                visible: cfg.visible,
                opacity: 1,
            })),
        );
        this.layerList = layerList;
        const layerInstances: Record<string, any> = {};

        const componentUnmountedRef = ref(false);
        const isAttributeQueryEnabled = ref(true);
        const userDataLayers: any[] = [];
        const drawSource = new VectorSource();
        const userLocationSource = new VectorSource();
        const busPickSource = new VectorSource();
        const busRouteSource = new VectorSource();
        /** 天气取点标记源（V3.7.26）：点击处打点，不进图层树 TOC */
        const weatherPickSource = new VectorSource();

        let busRouteLayerRef: any = null;
        let userLocationLayerRef: any = null;
        let drawLayerInstance: any = null;
        const mapStyles = createMapStylesObject();
        const busRouteManagedLayerIdRef = ref<string | null>(null);
        const rightDragZoomControllerRef = shallowRef<any>(null);

        // 延迟解析桥梁，解决相互引用
        let bootstrapApi: ReturnType<typeof useMapBootstrap> | null = null;
        let containerActions: ReturnType<typeof createMapContainerActions> | null = null;
        let removeManagedLayerById: (...args: any[]) => any = () => undefined;
        let setDrawStyleBridge: (styleCfg: any) => void = () => undefined;

        // 标准 XYZ 瓦片网格：独立调试覆盖层，状态与生命周期由本容器聚合
        const tileGridOverlay = useMapTileGridOverlay(this.mapInstance);
        this.handleToggleTileGrid = () => {
            this.showTileGridOverlay.value = tileGridOverlay.toggle();
        };

        const basemapPipeline = createMapBasemapPipeline({
            mapInstanceRef: this.mapInstance,
            selectedLayerRef: this.selectedLayer,
            customMapUrlRef: customMapUrl,
            basemapCircuitOpenRef: this.basemapCircuitOpen,
            tiandituTkRef: tiandituTk,
            ovitalTdtkeyRef: ovitalTdtkey,
            henuArcgisTokenRef: henuArcgisToken,
            getTiandituTk: () => TIANDITU_TK,
            setTiandituTk: (value: string) => {
                TIANDITU_TK = value;
            },
            getOvitalTdtkey: () => OVITAL_TDTKEY,
            setOvitalTdtkey: (value: string) => {
                OVITAL_TDTKEY = value;
            },
            getHenuArcgisToken: () => HENU_ARCGIS_TOKEN,
            setHenuArcgisToken: (value: string) => {
                HENU_ARCGIS_TOKEN = value;
            },
            layerListRef: layerList,
            layerConfigs: LAYER_CONFIGS,
            layerInstances,
            layerStore: this.layerStore,
            emit,
            message,
            setCustomBasemapByUrl: (url: string) =>
                containerActions
                    ? containerActions.setCustomBasemapByUrl(url)
                    : Promise.resolve({ success: false }),
            syncUrlFromActiveMap: () => bootstrapApi?.syncUrlFromActiveMap(),
        });

        this.mapContainerRect = basemapPipeline.swipeFeature.mapContainerRect;
        this.enableBasemapSwipe = basemapPipeline.swipeFeature.enableBasemapSwipe;
        this.handleSwipePositionUpdate = basemapPipeline.swipeFeature.handleSwipePositionUpdate;
        this.handleSwipeModeUpdate = basemapPipeline.swipeFeature.handleSwipeModeUpdate;
        this.handleSwipeClose = basemapPipeline.swipeFeature.handleSwipeClose;
        this.handleLayerContextAction = basemapPipeline.handleLayerContextAction;
        this.handleResetBasemapChain = () => {
            basemapPipeline.resetBasemapChain?.({ targetLayerId: this.selectedLayer.value });
        };

        // ── V3.7.16/V3.7.16：激活置顶策略 ────────────────────────────────────
        // 列表顺序即显示顺序（index 0 = 栈顶：allocateBasemapZIndex 带内「列表靠前 = 更高 z」）。
        // 激活新底图时把列表重排为三分区：标注层（zBand='label'）恒居栈顶 → 本次激活预设栈
        // → 其余图层（两区均保持相对顺序）。只移动激活栈、不扰动其它图层相对次序，因此
        // 新激活图层与现有图层不冲突；重排后 refreshLayersState 统一重算带内 zIndex。
        // ⚠️ 激活栈必须按「栈序反转」放入：resolvePresetLayerIds 的栈序是「底图在前、
        // 注记在后（注记渲染在最上）」，而列表先位 = 更高 z——若按栈原顺序写入，
        // 底图会压住同栈注记（V3.7.16 初版实测顺序相反，即此原因）。
        const zBandOfLayer = (layerId: string) =>
            String(layerConfigById.get(String(layerId))?.zBand ?? 'basemap');
        const reorderLayerListForActivation = (activeStackIds: string[]) => {
            const list = layerList.value;
            if (!Array.isArray(list) || !list.length) return;
            const activeSet = new Set(activeStackIds.map((id) => String(id || '').trim()).filter(Boolean));
            const itemById = new globalThis.Map<string, any>();
            for (const item of list) itemById.set(String(item.id), item);
            // 标注区与激活区必须互斥：激活栈中的注记层（zBand='label'）归标注区（栈顶），
            // 否则会双重归属触发守恒校验失败、整个重排被静默放弃
            const labels = list.filter((item: any) => zBandOfLayer(item.id) === 'label');
            const active = [...activeStackIds]
                .reverse()
                .flatMap((id) => {
                    const found = itemById.get(String(id));
                    return found && zBandOfLayer(found.id) !== 'label' ? [found] : [];
                });
            const rest = list.filter(
                (item: any) => !activeSet.has(item.id) && zBandOfLayer(item.id) !== 'label',
            );
            // 分区守恒校验：任一图层恰好归属一个分区，长度不符即放弃本次重排
            if (labels.length + active.length + rest.length !== list.length) return;
            layerList.value = [...labels, ...active, ...rest];
            bootstrapApi?.refreshLayersState?.();
        };
        watch(
            this.selectedLayer,
            (val) => {
                const stack = resolvePresetLayerIds?.(String(val || '').trim()) || [];
                reorderLayerListForActivation(stack.length ? stack : [String(val || '')]);
            },
            { immediate: true },
        );

        const {
            pendingBusPickRef,
            pendingReverseGeocodePickRef,
            pendingWeatherPickRef,
            startBusPointPick,
            startReverseGeocodePick,
            startWeatherPointPick,
            cancelWeatherPointPick,
            disposeAll: disposeInteractionPickers,
        } = createMapInteractionPickers({ mapInstance: this.mapInstance });

        const dropZone = useGisDropZone({
            onUpload: (payload: any) => emit('upload-data', payload),
            // 仅接收三维图层（cesium: 前缀）拖入二维地图，由 Home 层执行 3D → 2D 导入
            onLayerDrop: (layerId: string) => emit('drop-cesium-layer', { layerId }),
            canAcceptLayerDrop: (layerId: string) => layerId.startsWith(CESIUM_NODE_PREFIX),
        });
        this.isMapUploadDragging = dropZone.isDragging;
        this.mapUploadDragKind = dropZone.dragKind;
        this.handleMapUploadDragEnter = dropZone.handleDragEnter;
        this.handleMapUploadDragOver = dropZone.handleDragOver;
        this.handleMapUploadDragLeave = dropZone.handleDragLeave;
        this.handleMapUploadDrop = dropZone.handleDrop;

        const { detectIPLocale, getCurrentLocation, zoomToUser } = useUserLocation({
            mapInstance: this.mapInstance,
            userLocationSource,
            isDomestic: this.isDomestic,
            fitToLonLatExtent: (...args: any[]) =>
                (basemapPipeline.fitToLonLatExtent as (...a: any[]) => any)(...args),
            onLocationSynced: (payload) =>
                layerAndRoute.syncUserLocationManagedLayer({
                    ...payload,
                    getUserLocationLayer: () => userLocationLayerRef,
                    styles: mapStyles,
                }),
        });

        const layerAndRoute = createMapLayerAndRoutePipeline({
            mapInstanceRef: this.mapInstance,
            selectedLayerRef: this.selectedLayer,
            layerListRef: layerList,
            userDataLayers,
            drawSource,
            userLocationSource,
            busPickSource,
            busRouteSource,
            busRouteManagedLayerIdRef,
            getBusRouteLayer: () => busRouteLayerRef,
            tocStore,
            emit,
            message,
            refreshLayersState: () => bootstrapApi?.refreshLayersState(),
            setDrawStyle: (styleCfg: any) => setDrawStyleBridge(styleCfg),
        });

        const drawingActions = createMapDrawingActions({
            mapInstanceRef: this.mapInstance,
            drawSource,
            userDataLayers,
            isAttributeQueryEnabled,
            isReverseGeocodePickMode: this.isReverseGeocodePickMode,
            pendingReverseGeocodePickRef,
            tiandituTkRef: tiandituTk,
            message,
            emit,
            createStyleFromConfig: layerAndRoute.createStyleFromConfig,
            mergeStyleConfig: layerAndRoute.mergeStyleConfig,
            applyManagedLayerStyle: layerAndRoute.applyManagedLayerStyle,
            createManagedVectorLayer: layerAndRoute.createManagedVectorLayer,
            serializeManagedFeatures: layerAndRoute.serializeManagedFeatures,
            refreshUserLayerZIndex: layerAndRoute.refreshUserLayerZIndex,
            emitUserLayersChange: layerAndRoute.emitUserLayersChange,
            emitGraphicsOverview: layerAndRoute.emitGraphicsOverview,
            startReverseGeocodePick,
            drawPointByCoordinatesInput: layerAndRoute.searchFeature.drawPointByCoordinatesInput,
            getDrawLayerInstance: () => drawLayerInstance,
            getRemoveManagedLayerById: () => removeManagedLayerById,
        });
        setDrawStyleBridge = drawingActions.setDrawStyle;

        const { handleLayerChange, handleLayerOrderUpdate, dispose: disposeLayerControlHandlers } = createLayerControlHandlers({
            selectedLayerRef: this.selectedLayer,
            customMapUrlRef: customMapUrl,
            customMapStyleUrlRef: customMapStyleUrl,
            layerListRef: layerList,
            layerInstances,
            refreshLayersState: () => bootstrapApi?.refreshLayersState(),
            createAutoTileSourceFromUrl: createAutoTileSourceFromUrlLazy,
            message,
            mapInstanceRef: this.mapInstance,
            isAttributeQueryEnabledRef: isAttributeQueryEnabled,
            shouldSuppressIdentify: () =>
                Boolean(
                    pendingBusPickRef.value ||
                    pendingReverseGeocodePickRef.value ||
                    pendingWeatherPickRef.value ||
                    drawingActions.getDrawInteraction()?.getActive?.() ||
                    drawingActions.isGeometryEditActive?.(),
                ),
            emitBaseLayersChange: basemapPipeline.emitBaseLayersChangeBatched,
            onCustomLoadSuccess: () => {
                this.customLoadSuccessSeq.value += 1;
            },
            onIdentifyResult: (payload: any) => {
                if (payload?.schemaVersion === 1) {
                    emit('query-result', payload);
                    return;
                }
                const attrs = payload?.attributes || {};
                const fields = Object.entries(attrs)
                    .filter(([key, value]) => isDisplayableField(key, value))
                    .map(([key, value]) => ({ key, label: key, value }));
                if (!fields.length) return;
                emit('query-result', {
                    schemaVersion: 1,
                    sourceId: payload.sourceId || 'rsvc:unknown',
                    sourceName: payload.sourceName || payload.title || '在线服务',
                    sourceKind: 'service',
                    title: payload.title,
                    fields,
                    meta: {},
                });
            },
        });
        this.handleLayerChange = handleLayerChange;
        this.handleLayerOrderUpdate = handleLayerOrderUpdate;

        setCapabilitiesProxyBuilder((url: string) => buildRequestProxyUrl(url), 'ol');
        const olRemoteServiceAdapter = createOlRemoteServiceAdapter({
            mapInstanceRef: this.mapInstance,
        });

        let syncAttributeTableMapExtentImpl = () => {};
        const syncAttributeTableMapExtent = () => {
            syncAttributeTableMapExtentImpl();
        };

        const { bindMapEvents } = createMapEventHandlers({
            mapInstanceRef: this.mapInstance,
            currentCoordinateRef: this.currentCoordinate,
            currentZoomRef: this.currentZoom,
            emit,
            getDrawInteraction: drawingActions.getDrawInteraction,
            getSketchFeature: drawingActions.getSketchFeature,
            rightDragZoomControllerRef,
            isAttributeQueryEnabledRef: isAttributeQueryEnabled,
            tooltipRef: drawingActions.tooltipRef,
            syncAttributeTableMapExtent,
            pendingBusPickRef,
            pendingReverseGeocodePickRef,
            pendingWeatherPickRef,
            busPickSource,
            weatherPickSource,
            highlightManagedFeature: layerAndRoute.highlightManagedFeature,
        });

        const uiHandlers = createMapUIEventHandlers({
            mapInstanceRef: this.mapInstance,
            attrStoreRef: attrStore,
            emit,
            highlightManagedFeature: layerAndRoute.highlightManagedFeature,
            batchHighlightManagedFeatures: layerAndRoute.batchHighlightManagedFeatures,
            clearManagedFeatureHighlight: layerAndRoute.clearManagedFeatureHighlight,
            getCurrentHighlightedFeature: layerAndRoute.getCurrentHighlightedFeature,
            setCurrentHighlightedFeature: layerAndRoute.setCurrentHighlightedFeature,
            zoomToManagedFeature: layerAndRoute.zoomToManagedFeature,
            findManagedFeature: layerAndRoute.findManagedFeature,
            getUserDataLayers: () => userDataLayers,
            emitUserLayersChange: layerAndRoute.emitUserLayersChange,
            emitGraphicsOverview: layerAndRoute.emitGraphicsOverview,
            toggleGraticule: (...args: any[]) =>
                (basemapPipeline.toggleGraticule as (...a: any[]) => any)(...args),
            showDynamicSplitLinesRef: this.showDynamicSplitLines,
            selectedLayerRef: this.selectedLayer,
            INITIAL_VIEW,
            flyToView: (...args: any[]) =>
                (basemapPipeline.flyToView as (...a: any[]) => any)(...args),
            getLayerIndexById: basemapPipeline.getLayerIndexById,
        });
        syncAttributeTableMapExtentImpl = uiHandlers.syncAttributeTableMapExtent;

        removeManagedLayerById = layerAndRoute.userLayerFacade.removeUserLayer;

        containerActions = createMapContainerActions({
            mapInstanceRef: this.mapInstance,
            selectedLayerRef: this.selectedLayer,
            userDataLayers,
            message,
            getLayerIndexById: basemapPipeline.getLayerIndexById,
            handleLayerChange,
            syncUrlFromActiveMap: () => bootstrapApi?.syncUrlFromActiveMap(),
            setBaseLayerActiveDeferred: layerAndRoute.setBaseLayerActiveDeferred,
            switchLayerById: basemapPipeline.switchLayerById,
            emitBaseLayersChangeBatched: basemapPipeline.emitBaseLayersChangeBatched,
            emitUserLayersChange: layerAndRoute.emitUserLayersChange,
        });

        bootstrapApi = useMapBootstrap({
            getUrlSyncEnabled: () => props.urlSyncEnabled,
            emit,
            message,
            attrStore,
            urlParamStore,
            compassStore: this.compassStore,
            layerStore: this.layerStore,
            mapContainerRef: this.mapContainerRef,
            mapRef: this.mapRef,
            mapInstance: this.mapInstance,
            mapContainerRect: this.mapContainerRect,
            selectedLayer: this.selectedLayer,
            customMapUrl,
            showDynamicSplitLines: this.showDynamicSplitLines,
            currentZoom: this.currentZoom,
            currentCoordinate: this.currentCoordinate,
            componentUnmountedRef,
            tiandituTkRef: tiandituTk,
            getTiandituTk: () => TIANDITU_TK,
            drawSource,
            userLocationSource,
            busPickSource,
            weatherPickSource,
            busRouteSource,
            drawStyleConfig: drawingActions.drawStyleConfig,
            rightDragZoomControllerRef,
            styles: mapStyles,
            createStyleFromConfig: layerAndRoute.createStyleFromConfig,
            parseUrlToState: basemapPipeline.parseUrlToState,
            flyToView: basemapPipeline.flyToView,
            syncUrlFromMap: basemapPipeline.syncUrlFromMap,
            bindMapViewSync: basemapPipeline.bindMapViewSync,
            stopMapViewSync: basemapPipeline.stopMapViewSync,
            refreshLayerInstances: basemapPipeline.refreshLayerInstances,
            setGraticuleActive: basemapPipeline.setGraticuleActive,
            stopGraticule: basemapPipeline.stopGraticule,
            getLayerIdByIndex: basemapPipeline.getLayerIdByIndex,
            getLayerIndexById: basemapPipeline.getLayerIndexById,
            initializeBasemapLayers: basemapPipeline.initializeBasemapLayers,
            applyRuntimeMapTokens: basemapPipeline.applyRuntimeMapTokens,
            hydrateRuntimeMapTokens: basemapPipeline.hydrateRuntimeMapTokens,
            restoreSwipe: basemapPipeline.swipeFeature.restoreSwipe,
            clearSwipeCompareLayers: basemapPipeline.swipeFeature.clearSwipeCompareLayers,
            detachSwipeFromLayers: basemapPipeline.swipeFeature.detachSwipeFromLayers,
            disposeSwipe: basemapPipeline.swipeFeature.dispose,
            disposeDistrictManager: layerAndRoute.disposeDistrictManager,
            disposeInteractionPickers,
            disposeAllMonitors: basemapPipeline.disposeAllMonitors,
            disposeSelectionWatcher: basemapPipeline.disposeSelectionWatcher,
            bindBasemapSelectionWatcher: basemapPipeline.bindBasemapSelectionWatcher,
            refreshAllBasemapSourcesForHD: basemapPipeline.refreshAllBasemapSourcesForHD,
            emitBaseLayersChangeBatched: basemapPipeline.emitBaseLayersChangeBatched,
            emitUserLayersChange: layerAndRoute.emitUserLayersChange,
            syncAttributeTableMapExtent,
            bindMapEvents,
            getActiveRouteStepIndex: layerAndRoute.routeStepFeature.getCurrentStepIndex,
            clearRouteStepStyleCache: layerAndRoute.clearRouteStepStyleCache,
            zoomToUser,
            detectIPLocale,
            setCustomBasemapByUrl: containerActions.setCustomBasemapByUrl,
            setUserLayerVisibility: layerAndRoute.userLayerFacade.setUserLayerVisibility,
            setUserLayerOpacity: layerAndRoute.userLayerFacade.setUserLayerOpacity,
            setUserLayerNodata: layerAndRoute.userLayerFacade.setUserLayerNodata,
            setUserLayerColorRamp: layerAndRoute.userLayerFacade.setUserLayerColorRamp,
            toggleUserLayerExtent: layerAndRoute.userLayerFacade.toggleUserLayerExtent,
            resolveUserLayerExtent4326: layerAndRoute.userLayerFacade.resolveUserLayerExtent4326,
            listExtentSources: layerAndRoute.userLayerFacade.listExtentSources,
            removeUserLayer: layerAndRoute.userLayerFacade.removeUserLayer,
            renameUserLayer: containerActions.renameUserLayer,
            zoomToUserLayer: layerAndRoute.zoomToUserLayer,
            redeclareLayerCrs: layerAndRoute.redeclareLayerCrs,
            olRemoteServiceAdapter,
            layerInstances,
            userDataLayers,
            disposeExtentOverlay: layerAndRoute.disposeExtentOverlay,
            disposeLayerControlHandlers,
            setDrawLayerInstance: (layer) => {
                drawLayerInstance = layer;
            },
            setBusRouteLayer: (layer) => {
                busRouteLayerRef = layer;
            },
            setUserLocationLayer: (layer) => {
                userLocationLayerRef = layer;
            },
            onResetRuntimeState: () => {
                // 地图实例会被重建：复位网格层与 HUD（保留 mapWatchStop 以支持启动期切换补偿）
                tileGridOverlay.reset();
                this.showTileGridOverlay.value = false;
                layerAndRoute.resetManagedLayerIds();
                removeManagedLayerById = layerAndRoute.userLayerFacade.removeUserLayer;
                layerAndRoute.resetRouteBuilderApiCache();
            },
        });

        // ── 注册统一地图引擎适配器 (Phase 1 跨引擎架构) ──
        // onSetBasemap 用箭头延迟取 this.setBaseLayerActive：adapter 在此构造，而该方法在
        // 下方 containerActions 绑定后才赋值，直接传引用会拿到 undefined。
        const olAdapter = new OpenLayersAdapter({
            getMap: () => this.mapInstance.value,
            onSetBasemap: async (id: string) => {
                await this.setBaseLayerActive?.(id);
            },
            getBasemap: () => this.selectedLayer.value,
        });
        registerMapEngineAdapter(olAdapter);

        // 反向通道：图层树 / AI 对话直接改 selectedLayer 时不经过 adapter.setBasemap，
        // 需在此补发 basemap-change，否则订阅该事件的业务面板会与真实底图脱节。
        const stopBasemapNotify = watch(
            this.selectedLayer,
            (val) => {
                const nextId = String(val || '').trim();
                if (nextId) olAdapter.notifyExternalBasemapChange(nextId);
            },
        );

        onUnmounted(() => {
            tileGridOverlay.dispose();
            stopBasemapNotify();
            unregisterMapEngineAdapter('openlayers');
        });

        // ── 绑定全部公共方法与对外接口 ──
        this.handleToggleGraticule = uiHandlers.handleToggleGraticule;
        this.handleSearchJump = layerAndRoute.searchFeature.handleSearchJump;
        this.resetView = uiHandlers.resetView;
        this.zoomToUser = zoomToUser;
        this.handleLocateMe = () => zoomToUser({ animate: true, confirmBeforeMove: false });
        this.handleJumpToCoordinates = uiHandlers.handleJumpToCoordinates;

        this.updateViewByParams = uiHandlers.updateViewByParams;
        this.locateAddress = basemapPipeline.locateAddress;
        this.addUserDataLayer = layerAndRoute.userLayerFacade.addUserDataLayer;
        const unregisterImport = registerImportPort({ engine: 'ol', sceneId: 'ol-main',
            execute: (request, context) => {
                if (request.source.kind !== 'upload') throw Object.assign(new Error('二维视图不支持此数据入口'), { code: 'UNSUPPORTED_SOURCE' });
                return layerAndRoute.userLayerFacade.addUserDataLayer(request.source.payload, context);
            } });
        onUnmounted(unregisterImport);
        this.exportUserLayerGeoJSON = containerActions.exportUserLayerGeoJSON;
        this.exportUserLayerFor3D = containerActions.exportUserLayerFor3D;
        this.exportUserLayerRasterSource = containerActions.exportUserLayerRasterSource;
        this.activateInteraction = drawingActions.activateInteraction;
        this.clearInteractions = drawingActions.clearInteractions;
        this.getCurrentLocation = getCurrentLocation;
        this.startBusPointPick = startBusPointPick;
        this.startWeatherPointPick = startWeatherPointPick;
        this.cancelWeatherPointPick = cancelWeatherPointPick;
        this.clearWeatherPickMarker = () => weatherPickSource.clear();
        this.drawRoutePlan = layerAndRoute.drawRoutePlan;
        this.zoomToRouteStep = layerAndRoute.routeStepFeature.zoomToRouteStep;
        this.previewRouteStep = layerAndRoute.routeStepFeature.previewRouteStep;
        this.clearRouteStepPreview = layerAndRoute.routeStepFeature.clearRouteStepPreview;
        this.syncRouteOverlays = layerAndRoute.routeInputOverlay.syncRouteOverlays;
        this.setDrawStyle = drawingActions.setDrawStyle;
        this.updateDrawingStyleParams = drawingActions.updateDrawingStyleParams;
        this.deleteSelectedDrawingFeature = drawingActions.deleteSelectedDrawingFeature;
        this.updateSelectedDrawingStyle = drawingActions.updateSelectedDrawingStyle;
        this.activateGeometryEditForLayer = drawingActions.activateGeometryEditForLayer;
        this.setUserLayerStyle = layerAndRoute.userLayerFacade.setUserLayerStyle;
        this.applyStyleTemplate = layerAndRoute.userLayerFacade.applyStyleTemplate;
        this.setUserLayerVisibility = layerAndRoute.userLayerFacade.setUserLayerVisibility;
        this.setUserLayerOpacity = layerAndRoute.userLayerFacade.setUserLayerOpacity;
        this.setUserLayerNodata = layerAndRoute.userLayerFacade.setUserLayerNodata;
        this.setUserLayerColorRamp = layerAndRoute.userLayerFacade.setUserLayerColorRamp;
        this.toggleUserLayerExtent = layerAndRoute.userLayerFacade.toggleUserLayerExtent;
        this.resolveUserLayerExtent4326 = layerAndRoute.userLayerFacade.resolveUserLayerExtent4326;
        this.listExtentSources = layerAndRoute.userLayerFacade.listExtentSources;
        this.setUserLayerLabelVisibility = layerAndRoute.userLayerFacade.setUserLayerLabelVisibility;
        this.calcLayerGeometry = layerAndRoute.userLayerFacade.calcLayerGeometry;
        this.setBaseLayerActive = containerActions.setBaseLayerActive;
        this.setLayerVisibility = layerAndRoute.setLayerVisibility;
        this.zoomToUserLayer = layerAndRoute.zoomToUserLayer;
        this.zoomToManagedFeature = layerAndRoute.zoomToManagedFeature;
        this.removeUserLayer = layerAndRoute.userLayerFacade.removeUserLayer;
        this.reorderUserLayers = layerAndRoute.userLayerFacade.reorderUserLayers;
        this.handleAttributeTableFocusFeature = uiHandlers.handleAttributeTableFocusFeature;
        this.handleAttributeTableHighlightFeature = uiHandlers.handleAttributeTableHighlightFeature;
        this.handleAttributeTableCellEdit = uiHandlers.handleAttributeTableCellEdit;
        this.handleAttributeTableDeleteFeature = uiHandlers.handleAttributeTableDeleteFeature;
        this.soloUserLayer = layerAndRoute.userLayerFacade.soloUserLayer;
        this.renameUserLayer = containerActions.renameUserLayer;
        this.viewUserLayer = layerAndRoute.viewUserLayer;
        this.zoomToGraphics = drawingActions.zoomToGraphics;
        this.focusDistrictByAdcode = layerAndRoute.focusDistrictByAdcode;
        this.setDistrictLayerVisibility = layerAndRoute.setDistrictLayerVisibility;
        this.setDistrictLabelVisibility = layerAndRoute.setDistrictLabelVisibility;
        this.removeDistrictLayer = layerAndRoute.removeDistrictLayer;
        this.drawPointByCoordinatesInput = layerAndRoute.searchFeature.drawPointByCoordinatesInput;
        this.drawAmapAoiByDetailJsonInput = layerAndRoute.searchFeature.drawAmapAoiByDetailJsonInput;
        this.addSearchResultLayer = layerAndRoute.searchFeature.createSearchResultLayer;
        this.toggleLayerCRS = layerAndRoute.toggleLayerCRS;
        this.toggleSearchLayerCRS = layerAndRoute.toggleSearchLayerCRS;
        this.redeclareLayerCrs = layerAndRoute.redeclareLayerCrs;
        this.exportLayerCoordinates = containerActions.exportLayerCoordinates;
        this.runSpatialAnalysis = layerAndRoute.runSpatialAnalysis;
        this.getMapExtent = containerActions.getMapExtent;
        this.getCurrentViewState = basemapPipeline.getCurrentViewState;
        this.isStartupViewSettled = bootstrapApi.isStartupViewSettled;
        this.syncViewFromCesium = basemapPipeline.syncViewFromCesium;
        this.getMapSize = basemapPipeline.getMapSize;
        this.getOlView = basemapPipeline.getOlView;
        this.updateSize = () => {
            this.mapInstance.value?.updateSize?.();
        };
        this.setCustomBasemapByUrl = containerActions.setCustomBasemapByUrl;
        this.zoomToRemoteService = (id: string) => olRemoteServiceAdapter?.zoomTo?.(id) ?? false;
    }
}
