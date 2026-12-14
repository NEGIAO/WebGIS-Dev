import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    route: { path: '/home', query: {} as Record<string, any> },
    routerReplace: null as any,
    cameraListeners: {} as Record<string, Array<(...args: any[]) => void>>,
    position: { longitude: 0, latitude: 0, height: 6000000 },
}));

vi.mock('vue-router', () => ({
    useRoute: () => h.route,
    useRouter: () => ({ replace: (...args: any[]) => h.routerReplace(...args) }),
}));
vi.mock('@common/url-state/crypto', () => ({
    decodeCesiumCameraState: vi.fn(),
    decodeCesiumPoseState: vi.fn(),
    decodePos: vi.fn(),
    encodeCesiumPoseState: () => 'pose-code',
}));
vi.mock('@common/basemap/basemapOptions', () => ({ URL_LAYER_OPTIONS: [] }));
vi.mock('@common/url-state/useBasemapUrlMapping', () => ({
    createBasemapUrlMappingFeature: () => ({
        getLayerIndexById: () => 1,
        getLayerIdByIndex: () => 'cesium-base',
    }),
}));
vi.mock('@common/basemap/basemapRegistry', () => ({
    deserializeBasemapSelection: vi.fn(),
    normalizeBasemapSelection: (value: any) => value,
}));

import { useCesiumUrlTracking } from '../../src/domains/cesium/composables/layers/useCesiumUrlTracking';

describe('useCesiumUrlTracking 相机 URL 实时同步', () => {
    let frames: Array<FrameRequestCallback | null>;
    let windowStub: any;
    let onCameraViewSync: any;

    function fire(event: string) {
        (h.cameraListeners[event] || []).forEach((listener) => listener());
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
        h.cameraListeners = {};
        h.position = { longitude: 116, latitude: 39, height: 6000000 };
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
                hash: '#/home?view=cesium&l=1&lng=116.000000&lat=39.000000&z=6000000.00&cv=old&cs=compass-code',
            },
        };
        vi.stubGlobal('window', windowStub);

        h.routerReplace = vi.fn(async (to: any) => {
            windowStub.location.hash = `#${to.path}?${new URLSearchParams(to.query).toString()}`;
            h.route.query = to.query;
        });
        onCameraViewSync = vi.fn();
    });

    function createTracker(isActive = () => true) {
        const Cesium = {
            Math: {
                // 测试中用"度数"直接表示 cartographic 值，避免额外弧度换算。
                toDegrees: (value: number) => value,
                toRadians: (value: number) => value,
            },
            Cartographic: {
                fromCartesian: () => ({ ...h.position }),
            },
        };
        const camera = {
            position: {},
            heading: 0,
            pitch: -Math.PI / 2,
            roll: 0,
            changed: {
                addEventListener: (listener: (...args: any[]) => void) => {
                    (h.cameraListeners.changed ||= []).push(listener);
                    return () => {};
                },
            },
            moveEnd: {
                addEventListener: (listener: (...args: any[]) => void) => {
                    (h.cameraListeners.moveEnd ||= []).push(listener);
                    return () => {};
                },
            },
        };
        return useCesiumUrlTracking({
            isActive,
            getViewer: () => ({ camera }),
            getCesium: () => Cesium,
            onCameraViewSync,
        });
    }

    it('相机推进中每帧写 URL，但不触发重型 view-sync 回调', () => {
        const tracker = createTracker();
        tracker.bindCameraViewSync({ getActivePresetId: () => 'cesium-base' });

        h.position = { longitude: 117, latitude: 40, height: 5000000 };
        fire('changed');
        expect(h.routerReplace).not.toHaveBeenCalled();

        runFrame();
        expect(h.routerReplace).toHaveBeenCalledTimes(1);
        expect(lastQuery()).toMatchObject({
            view: 'cesium',
            cv: 'pose-code',
            lng: '117.000000',
            lat: '40.000000',
            z: '5000000.00',
        });
        expect(onCameraViewSync).not.toHaveBeenCalled();
    });

    it('moveEnd 立即写最终状态并发出一次 view-sync', () => {
        const tracker = createTracker();
        tracker.bindCameraViewSync({ getActivePresetId: () => 'cesium-base' });

        h.position = { longitude: 118, latitude: 41, height: 4000000 };
        fire('moveEnd');

        expect(h.routerReplace).toHaveBeenCalledTimes(1);
        expect(lastQuery().lng).toBe('118.000000');
        expect(onCameraViewSync).toHaveBeenCalledTimes(1);
        expect(onCameraViewSync.mock.calls[0][0].camera.lng).toBe(118);
    });

    it('保留罗盘 cs 参数，且不会把 search 的 v 复制进 hash', () => {
        const tracker = createTracker();
        tracker.bindCameraViewSync({ getActivePresetId: () => 'cesium-base' });
        fire('moveEnd');

        const query = lastQuery();
        expect(query.cs).toBe('compass-code');
        expect(query.v).toBeUndefined();
    });

    it('隐藏场景不写回相机或底图，也不发出 view-sync', () => {
        const tracker = createTracker(() => false);
        tracker.bindCameraViewSync({ getActivePresetId: () => 'cesium-base' });
        fire('changed');
        runFrame();
        fire('moveEnd');
        tracker.syncBasemapToUrl({ id: 'cesium-base' });
        expect(h.routerReplace).not.toHaveBeenCalled();
        expect(onCameraViewSync).not.toHaveBeenCalled();
    });

    it('切换前入队的相机写回在场景隐藏后作废', () => {
        let active = true;
        const tracker = createTracker(() => active);
        tracker.bindCameraViewSync();
        fire('changed');
        active = false;
        runFrame();
        expect(h.routerReplace).not.toHaveBeenCalled();
        expect(onCameraViewSync).not.toHaveBeenCalled();
    });

    it('URL 已切到二维时，尚未暂停的三维监听不能把它切回三维', () => {
        const tracker = createTracker();
        tracker.bindCameraViewSync();
        windowStub.location.hash = '#/home?view=ol&lng=120&lat=30&z=15';
        fire('moveEnd');
        tracker.syncBasemapToUrl({ id: 'cesium-base' });
        expect(h.routerReplace).not.toHaveBeenCalled();
        expect(onCameraViewSync).not.toHaveBeenCalled();
    });

    it('后台初始化时不把二维缩放解释为三维相机高度', () => {
        const tracker = createTracker();
        windowStub.location.hash = '#/home?view=ol&lng=120&lat=30&z=15';
        expect(tracker.restoreCameraFromUrl()).toBe(false);
    });
});
