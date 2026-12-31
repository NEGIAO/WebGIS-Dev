/**
 * 功能名称：HomeView 2D/3D 引擎切换、视口尺度对齐、Cesium 懒加载与 Agent 地图总线 Composable
 * 说    明：统一承载 OL↔Cesium 视角换算与 Precision 校正环、isEngineSwitching 同步冻结窗口、
 *           CesiumContainer 懒加载与 useTimerRegistry 看门狗、Agent 命令总线及跨视图状态同步。
 */
import { computed, getCurrentScope, markRaw, nextTick, onScopeDispose, onUnmounted, provide, ref, shallowRef, watch, type Ref } from 'vue';
import { useRoute } from 'vue-router';
import { showLoading, hideLoading } from '@common/ui/loading';
import { registerCesiumWarmupHook } from '@common/data-import/cesiumWarmup';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { useTimerRegistry } from '@common/composables/useTimerRegistry';
import {
    applyMirrorFootprintFloor,
    convertCesiumViewToOl,
    canonicalScaleToOlView,
    olZoomToCesiumHeight,
    resolveCesiumVerticalFov,
} from '@common/utils/viewScale';
import {
    buildOlQueryPatchFromCesiumState,
    buildOlRuntimeSnapshot,
    computeCesiumQueryPatchFromOl,
    createHomeAgentCommandAdapters,
    isUnchangedCesiumPose,
    normalizeViewportSize,
    readOlViewFromQuery,
} from './homeEngineViewBridge';
import { useLayerStore } from '@common/layer-tree/stores/useLayerStore';
import { buildExtentSourcesFromMap } from '@common/data-import/utils/extentFromLayers';
import { registerExtentSourceReader } from '@common/data-import/utils/extentSourceRegistry';
import {
    readQueryValue as readQueryFromSnapshot,
    getCurrentQuerySnapshot,
    parseFiniteNumber,
} from '@common/url-state/urlQueryReader';
import { createBasemapUrlMappingFeature } from '@common/url-state/useBasemapUrlMapping';
import { URL_LAYER_OPTIONS } from '@ol/basemap/constants/basemapResolver';
import { createMapCommandBus } from '@common/chat/agent/MapCommandBus';
import type { RuntimeMapState } from '@common/chat/agent/mapCommand/shared';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import type { useCesiumLayersStore as UseCesiumLayersStoreFn } from '@cesium-domain/stores/cesiumLayers';
import type { useDrawMeasureStore as UseDrawMeasureStoreFn } from '@cesium-domain/stores/useDrawMeasureStore';
import { useOlMeasureStore } from '@ol/stores/useOlMeasureStore';
import { setActiveEngineType } from '@common/map-adapter';
import { MAP_VIEW_CESIUM, MAP_VIEW_OL } from '@ol/url-state/useMapViewUrlState';
import { importCesiumContainerWithRetry } from './useLazyModules';

export interface UseHomeEngineSwitchDeps {
    mapContainerRef: Ref<any>;
    cesiumContainerRef: Ref<any>;
    is3DMode: Ref<boolean>;
    isWeatherBoardMode: Ref<boolean>;
    sharedCustomBasemapUrl: Ref<string>;
    getCurrentMapView: () => string;
    replaceMapView: (view: string, opts?: any) => Promise<any>;
}

export function useHomeEngineSwitch(deps: UseHomeEngineSwitchDeps) {
    const CESIUM_BOOT_LOADING_OWNER = 'cesium-boot';
    const {
        mapContainerRef,
        cesiumContainerRef,
        is3DMode,
        isWeatherBoardMode,
        sharedCustomBasemapUrl,
        getCurrentMapView,
        replaceMapView,
    } = deps;

    const message = useMessage();
    const { t } = useLocale();
    const route = useRoute();
    const { later, cancel } = useTimerRegistry();
    const unregisterWarmupHook = registerCesiumWarmupHook(() => {
        if (!isCesiumLoaded.value && !isCesiumLoading.value) {
            void importCesiumContainerWithRetry().catch(() => {});
        }
    });
    if (getCurrentScope()) {
        onScopeDispose(unregisterWarmupHook);
    }

    // 引擎状态店：Cesium 相关 store 改为按需懒加载，避免 2D 首屏同步拉入 cesiumLayers（36 kB）
    let cachedUseCesiumLayersStore: typeof UseCesiumLayersStoreFn | null = null;
    let cachedUseDrawMeasureStore: typeof UseDrawMeasureStoreFn | null = null;
    let cesiumStoresPromise: Promise<void> | null = null;
    const ensureCesiumStoresLoaded = async (): Promise<void> => {
        if (cachedUseCesiumLayersStore && cachedUseDrawMeasureStore) return;
        cesiumStoresPromise ??= Promise.all([
            import('@cesium-domain/stores/cesiumLayers'),
            import('@cesium-domain/stores/useDrawMeasureStore'),
        ]).then(([layersMod, dmMod]) => {
            cachedUseCesiumLayersStore = layersMod.useCesiumLayersStore;
            cachedUseDrawMeasureStore = dmMod.useDrawMeasureStore;
        }).catch((err) => {
            cesiumStoresPromise = null;
            throw err;
        });
        await cesiumStoresPromise;
    };
    // 3D 容器挂载时才引入 cesiumLayers / useDrawMeasureStore，避免在 2D 首屏触发动态导入无效警告
    const getCesiumLayersStore = () => (cachedUseCesiumLayersStore ? cachedUseCesiumLayersStore() : null);
    const getDrawMeasureStore = () => (cachedUseDrawMeasureStore ? cachedUseDrawMeasureStore() : null);
    const olMeasureStore = useOlMeasureStore();

    const { getLayerIdByIndex, getLayerIndexById } = createBasemapUrlMappingFeature({
        urlLayerOptions: URL_LAYER_OPTIONS,
    });

    const CesiumContainer = shallowRef<any>(null);
    const isEngineSwitching = ref(false);
    const isCesiumLoaded = ref(false);
    const isCesiumLoading = ref(false);
    let _cesiumLoadPromise: Promise<boolean> | null = null;
    let activeWatchdogHandle: ReturnType<typeof later> | null = null;
    let pendingMapView: string | null = null;
    const pendingViewRequests: Array<{ view: string; resolve: (applied: boolean) => void }> = [];
    const latestCesiumOlEquivalent = ref<any>(null);
    let lastOlToCesiumTarget: { canonicalResolution: number; analyticHeight: number } | null = null;
    /** 进入三维时实际采用的二维视点（用于纯往返时原样还原，避免换算误差逐轮累积）。 */
    let olViewUsedForCesium: { lng: number; lat: number; zoom: number } | null = null;
    /** 三维视点恢复（URL + 尺度校正）完成后的相机状态快照。 */
    let restoredCesiumState: any = null;

    // 天气看板等入口也可能直接切换视图；统一适配器必须始终跟随真实激活态。
    watch(is3DMode, (active) => setActiveEngineType(active ? 'cesium' : 'openlayers'), {
        immediate: true,
        flush: 'sync',
    });

    const readQueryValue = (key: string) => readQueryFromSnapshot(key, route.query);

    const olMap = computed(() => mapContainerRef.value?.mapInstance ?? null);
    provide('olMap', olMap);

    // 供所有复用 <ExtentPicker> 的面板在 3D 视图下自动切换到 CesiumExtentPicker，
    // 避免隐藏的 OL 地图（0×0 尺寸）返回零面积 bbox 或把范围框画到不可见画布上。
    const activeMapEngine = computed<'ol' | 'cesium'>(() => (is3DMode.value ? 'cesium' : 'ol'));
    provide('activeMapEngine', activeMapEngine);
    provide('cesiumPickerBridge', {
        getViewer: () => cesiumContainerRef.value?.getViewer?.() ?? null,
        getCesium: () => cesiumContainerRef.value?.getCesium?.() ?? null,
    });

    // 供任意面板的 ExtentPicker 复用「从图层树取范围」：面板在 common 域读不到 ol store，
    // 故在此（app 层）注入**读取函数**而非缓存列表——选择器在「点击展开」时实时调用，
    // 天然反映图层增删改，不会因为 computed 缓存或 setup 时序拿到空数组。
    // 直接从地图图层枚举（同步、无中间链路）：凡是带 managedLayerId 的图层即 TOC 用户图层，
    // 矢量/栅格/绘制产物都覆盖。显示名从 layer store 取，取不到回退图层自身属性。
    const readExtentSources = () => {
        const map = mapContainerRef.value?.mapInstance ?? null;
        let nameById = new Map<string, string>();
        try {
            const store = useLayerStore();
            nameById = new Map(
                (Array.isArray(store.userLayers) ? store.userLayers : [])
                    .map((item: any) => [String(item?.id || ''), String(item?.name || '')] as [string, string])
                    .filter(([id, name]) => id && name),
            );
        } catch {
            // 无 Pinia（测试/预渲染）时退化为图层自身属性
        }
        const sources = buildExtentSourcesFromMap(map, (id) => nameById.get(id));
        if (!sources.length) {
            console.warn('[extent] 未读到可选图层', {
                mapLayers: map?.getLayers?.().getArray?.()?.length ?? 0,
            });
        }
        return sources;
    };
    provide('extentTocSources', readExtentSources);
    // 同时注册到模块级注册表：provide/inject 在部分挂载方式下会静默失效，
    // 注册表是 ESM 单例，不受组件树影响，作为可靠兜底。
    registerExtentSourceReader(readExtentSources);
    onUnmounted(() => {
        registerExtentSourceReader(null);
    });

    function waitForOlMapIdle(
        map: any,
        { timeoutMs = 2500, stableMs = 120 }: { timeoutMs?: number; stableMs?: number } = {},
    ): Promise<{ status: 'idle' | 'timeout' | 'destroyed' }> {
        return new Promise((resolve) => {
            const startedAt = Date.now();
            let stableSince: number | null = null;

            const check = () => {
                const view = map?.getView?.();
                if (!view || !map.getTargetElement?.()) {
                    resolve({ status: 'destroyed' });
                    return;
                }

                const now = Date.now();
                const moving = !!(view.getAnimating?.() || view.getInteracting?.());
                if (moving) {
                    stableSince = null;
                } else if (stableSince === null) {
                    stableSince = now;
                } else if (now - stableSince >= stableMs) {
                    resolve({ status: 'idle' });
                    return;
                }

                if (now - startedAt >= timeoutMs) {
                    resolve({ status: 'timeout' });
                    return;
                }
                later(check, 32);
            };

            check();
        });
    }

    function captureOlRuntimeState(): RuntimeMapState {
        return buildOlRuntimeSnapshot(mapContainerRef.value?.getCurrentViewState?.(), getLayerIdByIndex);
    }

    const agentMapRuntimeBridge = {
        capture(): RuntimeMapState {
            if (is3DMode.value) {
                return cesiumContainerRef.value?.getCurrentViewState?.() || { view: 'cesium' };
            }
            return captureOlRuntimeState();
        },
        waitForIdle(options: { timeoutMs?: number; stableMs?: number } = {}) {
            if (is3DMode.value) {
                return (
                    cesiumContainerRef.value?.waitForViewIdle?.(options) ||
                    Promise.resolve({ status: 'destroyed' })
                );
            }
            return waitForOlMapIdle(mapContainerRef.value?.mapInstance || null, options);
        },
        /**
         * 聚合当前可被 Agent 操作的图层清单（只读，零副作用）。
         *
         * 2D 侧按 `managedLayerId` 过滤 OL 图层（排除底图/标注等非受管层）；
         * 3D 侧直接读 cesiumLayers store 的元数据。
         * 3D 的 id 带 `cesium:` 前缀以对齐 TOC 节点协议；变更类命令两种写法都接受。
         *
         * @returns 图层数组，字段：id / rawId / engine / name / type / category /
         *          visible / opacity / supportsOpacity / featureCount
         */
        listLayers() {
            const result: Array<Record<string, any>> = [];

            for (const record of getCesiumLayersStore()?.records || []) {
                result.push({
                    id: `${CESIUM_NODE_PREFIX}${record.id}`,
                    rawId: record.id,
                    engine: 'cesium',
                    name: record.name,
                    type: record.type,
                    category: record.category || null,
                    visible: record.visible,
                    opacity: record.opacity,
                    supportsOpacity: record.supportsOpacity,
                    featureCount: record.featureCount ?? null,
                });
            }

            const olLayers = mapContainerRef.value?.mapInstance?.getLayers?.().getArray?.() || [];
            for (const layer of olLayers) {
                const managedId = String(layer?.get?.('managedLayerId') || '').trim();
                if (!managedId) continue;
                // 标注层与几何层共用 managedLayerId，只保留几何层以免同一图层出现两次
                if (layer?.get?.('isLabelLayer') === true) continue;
                const source = layer?.getSource?.();
                const features = source?.getFeatures?.();
                result.push({
                    id: managedId,
                    rawId: managedId,
                    engine: 'ol',
                    name: String(layer?.get?.('name') || managedId),
                    type: String(layer?.get?.('sourceType') || 'vector'),
                    category: null,
                    visible: layer?.getVisible?.() !== false,
                    opacity: Number(layer?.getOpacity?.() ?? 1),
                    supportsOpacity: true,
                    featureCount: Array.isArray(features) ? features.length : null,
                });
            }

            return result;
        },
        /** 读取当前 2D/3D 视口 WGS84 外包框（只读，供 AI 影像重建 Skill 默认范围推导） */
        getViewportExtent() {
            if (is3DMode.value) {
                const viewer = cesiumContainerRef.value?.getViewer?.();
                const Cesium = cesiumContainerRef.value?.getCesium?.();
                if (!viewer || viewer.isDestroyed?.()) return null;
                const rect = viewer.camera?.computeViewRectangle?.(viewer.scene?.globe?.ellipsoid);
                if (!rect || !Cesium?.Math?.toDegrees) return null;
                const minLon = Math.max(-180, Math.min(180, Cesium.Math.toDegrees(rect.west)));
                const minLat = Math.max(-90, Math.min(90, Cesium.Math.toDegrees(rect.south)));
                const maxLon = Math.max(-180, Math.min(180, Cesium.Math.toDegrees(rect.east)));
                const maxLat = Math.max(-90, Math.min(90, Cesium.Math.toDegrees(rect.north)));
                if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite)) return null;
                // 跨日期变更线或退化视口返回 null，避免下游算出负宽度
                if (minLon >= maxLon || minLat >= maxLat) return null;
                return { minLon, minLat, maxLon, maxLat };
            }
            return mapContainerRef.value?.getMapExtent?.() || null;
        },
        /**
         * 读取最近一次测量结果（2D / 3D 均支持）。
         *
         * 优先级：当前引擎最近一次 → 另一引擎最近一次（切引擎后仍可回答「刚才量的」）。
         * 返回值带 `view` 说明数据来源，避免模型把 2D 的结果当成 3D 的。
         *
         * 2D 侧在 `useDrawMeasure` 的 drawend 时写入 `olMeasure` store（V3.7.10 修复：
         * 此前只写 tooltip DOM，Agent 读不到）。
         */
        getMeasureResult() {
            const cesiumLast = getDrawMeasureStore()?.lastResult ?? null;
            const olLast = olMeasureStore.lastResult;

            const picked = is3DMode.value
                ? cesiumLast
                    ? { view: 'cesium', data: cesiumLast }
                    : olLast
                      ? { view: 'ol', data: olLast }
                      : null
                : olLast
                  ? { view: 'ol', data: olLast }
                  : cesiumLast
                    ? { view: 'cesium', data: cesiumLast }
                    : null;

            if (!picked) {
                return {
                    success: false,
                    code: 'NO_MEASUREMENT',
                    message: '还没有测量结果，请先用测量工具量一次',
                };
            }
            return { success: true, code: 'OK', view: picked.view, result: picked.data };
        },
    };
    provide('agentMapRuntimeBridge', agentMapRuntimeBridge);

    const setCustomBasemapByUrl = (url: string) => {
        if (is3DMode.value) {
            return cesiumContainerRef.value?.handleCustomBasemapSubmit?.({ url });
        }
        const handler = mapContainerRef.value?.setCustomBasemapByUrl;
        if (typeof handler !== 'function') {
            return {
                success: false,
                message: t('home.basemapNotReady'),
            };
        }
        return handler(url);
    };
    provide('setCustomBasemapByUrl', setCustomBasemapByUrl);

    async function ensureCesiumLoaded(): Promise<boolean> {
        if (isCesiumLoaded.value) return true;
        if (_cesiumLoadPromise) return _cesiumLoadPromise;

        isCesiumLoading.value = true;
        showLoading(t('loading.cesiumAssets'), { timeoutMs: 0, owner: CESIUM_BOOT_LOADING_OWNER });

        cancel(activeWatchdogHandle);
        const watchdogHandle = later(() => {
            if (!isCesiumLoading.value) return;
            message.warning(t('loading.cesiumLoadTimeout'), { closable: true });
            isCesiumLoading.value = false;
            hideLoading(CESIUM_BOOT_LOADING_OWNER);
        }, 120000);
        activeWatchdogHandle = watchdogHandle;

        const clearWatchdog = () => {
            cancel(watchdogHandle);
            if (activeWatchdogHandle === watchdogHandle) activeWatchdogHandle = null;
        };

        _cesiumLoadPromise = (async () => {
            let loaded = false;
            try {
                const [module] = await Promise.all([
                    importCesiumContainerWithRetry(),
                    ensureCesiumStoresLoaded(),
                ]);
                CesiumContainer.value = markRaw(module.default);
                isCesiumLoaded.value = true;
                loaded = true;
                return true;
            } catch (error: any) {
                message.error(t('loading.cesiumLoadFailed', { error: error?.message || error }));
                _cesiumLoadPromise = null;
                return false;
            } finally {
                isCesiumLoading.value = false;
                if (!loaded) hideLoading(CESIUM_BOOT_LOADING_OWNER);
                clearWatchdog();
            }
        })();
        return _cesiumLoadPromise;
    }

    function handleCesiumReady(): void {
        if (!isCesiumLoading.value) return;
        isCesiumLoading.value = false;
        hideLoading(CESIUM_BOOT_LOADING_OWNER);
    }

    function handleCesiumLoadFailed(): void {
        if (!isCesiumLoading.value) return;
        isCesiumLoading.value = false;
        hideLoading(CESIUM_BOOT_LOADING_OWNER);
    }

    function buildCesiumQueryPatchFromOl(): Record<string, any> {
        const result = computeCesiumQueryPatchFromOl({
            isAlreadyCesium: getCurrentMapView() === MAP_VIEW_CESIUM,
            liveState: mapContainerRef.value?.getCurrentViewState?.(),
            settled: mapContainerRef.value?.isStartupViewSettled?.() !== false,
            readQueryValue,
        });
        lastOlToCesiumTarget = result.target;
        olViewUsedForCesium = result.olViewUsed;
        if (result.debugInfo && globalThis.localStorage?.getItem('__zdebug') === '1') {
            const __cesiumCanvas = cesiumContainerRef.value?.getViewer?.()?.scene?.canvas;
            const __fovy = cesiumContainerRef.value?.getViewer?.()?.camera?.frustum?.fovy;
            // eslint-disable-next-line no-console
            console.info('[zdebug][FWD OL→3D]', { ...result.debugInfo, cesiumCanvasH: __cesiumCanvas?.clientHeight ?? null, cesiumFovyRad: __fovy ?? null, earthModel: 'sphere' });
        }
        return result.patch;
    }

    function syncOlFromCesiumPayload(payload: any = {}): void {
        const directEquivalent = payload?.olEquivalent;
        const camera = payload?.camera;
        let equivalent = directEquivalent;

        if (!equivalent && camera) {
            const viewport = normalizeViewportSize(mapContainerRef.value?.getMapSize?.());
            const conv = convertCesiumViewToOl({
                height: camera.height,
                pitch: camera.pitch,
                viewport,
                // 与 2D→3D 镜像同口径：解析回退按真实垂直视场角换算，往返不因视场角假设漂移
                fovY: resolveCesiumVerticalFov(viewport),
                measureGroundResolution: () =>
                    cesiumContainerRef.value?.measureGroundResolution?.() ?? null,
            });
            if (conv) {
                const olSeg = canonicalScaleToOlView({
                    canonicalResolution: conv.canonicalResolution,
                    latitude: camera.lat,
                });
                if (olSeg) {
                    equivalent = { lng: camera.lng, lat: camera.lat, zoom: olSeg.zoom };
                }
            }

            if (globalThis.localStorage?.getItem('__zdebug') === '1') {
                const __cesiumCanvas = cesiumContainerRef.value?.getViewer?.()?.scene?.canvas;
                // 诊断输出：同上，受 localStorage.__zdebug=1 门控
                // eslint-disable-next-line no-console
                console.info('[zdebug][REV 3D→OL]', {
                    camHeight: camera.height,
                    camPitchDeg: camera.pitch,
                    camLatDeg: camera.lat,
                    G_measured: conv?.canonicalResolution ?? null,
                    measuredByRay: conv?.measured ?? null,
                    zoom_recovered: equivalent?.zoom ?? null,
                    prev_zoom: latestCesiumOlEquivalent.value?.zoom ?? null,
                    cesiumCanvasH: __cesiumCanvas?.clientHeight ?? null,
                });
            }
        }

        if (!equivalent) return;
        latestCesiumOlEquivalent.value = equivalent;
        mapContainerRef.value?.syncViewFromCesium?.(equivalent);
    }

    /**
     * 纯往返判定：三维相机自「恢复完成」以来未被改动时，返回进入三维时采用的二维视点。
     *
     * 往返换算（OL zoom ⇄ Cesium 高度）并非严格互逆，逐轮重新换算会让相机高度单调漂移；
     * 相机没动就原样还原二维视点，使 2D↔3D 往返严格幂等。
     */
    function resolveUnchangedRoundTripOlView(): { lng: number; lat: number; zoom: number } | null {
        if (!olViewUsedForCesium) return null;
        return isUnchangedCesiumPose(cesiumContainerRef.value?.getCurrentViewState?.(), restoredCesiumState)
            ? olViewUsedForCesium
            : null;
    }

    function getCesiumActiveSelection() {
        const presetId = String(cesiumContainerRef.value?.activeBasemap || '').trim();
        if (!presetId) return null;
        return { id: presetId };
    }

    function getCesiumActiveLayerIndex(): number | null {
        const selection = getCesiumActiveSelection();
        if (!selection) return null;
        const idx = getLayerIndexById(selection.id);
        return Number.isInteger(idx) ? (idx as number) : null;
    }

    function buildOlQueryPatchFromCesium(): Record<string, any> | null {
        return buildOlQueryPatchFromCesiumState({
            equivalent: latestCesiumOlEquivalent.value,
            cesiumLayerIndex: getCesiumActiveLayerIndex(),
            fallbackLayerIndex: parseFiniteNumber(readQueryValue('l')),
        });
    }

    async function runMapViewSwitch(
        view: string,
        { writeUrl = true }: { writeUrl?: boolean } = {},
    ): Promise<boolean> {
        const normalizedView = view === MAP_VIEW_CESIUM ? MAP_VIEW_CESIUM : MAP_VIEW_OL;
        // 纯往返（三维相机自恢复以来未被改动）时原样还原二维视点，不重新换算。
        const roundTripOlView =
            writeUrl && normalizedView === MAP_VIEW_OL && is3DMode.value
                ? resolveUnchangedRoundTripOlView()
                : null;
        if (roundTripOlView) {
            latestCesiumOlEquivalent.value = roundTripOlView;
            mapContainerRef.value?.syncViewFromCesium?.(roundTripOlView);
        } else if (writeUrl && normalizedView === MAP_VIEW_OL && is3DMode.value) {
            // 切换可能发生在 moveEnd 之前，读取当前相机，避免恢复上一次停稳的视点。
            const state = cesiumContainerRef.value?.getCurrentViewState?.();
            if (state?.center && state.cesium) {
                syncOlFromCesiumPayload({ camera: {
                    ...state.center,
                    height: state.cesium.cameraHeight,
                    pitch: state.cesium.pitch,
                } });
            }
        }
        const queryPatch =
            normalizedView === MAP_VIEW_CESIUM
                ? buildCesiumQueryPatchFromOl()
                : buildOlQueryPatchFromCesium();

        const fromView = getCurrentMapView();
        const preSwitchQuery = getCurrentQuerySnapshot(route.query);

        if (writeUrl) {
            await replaceMapView(normalizedView, queryPatch ? { queryPatch } : undefined);
        }

        if (normalizedView === MAP_VIEW_CESIUM) {
            isWeatherBoardMode.value = false;
            const loaded = await ensureCesiumLoaded();
            if (!loaded) {
                if (writeUrl) await replaceMapView(MAP_VIEW_OL, { queryPatch: preSwitchQuery });
                return false;
            }
            is3DMode.value = true;
            setActiveEngineType('cesium');
            // 仅从 2D OL 切换至 3D 时构造俯视 targetView 单次落位；
            // 直链打开 / 后退恢复既有 3D URL 时交由 restoreCameraFromUrl 完整还原斜视 cv/heading/pitch/roll。
            await nextTick();
            const isConvertingFromOl = fromView !== MAP_VIEW_CESIUM && writeUrl;
            const target = isConvertingFromOl ? lastOlToCesiumTarget : null;
            const targetLng = isConvertingFromOl ? parseFiniteNumber(queryPatch?.lng ?? readQueryValue('lng')) : null;
            const targetLat = isConvertingFromOl ? parseFiniteNumber(queryPatch?.lat ?? readQueryValue('lat')) : null;
            const targetHeight = isConvertingFromOl
                ? (target && Number.isFinite(Number(target.analyticHeight)) && Number(target.analyticHeight) > 0
                    ? Number(target.analyticHeight)
                    : parseFiniteNumber(queryPatch?.z ?? readQueryValue('z')))
                : null;
            const targetView = targetLng !== null && targetLat !== null && targetHeight !== null && targetHeight > 0
                ? { lng: targetLng, lat: targetLat, height: targetHeight, heading: 0, pitch: -90, roll: 0 }
                : undefined;
            cesiumContainerRef.value?.resumeView?.(
                targetView ? { targetView, skipResize: true } : { skipResize: true },
            );

            if (target && target.analyticHeight > 0) {
                await nextTick();
                const targetG = target.canonicalResolution;
                const analyticH = Number(target.analyticHeight);
                if (Number.isFinite(analyticH) && analyticH > 0) {
                    const curH = Number(cesiumContainerRef.value?.getCameraHeight?.());
                    const heightRelErr = Number.isFinite(curH)
                        ? Math.abs(curH - analyticH) / Math.max(1, analyticH)
                        : Infinity;
                    if (heightRelErr > 0.05) {
                        cesiumContainerRef.value?.setCameraHeightKeepOrientation?.(analyticH);
                        await nextTick();
                    }
                }
                const measured = cesiumContainerRef.value?.measureGroundResolution?.();
                const scaleRelErr = Number.isFinite(measured) && measured > 0 && targetG > 0
                    ? Math.abs(measured - targetG) / targetG
                    : 0;
                if (Number.isFinite(measured) && measured > 0 && scaleRelErr > 0.05) {
                    const correctedH = analyticH * (targetG / measured);
                    cesiumContainerRef.value?.setCameraHeightKeepOrientation?.(correctedH);
                    // 尺度校正误差报告：§44 误差分析的唯一数据源，刻意常驻（非调试开关门控）
                    // eslint-disable-next-line no-console
                    console.info(
                        '[ViewScale][Report]',
                        JSON.stringify({
                            source: 'ol',
                            target: 'cesium',
                            sourceZoom: readQueryValue('z'),
                            sourceResolution: null,
                            canonicalResolution: targetG,
                            analyticCameraHeight: target.analyticHeight,
                            measuredGroundResolution: measured,
                            scaleError: measured / targetG,
                            correctedCameraHeight: correctedH,
                        }),
                    );
                }
            }
            // 记录「恢复 + 校正」后的相机状态：此后相机未动即视为纯往返，二维视点原样还原。
            restoredCesiumState = cesiumContainerRef.value?.getCurrentViewState?.() || null;
        } else {
            const targetOlView = roundTripOlView
                ? null
                : (writeUrl ? latestCesiumOlEquivalent.value : readOlViewFromQuery(readQueryValue));
            if (targetOlView) {
                mapContainerRef.value?.syncViewFromCesium?.(targetOlView);
            }
            const incomingLayerIndex =
                (writeUrl ? getCesiumActiveLayerIndex() : null) ??
                parseFiniteNumber(writeUrl ? queryPatch?.l || readQueryValue('l') : readQueryValue('l'));
            if (Number.isInteger(incomingLayerIndex)) {
                const targetLayerId = getLayerIdByIndex(incomingLayerIndex as number);
                if (targetLayerId === 'custom' && sharedCustomBasemapUrl.value) {
                    await mapContainerRef.value?.setCustomBasemapByUrl?.(
                        sharedCustomBasemapUrl.value,
                    );
                } else if (targetLayerId) {
                    await mapContainerRef.value?.setBaseLayerActive?.(targetLayerId);
                }
            }
            is3DMode.value = false;
            setActiveEngineType('openlayers');
            await nextTick();
            mapContainerRef.value?.updateSize?.();
            isCesiumLoading.value = false;
            hideLoading(CESIUM_BOOT_LOADING_OWNER);
        }
        return true;
    }

    async function setMapView(
        view: string,
        options: { writeUrl?: boolean } = {},
    ): Promise<boolean> {
        // 快速连点 / Agent 并发请求按最新目标收敛，不能让两轮切换争用冻结窗口。
        if (isEngineSwitching.value) {
            pendingMapView = view === MAP_VIEW_CESIUM ? MAP_VIEW_CESIUM : MAP_VIEW_OL;
            const target = pendingMapView;
            return new Promise<boolean>((resolve) => pendingViewRequests.push({ view: target, resolve }));
        }
        isEngineSwitching.value = true;
        try {
            return await runMapViewSwitch(view, options);
        } finally {
            isEngineSwitching.value = false;
            const pending = pendingMapView;
            pendingMapView = null;
            try {
                if (pending && (pending === MAP_VIEW_CESIUM) !== is3DMode.value) {
                    await setMapView(pending, { writeUrl: getCurrentMapView() !== pending });
                }
            } finally {
                const applied = is3DMode.value ? MAP_VIEW_CESIUM : MAP_VIEW_OL;
                for (const request of pendingViewRequests.splice(0)) request.resolve(request.view === applied);
            }
        }
    }

    async function waitForAgentMapViewReady(
        view: string,
        { timeoutMs = 10000 }: { timeoutMs?: number } = {},
    ): Promise<boolean> {
        const checkReady = () => {
            if (view === MAP_VIEW_CESIUM) {
                const viewer = cesiumContainerRef.value?.getViewer?.();
                return Boolean(viewer && !viewer.isDestroyed?.() && viewer.camera);
            }
            const map = mapContainerRef.value?.mapInstance;
            return Boolean(map?.getView?.() && map.getTargetElement?.());
        };
        await nextTick();
        if (checkReady()) return true;
        return new Promise<boolean>((resolve) => {
            let settled = false;
            let stopWatch: (() => void) | null = null;
            let timerId: ReturnType<typeof setTimeout> | null = null;
            const finish = (ok: boolean) => {
                if (settled) return;
                settled = true;
                stopWatch?.();
                stopWatch = null;
                if (timerId !== null) {
                    cancel(timerId);
                    timerId = null;
                }
                resolve(ok);
            };
            stopWatch = watch(
                [
                    is3DMode,
                    isCesiumLoading,
                    isEngineSwitching,
                    () => cesiumContainerRef.value?.cesiumReady,
                    () => cesiumContainerRef.value?.bootComplete,
                    () => cesiumContainerRef.value?.getViewer?.(),
                    () => mapContainerRef.value?.mapInstance,
                ],
                () => {
                    if (checkReady()) finish(true);
                },
                { immediate: true },
            );
            timerId = later(() => finish(checkReady()), timeoutMs);
        });
    }

    const { agentOlMapCommandAdapter, agentCesiumMapCommandAdapter } = createHomeAgentCommandAdapters({
        mapContainerRef,
        cesiumContainerRef,
        captureOlRuntimeState,
        getCesiumLayersStore,
    });

    const agentMapCommandBus = createMapCommandBus({
        getActiveView: () => (is3DMode.value ? MAP_VIEW_CESIUM : MAP_VIEW_OL),
        switchView: (view: string) => setMapView(view),
        waitForViewReady: waitForAgentMapViewReady,
        adapters: {
            [MAP_VIEW_OL]: agentOlMapCommandAdapter,
            [MAP_VIEW_CESIUM]: agentCesiumMapCommandAdapter,
        },
    });
    provide('agentMapCommandBus', agentMapCommandBus);

    async function toggle3D(): Promise<void> {
        const nextView = is3DMode.value ? MAP_VIEW_OL : MAP_VIEW_CESIUM;
        await setMapView(nextView);
    }

    watch(
        () => getCurrentMapView(),
        async (nextView) => {
            const normalizedView = nextView === MAP_VIEW_CESIUM ? MAP_VIEW_CESIUM : MAP_VIEW_OL;
            if (isEngineSwitching.value) {
                pendingMapView = normalizedView;
                return;
            }
            if ((normalizedView === MAP_VIEW_CESIUM) === is3DMode.value) return;
            await setMapView(normalizedView, { writeUrl: false });
        },
        { flush: 'sync' },
    );

    function handleViewSync(payload: any): void {
        if (isEngineSwitching.value) return;
        const view = String(payload?.view || '').trim();
        if (view === MAP_VIEW_CESIUM && is3DMode.value) {
            syncOlFromCesiumPayload(payload);
        }
    }

    function handleTopBarJumpView(lng: number, lat: number, z: number, layer: any): void {
        if (is3DMode.value) {
            const targetLat = Number(lat) || 0;
            // 与引擎切换同口径：真实垂直视场角 + 取景下限，避免按二维高缩放级跳到贴脸距离
            const canvas = cesiumContainerRef.value?.getViewer?.()?.scene?.canvas;
            const viewport = normalizeViewportSize([canvas?.clientWidth, canvas?.clientHeight]);
            const height = applyMirrorFootprintFloor(
                olZoomToCesiumHeight({
                    zoom: Number(z) || 0,
                    centerLat: targetLat,
                    viewportHeight: viewport?.height,
                    fovY: resolveCesiumVerticalFov(viewport),
                }),
            )?.height;
            const jumped = cesiumContainerRef.value?.jumpTo?.(lng, targetLat, height);
            if (jumped && Number.isInteger(Number(layer))) {
                const targetLayerId = getLayerIdByIndex(Number(layer));
                if (targetLayerId && targetLayerId !== 'custom') {
                    cesiumContainerRef.value?.setBasemapById?.(targetLayerId);
                }
            }
            return;
        }
        mapContainerRef.value?.updateViewByParams?.(lng, lat, z, layer);
    }

    function clearWatchdogOnUnmount(): void {
        cancel(activeWatchdogHandle);
        activeWatchdogHandle = null;
    }

    return {
        CesiumContainer,
        isEngineSwitching,
        isCesiumLoaded,
        isCesiumLoading,
        handleCesiumReady,
        handleCesiumLoadFailed,
        setMapView,
        waitForAgentMapViewReady,
        toggle3D,
        handleViewSync,
        handleTopBarJumpView,
        clearWatchdogOnUnmount,
    };
}
