import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive, ref, shallowRef } from 'vue';

const h = vi.hoisted(() => ({
    route: { query: {} as Record<string, any> },
    load: vi.fn(),
    replace: vi.fn(),
    setEngine: vi.fn(),
}));

vi.mock('vue', async (original) => ({ ...await original<typeof import('vue')>(), provide: vi.fn() }));
vi.mock('vue-router', () => ({ useRoute: () => h.route }));
vi.mock('@common/ui/loading', () => ({ showLoading: vi.fn(), hideLoading: vi.fn() }));
vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn(), error: vi.fn() }) }));
vi.mock('@common/composables/useTimerRegistry', () => ({ useTimerRegistry: () => ({ later: () => 1, cancel: vi.fn() }) }));
// 取景口径（真实垂直视场角 / 下限）用真实实现，只替换外部换算入口
vi.mock('@common/utils/viewScale', async (importOriginal) => {
    const actual = await importOriginal<Record<string, any>>();
    return {
        ...actual,
        convertOlViewToCesium: ({ zoom }: { zoom: number }) => ({ cesium: { height: zoom * 100 }, canonicalResolution: 2 }),
        convertCesiumViewToOl: vi.fn(),
        canonicalScaleToOlView: vi.fn(),
        nearlyEqual: vi.fn(),
        olZoomToCesiumHeight: vi.fn(),
    };
});
vi.mock('@common/url-state/crypto', () => ({ encodeCesiumPoseState: () => 'pose' }));
vi.mock('@common/url-state/urlQueryReader', async (importOriginal) => {
    const actual = await importOriginal<Record<string, any>>();
    return {
        ...actual,
        readQueryValue: (key: string, query: any) => query[key],
        getCurrentQuerySnapshot: (query: any) => ({ ...query }),
    };
});
vi.mock('@common/url-state/useBasemapUrlMapping', () => ({
    createBasemapUrlMappingFeature: () => ({
        getLayerIdByIndex: (index: number) => ({ 1: 'imagery', 2: 'streets' } as Record<number, string>)[index],
        getLayerIndexById: (id: string) => ({ imagery: 1, streets: 2 } as Record<string, number>)[id],
    }),
}));
vi.mock('@ol/basemap/constants/basemapResolver', () => ({ URL_LAYER_OPTIONS: ['imagery', 'streets'] }));
vi.mock('@common/chat/agent/MapCommandBus', () => ({ createMapCommandBus: () => ({}) }));
vi.mock('@common/chat/agent/mapCommandAdapters', () => ({ createCesiumMapCommandAdapter: () => ({}), createOlMapCommandAdapter: () => ({}) }));
vi.mock('@cesium-domain/stores/cesiumLayers', () => ({ useCesiumLayersStore: () => ({ records: [] }) }));
vi.mock('@cesium-domain/stores/useDrawMeasureStore', () => ({ useDrawMeasureStore: () => ({ lastResult: null }) }));
vi.mock('@ol/stores/useOlMeasureStore', () => ({ useOlMeasureStore: () => ({ lastResult: null }) }));
vi.mock('@common/map-adapter', () => ({ setActiveEngineType: h.setEngine }));
vi.mock('@ol/url-state/useMapViewUrlState', () => ({ MAP_VIEW_CESIUM: 'cesium', MAP_VIEW_OL: 'ol' }));
vi.mock('../../src/app/composables/useLazyModules', () => ({ importCesiumContainerWithRetry: h.load }));

import { useHomeEngineSwitch } from '../../src/app/composables/useHomeEngineSwitch';

function createSession() {
    const scope = effectScope();
    const liveView = { lng: 118, lat: 32, zoom: 12, layerIndex: 1, size: [1000, 700] };
    const map = {
        getCurrentViewState: () => ({ ...liveView }),
        isStartupViewSettled: () => true,
        syncViewFromCesium: vi.fn((view: any) => Object.assign(liveView, view)),
        setBaseLayerActive: vi.fn(async (id: string) => { liveView.layerIndex = id === 'streets' ? 2 : 1; }),
    };
    const scene = {
        activeBasemap: 'imagery',
        resumeView: vi.fn(() => ({ ...h.route.query })),
        getViewer: () => ({ camera: {}, isDestroyed: () => false }),
    };
    const cesiumRef = shallowRef<any>(null);
    const is3DMode = ref(false);
    const state = scope.run(() => useHomeEngineSwitch({
        mapContainerRef: shallowRef(map),
        cesiumContainerRef: cesiumRef,
        is3DMode,
        isWeatherBoardMode: ref(false),
        sharedCustomBasemapUrl: ref(''),
        getCurrentMapView: () => String(h.route.query.view),
        replaceMapView: h.replace,
    }))!;
    return { scope, liveView, map, scene, cesiumRef, is3DMode, state };
}

describe('Home engine sessions survive 2D / 3D round trips', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        h.route.query = { view: 'ol', lng: '118', lat: '32', z: '12', l: '1' };
        h.load.mockResolvedValue({ default: { name: 'CesiumSession' } });
        h.replace.mockImplementation(async (view: string, options: any) => {
            h.route.query = { ...h.route.query, ...options?.queryPatch, view };
        });
    });

    it('keeps the mounted scene and component identity across repeated round trips', async () => {
        const { scope, scene, cesiumRef, is3DMode, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            const component = state.CesiumContainer.value;

            for (let i = 0; i < 2; i++) {
                await state.setMapView('ol');
                expect(is3DMode.value).toBe(false);
                expect(state.isCesiumLoaded.value).toBe(true);
                expect(state.CesiumContainer.value).toBe(component);
                expect(cesiumRef.value).toBe(scene);

                await state.setMapView('cesium');
                expect(is3DMode.value).toBe(true);
                expect(cesiumRef.value).toBe(scene);
            }

            expect(h.load).toHaveBeenCalledOnce();
            expect(scene.resumeView).toHaveBeenCalledTimes(2);
        } finally { scope.stop(); }
    });

    it('restores the current 2D position, scale and basemap into the retained 3D view', async () => {
        const { scope, liveView, scene, cesiumRef, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            await state.setMapView('ol');

            Object.assign(liveView, { lng: 120, lat: 30, zoom: 15, layerIndex: 2 });
            await state.setMapView('cesium');

            expect(scene.resumeView).toHaveBeenCalledOnce();
            expect(scene.resumeView.mock.results[0].value).toMatchObject({
                view: 'cesium', lng: '120.000000', lat: '30.000000', z: '1500.00', l: '2',
            });
        } finally { scope.stop(); }
    });

    it('syncs active Cesium changes back to 2D, while ignoring events from hidden views', async () => {
        const { scope, map, scene, cesiumRef, is3DMode, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            scene.activeBasemap = 'streets';
            const equivalent = { lng: 119, lat: 31, zoom: 14 };
            state.handleViewSync({ view: 'cesium', olEquivalent: equivalent });
            expect(map.syncViewFromCesium).toHaveBeenLastCalledWith(equivalent);

            state.handleViewSync({ view: 'ol' });
            expect(is3DMode.value).toBe(true);
            await state.setMapView('ol');
            expect(h.route.query).toMatchObject({ view: 'ol', lng: '119.000000', lat: '31.000000', z: '14.00', l: '2' });
            expect(map.setBaseLayerActive).toHaveBeenLastCalledWith('streets');

            map.syncViewFromCesium.mockClear();
            state.handleViewSync({ view: 'cesium', olEquivalent: { lng: 0, lat: 0, zoom: 1 } });
            expect(map.syncViewFromCesium).not.toHaveBeenCalled();
            expect(is3DMode.value).toBe(false);
        } finally { scope.stop(); }
    });

    it('ignores a queued view-sync event while URL navigation is still switching engines', async () => {
        const { scope, map, scene, cesiumRef, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            let finishNavigation!: () => void;
            h.replace.mockReturnValueOnce(new Promise<void>((resolve) => { finishNavigation = resolve; }));

            const switching = state.setMapView('ol');
            expect(state.isEngineSwitching.value).toBe(true);
            state.handleViewSync({ view: 'cesium', olEquivalent: { lng: 0, lat: 0, zoom: 1 } });
            expect(map.syncViewFromCesium).not.toHaveBeenCalled();

            finishNavigation();
            await switching;
            expect(state.isEngineSwitching.value).toBe(false);
        } finally { scope.stop(); }
    });

    it('performs one resume when its own URL update triggers the route watcher', async () => {
        h.route = reactive(h.route);
        const { scope, scene, cesiumRef, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            await state.setMapView('ol');
            scene.resumeView.mockClear();

            await state.setMapView('cesium');
            await nextTick();
            expect(scene.resumeView).toHaveBeenCalledOnce();
            expect(state.isEngineSwitching.value).toBe(false);
        } finally { scope.stop(); }
    });

    it('reactivates the existing scene when browser navigation changes the URL view', async () => {
        h.route = reactive(h.route);
        const { scope, scene, cesiumRef, is3DMode, state } = createSession();
        try {
            await state.setMapView('cesium');
            cesiumRef.value = scene;
            await state.setMapView('ol');
            h.replace.mockClear();

            h.route.query = { view: 'cesium', lng: '121', lat: '31', z: '500', l: '2' };
            await vi.waitFor(() => expect(scene.resumeView).toHaveBeenCalledOnce());
            expect(is3DMode.value).toBe(true);
            expect(h.replace).not.toHaveBeenCalled();
            expect(scene.resumeView.mock.results[0].value).toMatchObject({ lng: '121', lat: '31', z: '500', l: '2' });
            expect(cesiumRef.value).toBe(scene);
            expect(h.load).toHaveBeenCalledOnce();
        } finally { scope.stop(); }
    });

    it('honors browser navigation back to 2D while the first Cesium import is pending', async () => {
        h.route = reactive(h.route);
        let finishLoad!: (module: any) => void;
        h.load.mockReturnValue(new Promise((resolve) => { finishLoad = resolve; }));
        const { scope, liveView, map, is3DMode, state } = createSession();
        try {
            const opening3D = state.setMapView('cesium');
            await nextTick();
            expect(state.isCesiumLoading.value).toBe(true);

            h.route.query = { view: 'ol', lng: '120', lat: '30', z: '15', l: '2' };
            await nextTick();
            finishLoad({ default: { name: 'CesiumSession' } });
            await opening3D;
            await vi.waitFor(() => {
                expect(state.isEngineSwitching.value).toBe(false);
                expect(is3DMode.value).toBe(false);
            });
            expect(h.route.query).toMatchObject({ view: 'ol', lng: '120', lat: '30', z: '15', l: '2' });
            expect(liveView).toMatchObject({ lng: 120, lat: 30, zoom: 15, layerIndex: 2 });
            expect(map.setBaseLayerActive).toHaveBeenLastCalledWith('streets');
            expect(h.replace).toHaveBeenCalledOnce();
        } finally { scope.stop(); }
    });

    it('leaves a failed route-driven Cesium load idle instead of retrying the unchanged URL', async () => {
        h.route = reactive(h.route);
        h.load.mockRejectedValue(new Error('Cesium module unavailable'));
        const { scope, is3DMode, state } = createSession();
        try {
            h.route.query = { view: 'cesium', lng: '120', lat: '30', z: '1500', l: '2' };
            await vi.waitFor(() => {
                expect(h.load).toHaveBeenCalledOnce();
                expect(state.isEngineSwitching.value).toBe(false);
            });
            // Flush the watcher after the failure releases the synchronization freeze.
            await nextTick();
            await nextTick();
            expect(h.load).toHaveBeenCalledOnce();
            expect(h.replace).not.toHaveBeenCalled();
            expect(is3DMode.value).toBe(false);
            expect(state.isCesiumLoading.value).toBe(false);
        } finally { scope.stop(); }
    });

    it('waits for a concurrent 2D request to become active before reporting success', async () => {
        let finishLoad!: (module: any) => void;
        h.load.mockReturnValue(new Promise((resolve) => { finishLoad = resolve; }));
        const { scope, is3DMode, state } = createSession();
        try {
            const opening3D = state.setMapView('cesium');
            await nextTick();

            let completed = false;
            const returnTo2D = state.setMapView('ol').then((success) => {
                completed = true;
                return success;
            });
            await nextTick();
            expect(completed).toBe(false);
            expect(state.isEngineSwitching.value).toBe(true);

            finishLoad({ default: { name: 'CesiumSession' } });
            await opening3D;
            expect(await returnTo2D).toBe(true);
            expect(completed).toBe(true);
            expect(is3DMode.value).toBe(false);
            expect(h.route.query.view).toBe('ol');
            expect(state.isEngineSwitching.value).toBe(false);
            expect(h.load).toHaveBeenCalledOnce();
        } finally { scope.stop(); }
    });

    it('reports a superseded concurrent target as false and the latest target as true', async () => {
        let finishLoad!: (module: any) => void;
        h.load.mockReturnValue(new Promise((resolve) => { finishLoad = resolve; }));
        const { scope, is3DMode, state } = createSession();
        try {
            const opening3D = state.setMapView('cesium');
            await nextTick();
            const returnTo2D = state.setMapView('ol');
            const stayIn3D = state.setMapView('cesium');

            finishLoad({ default: { name: 'CesiumSession' } });
            await opening3D;
            expect(await returnTo2D).toBe(false);
            expect(await stayIn3D).toBe(true);
            expect(is3DMode.value).toBe(true);
            expect(h.route.query.view).toBe('cesium');
            expect(state.isEngineSwitching.value).toBe(false);
            expect(h.load).toHaveBeenCalledOnce();
        } finally { scope.stop(); }
    });
});
