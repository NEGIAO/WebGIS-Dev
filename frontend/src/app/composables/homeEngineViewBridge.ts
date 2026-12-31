/**
 * HomeView 2D↔3D 视图快照换算、URL Query Patch 构建与纯往返判定纯函数（从 useHomeEngineSwitch.ts 拆分）。
 */
import {
    applyMirrorFootprintFloor,
    convertOlViewToCesium,
    resolveCesiumVerticalFov,
} from '@common/utils/viewScale';
import { encodeCesiumPoseState } from '@common/url-state/crypto';
import { DEFAULT_OL_ZOOM } from '@common/url-state/urlConstants';
import { formatZParam, parseFiniteNumber } from '@common/url-state/urlQueryReader';
import type { Ref } from 'vue';
import {
    createCesiumMapCommandAdapter,
    createOlMapCommandAdapter,
} from '@common/chat/agent/mapCommandAdapters';
import { MAP_VIEW_CESIUM } from '@ol/url-state/useMapViewUrlState';
import type { RuntimeMapState } from '@common/chat/agent/mapCommand/shared';
import { resolveOlViewForConversion } from './resolveOlViewForConversion';

/** 把 [宽, 高] 归一为视口对象；尺寸非法时返回 undefined（由换算层走默认视口）。 */
export function normalizeViewportSize(size: any): { width: number; height: number } | undefined {
    if (!Array.isArray(size)) return undefined;
    const width = Number(size[0]);
    const height = Number(size[1]);
    if (!(width > 0) || !(height > 0)) return undefined;
    return { width, height };
}

export function buildOlRuntimeSnapshot(
    state: any,
    getLayerIdByIndex: (index: number) => string | null,
): RuntimeMapState {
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

export function readOlViewFromQuery(
    readQueryValue: (key: string) => any,
    fallbackSize: number[] | null = null,
) {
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

export function computeCesiumQueryPatchFromOl(params: {
    isAlreadyCesium: boolean;
    liveState: any;
    settled: boolean;
    readQueryValue: (key: string) => any;
}): {
    patch: Record<string, any>;
    target: { canonicalResolution: number; analyticHeight: number } | null;
    olViewUsed: { lng: number; lat: number; zoom: number } | null;
    viewSource: string | null;
    debugInfo?: Record<string, any>;
} {
    const { isAlreadyCesium, liveState, settled, readQueryValue } = params;
    if (isAlreadyCesium) {
        const urlHeight = parseFiniteNumber(readQueryValue('z'));
        return {
            patch: {
                z: formatZParam(urlHeight !== null && urlHeight > 0 ? urlHeight : 6000000),
                layerId: '',
                customUrl: '',
            },
            target: null,
            olViewUsed: null,
            viewSource: null,
        };
    }

    const { state, source: viewSource } = resolveOlViewForConversion({
        settled,
        liveState,
        urlView: readOlViewFromQuery(readQueryValue, liveState?.size),
    });
    if (!state || !Number.isFinite(state.lng) || !Number.isFinite(state.lat)) {
        return {
            patch: {
                z: formatZParam(6000000),
                layerId: '',
                customUrl: '',
            },
            target: null,
            olViewUsed: null,
            viewSource,
        };
    }

    const olViewUsed = {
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
        fovY: resolveCesiumVerticalFov(viewport),
        targetPitch: -90,
        targetHeading: 0,
        targetRoll: 0,
        earthModel: 'sphere',
    });
    const analyticHeight = converted ? converted.cesium.height : null;
    const framed = applyMirrorFootprintFloor(analyticHeight);
    const height = framed ? framed.height : null;
    const target =
        converted && framed && !framed.floored
            ? { canonicalResolution: converted.canonicalResolution, analyticHeight: analyticHeight ?? 0 }
            : null;

    const poseCode = encodeCesiumPoseState({ heading: 0, pitch: -90, roll: 0 });
    const patch: Record<string, any> = {
        lng: Number(state.lng).toFixed(6),
        lat: Number(state.lat).toFixed(6),
        z: formatZParam(height ?? 6000000),
        cv: poseCode && poseCode !== '0' ? poseCode : undefined,
        layerId: '',
        customUrl: '',
    };
    if (Number.isInteger(state.layerIndex)) {
        patch.l = String(state.layerIndex);
    }

    return {
        patch,
        target,
        olViewUsed,
        viewSource,
        debugInfo: {
            viewSource,
            olZoom: state.zoom,
            olResolution: state.resolution,
            G_target: converted?.canonicalResolution ?? null,
            h_out: height,
            mirrorFovY: resolveCesiumVerticalFov(viewport),
            mirrorFloored: framed?.floored ?? null,
            olViewportH: state.size?.[1] ?? null,
        },
    };
}

export function isUnchangedCesiumPose(currentState: any, restoredState: any): boolean {
    if (!currentState?.center || !currentState?.cesium) return false;
    if (!restoredState?.center || !restoredState?.cesium) return false;
    const sameCenter =
        Math.abs(currentState.center.lng - restoredState.center.lng) < 1e-7 &&
        Math.abs(currentState.center.lat - restoredState.center.lat) < 1e-7;
    const samePose =
        Math.abs(currentState.cesium.cameraHeight - restoredState.cesium.cameraHeight) < 0.5 &&
        Math.abs(currentState.cesium.heading - restoredState.cesium.heading) < 0.01 &&
        Math.abs(currentState.cesium.pitch - restoredState.cesium.pitch) < 0.01;
    return sameCenter && samePose;
}

export function buildOlQueryPatchFromCesiumState(params: {
    equivalent: { lng: number; lat: number; zoom: number } | null;
    cesiumLayerIndex: number | null;
    fallbackLayerIndex: number | null;
}): Record<string, any> | null {
    const { equivalent, cesiumLayerIndex, fallbackLayerIndex } = params;
    const patch: Record<string, any> = {};
    if (equivalent) {
        patch.lng = Number(equivalent.lng).toFixed(6);
        patch.lat = Number(equivalent.lat).toFixed(6);
        patch.z = formatZParam(equivalent.zoom);
    }
    patch.layerId = '';
    patch.customUrl = '';
    if (cesiumLayerIndex !== null) {
        patch.l = String(cesiumLayerIndex);
    } else if (fallbackLayerIndex !== null) {
        patch.l = String(fallbackLayerIndex);
    }
    return Object.keys(patch).length ? patch : null;
}

export function createHomeAgentCommandAdapters(deps: {
    mapContainerRef: Ref<any>;
    cesiumContainerRef: Ref<any>;
    captureOlRuntimeState: () => RuntimeMapState;
    getCesiumLayersStore: () => any;
}) {
    const { mapContainerRef, cesiumContainerRef, captureOlRuntimeState, getCesiumLayersStore } = deps;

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
        setLayerVisibility: (id: string, visible: boolean) =>
            mapContainerRef.value?.setUserLayerVisibility?.(id, visible),
        setLayerOpacity: (id: string, opacity: number) =>
            mapContainerRef.value?.setUserLayerOpacity?.(id, opacity),
        zoomToLayer: (id: string) => mapContainerRef.value?.zoomToUserLayer?.(id),
        soloLayer: (id: string) => mapContainerRef.value?.soloUserLayer?.(id),
        exportLayerGeoJson: (id: string) =>
            mapContainerRef.value?.exportUserLayerGeoJSON?.({ layerId: id }),
        exportLayerTifSource: (id: string) =>
            mapContainerRef.value?.exportUserLayerRasterSource?.({ layerId: id }),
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
        setLayerVisibility: (id: string, visible: boolean) => {
            const store = getCesiumLayersStore();
            return store ? store.setVisible(id, visible) : { ok: false, reason: 'no-store' };
        },
        setLayerOpacity: (id: string, opacity: number) => {
            const store = getCesiumLayersStore();
            return store ? store.setOpacity(id, opacity) : { ok: false, reason: 'no-store' };
        },
        zoomToLayer: (id: string) => {
            const store = getCesiumLayersStore();
            return store ? store.flyTo(id) : { ok: false, reason: 'no-store' };
        },
        soloLayer: (id: string) => {
            const store = getCesiumLayersStore();
            return store ? store.solo(id) : { ok: false, reason: 'no-store' };
        },
        exportLayerGeoJson: (id: string) => {
            const store = getCesiumLayersStore();
            return store ? store.exportGeoJsonText(id) : { ok: false, reason: 'no-store' };
        },
        exportLayerTifSource: (id: string) => {
            const store = getCesiumLayersStore();
            return store ? store.exportTo2D(id) : null;
        },
        removeLayer: (id: string) => {
            const store = getCesiumLayersStore();
            return store ? store.remove(id) : { ok: false, reason: 'no-store' };
        },
    });

    return { agentOlMapCommandAdapter, agentCesiumMapCommandAdapter };
}
