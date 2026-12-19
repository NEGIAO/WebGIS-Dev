import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { resolveOlViewForConversion } from '../../src/app/composables/resolveOlViewForConversion';

const h = vi.hoisted(() => ({
    route: { query: {} as Record<string, any> },
    load: vi.fn(), convert: vi.fn(), replace: vi.fn(), error: vi.fn(),
}));
vi.mock('vue', async (original) => ({ ...await original<typeof import('vue')>(), provide: vi.fn() }));
vi.mock('vue-router', () => ({ useRoute: () => h.route }));
vi.mock('@common/ui/loading', () => ({ showLoading: vi.fn(), hideLoading: vi.fn() }));
vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn(), error: h.error }) }));
vi.mock('@common/composables/useTimerRegistry', () => ({ useTimerRegistry: () => ({ later: () => 1, cancel: vi.fn() }) }));
// 取景口径（真实视场角 / 下限）用真实实现，只替换与外部状态相关的换算入口
vi.mock('@common/utils/viewScale', async (importOriginal) => {
    const actual = await importOriginal<Record<string, any>>();
    return {
        ...actual,
        convertOlViewToCesium: h.convert,
        convertCesiumViewToOl: vi.fn(),
        canonicalScaleToOlView: vi.fn(),
        nearlyEqual: vi.fn(),
        olZoomToCesiumHeight: vi.fn(),
    };
});
vi.mock('@common/url-state/crypto', () => ({ encodeCesiumPoseState: () => '0' }));
vi.mock('@common/url-state/urlQueryReader', async (importOriginal) => {
    const actual = await importOriginal<Record<string, any>>();
    return {
        ...actual,
        readQueryValue: (key: string, query: any) => query[key],
        getCurrentQuerySnapshot: (query: any) => ({ ...query }),
    };
});
vi.mock('@common/url-state/useBasemapUrlMapping', () => ({ createBasemapUrlMappingFeature: () => ({ getLayerIdByIndex: () => 'test', getLayerIndexById: () => 1 }) }));
vi.mock('@ol/basemap/constants/basemapResolver', () => ({ URL_LAYER_OPTIONS: [] }));
vi.mock('@common/chat/agent/MapCommandBus', () => ({ createMapCommandBus: () => ({}) }));
vi.mock('@common/chat/agent/mapCommandAdapters', () => ({ createCesiumMapCommandAdapter: () => ({}), createOlMapCommandAdapter: () => ({}) }));
vi.mock('@cesium-domain/stores/cesiumLayers', () => ({ useCesiumLayersStore: () => ({ records: [] }) }));
vi.mock('@cesium-domain/stores/useDrawMeasureStore', () => ({ useDrawMeasureStore: () => ({ lastResult: null }) }));
vi.mock('@ol/stores/useOlMeasureStore', () => ({ useOlMeasureStore: () => ({ lastResult: null }) }));
vi.mock('@common/map-adapter', () => ({ setActiveEngineType: vi.fn() }));
vi.mock('@ol/url-state/useMapViewUrlState', () => ({ MAP_VIEW_CESIUM: 'cesium', MAP_VIEW_OL: 'ol' }));
vi.mock('../../src/app/composables/useLazyModules', () => ({ importCesiumContainerWithRetry: h.load }));

import { useHomeEngineSwitch } from '../../src/app/composables/useHomeEngineSwitch';
import { resolveCesiumVerticalFov, cameraHeightForFootprint } from '../../src/domains/common/utils/viewScale/mirrorFraming';

describe('OL conversion input selection', () => {
    const live = { lng: 118, lat: 32, zoom: 12 };
    const url = { lng: 114, lat: 34, zoom: 15 };
    it('uses live coordinates after startup settles', () => {
        expect(resolveOlViewForConversion({ settled: true, liveState: live, urlView: url })).toEqual({ state: live, source: 'live' });
    });
    it('uses the URL during startup and falls back to live when URL coordinates are unavailable', () => {
        expect(resolveOlViewForConversion({ settled: false, liveState: live, urlView: url })).toEqual({ state: url, source: 'url' });
        expect(resolveOlViewForConversion({ settled: false, liveState: live })).toEqual({ state: live, source: 'live' });
    });
    it('keeps zero coordinates and rejects non-finite candidates', () => {
        const zero = { lng: 0, lat: 0, zoom: 0 };
        expect(resolveOlViewForConversion({ settled: true, liveState: { ...live, lng: NaN }, urlView: zero })).toEqual({ state: zero, source: 'url' });
        expect(resolveOlViewForConversion({ settled: true, liveState: { ...live, lat: Infinity } })).toEqual({ state: null, source: 'none' });
    });
});

describe('Home engine-switch orchestration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        h.route.query = { view: 'ol', lng: '114.000000', lat: '34.000000', z: '15.00', l: '1', cs: 'compass' };
        h.convert.mockReturnValue({ cesium: { height: 1200 }, canonicalResolution: 2 });
        h.load.mockResolvedValue({ default: {} });
        h.replace.mockImplementation(async (view: string, options: any) => { h.route.query = { ...h.route.query, ...options?.queryPatch, view }; });
    });
    /** Run the real composable in a disposable Vue scope with only external adapters isolated. */
    function create(settled = true, viewState = { lng: 118, lat: 32, zoom: 4, size: [1000, 700] }) {
        const scope = effectScope();
        const state = scope.run(() => useHomeEngineSwitch({
            mapContainerRef: ref({ getCurrentViewState: () => viewState, isStartupViewSettled: () => settled }),
            cesiumContainerRef: ref(null), is3DMode: ref(false), isWeatherBoardMode: ref(false), sharedCustomBasemapUrl: ref(''),
            getCurrentMapView: () => String(h.route.query.view), replaceMapView: h.replace,
        }))!;
        return { scope, state };
    }
    it('converts the URL view instead of the temporary startup zoom', async () => {
        const { scope, state } = create(false);
        try {
            expect(await state.setMapView('cesium')).toBe(true);
            expect(h.convert).toHaveBeenCalledWith(expect.objectContaining({ zoom: 15, center: { longitude: 114, latitude: 34 } }));
            expect(h.route.query.z).toBe('1200.00');
        } finally { scope.stop(); }
    });
    it('keeps URL synchronization frozen until deferred module loading completes', async () => {
        let finish!: (value: any) => void;
        h.load.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        const { scope, state } = create();
        try {
            const switching = state.setMapView('cesium');
            await Promise.resolve();
            expect(state.isEngineSwitching.value).toBe(true);
            expect(state.isCesiumLoading.value).toBe(true);
            finish({ default: {} });
            expect(await switching).toBe(true);
            expect(state.isEngineSwitching.value).toBe(false);
        } finally { scope.stop(); }
    });
    it('restores the entire pre-switch query when loading fails', async () => {
        const snapshot = { ...h.route.query };
        h.load.mockRejectedValue(new Error('module unavailable'));
        const { scope, state } = create();
        try {
            expect(await state.setMapView('cesium')).toBe(false);
            expect(h.replace).toHaveBeenLastCalledWith('ol', { queryPatch: snapshot });
            expect(h.route.query).toEqual(expect.objectContaining(snapshot));
            expect(state.isEngineSwitching.value).toBe(false);
            expect(h.error).toHaveBeenCalledOnce();
        } finally { scope.stop(); }
    });
    it('releases the synchronization freeze when URL replacement throws', async () => {
        h.replace.mockRejectedValue(new Error('navigation failed'));
        const { scope, state } = create();
        try {
            await expect(state.setMapView('cesium')).rejects.toThrow('navigation failed');
            expect(state.isEngineSwitching.value).toBe(false);
            expect(h.load).not.toHaveBeenCalled();
        } finally { scope.stop(); }
    });
    it('preserves an existing Cesium height without treating it as OL zoom', async () => {
        h.route.query = { view: 'cesium', z: '20.00', lng: '114', lat: '34' };
        const { scope, state } = create(false);
        try {
            await state.setMapView('cesium');
            expect(h.convert).not.toHaveBeenCalled();
            expect(h.replace.mock.calls[0][1].queryPatch.z).toBe('20.00');
        } finally { scope.stop(); }
    });
    it('mirrors with the vertical FOV derived from the viewport aspect ratio', async () => {
        const { scope, state } = create(true, { lng: 114.304164, lat: 34.818762, zoom: 20, size: [1536, 754] });
        try {
            await state.setMapView('cesium');
            expect(h.convert).toHaveBeenCalledWith(expect.objectContaining({
                zoom: 20,
                viewport: { width: 1536, height: 754 },
                fovY: resolveCesiumVerticalFov({ width: 1536, height: 754 }),
            }));
        } finally { scope.stop(); }
    });
    it('raises a too-close mirror to the minimum footprint (z=80.04 regression)', async () => {
        h.convert.mockReturnValue({ cesium: { height: 80.04 }, canonicalResolution: 0.12 });
        const { scope, state } = create(true, { lng: 114.304164, lat: 34.818762, zoom: 20, size: [1536, 754] });
        try {
            await state.setMapView('cesium');
            expect(h.route.query.z).toBe(cameraHeightForFootprint().toFixed(2));
            expect(h.route.query.z).toBe('866.03');
        } finally { scope.stop(); }
    });
    it('leaves a mirror that already shows enough context untouched', async () => {
        h.convert.mockReturnValue({ cesium: { height: 1200 }, canonicalResolution: 2 });
        const { scope, state } = create(true, { lng: 118, lat: 32, zoom: 17, size: [1536, 754] });
        try {
            await state.setMapView('cesium');
            expect(h.route.query.z).toBe('1200.00');
        } finally { scope.stop(); }
    });
});
