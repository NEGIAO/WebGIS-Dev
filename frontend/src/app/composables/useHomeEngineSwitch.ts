/**
 * 功能名称：HomeView 2D/3D 引擎切换、视口尺度对齐、Cesium 懒加载与 Agent 地图总线 Composable
 * 说    明：统一承载 OL↔Cesium 视角换算与 Precision 校正环、isEngineSwitching 同步冻结窗口、
 *           CesiumContainer 懒加载与 useTimerRegistry 看门狗、Agent 命令总线及跨视图状态同步。
 */
import { computed, markRaw, nextTick, onUnmounted, provide, ref, shallowRef, watch, type Ref } from 'vue';
import { useRoute } from 'vue-router';
import { showLoading, hideLoading } from '@common/ui/loading';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { useTimerRegistry } from '@common/composables/useTimerRegistry';
import {
    convertOlViewToCesium,
    convertCesiumViewToOl,
    canonicalScaleToOlView,
    nearlyEqual,
    olZoomToCesiumHeight,
    applyMirrorFootprintFloor,
    resolveCesiumVerticalFov,
} from '@common/utils/viewScale';
import { encodeCesiumPoseState } from '@common/url-state/crypto';
import { useLayerStore } from '@ol/stores/useLayerStore';
import { buildExtentSourcesFromMap } from '@common/data-import/utils/extentFromLayers';
import { registerExtentSourceReader } from '@common/data-import/utils/extentSourceRegistry';
import { DEFAULT_OL_ZOOM } from '@common/url-state/urlConstants';
import {
    readQueryValue as readQueryFromSnapshot,
    getCurrentQuerySnapshot,
    parseFiniteNumber,
    formatZParam,
} from '@common/url-state/urlQueryReader';
import { createBasemapUrlMappingFeature } from '@common/url-state/useBasemapUrlMapping';
import { URL_LAYER_OPTIONS } from '@ol/basemap/constants/basemapResolver';
import { createMapCommandBus } from '@common/chat/agent/MapCommandBus';
import {
    createCesiumMapCommandAdapter,
    createOlMapCommandAdapter,
} from '@common/chat/agent/mapCommandAdapters';
import type { RuntimeMapState } from '@common/chat/agent/mapCommand/shared';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import { useCesiumLayersStore } from '@cesium-domain/stores/cesiumLayers';
import { useDrawMeasureStore } from '@cesium-domain/stores/useDrawMeasureStore';
import { useOlMeasureStore } from '@ol/stores/useOlMeasureStore';
import { setActiveEngineType } from '@common/map-adapter';
import { MAP_VIEW_CESIUM, MAP_VIEW_OL } from '@ol/url-state/useMapViewUrlState';
import { importCesiumContainerWithRetry } from './useLazyModules';
import { resolveOlViewForConversion } from './resolveOlViewForConversion';

export interface UseHomeEngineSwitchDeps {
    mapContainerRef: Ref<any>;
    cesiumContainerRef: Ref<any>;
    is3DMode: Ref<boolean>;
    isWeatherBoardMode: Ref<boolean>;
    sharedCustomBasemapUrl: Ref<string>;
    getCurrentMapView: () => string;
    replaceMapView: (view: string, opts?: any) => Promise<any>;
}

/** 把 [宽, 高] 归一为视口对象；尺寸非法时返回 undefined（由换算层走默认视口）。 */
function normalizeViewportSize(size: any): { width: number; height: number } | undefined {
    if (!Array.isArray(size)) return undefined;
    const width = Number(size[0]);
    const height = Number(size[1]);
    if (!(width > 0) || !(height > 0)) return undefined;
    return { width, height };
}

export function useHomeEngineSwitch(deps: UseHomeEngineSwitchDeps) {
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

    // 引擎状态店：Agent 只读工具与变更 sink 都要用，须在 bridge 之前初始化（避免 TDZ）
    const cesiumLayersStore = useCesiumLayersStore();
    const drawMeasureStore = useDrawMeasureStore();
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
        const state = mapContainerRef.value?.getCurrentViewState?.();
        if (!state) return { view: 'ol' };
        const size = Array.isArray(state.size) ? state.size : [];
        const layerIndex = Number.isInteger(state.layerIndex) ? state.layerIndex : null;
        const basemapId = layerIndex === null ? null : getLayerIdByIndex(layerIndex);

        return {
            view: 'ol',
            center: { lng: state.lng, lat: state.lat },
            ol: {
                zoom: state.zoom,
                resolution: state.resolution,
                viewportWidth: size[0],
                viewportHeight: size[1],
            },
            basemap: {
                index: layerIndex,
                id: basemapId,
            },
        };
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

            for (const record of cesiumLayersStore.records) {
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
            const cesiumLast = drawMeasureStore.lastResult;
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
        showLoading(t('loading.cesiumAssets'), { timeoutMs: 0 });

        cancel(activeWatchdogHandle);
        const watchdogHandle = later(() => {
            if (!isCesiumLoading.value) return;
            message.warning(t('loading.cesiumLoadTimeout'), { closable: true });
            isCesiumLoading.value = false;
            hideLoading();
        }, 120000);
        activeWatchdogHandle = watchdogHandle;

        const clearWatchdog = () => {
            cancel(watchdogHandle);
            if (activeWatchdogHandle === watchdogHandle) activeWatchdogHandle = null;
        };

        _cesiumLoadPromise = (async () => {
            try {
                const module = await importCesiumContainerWithRetry();
                CesiumContainer.value = markRaw(module.default);
                isCesiumLoaded.value = true;
                return true;
            } catch (error: any) {
                message.error(t('loading.cesiumLoadFailed', { error: error?.message || error }));
                _cesiumLoadPromise = null;
                return false;
            } finally {
                isCesiumLoading.value = false;
                hideLoading();
                clearWatchdog();
            }
        })();
        return _cesiumLoadPromise;
    }

    function handleCesiumReady(): void {
        if (!isCesiumLoading.value) return;
        isCesiumLoading.value = false;
        hideLoading();
    }

    function handleCesiumLoadFailed(): void {
        if (!isCesiumLoading.value) return;
        isCesiumLoading.value = false;
        hideLoading();
    }

    function readOlViewFromUrl(fallbackSize: number[] | null = null) {
        const lng = parseFiniteNumber(readQueryValue('lng'));
        const lat = parseFiniteNumber(readQueryValue('lat'));
        if (lng === null || lat === null) return null;

        const rawZoom = parseFiniteNumber(readQueryValue('z'));
        return {
            lng,
            lat,
            zoom: rawZoom !== null ? rawZoom : DEFAULT_OL_ZOOM,
            resolution: null,
            size: Array.isArray(fallbackSize) ? fallbackSize : null,
        };
    }

    function buildCesiumQueryPatchFromOl(): Record<string, any> {
        const liveState = mapContainerRef.value?.getCurrentViewState?.();

        if (getCurrentMapView() === MAP_VIEW_CESIUM) {
            lastOlToCesiumTarget = null;
            olViewUsedForCesium = null;
            const urlHeight = parseFiniteNumber(readQueryValue('z'));
            return {
                z: formatZParam(urlHeight !== null && urlHeight > 0 ? urlHeight : 6000000),
                layerId: '',
                customUrl: '',
            };
        }

        const settled = mapContainerRef.value?.isStartupViewSettled?.() !== false;
        const { state, source: viewSource } = resolveOlViewForConversion({
            settled, liveState, urlView: readOlViewFromUrl(liveState?.size),
        });

        if (!state || !Number.isFinite(state.lng) || !Number.isFinite(state.lat)) {
            olViewUsedForCesium = null;
            return {
                z: formatZParam(6000000),
                layerId: '',
                customUrl: '',
            };
        }

        olViewUsedForCesium = {
            lng: Number(state.lng),
            lat: Number(state.lat),
            zoom: Number(state.zoom),
        };

        const viewport = normalizeViewportSize(state.size);
        const converted = convertOlViewToCesium({
            zoom: state.zoom,
            resolution: state.resolution ?? undefined,
            center: { longitude: state.lng, latitude: state.lat },
            viewport,
            // Cesium 的 60° 作用于视口长边：按真实垂直视场角换算，镜像视野才与二维一致，
            // 且不依赖射线实测校正是否成功（瓦片未加载时校正会被跳过）。
            fovY: resolveCesiumVerticalFov(viewport),
            targetPitch: -90,
            targetHeading: 0,
            targetRoll: 0,
            earthModel: 'sphere',
        });
        const analyticHeight = converted ? converted.cesium.height : null;
        // 取景下限：二维高缩放级不得镜像成几十米级的「贴脸」相机
        //（z=80.04 即 zoom 20 在 754px 视口下的解析高度）。
        const framed = applyMirrorFootprintFloor(analyticHeight);
        const height = framed ? framed.height : null;
        // 触发下限时高度不再对应二维分辨率：清掉尺度校正目标，否则校正会把相机拉回贴脸距离。
        lastOlToCesiumTarget =
            converted && framed && !framed.floored
                ? { canonicalResolution: converted.canonicalResolution, analyticHeight: analyticHeight ?? 0 }
                : null;

        if (globalThis.localStorage?.getItem('__zdebug') === '1') {
            const __cesiumCanvas = cesiumContainerRef.value?.getViewer?.()?.scene?.canvas;
            const __fovy = cesiumContainerRef.value?.getViewer?.()?.camera?.frustum?.fovy;
            // 诊断输出：仅在 localStorage.__zdebug=1 时触发，属刻意保留的排查开关，故豁免 no-console
            // eslint-disable-next-line no-console
            console.info('[zdebug][FWD OL→3D]', {
                // 换算输入来源：'live' = 实时视图；'url' = 启动视图未稳定时回退 URL 坐标。
                // 后者在用户已平移但 URL 尚处防抖窗口时可能用旧坐标覆盖视野，留痕便于事后追溯。
                viewSource,
                olZoom: state.zoom,
                olResolution: state.resolution,
                G_target: converted?.canonicalResolution ?? null,
                h_out: height,
                mirrorFovY: resolveCesiumVerticalFov(viewport),
                mirrorFloored: framed?.floored ?? null,
                olViewportH: state.size?.[1] ?? null,
                cesiumCanvasH: __cesiumCanvas?.clientHeight ?? null,
                cesiumFovyRad: __fovy ?? null,
                earthModel: 'sphere',
            });
        }

        const poseCode = encodeCesiumPoseState({ heading: 0, pitch: -90, roll: 0 });
        const patch: Record<string, any> = {
            lng: Number(state.lng).toFixed(6),
            lat: Number(state.lat).toFixed(6),
            z: formatZParam(height ?? 6000000),
            cv: poseCode && poseCode !== '0' ? poseCode : undefined,
        };
        patch.layerId = '';
        if (Number.isInteger(state.layerIndex)) {
            patch.l = String(state.layerIndex);
        }
        patch.customUrl = '';
        return patch;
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
        if (!olViewUsedForCesium || !restoredCesiumState?.center || !restoredCesiumState?.cesium) return null;
        const state = cesiumContainerRef.value?.getCurrentViewState?.();
        if (!state?.center || !state?.cesium) return null;
        const sameCenter =
            Math.abs(state.center.lng - restoredCesiumState.center.lng) < 1e-7 &&
            Math.abs(state.center.lat - restoredCesiumState.center.lat) < 1e-7;
        const samePose =
            Math.abs(state.cesium.cameraHeight - restoredCesiumState.cesium.cameraHeight) < 0.5 &&
            Math.abs(state.cesium.heading - restoredCesiumState.cesium.heading) < 0.01 &&
            Math.abs(state.cesium.pitch - restoredCesiumState.cesium.pitch) < 0.01;
        return sameCenter && samePose ? olViewUsedForCesium : null;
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
        const equivalent = latestCesiumOlEquivalent.value;
        const patch: Record<string, any> = {};
        if (equivalent) {
            patch.lng = Number(equivalent.lng).toFixed(6);
            patch.lat = Number(equivalent.lat).toFixed(6);
            patch.z = formatZParam(equivalent.zoom);
        }
        patch.layerId = '';
        patch.customUrl = '';
        const cesiumLayerIndex = getCesiumActiveLayerIndex();
        if (cesiumLayerIndex !== null) {
            patch.l = String(cesiumLayerIndex);
        } else {
            const currentLayerIndex = parseFiniteNumber(readQueryValue('l'));
            if (currentLayerIndex !== null) {
                patch.l = String(currentLayerIndex);
            }
        }
        return Object.keys(patch).length ? patch : null;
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
            // 保留的场景重新显示后，采用二维期间更新的视点和底图；首次启动由 bootstrap 恢复。
            await nextTick();
            cesiumContainerRef.value?.resumeView?.();

            const target = lastOlToCesiumTarget;
            if (target && target.analyticHeight > 0) {
                await nextTick();
                const targetG = target.canonicalResolution;
                const analyticH = Number(target.analyticHeight);
                /**
                 * 尺度校正必须以**解析高度**为基准，不能以「相机当前高度」为基准。
                 *
                 * 旧实现 `correctedH = curH * (targetG / measured)` 是一个乘性反馈环：
                 * 若 resumeView 后的 curH 与解析高度不完全相等，每轮都会把上一轮的
                 * 残差再放大一次，实测出现 714.96 / 1244.69 两值交替的累积漂移。
                 * 现在先把相机放到解析高度、在该高度测量，再按同一解析高度求解校正值，
                 * 使结果成为「二维视点 → 三维高度」的纯函数，反复往返不再漂移。
                 */
                if (Number.isFinite(analyticH)) {
                    const curH = Number(cesiumContainerRef.value?.getCameraHeight?.());
                    if (!Number.isFinite(curH) || !nearlyEqual(curH, analyticH, 1e-9, 1e-6)) {
                        cesiumContainerRef.value?.setCameraHeightKeepOrientation?.(analyticH);
                        await nextTick();
                    }
                }
                const measured = cesiumContainerRef.value?.measureGroundResolution?.();
                if (
                    Number.isFinite(measured) &&
                    measured > 0 &&
                    !nearlyEqual(measured, targetG, 1e-9, 1e-6)
                ) {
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
                : (writeUrl ? latestCesiumOlEquivalent.value : readOlViewFromUrl());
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
            isCesiumLoading.value = false;
            hideLoading();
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
        const startedAt = Date.now();
        await nextTick();
        while (Date.now() - startedAt < timeoutMs) {
            if (view === MAP_VIEW_CESIUM) {
                const viewer = cesiumContainerRef.value?.getViewer?.();
                if (viewer && !viewer.isDestroyed?.() && viewer.camera) return true;
            } else {
                const map = mapContainerRef.value?.mapInstance;
                if (map?.getView?.() && map.getTargetElement?.()) return true;
            }
            await new Promise<void>((resolve) => {
                later(resolve, 50);
            });
        }
        return false;
    }

    const agentOlMapCommandAdapter = createOlMapCommandAdapter({
        getMap: () => mapContainerRef.value?.mapInstance || null,
        getRuntimeState: captureOlRuntimeState,
        setBasemap: (params: Record<string, any> = {}) => {
            if (!mapContainerRef.value) {
                return { success: false, message: 'Map container not ready' };
            }
            if (params.url) {
                return mapContainerRef.value.setCustomBasemapByUrl?.(params.url);
            }
            return mapContainerRef.value.setBaseLayerActive?.(params.presetId);
        },
        addSearchLayer: (payload: any) => mapContainerRef.value?.addSearchResultLayer?.(payload),
        // 图层管理（V3.7.9）：容器方法均为 async 且返回 LayerActionResult，
        // Agent 侧据此判断成败，不再出现「UI 没变但模型说已完成」。
        setLayerVisibility: (id: string, visible: boolean) =>
            mapContainerRef.value?.setUserLayerVisibility?.(id, visible),
        setLayerOpacity: (id: string, opacity: number) =>
            mapContainerRef.value?.setUserLayerOpacity?.(id, opacity),
        zoomToLayer: (id: string) => mapContainerRef.value?.zoomToUserLayer?.(id),
        soloLayer: (id: string) => mapContainerRef.value?.soloUserLayer?.(id),
        exportLayerGeoJson: (id: string) =>
            mapContainerRef.value?.exportUserLayerGeoJSON?.({ layerId: id }),
        removeLayer: (id: string) => mapContainerRef.value?.removeUserLayer?.(id),
    });

    const agentCesiumMapCommandAdapter = createCesiumMapCommandAdapter({
        getViewer: () => cesiumContainerRef.value?.getViewer?.() || null,
        getCesium: () => cesiumContainerRef.value?.getCesium?.() || null,
        getRuntimeState: () =>
            cesiumContainerRef.value?.getCurrentViewState?.() || { view: MAP_VIEW_CESIUM },
        setBasemap: (params: Record<string, any> = {}) => {
            if (!cesiumContainerRef.value) {
                return { success: false, message: 'Cesium container not ready' };
            }
            if (params.url) {
                return cesiumContainerRef.value.handleCustomBasemapSubmit?.({ url: params.url });
            }
            return cesiumContainerRef.value.setBasemapById?.(params.presetId);
        },
        importGeoJson: (payload: any) => cesiumContainerRef.value?.importUserData?.(payload),
        // 3D 图层操作直连 cesiumLayers store：它是「元数据 + adapter 回调」的唯一入口，
        // 不走容器方法，避免再暴露一层同义 API。
        setLayerVisibility: (id: string, visible: boolean) => cesiumLayersStore.setVisible(id, visible),
        setLayerOpacity: (id: string, opacity: number) => cesiumLayersStore.setOpacity(id, opacity),
        zoomToLayer: (id: string) => cesiumLayersStore.flyTo(id),
        soloLayer: (id: string) => cesiumLayersStore.solo(id),
        exportLayerGeoJson: (id: string) => cesiumLayersStore.exportGeoJsonText(id),
        removeLayer: (id: string) => cesiumLayersStore.remove(id),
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
