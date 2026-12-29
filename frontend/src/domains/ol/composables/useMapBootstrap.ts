/**
 * 功能名称：OpenLayers 地图容器启动、初始化、监听与卸载清理编排 Composable
 * 说    明：统一承载 URL 启动恢复守卫、6 阶段 onMounted 启动流水线、initMap、
 *           ResizeObserver / 状态 watch 联动、统一 Action Router 注册与 onUnmounted 资源清理。
 */
import { onMounted, onUnmounted, watch, type Ref, type ShallowRef } from 'vue';
import { unregisterQuerySource } from '@common/data-protocol/querySource';
import { forgetSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { clearManagedVectorQueryDescriptor } from '@ol/layer/composables/useManagedLayerRegistry';
import Map from 'ol/Map';
import View from 'ol/View';
import { fromLonLat, toLonLat } from 'ol/proj';
import { defaults as defaultControls } from 'ol/control/defaults.js';
import ScaleLine from 'ol/control/ScaleLine';
import OverviewMap from 'ol/control/OverviewMap';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import XYZ from 'ol/source/XYZ';
import VectorSource from 'ol/source/Vector';
import { clearOlPresentationBindings } from '@ol/services/portrayal/olPresentationBinding';
import { clearOlPresentationResources } from '@ol/services/portrayal/olPresentationCompiler';

import { createStartupViewResolver } from '@ol/startup/useStartupViewResolver';
import { createStartupTaskSchedulerFeature } from '@ol/startup/useStartupTaskScheduler';
import { createStartupUrlRestoreGuard } from '@ol/startup/useStartupUrlRestoreGuard';
import { createSharedEntryResolver } from '@ol/composables/useSharedEntryResolver';
import { createRightDragZoomController } from '@ol/composables/useRightDragZoom';
import { tileHDRendering } from '@ol/layer/composables/useTileHDRendering';
import { abortTileSourceRequests, prioritizeTileSourceRequest } from '@ol/tile-source/tileLifecycle';
import { buildRasterBasemapSource, disposeStyleGroupLayer, isStyleGroupLayer } from '@ol/basemap/composables/basemapLayerFactory';
import { registerOverviewTokenRefresher } from '@ol/composables/useRuntimeMapTokenPool';
import { Z_BAND } from '@ol/layer/zIndexBands';

import type { CompassManager } from '@common/compass/services/CompassManager';
import { looksLikeWmsSourceUrl } from '@common/basemap/wmsService';
import { resolveRuntimeTokenPoolKey } from '@common/basemap/definitions';
import {
    getLastRuntimeMapTokensError,
    getRuntimeMapTokensSync,
    hasLoadedRuntimeMapTokens,
    hydrateRuntimeMapTokensFromSession,
    isTransientRuntimeMapTokensError,
    onRuntimeMapTokensUpdated,
} from '@common/services/runtimeMapTokens';
import { getCurrentQuerySnapshot } from '@common/url-state/urlQueryReader';
import {
    registerEngineHandlers,
    unregisterEngineHandlers,
} from '@common/layer-tree/actions/unifiedActionRouter';

import { SEARCH_RESULT_STYLE, URL_LAYER_OPTIONS, resolvePresetLayerIds } from '@/constants';
import { apiGetRuntimeDefaults } from '@/api/backend/runtime';
import { readCachedPreferredBasemap } from '@common/user/stores/useUserPreferencesStore';

declare const __APP_VERSION__: string;

export const INITIAL_VIEW = { center: [114.302, 34.8146] as [number, number], zoom: 4 };
const CRITICAL_TILE_READY_TIMEOUT_MS = 6000;
const CRITICAL_TILE_READY_MISSING_TOKEN_TIMEOUT_MS = 3000;
const DEFAULTS_STARTUP_BUDGET_MS = 250;
const TOKEN_QUICK_RETRY_MAX_ELAPSED_MS = 5000;
const TOKEN_QUICK_RETRY_DELAY_MS = 800;
const TOKEN_BACKGROUND_RETRY_DELAYS_MS = [1500, 4000, 10000];
const APP_DISPLAY_VERSION = __APP_VERSION__;

/** 概览图天地图影像底图 URL 模板（tk 为运行时动态值，token 轮换时需重设） */
const OVERVIEW_TDT_IMAGERY_URL_TEMPLATE =
    'https://t0.tianditu.gov.cn/img_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk={tk}';

function buildOverviewImageryUrl(tk: string): string {
    return OVERVIEW_TDT_IMAGERY_URL_TEMPLATE.replace('{tk}', tk);
}

// 图层 z-index 分层方案（SSOT：@ol/layer/zIndexBands，值越大越在上层）
const Z_INDEX = {
    DRAW: Z_BAND.DATA + 200,
    USER_LOCATION: Z_BAND.SYSTEM + 20,
    BUS_ROUTE: Z_BAND.DATA + 300,
    BUS_PICK: Z_BAND.DATA + 310,
    WEATHER_PICK: Z_BAND.DATA + 320,
    SEARCH: Z_BAND.DATA + 150,
};

export interface UseMapBootstrapDeps {
    getUrlSyncEnabled: () => boolean;
    emit: (event: any, ...args: any[]) => void;
    message: any;
    attrStore: any;
    urlParamStore: any;
    compassStore: any;
    layerStore: any;
    mapContainerRef: Ref<HTMLElement | null>;
    mapRef: Ref<HTMLElement | null>;
    mapInstance: ShallowRef<Map | null>;
    mapContainerRect: Ref<any>;
    selectedLayer: Ref<string>;
    customMapUrl: Ref<string>;
    showDynamicSplitLines: Ref<boolean>;
    currentZoom: Ref<number>;
    currentCoordinate: Ref<{ lng: number; lat: number } | null>;
    componentUnmountedRef: Ref<boolean>;
    tiandituTkRef: Ref<string>;
    getTiandituTk: () => string;
    drawSource: VectorSource;
    userLocationSource: VectorSource;
    busPickSource: VectorSource;
    /** 天气取点标记源（V3.7.26） */
    weatherPickSource: VectorSource;
    busRouteSource: VectorSource;
    drawStyleConfig: Ref<any>;
    rightDragZoomControllerRef: ShallowRef<any>;
    styles: any;
    createStyleFromConfig: (...args: any[]) => any;
    parseUrlToState: (...args: any[]) => any;
    flyToView: (...args: any[]) => any;
    syncUrlFromMap: () => void;
    bindMapViewSync: () => void;
    stopMapViewSync: () => void;
    refreshLayerInstances: () => void;
    setGraticuleActive: (active: boolean) => void;
    stopGraticule: () => void;
    getLayerIdByIndex: (idx: number) => string | null | undefined;
    getLayerIndexById: (id: string) => number | null | undefined;
    initializeBasemapLayers: () => any[];
    applyRuntimeMapTokens: (
        tokens?: any,
        options?: { rebuildActiveLayers?: boolean },
    ) => void;
    hydrateRuntimeMapTokens: (options?: {
        silent?: boolean;
        rebuildActiveLayers?: boolean;
    }) => Promise<any>;
    restoreSwipe: () => Promise<any> | void;
    clearSwipeCompareLayers: () => void;
    detachSwipeFromLayers: () => void;
    disposeSwipe: () => void;
    disposeDistrictManager: () => void;
    disposeInteractionPickers: () => void;
    disposeAllMonitors: () => void;
    disposeSelectionWatcher: () => void;
    bindBasemapSelectionWatcher: () => void;
    refreshAllBasemapSourcesForHD: () => void;
    emitBaseLayersChangeBatched: (() => void) & { cancel?: () => void };
    emitUserLayersChange: () => void;
    syncAttributeTableMapExtent: () => void;
    bindMapEvents: () => (() => void) | null | undefined;
    getActiveRouteStepIndex?: () => number;
    clearRouteStepStyleCache?: () => void;
    zoomToUser: (opts?: any) => Promise<any>;
    detectIPLocale: (opts?: any) => Promise<any>;
    setCustomBasemapByUrl: (url: string) => Promise<any>;
    setUserLayerVisibility: (layerId: string, visible: boolean) => any;
    setUserLayerOpacity: (layerId: string, opacity: number) => any;
    /** 栅格图层 NoData（背景透明）/ 忽略 alpha */
    setUserLayerNodata: (payload: { layerId: string; nodataValue: string | null }) => any;
    setUserLayerColorRamp: (payload: { layerId: string; colorRamp: string | null }) => any;
    toggleUserLayerExtent: (payload: { layerId: string }) => any;
    resolveUserLayerExtent4326: (payload: { layerId: string }) => any;
    listExtentSources: () => any;
    removeUserLayer: (layerId: string) => any;
    renameUserLayer: (layerId: string, newName: string) => boolean;
    zoomToUserLayer: (layerId: string) => any;
    redeclareLayerCrs: (payload: { layerId: string; crs: string }) => any;
    olRemoteServiceAdapter: any;
    layerInstances?: Record<string, any>;
    userDataLayers?: any[];
    disposeExtentOverlay?: () => void;
    disposeLayerControlHandlers?: () => void;
    setDrawLayerInstance: (layer: any) => void;
    setBusRouteLayer: (layer: any) => void;
    setUserLocationLayer?: (layer: any) => void;
    onResetRuntimeState?: () => void;
}

export function useMapBootstrap(deps: UseMapBootstrapDeps) {
    const {
        getUrlSyncEnabled,
        emit,
        message,
        attrStore,
        urlParamStore,
        compassStore,
        layerStore,
        mapContainerRef,
        mapRef,
        mapInstance,
        mapContainerRect,
        selectedLayer,
        customMapUrl,
        showDynamicSplitLines,
        currentZoom,
        currentCoordinate,
        componentUnmountedRef,
        tiandituTkRef,
        getTiandituTk,
        drawSource,
        userLocationSource,
        busPickSource,
        weatherPickSource,
        busRouteSource,
        drawStyleConfig,
        rightDragZoomControllerRef,
        styles,
        createStyleFromConfig,
        parseUrlToState,
        flyToView,
        syncUrlFromMap,
        bindMapViewSync,
        stopMapViewSync,
        refreshLayerInstances,
        setGraticuleActive,
        stopGraticule,
        getLayerIdByIndex,
        getLayerIndexById,
        initializeBasemapLayers,
        applyRuntimeMapTokens,
        hydrateRuntimeMapTokens,
        restoreSwipe,
        clearSwipeCompareLayers,
        detachSwipeFromLayers,
        disposeSwipe,
        disposeDistrictManager,
        disposeInteractionPickers,
        disposeAllMonitors,
        disposeSelectionWatcher,
        bindBasemapSelectionWatcher,
        refreshAllBasemapSourcesForHD,
        emitBaseLayersChangeBatched,
        emitUserLayersChange,
        syncAttributeTableMapExtent,
        bindMapEvents,
        clearRouteStepStyleCache,
        zoomToUser,
        detectIPLocale,
        setCustomBasemapByUrl,
        setUserLayerVisibility,
        setUserLayerOpacity,
        setUserLayerNodata,
        setUserLayerColorRamp,
        toggleUserLayerExtent,
        resolveUserLayerExtent4326,
        listExtentSources,
        removeUserLayer,
        renameUserLayer,
        zoomToUserLayer,
        redeclareLayerCrs,
        olRemoteServiceAdapter,
        layerInstances,
        userDataLayers,
        disposeExtentOverlay,
        disposeLayerControlHandlers,
        setDrawLayerInstance,
        setBusRouteLayer,
        setUserLocationLayer,
        onResetRuntimeState,
    } = deps;

    let searchSource: VectorSource | null = null;
    let searchLayer: VectorLayer<VectorSource> | null = null;
    let rightDragZoomController: any = null;
    let compassManagerRef: CompassManager | null = null;
    let _cleanupMapEventHandlers: (() => void) | null = null;
    let _resizeObserver: ResizeObserver | null = null;
    let _unsubscribeTokenUpdates: (() => void) | null = null;
    let _tokenRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let _tokenRetryWaitResolve: (() => void) | null = null;
    let _tokenRetryAttempt = 0;
    let _tokenRecoveryInFlight = false;
    let _tokenOnlineHandler: (() => void) | null = null;
    let _defaultsBudgetTimer: ReturnType<typeof setTimeout> | null = null;
    let _compassWatchStop: (() => void) | null = null;
    let _compassLoadStarted = false;
    /** 概览图影像 source：不进 layerInstances，token 轮换时单独 setUrl */
    let overviewImagerySource: XYZ | null = null;
    let overviewUrlAttached = false;
    let overviewToggleBtn: HTMLElement | null = null;
    let overviewToggleHandler: (() => void) | null = null;

    function clearDefaultsBudgetTimer(): void {
        if (_defaultsBudgetTimer !== null) {
            clearTimeout(_defaultsBudgetTimer);
            _defaultsBudgetTimer = null;
        }
    }

    function detachOverviewToggleListener(): void {
        if (overviewToggleBtn && overviewToggleHandler) {
            overviewToggleBtn.removeEventListener('click', overviewToggleHandler);
        }
        overviewToggleBtn = null;
        overviewToggleHandler = null;
    }

    function attachOverviewImageryUrl(tk?: string): void {
        if (!overviewImagerySource || componentUnmountedRef.value) return;
        const resolvedTk = String(tk ?? getTiandituTk() ?? '').trim();
        overviewUrlAttached = true;
        overviewImagerySource.setUrl(buildOverviewImageryUrl(resolvedTk));
    }

    function hasCompassUrlParam(): boolean {
        if (typeof window === 'undefined') return false;
        const query = getCurrentQuerySnapshot();
        const searchParams = new URLSearchParams(window.location.search || '');
        const cs = String(query.cs ?? searchParams.get('cs') ?? '').trim();
        if (cs && cs !== '0') return true;
        return ['clng', 'clat', 'crot', 'cid', 'cmode'].some(
            (key) => query[key] !== undefined || searchParams.has(key),
        );
    }

    function ensureCompassManagerLoaded(
        targetMap: Map,
        targetContainer: HTMLElement | null,
        options: { restoreFromUrl: boolean },
    ): void {
        if (_compassLoadStarted || componentUnmountedRef.value || mapInstance.value !== targetMap) return;
        _compassLoadStarted = true;
        _compassWatchStop?.();
        _compassWatchStop = null;
        void import('@common/compass/services/CompassManager')
            .then(({ CompassManager: CompassManagerCtor }) => {
                if (componentUnmountedRef.value || mapInstance.value !== targetMap || !targetMap) return;
                compassManagerRef?.dispose?.();
                compassManagerRef = new CompassManagerCtor({
                    map: targetMap,
                    store: compassStore,
                    mapContainerElement: targetContainer,
                });
                void compassManagerRef.init({ restoreFromUrl: options.restoreFromUrl });
            })
            .catch(() => {
                _compassLoadStarted = false;
            });
    }

    function clearTokenRetryTimer(): void {
        if (_tokenRetryTimer !== null) {
            clearTimeout(_tokenRetryTimer);
            _tokenRetryTimer = null;
        }
        if (_tokenRetryWaitResolve) {
            const resolve = _tokenRetryWaitResolve;
            _tokenRetryWaitResolve = null;
            resolve();
        }
    }

    function detachTokenOnlineListener(): void {
        if (_tokenOnlineHandler && typeof window !== 'undefined') {
            window.removeEventListener('online', _tokenOnlineHandler);
        }
        _tokenOnlineHandler = null;
    }

    function stopTokenRecovery(): void {
        _tokenRecoveryInFlight = false;
        clearTokenRetryTimer();
        detachTokenOnlineListener();
    }

    function hasMissingTokenForActiveBasemap(): boolean {
        const tokens = getRuntimeMapTokensSync();
        const poolValues: Record<string, string> = {
            tianditu_tk: String(getTiandituTk() || tokens.tiandituTk || '').trim(),
            ovital_tdtkey: String(tokens.ovitalTdtkey || '').trim(),
            henu_arcgis_token: String(tokens.henuArcgisToken || '').trim(),
        };
        const stack = resolvePresetLayerIds(selectedLayer.value);
        const ids = stack.length ? stack : [selectedLayer.value];
        return ids.some((id) => {
            const poolKey = resolveRuntimeTokenPoolKey(id);
            return !!poolKey && !poolValues[poolKey];
        });
    }

    function isBrowserOnline(): boolean {
        return typeof navigator === 'undefined' || navigator.onLine !== false;
    }

    function waitMs(ms: number): Promise<void> {
        return new Promise((resolve) => {
            clearTokenRetryTimer();
            _tokenRetryWaitResolve = resolve;
            _tokenRetryTimer = setTimeout(() => {
                _tokenRetryTimer = null;
                if (_tokenRetryWaitResolve === resolve) {
                    _tokenRetryWaitResolve = null;
                }
                resolve();
            }, ms);
        });
    }

    async function runTokenRecoveryAttempt(): Promise<void> {
        if (_tokenRecoveryInFlight) return;
        if (componentUnmountedRef.value || hasLoadedRuntimeMapTokens()) {
            stopTokenRecovery();
            return;
        }
        if (!isBrowserOnline()) return;
        _tokenRecoveryInFlight = true;
        try {
            await hydrateRuntimeMapTokens({ silent: true, rebuildActiveLayers: true });
        } finally {
            _tokenRecoveryInFlight = false;
        }
        if (componentUnmountedRef.value || hasLoadedRuntimeMapTokens()) {
            stopTokenRecovery();
            return;
        }
        if (!isTransientRuntimeMapTokensError(getLastRuntimeMapTokensError())) {
            stopTokenRecovery();
            return;
        }
        scheduleNextTokenRecovery();
    }

    function scheduleNextTokenRecovery(): void {
        if (componentUnmountedRef.value || hasLoadedRuntimeMapTokens()) {
            stopTokenRecovery();
            return;
        }
        if (!isTransientRuntimeMapTokensError(getLastRuntimeMapTokensError())) {
            stopTokenRecovery();
            return;
        }
        if (!_tokenOnlineHandler && typeof window !== 'undefined') {
            _tokenOnlineHandler = () => {
                clearTokenRetryTimer();
                void runTokenRecoveryAttempt();
            };
            window.addEventListener('online', _tokenOnlineHandler);
        }
        if (_tokenRetryAttempt >= TOKEN_BACKGROUND_RETRY_DELAYS_MS.length) {
            return;
        }
        const delayMs = TOKEN_BACKGROUND_RETRY_DELAYS_MS[_tokenRetryAttempt++];
        clearTokenRetryTimer();
        _tokenRetryTimer = setTimeout(() => {
            _tokenRetryTimer = null;
            void runTokenRecoveryAttempt();
        }, delayMs);
    }

    // ========== 分享入口解析（via composable：useSharedEntryResolver） ==========
    const { parseSharedEntryFlagFromUrl, resolveSharedAddressByLonLat } =
        createSharedEntryResolver({
            tiandituTkRef,
        });

    const { scheduleLowPriorityTask, waitForCriticalTileReady, cancelScheduledTasks } =
        createStartupTaskSchedulerFeature({
            componentUnmountedRef,
            criticalTileReadyTimeoutMs: CRITICAL_TILE_READY_TIMEOUT_MS,
            mapInstanceRef: mapInstance as any,
        });

    const startupUrlRestoreGuard = createStartupUrlRestoreGuard({
        parseUrlToState,
        getPendingParams: () => urlParamStore.getPendingParams(),
        isUrlSyncEnabled: getUrlSyncEnabled,
    });

    /**
     * 仅在 OL 面板处于当前视图且启动 URL 已恢复后写回 URL，避免覆盖分享链接或 Cesium 相机状态。
     */
    function syncUrlFromActiveMap(): void {
        if (!startupUrlRestoreGuard.canSyncNow()) return;
        syncUrlFromMap();
        emit('view-sync', { view: 'ol' });
    }

    function bindActiveMapViewSync(): void {
        if (!getUrlSyncEnabled() || startupUrlRestoreGuard.hasPendingRestore()) return;
        bindMapViewSync();
    }

    // ========== 启动视图解析（via composable：useStartupViewResolver） ==========
    const { applyDeferredUrlParams, getInitialViewState } = createStartupViewResolver({
        mapInstanceRef: mapInstance,
        urlParamStore,
        startupUrlRestoreGuard,
        bindActiveMapViewSync,
        flyToView: (...args: any[]) => flyToView(...args),
        parseUrlToState,
        INITIAL_VIEW,
    });

    // --- URL 参数初始化 ---
    const initialUrlState = parseUrlToState();
    const initialLayerId =
        initialUrlState?.layerId || getLayerIdByIndex(initialUrlState?.layerIndex);
    if (initialLayerId === 'custom' && !customMapUrl.value) {
        // 保持默认预设底图，避免引导出空瓦片源的 custom 图层
    } else if (initialUrlState?.layerId === 'custom' && customMapUrl.value) {
        selectedLayer.value = 'custom';
    } else if (initialLayerId) {
        selectedLayer.value = initialLayerId;
    }

    // [隶属] 图层切换-底图状态刷新
    function refreshLayersState(): void {
        refreshLayerInstances();
        emitBaseLayersChangeBatched();
    }

    // [隶属] 图层切换-地图初始化
    function initMap(): void {
        const layersToAdd = initializeBasemapLayers();

        const drawLayerInstance = new VectorLayer({
            source: drawSource,
            style: createStyleFromConfig(drawStyleConfig.value),
            zIndex: Z_INDEX.DRAW,
        });
        setDrawLayerInstance(drawLayerInstance);

        const userLayer = new VectorLayer({
            source: userLocationSource,
            zIndex: Z_INDEX.USER_LOCATION,
            style: (feature) =>
                feature.get('type') === 'accuracy' ? styles.userAccuracy : styles.userPoint,
        });
        setUserLocationLayer?.(userLayer);
        const busPickLayer = new VectorLayer({
            source: busPickSource,
            zIndex: Z_INDEX.BUS_PICK,
            style: (feature) =>
                feature.get('busPickType') === 'end' ? styles.busEnd : styles.busStart,
        });
        // 天气取点标记（V3.7.26）：临时交互产物，与 busPickLayer 同构，不进图层树 TOC
        const weatherPickLayer = new VectorLayer({
            source: weatherPickSource,
            zIndex: Z_INDEX.WEATHER_PICK,
            style: styles.weatherPick,
        });
        // 路线图层几何样式与标注样式均由统一符号系统（StyleDocument + applyManagedLayerStyle）接管，
        // 此处不挂私有 routeStyleFn；首次绘制前未注册样式时使用 OL 默认样式且不会触发路线绘制。
        const busRouteLayer = new VectorLayer({
            source: busRouteSource,
            zIndex: Z_INDEX.BUS_ROUTE,
        });
        setBusRouteLayer(busRouteLayer);

        // 搜索结果图层（点）
        searchSource = new VectorSource();
        searchLayer = new VectorLayer({
            source: searchSource,
            zIndex: Z_INDEX.SEARCH,
            style: createStyleFromConfig(SEARCH_RESULT_STYLE),
        });

        // 1.3 控件（概览图默认折叠且延后挂 URL，避免首屏抢占主图瓦片并发槽位；同时单独免超采）
        // 天地图 img_w 在 z=0 无瓦片（会返回「该区域无影像」），限制 minZoom 避免低缩放空白
        detachOverviewToggleListener();
        overviewUrlAttached = false;
        overviewImagerySource = new XYZ({
            minZoom: 1,
            maxZoom: 20,
        });
        const overviewControl = new OverviewMap({
            className: 'ol-overviewmap ol-custom-overviewmap',
            view: new View({
                minZoom: 2,
                maxZoom: 18,
                multiWorld: true,
            }),
            layers: [
                new TileLayer({
                    source: buildRasterBasemapSource(
                        prioritizeTileSourceRequest(overviewImagerySource),
                        { disableHDOversampling: true },
                    ),
                }),
            ],
            collapseLabel: '«',
            label: '»',
            collapsed: true,
        });
        const controls = defaultControls({ zoom: false }).extend([overviewControl]);

        // 注册 token 刷新钩子：启动时 hydration 与运行时轮换均经 token 池通知，
        // 保证概览图与主图使用同一 tk（概览图层不在 layerInstances 重建路径内）
        registerOverviewTokenRefresher((nextTiandituTk: string) => {
            if (componentUnmountedRef.value || !overviewImagerySource || !overviewUrlAttached) return;
            abortTileSourceRequests(overviewImagerySource);
            overviewImagerySource.setUrl(buildOverviewImageryUrl(nextTiandituTk));
        });

        // 1.4 实例化地图（先清理旧实例防止泄漏）
        if (mapInstance.value) {
            try {
                mapInstance.value.setTarget(undefined);
            } catch {
                /* ignore */
            }
        }
        const initialViewState = getInitialViewState();
        mapInstance.value = new Map({
            target: mapRef.value || undefined,
            layers: [
                ...layersToAdd,
                drawLayerInstance,
                userLayer,
                busRouteLayer,
                busPickLayer,
                weatherPickLayer,
                searchLayer,
            ],
            view: new View({
                center: fromLonLat(initialViewState.center),
                zoom: initialViewState.zoom,
                minZoom: 1,
                maxZoom: 22,
                multiWorld: true,
            }),
            controls,
        });

        const scaleline = new ScaleLine({
            units: 'metric',
            bar: true,
            minWidth: 160,
            maxWidth: 240,
            steps: 4,
            text: true,
        });
        mapInstance.value.addControl(scaleline);

        // 用户若在 map-core-ready 前手动展开缩略图，立即挂上影像 URL
        const overviewEl = (overviewControl as any)?.element as HTMLElement | undefined;
        const btn = overviewEl?.querySelector?.('button') as HTMLElement | null | undefined;
        if (btn) {
            overviewToggleBtn = btn;
            overviewToggleHandler = () => {
                if (!overviewUrlAttached) attachOverviewImageryUrl();
            };
            btn.addEventListener('click', overviewToggleHandler);
        }

        currentZoom.value = Number(
            mapInstance.value.getView()?.getZoom?.() ?? initialViewState.zoom,
        );

        _compassWatchStop?.();
        _compassWatchStop = null;
        _compassLoadStarted = false;
        compassManagerRef?.dispose?.();
        compassManagerRef = null;
        const targetMap = mapInstance.value;
        const targetContainer = mapContainerRef.value;
        const hasUrlCompass = hasCompassUrlParam();
        if (compassStore.enabled || compassStore.placementMode || hasUrlCompass) {
            ensureCompassManagerLoaded(targetMap, targetContainer, {
                restoreFromUrl: hasUrlCompass && !compassStore.enabled,
            });
        } else {
            _compassWatchStop = watch(
                () => Boolean(compassStore.enabled || compassStore.placementMode),
                (active) => {
                    if (!active) return;
                    ensureCompassManagerLoaded(targetMap, targetContainer, {
                        restoreFromUrl: false,
                    });
                },
            );
        }

        const initialCenter = mapInstance.value.getView().getCenter();
        if (initialCenter) {
            const initialLonLat = toLonLat(initialCenter);
            currentCoordinate.value = { lng: initialLonLat[0], lat: initialLonLat[1] };
        }

        // 1.5 初始化右拖缩放控制器
        rightDragZoomController?.dispose?.();
        rightDragZoomController = createRightDragZoomController(mapInstance.value);
        rightDragZoomControllerRef.value = rightDragZoomController;

        // 1.6 事件监听与首次底图刷新（bindBasemapSelectionWatcher 的 immediate watch 已触发一次 switchLayerById→refreshLayerInstances）
        _cleanupMapEventHandlers = bindMapEvents() ?? null;
        bindBasemapSelectionWatcher();

        // 1.7 初始化用户图层状态与属性表范围（避免与 immediate watcher 重复执行底图全量刷新）
        emitUserLayersChange();
        syncAttributeTableMapExtent();
    }

    async function runDeferredStartupTasks(): Promise<void> {
        if (componentUnmountedRef.value) return;

        const routeViewState = parseUrlToState();
        const isSharedEntry = parseSharedEntryFlagFromUrl();

        // ========== 分享或欢迎消息 ==========
        if (isSharedEntry) {
            const shareAddress = await resolveSharedAddressByLonLat(
                routeViewState?.lng,
                routeViewState?.lat,
            );
            message.success(`分享地点：${shareAddress || '地址解析失败，请稍后重试'}`, {
                duration: 3000,
            });
            message.soup();
        } else {
            message.success(`欢迎使用NEGIAO的WebGIS!(${APP_DISPLAY_VERSION})`, { duration: 3000 });
        }

        // ========== 用户定位 ==========
        // 自动定位不再擅自移动视图：分享入口静默入 TOC，普通入口询问 3s（未同意仅入 TOC 并显示）
        const locatedResult = isSharedEntry
            ? await zoomToUser({ animate: false, silent: true })
            : await zoomToUser({ animate: false, confirmBeforeMove: true });
        if (componentUnmountedRef.value) return;

        if (!locatedResult) {
            if (isSharedEntry) {
                await detectIPLocale({ silent: true });
            } else {
                await detectIPLocale();
            }
        }
    }

    function isStartupViewSettled(): boolean {
        if (startupUrlRestoreGuard.hasPendingRestore()) return false;
        if (!mapInstance?.value) return false;
        const view = mapInstance?.value?.getView?.();
        if (typeof view?.getAnimating === 'function' && view.getAnimating()) return false;
        if (typeof view?.getInteracting === 'function' && view.getInteracting()) return false;
        return true;
    }

    // ========== Watchers ==========
    watch(customMapUrl, (nextUrl, previousUrl) => {
        if (!nextUrl || nextUrl === previousUrl) return;
        if (looksLikeWmsSourceUrl(nextUrl)) return;
        if (selectedLayer.value === 'custom' && mapInstance.value) {
            void setCustomBasemapByUrl(nextUrl);
        }
    });

    watch(
        () => attrStore.filterByCurrentView,
        (enabled) => {
            if (enabled) syncAttributeTableMapExtent();
        },
    );

    watch(getUrlSyncEnabled, (enabled) => {
        if (enabled) {
            bindMapViewSync();
            if (startupUrlRestoreGuard.canSyncNow()) {
                syncUrlFromMap();
                emit('view-sync', { view: 'ol' });
            }
        } else {
            stopMapViewSync();
        }
    });

    watch(
        () => layerStore.swipeConfig.enabled,
        (enabled) => {
            if (enabled) return;
            detachSwipeFromLayers();
            clearSwipeCompareLayers();
            if (mapInstance.value) {
                mapInstance.value.render();
            }
        },
        { immediate: false },
    );

    watch(
        tileHDRendering,
        () => {
            if (!mapInstance.value) return;
            refreshAllBasemapSourcesForHD();
            mapInstance.value.render();
        },
        { immediate: false },
    );

    watch(
        () => mapContainerRef.value,
        (el) => {
            if (_resizeObserver) {
                _resizeObserver.disconnect();
                _resizeObserver = null;
            }
            if (el) {
                mapContainerRect.value = el.getBoundingClientRect();
                _resizeObserver = new ResizeObserver(() => {
                    mapContainerRect.value = el.getBoundingClientRect();
                    mapInstance.value?.updateSize?.();
                });
                _resizeObserver.observe(el);
            }
        },
        { immediate: true },
    );

    // ========== 生命周期钩子 ==========
    onMounted(async () => {
        componentUnmountedRef.value = false;

        searchSource = null;
        searchLayer = null;
        setBusRouteLayer(null);
        setDrawLayerInstance(null);
        setUserLocationLayer?.(null);
        rightDragZoomController = null;
        rightDragZoomControllerRef.value = null;
        compassManagerRef = null;
        _cleanupMapEventHandlers = null;
        _tokenRetryAttempt = 0;
        stopTokenRecovery();
        _unsubscribeTokenUpdates?.();
        _unsubscribeTokenUpdates = onRuntimeMapTokensUpdated((tokens) => {
            if (componentUnmountedRef.value) return;
            stopTokenRecovery();
            applyRuntimeMapTokens(tokens, { rebuildActiveLayers: true });
        });
        onResetRuntimeState?.();

        try {
            const startupQuery = getCurrentQuerySnapshot();
            const startupSearchParams = new URLSearchParams(window.location.search || '');
            const hasExplicitLayerParam = ['l', 'layer', 'layerId'].some(
                (key) => startupQuery[key] !== undefined || startupSearchParams.has(key),
            );
            const preferredBasemapId = !hasExplicitLayerParam ? readCachedPreferredBasemap() : '';
            const preferredValid = Boolean(
                preferredBasemapId && getLayerIndexById(preferredBasemapId) != null,
            );
            if (!hasExplicitLayerParam && preferredValid) {
                selectedLayer.value = preferredBasemapId;
            }

            const needsServerDefault = !hasExplicitLayerParam && !preferredValid;
            const initialLayerBeforeDefaults = selectedLayer.value;
            const applyServerDefaultIfUnchanged = (defaultsRes: any) => {
                if (componentUnmountedRef.value || selectedLayer.value !== initialLayerBeforeDefaults) return;
                const serverIndex = defaultsRes?.data?.default_basemap_index;
                if (serverIndex != null) {
                    const serverLayerId = URL_LAYER_OPTIONS[serverIndex] || null;
                    if (serverLayerId) selectedLayer.value = serverLayerId;
                }
            };

            // 同步尝试 sessionStorage SWR 预填 token（不锁死网络刷新）
            const sessionHydrated = hydrateRuntimeMapTokensFromSession();
            if (hasLoadedRuntimeMapTokens() || sessionHydrated) {
                applyRuntimeMapTokens(getRuntimeMapTokensSync());
            }

            const defaultsPromise = needsServerDefault
                ? apiGetRuntimeDefaults().catch(() => null)
                : null;
            let defaultsApplied = false;

            const resolveDefaultsWithBudget = async () => {
                if (!defaultsPromise) return;
                const timedOut = Symbol('defaults-budget-timeout');
                const result = await Promise.race([
                    defaultsPromise,
                    new Promise<typeof timedOut>((resolve) => {
                        clearDefaultsBudgetTimer();
                        _defaultsBudgetTimer = setTimeout(() => {
                            _defaultsBudgetTimer = null;
                            resolve(timedOut);
                        }, DEFAULTS_STARTUP_BUDGET_MS);
                    }),
                ]);
                clearDefaultsBudgetTimer();
                if (result !== timedOut) {
                    defaultsApplied = true;
                    applyServerDefaultIfUnchanged(result);
                } else {
                    void defaultsPromise.then((res) => {
                        if (!defaultsApplied) applyServerDefaultIfUnchanged(res);
                    });
                }
            };

            const hydrateStartedAt = Date.now();
            const tokenHydratePromise = !hasLoadedRuntimeMapTokens()
                ? hydrateRuntimeMapTokens({ silent: true, rebuildActiveLayers: true })
                    .then(() => {
                        if (!componentUnmountedRef.value && !hasLoadedRuntimeMapTokens()) {
                            scheduleNextTokenRecovery();
                        }
                    })
                    .catch(() => undefined)
                : null;
            // 先解析服务端默认底图（250ms 预算内），再判定激活底图是否缺 Token，避免默认切换至需 Token 底图时竞态空 Token 首屏
            await resolveDefaultsWithBudget();
            const canStartImmediately = !hasMissingTokenForActiveBasemap();
            if (!canStartImmediately) {
                if (tokenHydratePromise) {
                    await tokenHydratePromise;
                } else {
                    await hydrateRuntimeMapTokens({ silent: true });
                }

                // 登录瞬间偶发弱网抖动（快速失败）时在 initMap 前静默重试一次，避免首屏直接以空 token 渲染
                if (
                    !componentUnmountedRef.value
                    && !hasLoadedRuntimeMapTokens()
                    && isBrowserOnline()
                    && isTransientRuntimeMapTokensError(getLastRuntimeMapTokensError())
                    && Date.now() - hydrateStartedAt < TOKEN_QUICK_RETRY_MAX_ELAPSED_MS
                ) {
                    await waitMs(TOKEN_QUICK_RETRY_DELAY_MS);
                    if (!componentUnmountedRef.value && !hasLoadedRuntimeMapTokens()) {
                        await hydrateRuntimeMapTokens({ silent: true });
                    }
                }

                if (
                    !componentUnmountedRef.value
                    && !hasLoadedRuntimeMapTokens()
                    && isTransientRuntimeMapTokensError(getLastRuntimeMapTokensError())
                ) {
                    console.warn(
                        '[useMapBootstrap] 运行时地图 Token 初次加载失败，将自动后台重试恢复底图',
                    );
                }
            }

            // await 期间组件可能已卸载：不得再创建地图、监听器和控制器（孤儿地图泄漏）
            if (componentUnmountedRef.value) return;

            // Phase 1: 同步初始化
            initMap();
            bindActiveMapViewSync();
            setGraticuleActive(showDynamicSplitLines.value);
            syncUrlFromActiveMap();

            // 若 initMap 时 token 仍未就绪，立即调度退避重试与联网恢复监听（成功即原地重建活跃底图与概览图）
            const missingActiveToken = !hasLoadedRuntimeMapTokens() && hasMissingTokenForActiveBasemap();
            if (!hasLoadedRuntimeMapTokens()) {
                scheduleNextTokenRecovery();
            }

            // Phase 2: 等待真实底图首屏完成（缺 token 时缩短等待避免长时间卡遮罩，留给后台重试自愈）
            try {
                await waitForCriticalTileReady(
                    missingActiveToken
                        ? CRITICAL_TILE_READY_MISSING_TOKEN_TIMEOUT_MS
                        : CRITICAL_TILE_READY_TIMEOUT_MS,
                );
            } catch {
                // 超时兜底继续流程
            }

            // Phase 3: 通知父组件地图核心就绪，并挂上延后的缩略图影像 URL
            if (!componentUnmountedRef.value) {
                emit('map-core-ready');
                if (!overviewUrlAttached) {
                    attachOverviewImageryUrl();
                }
            }

            // Phase 3.1: 恢复持久化卷帘状态
            if (!componentUnmountedRef.value) {
                void restoreSwipe();
            }

            // Phase 5: 应用延迟 URL 参数
            if (!componentUnmountedRef.value && !urlParamStore.isParamApplied) {
                applyDeferredUrlParams();
            }

            // Phase 6: 非关键初始化任务
            scheduleLowPriorityTask(() => {
                runDeferredStartupTasks().catch(() => {});
            });
        } catch (error: any) {
            const detail = String(error?.message || error || '地图核心初始化异常').trim();
            message.error(`地图核心初始化失败：${detail}`);
            if (!componentUnmountedRef.value) {
                emit('map-core-failed', { message: detail });
            }
        }
    });

    // 统一 Action Router：注册 OL 引擎处理器
    registerEngineHandlers('ol', {
        setUserLayerVisibility: ({ layerId, visible }: { layerId: string; visible: boolean }) =>
            setUserLayerVisibility(layerId, visible),
        setUserLayerOpacity: ({ layerId, opacity }: { layerId: string; opacity: number }) =>
            setUserLayerOpacity(layerId, opacity),
        setUserLayerNodata: ({ layerId, nodataValue }: { layerId: string; nodataValue: string | null }) =>
            setUserLayerNodata({ layerId, nodataValue }),
        setUserLayerColorRamp: ({ layerId, colorRamp }: { layerId: string; colorRamp: string | null }) =>
            setUserLayerColorRamp({ layerId, colorRamp }),
        toggleUserLayerExtent: ({ layerId }: { layerId: string }) =>
            toggleUserLayerExtent({ layerId }),
        resolveUserLayerExtent4326: ({ layerId }: { layerId: string }) =>
            resolveUserLayerExtent4326({ layerId }),
        listExtentSources: () => listExtentSources(),
        removeUserLayer: ({ layerId }: { layerId: string }) => removeUserLayer(layerId),
        renameUserLayer: ({ layerId, newName }: { layerId: string; newName: string }) =>
            renameUserLayer(layerId, newName),
        zoomToUserLayer: ({ layerId }: { layerId: string }) => zoomToUserLayer(layerId),
        redeclareLayerCrs: ({ layerId, crs }: { layerId: string; crs: string }) =>
            redeclareLayerCrs({ layerId, crs }),
        zoomToRemoteService: ({ serviceId }: { serviceId: string }) =>
            olRemoteServiceAdapter?.zoomTo?.(serviceId) ?? false,
    });

    onUnmounted(() => {
        unregisterEngineHandlers('ol');
        componentUnmountedRef.value = true;
        clearDefaultsBudgetTimer();
        stopTokenRecovery();
        _unsubscribeTokenUpdates?.();
        _unsubscribeTokenUpdates = null;
        _compassWatchStop?.();
        _compassWatchStop = null;
        detachOverviewToggleListener();
        registerOverviewTokenRefresher(null);
        if (overviewImagerySource) {
            try { abortTileSourceRequests(overviewImagerySource); } catch { /* ignore */ }
        }
        overviewImagerySource = null;
        overviewUrlAttached = false;
        if (layerInstances) {
            for (const id of Object.keys(layerInstances)) {
                const layer = layerInstances[id];
                if (!layer) continue;
                try {
                    if (isStyleGroupLayer(layer) || typeof layer.getLayers === 'function') {
                        disposeStyleGroupLayer(layer);
                    } else {
                        abortTileSourceRequests(layer.getSource?.());
                        layer.setSource?.(null);
                        layer.dispose?.();
                    }
                } catch { /* ignore */ }
                delete layerInstances[id];
            }
        }
        if (_resizeObserver) {
            _resizeObserver.disconnect();
            _resizeObserver = null;
        }
        stopMapViewSync();
        stopGraticule();
        disposeSwipe();
        disposeDistrictManager();
        disposeInteractionPickers();
        compassManagerRef?.dispose?.();
        compassManagerRef = null;
        rightDragZoomController?.dispose?.();
        clearRouteStepStyleCache?.();
        rightDragZoomController = null;
        rightDragZoomControllerRef.value = null;
        disposeAllMonitors?.();
        disposeSelectionWatcher?.();
        disposeLayerControlHandlers?.();
        olRemoteServiceAdapter?.dispose?.();
        disposeExtentOverlay?.();
        if (Array.isArray(userDataLayers)) {
            userDataLayers.forEach((record: any) => {
                const id = String(record?.id || '').trim();
                try { record?._disposePresentation?.(); } catch { /* ignore */ }
                try { record?._disposeImportResources?.(); } catch { /* ignore */ }
                if (id) {
                    unregisterQuerySource(id);
                    unregisterQuerySource(`raster_${id}`);
                    clearManagedVectorQueryDescriptor(id);
                    forgetSourceSnapshot(id);
                }
                try { record?.labelLayer?.dispose?.(); } catch { /* ignore */ }
                try { record?.layer?.dispose?.(); } catch { /* ignore */ }
            });
            userDataLayers.length = 0;
        }
        clearOlPresentationBindings();
        clearOlPresentationResources();
        emitBaseLayersChangeBatched.cancel?.();
        cancelScheduledTasks?.();
        _cleanupMapEventHandlers?.();
        _cleanupMapEventHandlers = null;
        attrStore.setMapExtent(null);
        if (mapInstance.value) {
            try { mapInstance.value.setTarget(undefined); } catch { /* ignore */ }
            try { mapInstance.value.dispose(); } catch { /* ignore */ }
            mapInstance.value = null;
        }
    });

    return {
        syncUrlFromActiveMap,
        refreshLayersState,
        initMap,
        runDeferredStartupTasks,
        isStartupViewSettled,
        parseUrlToState,
    };
}
