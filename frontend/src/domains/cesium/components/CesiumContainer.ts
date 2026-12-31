/**
 * 功能名称：Cesium 三维地球主容器组件逻辑层
 * 说    明：采用视图层（CesiumContainer.vue）与逻辑层（CesiumContainer.ts）分离范式；
 *           具体实现下沉至 useCesiumBootstrap、useCesiumLayerAdapter、useCesiumAtmosphereAndHud
 *           与 useCesiumSceneFacade，本文件负责领域端口注册、依赖装配与对外统一暴露。
 */
import {
    computed,
    defineAsyncComponent,
    defineComponent,
    markRaw,
    onUnmounted,
    ref,
    watch,
    type ComputedRef,
    type ExtractPropTypes,
    type Ref,
    type SetupContext,
} from 'vue';
import { defineResilientAsync } from '@common/utils/defineResilientAsync';
import { Copy, Eye, EyeOff, House } from '@lucide/vue';
import '@cesium-domain/vendors/cesium-navigation/styles/cesium-navigation.css';

import { registerMapEngineAdapter, unregisterMapEngineAdapter } from '@common/map-adapter';
import { CesiumAdapter } from '@cesium-domain/adapter';
import { useMessage } from '@common/shell/useMessage';
import { translate as t } from '@common/app/useLocale';
import { getRuntimeMapTokensSync } from '@common/services/runtimeMapTokens';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import { compassBgVars } from '@common/compass/utils/compassStyleUtils';
const FengShuiCompassSvg = defineAsyncComponent(() => import('@common/compass/svg/feng-shui-compass-svg.vue'));
const PalaceExplanationPanel = defineAsyncComponent(() => import('@common/compass/components/PalaceExplanationPanel.vue'));

const CesiumAdvancedEffects = defineAsyncComponent(() => import('./CesiumAdvancedEffects.vue'));
const CesiumToolPanel = defineAsyncComponent(() => import('./CesiumToolPanel.vue'));
import GisDropOverlay from '@common/components/GisDropOverlay.vue';
const CesiumDataImportDialog = defineAsyncComponent(() => import('./CesiumDataImportDialog.vue'));
const FluidSimulationPanel = defineAsyncComponent(() => import('@cesium-domain/modules/fluid-simulation/FluidSimulationPanel.vue'));
const PlayerGuidePanel = defineAsyncComponent(() => import('@cesium-domain/modules/player-controller/PlayerGuidePanel.vue'));
const NavGuideHUD = defineAsyncComponent(() => import('@cesium-domain/modules/player-controller/NavGuideHUD.vue'));
const NavTargetPicker = defineAsyncComponent(() => import('@cesium-domain/modules/player-controller/NavTargetPicker.vue'));

import { registerCesiumTreePort } from '../layers/toc-adapters/registerCesiumTreePort';
import { useCesiumLayersStore } from '@cesium-domain/stores/cesiumLayers';
import { useDrawMeasureStore } from '@cesium-domain/stores/useDrawMeasureStore';
import { useCesiumLayers } from '../composables/layers/useCesiumLayers';
import { useCesiumUrlTracking, type CesiumResumeViewOptions } from '../composables/layers/useCesiumUrlTracking';
import {
    PLANAR_SOURCE_ID,
    ROUTE_FLY_SOURCE_ID,
    useCesiumLayerAdapter,
} from '../composables/layers/useCesiumLayerAdapter';
import { useCesiumHeightSampler } from '../composables/terrain/useCesiumHeightSampler';
import { useCesiumDataImport } from '../composables/dataImport/useCesiumDataImport';
import { createCesiumDataOpsHandlers } from '../composables/dataImport/useCesiumDataOpsHandlers';
import { useCesiumInteractions } from '../composables/interaction/useCesiumInteractions';
import { useCesiumBatchPicking } from '../composables/interaction/useCesiumBatchPicking';
import { useCesiumSceneFacade } from '../composables/interaction/useCesiumSceneFacade';
import { useCesiumSceneActions } from '../composables/camera/useCesiumSceneActions';
import { useCesiumCameraEnhanced } from '../composables/camera/useCesiumCameraEnhanced';
import { createCesiumAttrViewExtentSync } from '../composables/camera/useCesiumAttrViewExtentSync';
import { useCesiumModelManager } from '../composables/models/useCesiumModelManager';
import { createCesiumDrawMeasureFeature } from '../composables/draw/useCesiumDrawMeasure';
import { createCesiumRouteFeature } from '../composables/draw/useCesiumRouteRendering';
import { useCesiumToolModules } from '../composables/toolModules/useCesiumToolModules';
import { useCesiumAtmosphereAndHud } from '../composables/scene/useCesiumAtmosphereAndHud';
import { useCesiumBootstrap } from '../composables/core/useCesiumBootstrap';
import { useCesiumWind } from '@cesium-domain/modules/wind/useCesiumWind';
import { usePlayerController } from '@cesium-domain/modules/player-controller/usePlayerController';
import { useCesiumCompass } from '../composables/compass/useCesiumCompass';

const ShallowWaterOverlay = defineResilientAsync(
    () => import('@cesium-domain/modules/shallow-water/ShallowWaterOverlay.vue'),
    { label: '水面特效模块加载失败，请重试', minHeight: 80 },
);

// 模块加载即注册图层树端口（早于组件挂载，图层树首帧即可见「三维数据」分组）
registerCesiumTreePort();

// 一、Emits
type EmitsType = {
    'view-sync': [payload?: any];
    ready: [];
    'load-failed': [payload?: any];
    'drop-ol-layer': [payload?: any];
};

// 二、Props
const propDefine = {
    /** 视图是否真正显示（与 v-show 一致）：决定渲染恢复、视点恢复与暂停共享状态写入。 */
    active: { type: Boolean, default: true },
    /** 是否允许把相机/底图写回 URL：引擎切换冻结窗口内为 false，避免两套引擎争写同一地址栏。 */
    urlSyncEnabled: { type: Boolean, default: true },
} as const;

// 三、组件注册入口
export default defineComponent({
    name: 'CesiumContainer',
    components: {
        ShallowWaterOverlay,
        CesiumToolPanel,
        PlayerGuidePanel,
        NavGuideHUD,
        NavTargetPicker,
        CesiumDataImportDialog,
        FengShuiCompassSvg,
        PalaceExplanationPanel,
        GisDropOverlay,
        Eye,
        EyeOff,
        Copy,
        House,
    },
    props: propDefine,
    emits: ['view-sync', 'ready', 'load-failed', 'drop-ol-layer'],
    setup(props, ctx) {
        return new Instance(ctx, props);
    },
});

// 四、组件实例
export class Instance {
    // ── 动态组件引用（<component :is="..."> 绑定） ──
    public CesiumAdvancedEffects = markRaw(CesiumAdvancedEffects);
    public FluidSimulationPanel = markRaw(FluidSimulationPanel);
    public t = t;

    // ── 状态 Refs ──
    public showPlayerGuide = ref(true);
    public navPickerVisible = ref(false);
    public cesiumReady = ref(false);
    public bootComplete = ref(false);
    public fluidPanelRef = ref<any>(null);
    public fluidPanelMounted = ref(false);
    public hasAnyAdvancedEffect!: ComputedRef<boolean>;
    public isReverseGeocodePickMode!: Ref<boolean>;
    public isDragOver!: Ref<boolean>;
    /** 拖拽类型：file = 本地文件，layer = TOC 图层跨引擎拖拽 */
    public dragOverKind!: Ref<'file' | 'layer' | ''>;
    public isTouch!: Ref<boolean>;
    public hudVisible!: Ref<boolean>;

    // ── 风水罗盘（3D HUD + 贴地实体） ──
    public compassStore = useCompassStore();
    public compassBgVars = compassBgVars;

    // ── 图层、地形、面板配置 ──
    public activeBasemap!: Ref<string>;
    public activeTerrain!: Ref<string>;
    public customIonHeightOffset!: Ref<number>;
    public customIonTilesetReady!: Ref<boolean>;
    public customXyzBasemapUrl!: Ref<string>;
    public basemapOptions!: Ref<any[]>;
    public terrainOptions!: any[];
    public overlayOptions!: Ref<any[]>;
    public cesiumToolPanelOpen!: Ref<boolean>;
    public advancedEffectControls!: Ref<any>;
    public fluidParams!: Ref<any>;
    public shallowWaterVisible!: Ref<boolean>;
    public shallowWaterParams!: Ref<any>;
    public toolModules!: Ref<any>;
    public routeFlyState!: Ref<any>;
    public routeFlyHudTip!: ComputedRef<string>;

    // ── 控制器与数据弹窗状态 ──
    public playerController!: any;
    public modelManager!: any;
    public cameraEnhanced!: any;
    public heightSampler!: any;
    public pendingGltfFile!: ComputedRef<any>;
    public repositionTarget!: ComputedRef<any>;
    public gltfLoading!: ComputedRef<boolean>;
    public gltfLoadError!: ComputedRef<string>;
    public coordinateGroups!: ComputedRef<any>;
    public mobileCoordinateText!: ComputedRef<string>;
    public hudToggleTitle!: ComputedRef<string>;
    public displayTileZoom!: ComputedRef<string>;

    // ── 模板事件回调 ──
    public onDragOver!: (event: DragEvent) => void;
    public onDragLeave!: (event: DragEvent) => void;
    public onDrop!: (event: DragEvent) => Promise<void>;
    public handleToolAction!: (...args: any[]) => any;
    public handleToolControlChange!: (...args: any[]) => any;
    public handleFluidStateChange!: (...args: any[]) => any;
    public handleOverlayToggle!: (...args: any[]) => any;
    public handleCustomBasemapSubmit!: (...args: any[]) => any;
    public handleRemoteServiceSubmit!: (...args: any[]) => any;
    public handleDataImport!: (...args: any[]) => Promise<any>;
    public handleImportTilesetZip!: (...args: any[]) => any;
    public handleImportTilesetFolder!: (...args: any[]) => any;
    public handleImportTilesetSample!: (...args: any[]) => any;
    public handleNavTargetSelect!: (type: string) => void;
    public handleGltfCoordConfirm!: (...args: any[]) => any;
    public handleGltfCoordCancel!: (...args: any[]) => any;
    public copyActiveCoordinateDisplay!: () => Promise<void>;
    public handleHomeClick!: () => void;

    // ── 对外暴露接口（原 defineExpose） ──
    public getViewer!: () => any;
    public getCesium!: () => any;
    public getCurrentViewState!: () => any;
    public resumeView!: (options?: CesiumResumeViewOptions) => void;
    public waitForViewIdle!: (opts?: any) => Promise<any>;
    public setBasemapById!: (presetId: string) => Promise<boolean>;
    public focusDistrictByAdcode!: (payload?: any) => Promise<boolean>;
    public toggleReverseGeocodePick!: () => Promise<void>;
    public zoomToRemoteService!: (serviceId: string) => any;
    public importUserData!: (data: any) => Promise<any>;
    public importCoordinatePoint!: (payload: any) => Promise<any>;
    public importAmapAoiJson!: (payload: any) => Promise<any>;
    public focusAttributeFeature!: (entityId: string) => void;
    public redeclareLayerCrs!: (payload?: { layerId?: string; crs?: string }) => Promise<boolean>;
    public activateCesiumInteraction!: (type: string) => any;
    public updateCesiumDrawingStyle!: (patch: any) => any;
    public updateCesiumLayerStyle!: (id: string, patch: any) => boolean;
    public finishCesiumDraw!: () => any;
    public cancelCesiumDraw!: () => any;
    public flyToCesiumDrawing!: () => any;
    public getCesiumDrawState!: () => any;
    public startRoutePointPick!: (type: string) => any;
    /** 统一路线规划（V3.7.54）：与二维侧同签名的 4 个回调 */
    public drawRoutePlan!: (plan: any) => any;
    public zoomToRouteStep!: (stepIndex: number, options?: any) => any;
    public previewRouteStep!: (stepIndex: number) => any;
    public clearRouteStepPreview!: () => boolean;
    public syncRouteOverlays!: (state: any, options?: any) => void;
    public jumpTo!: (lng: number, lat: number, heightMeters?: number) => boolean;
    public measureGroundResolution!: () => number | null;
    public getCameraHeight!: () => number | null;
    public setCameraHeightKeepOrientation!: (heightMeters: number) => void;

    constructor(ctx: SetupContext<EmitsType>, props: ExtractPropTypes<typeof propDefine>) {
        const message = useMessage();
        const emit = ctx.emit as (event: any, ...args: any[]) => void;

        let cesiumNs: any = null;
        let viewerInstance: any = null;
        const runtimeMapTokens = ref(getRuntimeMapTokensSync());

        const getViewer = () => viewerInstance;
        const setViewer = (v: any) => {
            viewerInstance = v;
        };
        const getCesium = () => cesiumNs || (window as any).Cesium;
        const setCesium = (ns: any) => {
            cesiumNs = ns;
        };
        const getTiandituToken = () => runtimeMapTokens.value.tiandituTk;
        const getOvitalTdtkey = () => runtimeMapTokens.value.ovitalTdtkey;
        const getHenuArcgisToken = () => runtimeMapTokens.value.henuArcgisToken;
        const getCesiumIonToken = () => runtimeMapTokens.value.cesiumIonToken;

        this.getViewer = getViewer;
        this.getCesium = getCesium;

        // ── 注册统一三维地图引擎适配器 (Phase 1 跨引擎架构) ──
        // onSetBasemap 用箭头延迟取 this.setBasemapById：adapter 在此构造，而该方法由
        // sceneFacade 在下方赋值，直接传引用会拿到 undefined。
        const cesiumAdapter = new CesiumAdapter({
            getViewer,
            onSetBasemap: async (id: string) => {
                return this.setBasemapById?.(id) ?? false;
            },
            // activeBasemap 由 layers store 在下方赋值，箭头延迟求值可规避构造时序问题
            getBasemap: () => String(this.activeBasemap?.value || ''),
        });
        registerMapEngineAdapter(cesiumAdapter);

        let disposeCesiumCompass: (() => void) | null = null;
        onUnmounted(() => {
            unregisterMapEngineAdapter('cesium');
            disposeCesiumCompass?.();
        });

        const heightSampler = useCesiumHeightSampler({ getViewer, getCesium });
        this.heightSampler = heightSampler;

        const dataImport = useCesiumDataImport({
            getViewer,
            getCesium,
            message,
            heightSampler,
            isActive: () => props.active,
            // 导入贴地失败 / 高度异常为 0 时的降级：主动切回平面地形并同步工具栏地形选择
            disableTerrain: () => {
                const active = this.activeTerrain;
                if (!active || active.value === 'ellipsoid') return false;
                active.value = 'ellipsoid';
                return true;
            },
        });

        const cesiumCompass = useCesiumCompass({
            getCesium,
            getViewer,
            compassStore: this.compassStore,
            cesiumReady: this.cesiumReady,
            loadedDataSources: dataImport.loadedDataSources as Ref<any[]>,
            sourceName: String(t('compass.title')),
        });
        disposeCesiumCompass = cesiumCompass.dispose;

        const layers = useCesiumLayers({
            getViewer,
            getCesium,
            message,
            tiandituToken: getTiandituToken,
            ovitalTdtkeyToken: getOvitalTdtkey,
            henuArcgisToken: getHenuArcgisToken,
            cesiumIonToken: getCesiumIonToken,
            dataImport,
        });

        this.activeBasemap = layers.activeBasemap;

        // 反向通道：三维控制台 / AI 对话直接改 activeBasemap 时不经过 adapter.setBasemap，
        // 需在此补发 basemap-change，否则订阅该事件的业务面板会与真实底图脱节。
        const stopBasemapNotify = watch(this.activeBasemap, (val) => {
            const nextId = String(val || '').trim();
            if (nextId) cesiumAdapter.notifyExternalBasemapChange(nextId);
        });
        onUnmounted(() => {
            stopBasemapNotify();
        });
        this.activeTerrain = layers.activeTerrain;
        this.customXyzBasemapUrl = layers.customXyzBasemapUrl;
        this.customIonHeightOffset = layers.customIonHeightOffset;
        this.customIonTilesetReady = layers.customIonTilesetReady;
        this.basemapOptions = layers.basemapOptions;
        this.terrainOptions = layers.terrainOptions;
        this.overlayOptions = layers.overlayOptions;
        this.handleOverlayToggle = layers.handleOverlayToggle;
        this.handleCustomBasemapSubmit = layers.handleCustomBasemapSubmit;
        this.handleRemoteServiceSubmit = layers.handleRemoteServiceSubmit;
        this.zoomToRemoteService = layers.zoomToRemoteService;

        const interactions = useCesiumInteractions({
            getViewer,
            getCesium,
            isCoordinateHudActive: () => Boolean(this.hudVisible?.value),
        });
        const urlTracking = useCesiumUrlTracking({
            isActive: () => props.urlSyncEnabled,
            getViewer,
            getCesium,
            onCameraViewSync: (payload: any) => emit('view-sync', payload),
            onBasemapRestore: (selection: any) => {
                const normalized = typeof selection === 'string' ? { id: selection } : selection;
                if (!normalized?.id) return;

                if (normalized.id === 'custom') {
                    if (
                        layers.customXyzBasemapUrl.value &&
                        layers.activeBasemap.value === 'custom' &&
                        getViewer() &&
                        getCesium()
                    ) {
                        layers.applyBasemap('custom', { forceReload: true });
                    } else if (layers.activeBasemap.value !== 'custom') {
                        layers.activeBasemap.value = 'custom';
                    }
                    return;
                }

                if (layers.activeBasemap.value !== normalized.id) {
                    layers.activeBasemap.value = normalized.id;
                }
            },
        });

        const sceneActions = useCesiumSceneActions({ getViewer, getCesium });
        const wind = useCesiumWind({ getViewer, getCesium, message });
        const modelManager = useCesiumModelManager({ getViewer, getCesium, message });
        const cameraEnhanced = useCesiumCameraEnhanced({ getViewer, getCesium });
        const attrViewExtentSync = createCesiumAttrViewExtentSync({ getViewer, getCesium });
        this.modelManager = modelManager;
        this.cameraEnhanced = cameraEnhanced;

        const cesiumLayersStore = useCesiumLayersStore();
        registerCesiumTreePort();
        const drawMeasureStore = useDrawMeasureStore();
        const drawMeasureFeature = createCesiumDrawMeasureFeature({
            getCesium,
            getViewer,
            cesiumLayersStore,
            getLabel: (key: string) => t(`cesium.drawMeasure.label.${key}`),
            onResult: (result: any) => {
                drawMeasureStore.setResult(result, result.summary || '');
            },
            onStateChange: (state: any) => {
                drawMeasureStore.setActiveType(state.drawing ? state.mode : null);
            },
            onRemoved: (id: string) => {
                if (drawMeasureStore.lastResult?.id === id) drawMeasureStore.setResult(null);
            },
            onReject: (code: string) => {
                if (code === 'need-more-points') {
                    message.warning(t('cesium.drawMeasure.toast.needMorePoints'));
                } else if (code === 'need-second-click') {
                    message.warning(t('cesium.drawMeasure.toast.needSecondClick'));
                } else if (code === 'failed') {
                    message.warning(t('cesium.drawMeasure.toast.failed'));
                }
            },
        });

        drawMeasureFeature.setMeasureOptions(drawMeasureStore.measureOptions);
        drawMeasureFeature.updateStyle(drawMeasureStore.style);

        const routeFeature = createCesiumRouteFeature({
            getCesium,
            getViewer,
            cesiumLayersStore,
        });

        const playerController = usePlayerController({ getViewer, getCesium, message });
        this.playerController = playerController;
        playerController.setOpenNavDialogHandler(() => {
            this.navPickerVisible.value = true;
        });

        this.handleNavTargetSelect = (type: string) => {
            if (type === 'pick') {
                playerController.startNavPick();
            } else if (type === 'search') {
                message.info(t('cesium.toast.navUseSearch'));
            } else if (type === 'data') {
                message.info(t('cesium.toast.navClickFeature'));
                playerController.startNavPick();
            }
        };

        this.pendingGltfFile = computed(() => dataImport.pendingGltfFile.value);
        this.repositionTarget = computed(() => dataImport.repositionTarget?.value);
        this.gltfLoading = computed(() => !!dataImport.gltfLoading.value);
        this.gltfLoadError = computed(() => dataImport.gltfLoadError.value || '');

        const syncModuleWorkingSource = (id: string, defaultName: string, info: any) => {
            const loadedSources = dataImport.loadedDataSources as Ref<any[]>;
            const list = loadedSources.value || [];
            const exists = list.some((item: any) => item.id === id);
            if (info?.present && info.dataSource && !exists) {
                loadedSources.value = [
                    ...list,
                    { id, name: info.name || defaultName, type: 'wayline', entity: info.dataSource, managedByModule: true },
                ];
            } else if (!info?.present && exists) {
                loadedSources.value = list.filter((item: any) => item.id !== id);
            }
        };
        const syncPlanarSourceRecord = (info: any) =>
            syncModuleWorkingSource(PLANAR_SOURCE_ID, t('cesium.module.planarRoute.msg.defaultRouteName'), info);
        const syncRouteFlySourceRecord = (info: any) =>
            syncModuleWorkingSource(ROUTE_FLY_SOURCE_ID, t('cesium.module.routeFly.sourceName'), info);

        const toolModulesFeature = useCesiumToolModules({
            fluidPanelRef: this.fluidPanelRef,
            fluidPanelMounted: this.fluidPanelMounted,
            sceneActions,
            wind,
            playerController,
            getViewer,
            getCesium,
            syncPlanarSource: syncPlanarSourceRecord,
            syncRouteFlySource: syncRouteFlySourceRecord,
        });

        this.cesiumToolPanelOpen = toolModulesFeature.toolPanelOpen;
        this.advancedEffectControls = toolModulesFeature.advancedEffectControls;
        this.hasAnyAdvancedEffect = computed(() => {
            const c = toolModulesFeature.advancedEffectControls.value;
            return Boolean(c?.fog || c?.hbao || c?.tiltShift || c?.atmosphere);
        });
        this.fluidParams = toolModulesFeature.fluidParams;
        this.shallowWaterVisible = toolModulesFeature.shallowWaterVisible;
        this.shallowWaterParams = toolModulesFeature.shallowWaterParams;
        this.toolModules = toolModulesFeature.toolModules;
        this.handleToolAction = toolModulesFeature.handleToolAction;
        this.handleToolControlChange = toolModulesFeature.handleToolControlChange;
        this.handleFluidStateChange = toolModulesFeature.handleFluidStateChange;
        this.routeFlyState = toolModulesFeature.routeFlyState;

        this.routeFlyHudTip = computed(() => {
            const s = toolModulesFeature.routeFlyState.value;
            const stateKey = s.isDrawing
                ? 'drawing'
                : s.isPaused
                  ? 'paused'
                  : s.isFlying
                    ? 'flying'
                    : 'ready';
            const tip = String(t(`cesium.module.routeFly.hud.${stateKey}`));
            if (!tip.startsWith('cesium.module.')) return tip;
            const statusText = String(t(`cesium.module.routeFly.status.${stateKey}`));
            return statusText.startsWith('cesium.module.') ? '' : statusText;
        });

        let bootstrapApi: ReturnType<typeof useCesiumBootstrap> | null = null;

        const dataOpsHandlers = createCesiumDataOpsHandlers({
            dataImport,
            repositionTargetRef: this.repositionTarget,
            getCesium,
            isComponentUnmounted: () => bootstrapApi?.isComponentUnmounted() ?? false,
        });
        this.handleDataImport = dataOpsHandlers.handleDataImport;
        this.handleImportTilesetSample = dataOpsHandlers.handleImportTilesetSample;
        this.handleImportTilesetZip = dataOpsHandlers.handleImportTilesetZip;
        this.handleImportTilesetFolder = dataOpsHandlers.handleImportTilesetFolder;
        this.handleGltfCoordConfirm = dataOpsHandlers.handleGltfCoordConfirm;
        this.handleGltfCoordCancel = dataOpsHandlers.handleGltfCoordCancel;

        const layerAdapter = useCesiumLayerAdapter({
            getCesium,
            getViewer,
            isActive: () => props.active,
            message,
            dataImport,
            cesiumLayersStore,
            drawMeasureFeature,
            routeFeature,
            zoomToRemoteService: layers.zoomToRemoteService,
            getRsvcHandlers: () => ({
                setMaterial: dataOpsHandlers.handleDataSetMaterial,
                setBrightness: dataOpsHandlers.handleDataSetBrightness,
                reposition: dataOpsHandlers.handleDataReposition,
                stretchHeight: dataOpsHandlers.handleDataStretchHeight,
            }),
            getDetachCallbacks: () => ({
                detachPlanarWorkingSet: toolModulesFeature.detachPlanarWorkingSet,
                detachRouteFlyWorkingSet: toolModulesFeature.detachRouteFlyWorkingSet,
            }),
        });
        this.redeclareLayerCrs = layerAdapter.redeclareLayerCrs;
        this.focusAttributeFeature = layerAdapter.focusAttributeFeature;

        const hudAndAtmosphere = useCesiumAtmosphereAndHud({
            getCesium,
            getViewer,
            message,
            cesiumReady: this.cesiumReady,
            coordinateParts: interactions.coordinateParts,
            coordinateDisplay: interactions.coordinateDisplay,
            playerController,
            flyToHome: sceneActions.flyToHome,
            baseAtmosphereParams: toolModulesFeature.baseAtmosphereParams,
            atmosphereParams: toolModulesFeature.atmosphereParams,
            cloudParams: toolModulesFeature.cloudParams,
        });
        this.isTouch = hudAndAtmosphere.isTouch;
        this.coordinateGroups = hudAndAtmosphere.coordinateGroups;
        this.mobileCoordinateText = hudAndAtmosphere.mobileCoordinateText;
        this.copyActiveCoordinateDisplay = hudAndAtmosphere.copyActiveCoordinateDisplay;
        this.hudVisible = hudAndAtmosphere.hudVisible;
        watch(this.hudVisible, (visible) => {
            if (!visible) interactions.cancelPendingMove();
        });
        this.hudToggleTitle = hudAndAtmosphere.hudToggleTitle;
        this.displayTileZoom = hudAndAtmosphere.displayTileZoom;
        this.handleHomeClick = hudAndAtmosphere.handleHomeClick;

        const sceneFacade = useCesiumSceneFacade({
            getCesium,
            getViewer,
            emit,
            message,
            cesiumReady: this.cesiumReady,
            activeBasemap: layers.activeBasemap,
            basemapOptions: layers.basemapOptions,
            layers,
            syncBasemapToUrl: urlTracking.syncBasemapToUrl,
            dataImport,
            handleDataImport: dataOpsHandlers.handleDataImport,
        });
        this.getCurrentViewState = sceneFacade.getCurrentViewState;
        this.waitForViewIdle = sceneFacade.waitForViewIdle;
        this.setBasemapById = sceneFacade.setBasemapById;
        this.focusDistrictByAdcode = sceneFacade.focusDistrictByAdcode;
        this.isReverseGeocodePickMode = sceneFacade.isReverseGeocodePickMode;
        this.toggleReverseGeocodePick = sceneFacade.toggleReverseGeocodePick;
        this.importUserData = sceneFacade.importUserData;
        this.importCoordinatePoint = sceneFacade.importCoordinatePoint;
        this.importAmapAoiJson = sceneFacade.importAmapAoiJson;
        this.isDragOver = sceneFacade.isDragOver;
        this.dragOverKind = sceneFacade.dragOverKind;
        this.onDragOver = sceneFacade.onDragOver;
        this.onDragLeave = sceneFacade.onDragLeave;
        this.onDrop = sceneFacade.onDrop;
        this.jumpTo = sceneFacade.jumpTo;
        this.measureGroundResolution = sceneFacade.measureGroundResolution;
        this.getCameraHeight = sceneFacade.getCameraHeight;
        this.setCameraHeightKeepOrientation = sceneFacade.setCameraHeightKeepOrientation;
        let pendingViewRestore = false;
        let pendingResumeOptions: CesiumResumeViewOptions | undefined;
        this.resumeView = (options) => {
            const viewer = getViewer();
            if (!props.active || !this.cesiumReady.value || !viewer || viewer.isDestroyed?.()) {
                pendingViewRestore = true;
                pendingResumeOptions = options;
                return;
            }
            const opts = options ?? pendingResumeOptions;
            pendingViewRestore = false;
            pendingResumeOptions = undefined;
            if (!opts?.skipResize) viewer.resize();
            urlTracking.restoreBasemapFromUrl();
            urlTracking.applyCameraTargetOrUrl(opts);
            viewer.scene?.requestRender?.();
        };
        watch(this.cesiumReady, (ready) => {
            // 初始化尚未完成就往返切换时，等 Viewer 就绪再应用最新的目标视点。
            if (ready && props.active && pendingViewRestore) this.resumeView();
        });
        watch(() => props.active, (active) => {
            // 冻结窗口结束、视图真正显示后补做挂起的视点恢复。
            if (active && this.cesiumReady.value && pendingViewRestore) this.resumeView();
        });

        const batchPicking = useCesiumBatchPicking({
            getViewer, getCesium,
            getImportRecords: () => dataImport.loadedDataSources.value,
            getLayerName: (id: string) => cesiumLayersStore.getRecord(id)?.name || id,
            isPickingSuspended: () => Boolean(drawMeasureFeature.getState().drawing || drawMeasureFeature.isEditing() || sceneFacade.isReverseGeocodePickMode.value),
        });
        bootstrapApi = useCesiumBootstrap({
            active: computed(() => props.active),
            getCesium,
            setCesium,
            getViewer,
            setViewer,
            getCesiumIonToken,
            getTiandituToken,
            emit,
            message,
            cesiumReady: this.cesiumReady,
            bootComplete: this.bootComplete,
            showPlayerGuide: this.showPlayerGuide,
            cesiumToolPanelOpen: toolModulesFeature.toolPanelOpen,
            runtimeMapTokens,
            activeBasemap: layers.activeBasemap,
            customXyzBasemapUrl: layers.customXyzBasemapUrl,
            advancedEffectControls: toolModulesFeature.advancedEffectControls,
            atmosphereParams: toolModulesFeature.atmosphereParams,
            cloudParams: toolModulesFeature.cloudParams,
            layers,
            cesiumLayersStore,
            drawMeasureStore,
            drawMeasureFeature,
            routeFeature,
            playerController,
            dataImport,
            modelManager,
            cameraEnhanced,
            heightSampler,
            attrViewExtentSync,
            cameraAttitude: hudAndAtmosphere.cameraAttitude,
            syncTileZoomLevel: hudAndAtmosphere.syncTileZoomLevel,
            updateGroundAtmosphereFade: hudAndAtmosphere.updateGroundAtmosphereFade,
            isGroundAtmosphereFadeActive: () =>
                toolModulesFeature.baseAtmosphereParams.value.groundAtmosphereAutoFade === true &&
                toolModulesFeature.baseAtmosphereParams.value.showGroundAtmosphere === true,
            setupInteractions: () => { interactions.setupInteractions(); batchPicking.setupBatchPicking(); },
            cleanupInteractions: () => { batchPicking.cleanupBatchPicking(); interactions.cleanupInteractions(); },
            cleanupTools: toolModulesFeature.cleanupTools,
            restoreCameraFromUrl: urlTracking.restoreCameraFromUrl,
            restoreBasemapFromUrl: urlTracking.restoreBasemapFromUrl,
            syncBasemapToUrl: urlTracking.syncBasemapToUrl,
            bindCameraViewSync: urlTracking.bindCameraViewSync,
            cleanupCameraViewSync: urlTracking.cleanupCameraViewSync,
            flyToHome: sceneActions.flyToHome,
            cleanupAdapter: layerAdapter.cleanupAdapter,
            resetPresentationForRetry: layerAdapter.resetPresentationForRetry,
            cleanupReverseGeocodePick: sceneFacade.cleanupReverseGeocodePick,
        });

        // ── 绘制/测量/路线对外转发 ──
        this.activateCesiumInteraction = (type: string) => drawMeasureFeature.activateInteraction(type);
        this.updateCesiumDrawingStyle = (patch: any) => drawMeasureFeature.updateStyle(patch);
        this.updateCesiumLayerStyle = (id: string, patch: any) => cesiumLayersStore.setStyle(id, patch);
        this.finishCesiumDraw = () => drawMeasureFeature.finish();
        this.cancelCesiumDraw = () => drawMeasureFeature.cancel();
        this.flyToCesiumDrawing = () => drawMeasureFeature.flyToLast();
        this.getCesiumDrawState = () => drawMeasureFeature.getState();
        this.startRoutePointPick = (type: string) => routeFeature.startPointPick(type);
        this.drawRoutePlan = (plan: any) => routeFeature.drawRoutePlan(plan);
        this.zoomToRouteStep = (stepIndex: number, options?: any) => routeFeature.zoomToRouteStep(stepIndex, options);
        this.previewRouteStep = (stepIndex: number) => routeFeature.previewRouteStep(stepIndex);
        this.clearRouteStepPreview = () => routeFeature.clearRouteStepPreview();
        this.syncRouteOverlays = (state: any, options?: any) => routeFeature.syncRouteOverlays(state, options);
    }
}
