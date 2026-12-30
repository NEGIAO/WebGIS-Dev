/**
 * 功能名称：WebGIS 主页面视图逻辑层（HomeView.ts）
 * 说    明：采用视图层（HomeView.vue）与逻辑层（HomeView.ts）分离范式；
 *           具体状态与路由分发下沉至 useHomePanels、useHomeEngineSwitch 与 useHomeLayerAndMapRouting，
 *           本文件负责组件注册、核心引用装配与模板统一暴露。
 */
import { computed, defineAsyncComponent, defineComponent, ref, watch, type ComputedRef, type Ref } from 'vue';
import { Leaf, ChevronLeft } from '@lucide/vue';
import { storeToRefs } from 'pinia';
import { useAppStore } from '@common/app/stores/useAppStore';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { translate as t, useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { useSharedCustomBasemapUrl } from '@common/basemap/useSharedCustomBasemapUrl';
import type { QueryResultEnvelope } from '@common/data-protocol/querySource';
import { MAP_VIEW_CESIUM, useMapViewUrlState } from '@ol/url-state/useMapViewUrlState';
import { useRealtimeStats } from '@common/user/composables/useRealtimeStats';

import TopBar from '@common/shell/TopBar.vue';
import ControlsPanel from '@common/shell/ControlsPanel.vue';
import MapContainer from '@ol/components/MapContainer.vue';
import PersistentAnnouncementBar from '@common/shell/PersistentAnnouncementBar.vue';
import ResizeHandle from '@common/shell/ResizeHandle.vue';

import { loadSidePanelModule } from './composables/useLazyModules';
import {
    DEFAULT_SIDE_PANEL_RATIO,
    MAX_SIDE_PANEL_RATIO,
    MIN_SIDE_PANEL_RATIO,
    useHomePanels,
} from './composables/useHomePanels';
import { useHomeEngineSwitch } from './composables/useHomeEngineSwitch';
import { useHomeLayerAndMapRouting } from './composables/useHomeLayerAndMapRouting';
import { useHomePanelUrlSync } from './composables/useHomePanelUrlSync';
import { defineResilientAsync } from '@common/utils/defineResilientAsync';
import { registerDomainPanelLoader } from '@common/shell/domainPanelRegistry';

registerDomainPanelLoader('map-downloader', () => import('@ol/components/MapDownloader.vue'));
registerDomainPanelLoader('route-planner', () => import('@ol/routing/components/RoutePlannerPanel.vue'));
registerDomainPanelLoader('cesium-draw-measure', () => import('@cesium-domain/components/CesiumDrawMeasurePanel.vue'));
registerDomainPanelLoader('ol-administrative-division', () => import('@ol/components/AdministrativeDivisionPanel.vue'));
registerDomainPanelLoader('ol-draw', () => import('@ol/components/DrawPanel.vue'));
registerDomainPanelLoader('ol-measure', () => import('@ol/components/MeasurePanel.vue'));
registerDomainPanelLoader('ol-spatial-analysis', () => import('@ol/components/SpatialAnalysisPanel.vue'));

let notifySidePanelLoadError = (_msg: string) => {};

const MagicCursor = defineAsyncComponent(() => import('@common/shell/MagicCursor.vue'));
const FloatingAccountPanel = defineResilientAsync(
	() => import('@common/user/components/FloatingAccountPanel.vue'),
	{
		label: '账号中心加载失败，请检查网络后重试',
		minHeight: 240,
	},
);
const LogMonitor = defineResilientAsync(() => import('@ol/components/LogMonitor.vue'), {
	label: '日志监控加载失败，请检查网络后重试',
	minHeight: 120,
	variant: 'list',
});
const AttributeTable = defineResilientAsync(() => import('@ol/layer/components/AttributeTable.vue'), {
	label: '属性表加载失败，请检查网络后重试',
	minHeight: 200,
	// 属性表首屏即数据网格：表格骨架预占行高，避免打开瞬间的塌陷
	variant: 'table',
});
const PresenceVerificationModal = defineResilientAsync(
	() => import('@common/user/components/PresenceVerificationModal.vue'),
	{
		label: '验证窗口加载失败，请检查网络后重试',
		minHeight: 160,
	},
);
const SidePanel = defineAsyncComponent({
    loader: loadSidePanelModule,
    delay: 0,
    timeout: 15000,
    onError(error: any, retry, fail, attempts) {
        const text = String(error?.message || error || '');
        const isStaleOptimizeDep =
            text.includes('Outdated Optimize Dep') ||
            text.includes('Failed to fetch dynamically imported module');
        if (isStaleOptimizeDep && attempts <= 1) {
            retry();
            return;
        }
        notifySidePanelLoadError(t('shell.loadPanelFailed'));
        fail();
    },
});

export default defineComponent({
    name: 'HomeView',
    components: {
        Leaf,
        ChevronLeft,
        MagicCursor,
        TopBar,
        PersistentAnnouncementBar,
        ControlsPanel,
        FloatingAccountPanel,
        PresenceVerificationModal,
        MapContainer,
        ResizeHandle,
        LogMonitor,
        AttributeTable,
        SidePanel,
    },
    setup() {
        return new Instance();
    },
});

export class Instance {
    public t!: (key: string, params?: Record<string, any>) => string;
    public DEFAULT_SIDE_PANEL_RATIO = DEFAULT_SIDE_PANEL_RATIO;
    public MIN_SIDE_PANEL_RATIO = MIN_SIDE_PANEL_RATIO;
    public MAX_SIDE_PANEL_RATIO = MAX_SIDE_PANEL_RATIO;

    public logMonitorVisible!: Ref<boolean>;
    public hasOpenedLogMonitor = ref(false);
    public shouldMountLogMonitor!: ComputedRef<boolean>;
    public isAttributeTableOpen!: ComputedRef<boolean>;
    public hasOpenedAttributeTable = ref(false);
    public shouldMountAttributeTable!: ComputedRef<boolean>;
    public hasPresenceChallenge!: ComputedRef<boolean>;
    public sharedCustomBasemapUrl!: Ref<string>;
    public is3DMode!: Ref<boolean>;
    public mapContainerRef = ref<any>(null);
    public cesiumContainerRef = ref<any>(null);

    // ── 面板与状态 ──
    public locationInfo!: ReturnType<typeof useHomePanels>['locationInfo'];
    public selectedImage!: Ref<string>;
    public isWeatherBoardMode!: Ref<boolean>;
    public shouldLoadWeatherChartPanel!: Ref<boolean>;
    public isMagicMode!: Ref<boolean>;
    public magicEffectData!: Ref<string>;
    public isSidePanelCollapsed!: Ref<boolean>;
    public isPanelRevealing!: Ref<boolean>;
    public shouldLoadSidePanel!: Ref<boolean>;
    public activeSidePanelTab!: Ref<string>;
    public toolboxTab!: Ref<string>;
    public userLayers!: Ref<any[]>;
    public featureQueryMeta!: Ref<{ title?: string } | null>;
    public queryEnvelope!: Ref<QueryResultEnvelope | null>;
    public showQueryPanel!: Ref<boolean>;
    public toolboxOverview!: Ref<{ drawCount: number; uploadCount: number; layers: any[] }>;
    public baseLayers!: Ref<any[]>;
    public uploadProgress!: Ref<{ phase: string; [key: string]: any }>;
    public latestSearchPoi!: Ref<Record<string, any>>;
    public activeFeature!: Ref<{ key: string; label: string }>;
    public isAccountPanelOpen!: Ref<boolean>;
    public hasOpenedAccountPanel!: Ref<boolean>;
    public isAccountPanelFullscreen!: Ref<boolean>;
    public sidePanelRatio!: Ref<number>;
    public isPanelDragging!: Ref<boolean>;

    // ── 引擎切换与异步加载 ──
    public CesiumContainer!: Ref<any>;
    public isEngineSwitching!: Ref<boolean>;
    public isCesiumLoaded!: Ref<boolean>;

    // ── 模板回调 ──
    public handlePanelResize!: (leftRatio: number) => void;
    public handlePanelResizeEnd!: () => void;
    public handleLocationChange!: (locationData: any) => void;
    public toggleSidePanel!: () => void;
    public openChat!: () => void;
    public openToolbox!: () => void;
    public openCompassPanel!: () => Promise<void>;
    public openRoutePlanner!: () => void;
    public routeInitialMode!: Ref<string>;
    public openBuildingsPanel!: () => void;
    public openGeorefPanel!: () => Promise<void>;
    public handleGeorefRestored!: (payload: any) => Promise<void>;
    public handleActivateFeature!: (feature: any) => void;
    public handleSwitchSidePanelTab!: (tab: string) => void;
    public handleSwitchToolboxTab!: (tab: string) => void;
    public handleControlsOpenTab!: (tab: string) => void;
    public handleControlsToggleTab!: (tab: string) => void;
    public handleControlsToggleToolboxTab!: (tab: string) => void;
    public handleAccountPanelFullscreenChange!: (fullscreen: boolean) => void;
    public handleToggleAccountPanel!: () => void;
    public handleCloseChat!: () => void;
    public toggleWeatherBoardMode!: () => void;
    public handleActivateMagic!: (effectName: string) => void;
    public handleGraphicsOverview!: (data: any) => void;
    public handleUploadProgressChange!: (progress: any) => void;
    public handleSearchPoiSelected!: (poiPayload: any) => void;
    public closeQueryPanel!: () => void;
    public handleQueryResult!: (payload: any) => void;

    public handleCesiumReady!: () => void;
    public handleCesiumLoadFailed!: () => void;
    public toggle3D!: () => Promise<void>;
    public handleViewSync!: (payload: any) => void;
    public handleTopBarJumpView!: (lng: number, lat: number, z: number, layer: any) => void;

    public getCesiumViewerForPicker!: () => any;
    public getCesiumNamespaceForPicker!: () => any;
    public getMapUserLocation!: (enableHighAccuracy?: boolean) => any;
    public startBusPointPick!: (type: string) => any;
    /** 启动天气取点（V3.7.26） */
    public startWeatherPointPick!: () => Promise<{ lng: number; lat: number }>;
    /** 取消进行中的天气取点（V3.7.26） */
    public cancelWeatherPointPick!: () => boolean;
    /** 清除天气取点标记（V3.7.26） */
    public clearWeatherPickMarker!: () => void;
    public drawRoutePlan!: (plan: any) => any;
    public zoomToRouteStep!: (stepIndex: number, options?: any) => any;
    public previewRouteStep!: (stepIndex: number) => any;
    public clearRouteStepPreview!: () => any;
    public syncRouteOverlays!: (state: any, options?: any) => void;

    public handleControlsMapInteraction!: (type: string) => void;
    public handleInteraction!: (type: string) => void;
    public handleControlsDrawStyleChange!: (stylePayload: any) => void;
    public handleControlsDrawEditAction!: (action: string) => void;
    public handleCesiumDrawAction!: (action: string) => void;
    public handleControlsShowAnalysis!: () => void;
    public handleSpatialAnalysis!: (payload: any) => void;
    public handleControlsDistrictSelect!: (payload: any) => Promise<void>;
    public isSwipeEnabled!: Ref<boolean>;
    public swipePreferences!: Ref<Record<string, any>>;
    public handleEnableBasemapSwipe!: (payload: any) => Promise<void>;
    public handleDisableBasemapSwipe!: () => void;
    public handleUploadData!: (data: any) => Promise<unknown>;
    public handleToggleLayerVisibility!: (payload: { layerId: string; visible: boolean }) => void;
    public handleChangeLayerOpacity!: (payload: { layerId: string; opacity: number }) => void;
    public handleSetLayerNodata!: (payload: { layerId: string; nodataValue: string | null }) => void;
    public handleSetLayerColorRamp!: (payload: { layerId: string; colorRamp: string | null }) => void;
    public handleToggleLayerExtent!: (payload: { layerId: string }) => void;
    public handleExportLayerExtent!: (payload: { layerId: string }) => void;
    public handleRenameLayer!: (payload: { layerId: string; newName: string }) => void;
    public handleZoomLayer!: (layerId: string) => void;
    public handleViewLayer!: (layerId: string) => void;
    public handleRemoveLayer!: (layerId: string) => void;
    public handleEditLayer!: (layerId: string) => void;
    public handleReorderUserLayers!: (payload: any) => void;
    public handleSoloLayer!: (layerId: string) => void;
    public handleApplyStyleTemplate!: (payload: any) => void;
    public handleUpdateDrawStyle!: (styleConfig: any) => void;
    public handleUpdateLayerStyle!: (payload: any) => void;
    public handleUpdateCesiumLayerStyle!: (payload: any) => void;
    public handleAttributeTableFocusFeature!: (payload: any) => void;
    public handleAttributeTableHighlightFeature!: (payload: any) => void;
    public handleAttributeTableCellEdit!: (payload: any) => void;
    public handleAttributeTableDeleteFeature!: (payload: any) => void;
    public handleHighlightAttributeFeature!: (payload: any) => void;
    public handleZoomAttributeFeature!: (payload: any) => void;
    public handleToggleLayerLabelVisibility!: (payload: any) => void;
    /** 计算图层几何属性（面算面积、线算长度） */
    public handleCalcLayerGeometry!: (payload: any) => Promise<void>;
    public handleDrawPointByCoordinates!: (payload: any) => void;
    public handleDrawAmapAoiFromJson!: (payload: any) => void;
    public handleToggleLayerCRS!: (payload: any) => void;
    public handleReprojectLayer!: (payload: any) => void;
    public handleExportLayerData!: (payload: any) => void;
    public handleImportOlLayerTo3D!: (payload?: any) => Promise<void>;
    public handleImportCesiumLayerTo2D!: (payload?: any) => Promise<void>;
    public handleUserLayersChange!: (layers: any[]) => void;
    public handleBaseLayersChange!: (layers: any[]) => void;
    public handleLayerSelected!: (layerId: string) => void;
    public mapCoreReady!: Ref<boolean>;
    public handleMapCoreReady!: () => void;
    public handleMapCoreFailed!: (payload?: any) => void;

    constructor() {
        const message = useMessage();
        notifySidePanelLoadError = (msg: string) => message.error(msg);

        const locale = useLocale();
        this.t = locale.t;

        const { logMonitorVisible } = storeToRefs(useAppStore());
        this.logMonitorVisible = logMonitorVisible;
        watch(
            this.logMonitorVisible,
            (open) => {
                if (open && !this.hasOpenedLogMonitor.value) this.hasOpenedLogMonitor.value = true;
            },
            { immediate: true },
        );
        this.shouldMountLogMonitor = computed(() => this.hasOpenedLogMonitor.value || this.logMonitorVisible.value);

        const attrStore = useAttrStore();
        this.isAttributeTableOpen = computed(() => attrStore.visible && !!attrStore.activeDataset);
        watch(
            this.isAttributeTableOpen,
            (open) => {
                if (open && !this.hasOpenedAttributeTable.value) this.hasOpenedAttributeTable.value = true;
            },
            { immediate: true },
        );
        this.shouldMountAttributeTable = computed(
            () => this.hasOpenedAttributeTable.value || this.isAttributeTableOpen.value,
        );

        const { presenceVerification } = useRealtimeStats();
        this.hasPresenceChallenge = computed(() => Boolean(presenceVerification.value));

        const { customBasemapUrl: sharedCustomBasemapUrl } = useSharedCustomBasemapUrl();
        this.sharedCustomBasemapUrl = sharedCustomBasemapUrl;

        const { getCurrentMapView, replaceMapView } = useMapViewUrlState();
        this.is3DMode = ref(getCurrentMapView() === MAP_VIEW_CESIUM);

        let setMapViewRef: ((view: string, opts?: any) => Promise<any>) | null = null;
        const panels = useHomePanels({
            mapContainerRef: this.mapContainerRef,
            is3DMode: this.is3DMode,
            replaceMapView,
            setMapView: (view, opts) => (setMapViewRef ? setMapViewRef(view, opts) : replaceMapView(view, opts)),
        });

        this.locationInfo = panels.locationInfo;
        this.selectedImage = panels.selectedImage;
        this.isWeatherBoardMode = panels.isWeatherBoardMode;
        this.shouldLoadWeatherChartPanel = panels.shouldLoadWeatherChartPanel;
        this.isMagicMode = panels.isMagicMode;
        this.magicEffectData = panels.magicEffectData;
        this.isSidePanelCollapsed = panels.isSidePanelCollapsed;
        this.isPanelRevealing = panels.isPanelRevealing;
        this.shouldLoadSidePanel = panels.shouldLoadSidePanel;
        this.activeSidePanelTab = panels.activeSidePanelTab;
        this.toolboxTab = panels.toolboxTab;
        this.userLayers = panels.userLayers;
        this.featureQueryMeta = panels.featureQueryMeta;
        this.queryEnvelope = panels.queryEnvelope;
        this.showQueryPanel = panels.showQueryPanel;
        this.toolboxOverview = panels.toolboxOverview;
        this.baseLayers = panels.baseLayers;
        this.uploadProgress = panels.uploadProgress;
        this.latestSearchPoi = panels.latestSearchPoi;
        this.activeFeature = panels.activeFeature;
        this.isAccountPanelOpen = panels.isAccountPanelOpen;
        this.hasOpenedAccountPanel = panels.hasOpenedAccountPanel;
        this.isAccountPanelFullscreen = panels.isAccountPanelFullscreen;
        this.sidePanelRatio = panels.sidePanelRatio;
        this.isPanelDragging = panels.isPanelDragging;
        this.handlePanelResize = panels.handlePanelResize;
        this.handlePanelResizeEnd = panels.handlePanelResizeEnd;
        this.handleLocationChange = panels.handleLocationChange;
        this.toggleSidePanel = panels.toggleSidePanel;
        this.openChat = panels.openChat;
        this.openToolbox = panels.openToolbox;
        this.openCompassPanel = panels.openCompassPanel;
        this.openRoutePlanner = panels.openRoutePlanner;
        this.routeInitialMode = panels.routeInitialMode;
        this.openBuildingsPanel = panels.openBuildingsPanel;
        this.openGeorefPanel = panels.openGeorefPanel;
        this.handleGeorefRestored = panels.handleGeorefRestored;
        this.handleActivateFeature = panels.handleActivateFeature;
        this.handleSwitchSidePanelTab = panels.handleSwitchSidePanelTab;
        this.handleSwitchToolboxTab = panels.handleSwitchToolboxTab;
        this.handleControlsOpenTab = panels.handleControlsOpenTab;
        this.handleControlsToggleTab = panels.handleControlsToggleTab;
        this.handleControlsToggleToolboxTab = panels.handleControlsToggleToolboxTab;
        this.handleAccountPanelFullscreenChange = panels.handleAccountPanelFullscreenChange;
        this.handleToggleAccountPanel = panels.handleToggleAccountPanel;
        this.handleCloseChat = panels.handleCloseChat;
        this.toggleWeatherBoardMode = panels.toggleWeatherBoardMode;
        this.handleActivateMagic = panels.handleActivateMagic;
        this.handleGraphicsOverview = panels.handleGraphicsOverview;
        this.handleUploadProgressChange = panels.handleUploadProgressChange;
        this.handleSearchPoiSelected = panels.handleSearchPoiSelected;
        this.closeQueryPanel = panels.closeQueryPanel;
        this.handleQueryResult = (payload: any) => {
            // 仅当面板接受该信封时才联动属性表，避免非法载荷改动选中态
            if (panels.handleQueryResult(payload)) routing.syncQueryResultSelection?.(payload);
        };

        const engineSwitch = useHomeEngineSwitch({
            mapContainerRef: this.mapContainerRef,
            cesiumContainerRef: this.cesiumContainerRef,
            is3DMode: this.is3DMode,
            isWeatherBoardMode: panels.isWeatherBoardMode,
            sharedCustomBasemapUrl,
            getCurrentMapView,
            replaceMapView,
        });

        this.CesiumContainer = engineSwitch.CesiumContainer;
        this.isEngineSwitching = engineSwitch.isEngineSwitching;
        this.isCesiumLoaded = engineSwitch.isCesiumLoaded;
        this.handleCesiumReady = engineSwitch.handleCesiumReady;
        this.handleCesiumLoadFailed = engineSwitch.handleCesiumLoadFailed;
        this.toggle3D = engineSwitch.toggle3D;
        this.handleViewSync = engineSwitch.handleViewSync;
        this.handleTopBarJumpView = engineSwitch.handleTopBarJumpView;

        setMapViewRef = engineSwitch.setMapView;
        const routing = useHomeLayerAndMapRouting({
            mapContainerRef: this.mapContainerRef,
            cesiumContainerRef: this.cesiumContainerRef,
            is3DMode: this.is3DMode,
            isCesiumLoading: engineSwitch.isCesiumLoading,
            shouldLoadSidePanel: panels.shouldLoadSidePanel,
            isSidePanelCollapsed: panels.isSidePanelCollapsed,
            userLayers: panels.userLayers,
            baseLayers: panels.baseLayers,
            toolboxOverview: panels.toolboxOverview,
            getCurrentMapView,
            setMapView: engineSwitch.setMapView,
            waitForAgentMapViewReady: engineSwitch.waitForAgentMapViewReady,
            clearWatchdogOnUnmount: engineSwitch.clearWatchdogOnUnmount,
        });

        this.getCesiumViewerForPicker = routing.getCesiumViewerForPicker;
        this.getCesiumNamespaceForPicker = routing.getCesiumNamespaceForPicker;
        this.getMapUserLocation = routing.getMapUserLocation;
        this.startBusPointPick = routing.startBusPointPick;
        this.startWeatherPointPick = routing.startWeatherPointPick;
        this.cancelWeatherPointPick = routing.cancelWeatherPointPick;
        this.clearWeatherPickMarker = routing.clearWeatherPickMarker;
        this.drawRoutePlan = routing.drawRoutePlan;
        this.zoomToRouteStep = routing.zoomToRouteStep;
        this.previewRouteStep = routing.previewRouteStep;
        this.clearRouteStepPreview = routing.clearRouteStepPreview;
        this.syncRouteOverlays = routing.syncRouteOverlays;
        this.handleControlsMapInteraction = routing.handleControlsMapInteraction;
        this.handleInteraction = routing.handleInteraction;
        this.handleControlsDrawStyleChange = routing.handleControlsDrawStyleChange;
        this.handleControlsDrawEditAction = routing.handleControlsDrawEditAction;
        this.handleCesiumDrawAction = routing.handleCesiumDrawAction;
        this.handleControlsShowAnalysis = routing.handleControlsShowAnalysis;
        this.handleSpatialAnalysis = routing.handleSpatialAnalysis;
        this.handleControlsDistrictSelect = routing.handleControlsDistrictSelect;
        this.isSwipeEnabled = routing.isSwipeEnabled;
        this.swipePreferences = routing.swipePreferences;
        this.handleEnableBasemapSwipe = routing.handleEnableBasemapSwipe;
        this.handleDisableBasemapSwipe = routing.handleDisableBasemapSwipe;
        this.handleUploadData = routing.handleUploadData;
        this.handleToggleLayerVisibility = routing.handleToggleLayerVisibility;
        this.handleChangeLayerOpacity = routing.handleChangeLayerOpacity;
        this.handleSetLayerNodata = routing.handleSetLayerNodata;
        this.handleSetLayerColorRamp = routing.handleSetLayerColorRamp;
        this.handleToggleLayerExtent = routing.handleToggleLayerExtent;
        this.handleExportLayerExtent = routing.handleExportLayerExtent;
        this.handleRenameLayer = routing.handleRenameLayer;
        this.handleZoomLayer = routing.handleZoomLayer;
        this.handleViewLayer = routing.handleViewLayer;
        this.handleRemoveLayer = routing.handleRemoveLayer;
        this.handleEditLayer = routing.handleEditLayer;
        this.handleReorderUserLayers = routing.handleReorderUserLayers;
        this.handleSoloLayer = routing.handleSoloLayer;
        this.handleApplyStyleTemplate = routing.handleApplyStyleTemplate;
        this.handleUpdateDrawStyle = routing.handleUpdateDrawStyle;
        this.handleUpdateLayerStyle = routing.handleUpdateLayerStyle;
        this.handleUpdateCesiumLayerStyle = routing.handleUpdateCesiumLayerStyle;
        this.handleAttributeTableFocusFeature = routing.handleAttributeTableFocusFeature;
        this.handleAttributeTableHighlightFeature = routing.handleAttributeTableHighlightFeature;
        this.handleAttributeTableCellEdit = routing.handleAttributeTableCellEdit;
        this.handleAttributeTableDeleteFeature = routing.handleAttributeTableDeleteFeature;
        this.handleHighlightAttributeFeature = routing.handleHighlightAttributeFeature;
        this.handleZoomAttributeFeature = routing.handleZoomAttributeFeature;
        this.handleToggleLayerLabelVisibility = routing.handleToggleLayerLabelVisibility;
        this.handleCalcLayerGeometry = routing.handleCalcLayerGeometry;
        this.handleDrawPointByCoordinates = routing.handleDrawPointByCoordinates;
        this.handleDrawAmapAoiFromJson = routing.handleDrawAmapAoiFromJson;
        this.handleToggleLayerCRS = routing.handleToggleLayerCRS;
        this.handleReprojectLayer = routing.handleReprojectLayer;
        this.handleExportLayerData = routing.handleExportLayerData;
        this.handleImportOlLayerTo3D = routing.handleImportOlLayerTo3D;
        this.handleImportCesiumLayerTo2D = routing.handleImportCesiumLayerTo2D;
        this.handleUserLayersChange = routing.handleUserLayersChange;
        this.handleBaseLayersChange = routing.handleBaseLayersChange;
        this.handleLayerSelected = routing.handleLayerSelected;
        this.mapCoreReady = routing.mapCoreReady;
        this.handleMapCoreReady = routing.handleMapCoreReady;
        this.handleMapCoreFailed = routing.handleMapCoreFailed;

        useHomePanelUrlSync({
            is3DMode: this.is3DMode,
            isSidePanelCollapsed: panels.isSidePanelCollapsed,
            shouldLoadSidePanel: panels.shouldLoadSidePanel,
            activeSidePanelTab: panels.activeSidePanelTab,
            routeInitialMode: panels.routeInitialMode,
            toolboxTab: panels.toolboxTab,
            isWeatherBoardMode: panels.isWeatherBoardMode,
            shouldLoadWeatherChartPanel: panels.shouldLoadWeatherChartPanel,
            logMonitorVisible,
            isAccountPanelOpen: panels.isAccountPanelOpen,
            openCompassPanel: panels.openCompassPanel,
            openGeorefPanel: panels.openGeorefPanel,
        });
    }

    public handleToggleMagicActive = (val: boolean): void => {
        this.isMagicMode.value = val;
    };
}
