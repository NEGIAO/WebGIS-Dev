import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    route: { path: '/home', query: {} as Record<string, any> },
    routerReplace: null as any,
    viewListeners: {} as Record<string, Array<(...args: any[]) => void>>,
    mapListeners: {} as Record<string, Array<(...args: any[]) => void>>,
}));

vi.mock('vue', () => ({ onUnmounted: vi.fn() }));
vi.mock('vue-router', () => ({
    useRoute: () => h.route,
    useRouter: () => ({ replace: (...args: any[]) => h.routerReplace(...args) }),
}));
vi.mock('ol/proj', () => ({
    fromLonLat: (value: any) => value,
    toLonLat: (value: any) => value,
}));
vi.mock('ol/Observable', () => ({ unByKey: vi.fn() }));
vi.mock('@/api', () => ({ apiAddressGeocode: vi.fn() }));
vi.mock('@common/map-view/services/userLocationContext', () => ({
    getGlobalUserLocationContext: () => null,
    USER_LOCATION_CONTEXT_CHANGE_EVENT: 'user-location-context-change',
}));
vi.mock('@ol/utils/biz/index', () => ({ decodePos: vi.fn(), encodePos: () => '0' }));
vi.mock('@common/basemap/basemapOptions', () => ({
    DEFAULT_BASEMAP_URL_LAYER_NUMBER: 1,
    getBasemapIdByUrlLayerNumber: (index: any) => (Number(index) === 1 ? 'tianDiTu_vec' : null),
    getUrlLayerNumberByBasemapId: (id: any) => (id === 'tianDiTu_vec' ? 1 : null),
}));
vi.mock('@common/utils/normalize', () => ({
    normalizeBinaryFlag: (value: any, fallback: any) => value || fallback,
    normalizeLocationFlag: (value: any, fallback: any) => value || fallback,
    normalizeText: (value: any) => String(value ?? '').trim(),
}));
vi.mock('@common/utils/mapDefaults', () => ({ DEFAULT_SEARCH_ZOOM: 13 }));
vi.mock('../../src/domains/ol/composables/useMapDecorations', () => ({
    useMapDecorations: () => ({
        setGraticuleActive: vi.fn(),
        toggleGraticule: vi.fn(),
        stopGraticule: vi.fn(),
        stopCenterPoint: vi.fn(),
    }),
}));
vi.mock('../../src/domains/ol/composables/useMapBasemapInstances', () => ({
    useMapBasemapInstances: () => ({
        refreshLayerInstances: vi.fn(),
        switchLayerById: vi.fn(),
    }),
}));

import { useMapState } from '../../src/domains/ol/composables/useMapState';

describe('useMapState URL 实时同步', () => {
    let frames: Array<FrameRequestCallback | null>;
    let center: number[];
    let zoom: number;
    let windowStub: any;

    function fireView(event: string) {
        (h.viewListeners[event] || []).forEach((listener) => listener());
    }

    function fireMap(event: string) {
        (h.mapListeners[event] || []).forEach((listener) => listener());
    }

    function runFrame() {
        const pending = frames;
        frames = [];
        pending.forEach((callback) => callback?.(0));
    }

    function lastQuery(): Record<string, string> {
        const calls = h.routerReplace.mock.calls;
        return calls[calls.length - 1]?.[0]?.query ?? {};
    }

    beforeEach(() => {
        frames = [];
        center = [116, 39];
        zoom = 12;
        h.viewListeners = {};
        h.mapListeners = {};
        h.route = { path: '/home', query: {} };

        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length - 1;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => {
            frames[id] = null;
        });

        windowStub = {
            location: {
                pathname: '/',
                search: '?v=3.7.17',
                hash: '#/home?l=1&lng=116.000000&lat=39.000000&z=12.00&cs=compass-code&ut=guest',
            },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', windowStub);

        h.routerReplace = vi.fn(async (to: any) => {
            windowStub.location.hash = `#${to.path}?${new URLSearchParams(to.query).toString()}`;
            h.route.query = to.query;
        });
    });

    function createMapState() {
        const view = {
            on: (event: string, listener: (...args: any[]) => void) => {
                (h.viewListeners[event] ||= []).push(listener);
                return { event };
            },
            getCenter: () => center,
            getZoom: () => zoom,
        };
        const map = {
            getView: () => view,
            on: (event: string, listener: (...args: any[]) => void) => {
                (h.mapListeners[event] ||= []).push(listener);
                return { event };
            },
        };
        const mapRef = { value: map };
        return useMapState(mapRef, { getLayerIndex: () => 1 });
    }

    it('视图变化在下一帧写 URL，而不是等待 500ms 防抖', () => {
        const state = createMapState();
        state.bindMapViewSync();

        center = [117, 40];
        zoom = 13;
        fireView('change:center');
        fireView('change:resolution');

        expect(h.routerReplace).not.toHaveBeenCalled();
        runFrame();

        expect(h.routerReplace).toHaveBeenCalledTimes(1);
        expect(lastQuery()).toMatchObject({
            lng: '117.000000',
            lat: '40.000000',
            z: '13.00',
            view: 'ol',
        });
    });

    it('moveend 立即写入最终状态，不等待下一帧', () => {
        const state = createMapState();
        state.bindMapViewSync();

        center = [118, 41];
        fireView('change:center');
        fireMap('moveend');

        expect(h.routerReplace).toHaveBeenCalledTimes(1);
        expect(lastQuery().lng).toBe('118.000000');
        runFrame();
        expect(h.routerReplace).toHaveBeenCalledTimes(1);
    });

    it('保留 cs/ut/s 等非地图参数，且不会把 search 的 v 复制进 hash', () => {
        windowStub.location.hash = '#/home?l=1&lng=116.000000&lat=39.000000&z=12.00&s=1&cs=compass-code&ut=guest';
        const state = createMapState();
        state.bindMapViewSync();

        center = [119, 42];
        fireView('change:center');
        runFrame();

        const query = lastQuery();
        expect(query.s).toBe('1');
        expect(query.cs).toBe('compass-code');
        expect(query.ut).toBe('guest');
        expect(query.v).toBeUndefined();
    });

    it('不复活已从地址栏删除但 route.query 仍残留的参数', () => {
        h.route.query = { cs: 'stale-code', lng: '116.000000' };
        windowStub.location.hash = '#/home?l=1&lng=116.000000&lat=39.000000&z=12.00';
        const state = createMapState();
        state.bindMapViewSync();

        center = [120, 43];
        fireView('change:center');
        runFrame();

        expect(lastQuery().cs).toBeUndefined();
    });

    it('Cesium 静默回写 OL 视图期间不写 URL，随后恢复正常同步', () => {
        const state = createMapState();
        state.bindMapViewSync();

        state.syncViewFromCesium({ lng: 121, lat: 44, zoom: 14 });
        fireView('change:center');
        runFrame();
        fireMap('moveend');
        expect(h.routerReplace).not.toHaveBeenCalled();

        center = [122, 45];
        fireView('change:center');
        runFrame();
        expect(h.routerReplace).toHaveBeenCalledTimes(1);
        expect(lastQuery().lng).toBe('122.000000');
    });
});
