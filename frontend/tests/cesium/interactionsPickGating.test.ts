import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useCesiumInteractions } from '@cesium-domain/composables/interaction/useCesiumInteractions';

vi.mock('@common/app/useLocale', () => ({
    translate: (key: string, params?: Record<string, any>) =>
        params ? `${key}:${params.lng},${params.lat},${params.height}` : key,
}));

function createHarness(primitives: any[] = []) {
    const actions = new Map<string, (movement: any) => void>();
    const canvas = {
        listeners: new Map<string, Set<Function>>(),
        addEventListener(type: string, fn: Function) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: Function) {
            this.listeners.get(type)?.delete(fn);
        },
    };
    const scene = {
        canvas,
        pickPositionSupported: true,
        pick: vi.fn(() => ({ id: {} })),
        pickPosition: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
        globe: {
            ellipsoid: {},
            pick: vi.fn(() => ({ x: 10, y: 20, z: 30 })),
        },
        primitives: {
            length: primitives.length,
            get: (i: number) => primitives[i],
        },
    };
    const viewer = {
        isDestroyed: () => false,
        terrainProvider: {},
        scene,
        camera: {
            getPickRay: vi.fn(() => ({})),
            pickEllipsoid: vi.fn(() => ({ x: 100, y: 200, z: 300 })),
            rotate: vi.fn(),
        },
    };
    class FakeScreenSpaceEventHandler {
        setInputAction(fn: (movement: any) => void, type: string) {
            actions.set(type, fn);
        }
        destroy = vi.fn();
    }
    const Cesium = {
        ScreenSpaceEventHandler: FakeScreenSpaceEventHandler,
        ScreenSpaceEventType: {
            MOUSE_MOVE: 'MOUSE_MOVE',
            RIGHT_DRAG: 'RIGHT_DRAG',
            RIGHT_DOWN: 'RIGHT_DOWN',
            RIGHT_UP: 'RIGHT_UP',
        },
        Cartographic: {
            fromCartesian: (pos: any) => ({ longitude: pos.x * 0.01, latitude: pos.y * 0.01, height: pos.z }),
        },
        Math: { toDegrees: (rad: number) => rad * (180 / Math.PI) },
        Cartesian3: { UNIT_X: {}, UNIT_Y: {} },
        defined: (v: any) => v !== undefined && v !== null,
        Cesium3DTileset: class FakeTileset {},
    };
    return { actions, scene, viewer, Cesium };
}

describe('useCesiumInteractions MOUSE_MOVE gating and throttle (P2.1)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('skips all picking and scheduling when coordinate HUD is hidden', () => {
        const hudVisible = ref(false);
        const h = createHarness();
        const api = useCesiumInteractions({
            getViewer: () => h.viewer,
            getCesium: () => h.Cesium,
            isCoordinateHudActive: () => hudVisible.value,
        });
        api.setupInteractions();
        const move = h.actions.get('MOUSE_MOVE')!;
        for (let i = 0; i < 10; i += 1) {
            move({ endPosition: { x: i, y: i } });
        }
        vi.advanceTimersByTime(500);
        expect(h.scene.pick).not.toHaveBeenCalled();
        expect(h.scene.pickPosition).not.toHaveBeenCalled();
        expect(h.scene.globe.pick).not.toHaveBeenCalled();
        expect(h.viewer.camera.pickEllipsoid).not.toHaveBeenCalled();
        api.cleanupInteractions();
    });

    it('uses CPU globe.pick without scene.pick/pickPosition when no visible 3D Tileset exists', () => {
        const hudVisible = ref(true);
        const h = createHarness([]);
        const api = useCesiumInteractions({
            getViewer: () => h.viewer,
            getCesium: () => h.Cesium,
            isCoordinateHudActive: () => hudVisible.value,
        });
        api.setupInteractions();
        h.actions.get('MOUSE_MOVE')!({ endPosition: { x: 10, y: 20 } });
        expect(h.scene.pick).not.toHaveBeenCalled();
        expect(h.scene.pickPosition).not.toHaveBeenCalled();
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(1);
        expect(api.coordinateParts.value?.height).toBe('30.00');
        api.cleanupInteractions();
    });

    it('uses single scene.pickPosition without scene.pick when a visible 3D Tileset exists', () => {
        const hudVisible = ref(true);
        const h = createHarness([{ show: true, tilesLoaded: true }]);
        const api = useCesiumInteractions({
            getViewer: () => h.viewer,
            getCesium: () => h.Cesium,
            isCoordinateHudActive: () => hudVisible.value,
        });
        api.setupInteractions();
        h.actions.get('MOUSE_MOVE')!({ endPosition: { x: 12, y: 34 } });
        expect(h.scene.pick).not.toHaveBeenCalled();
        expect(h.scene.pickPosition).toHaveBeenCalledTimes(1);
        expect(api.coordinateParts.value?.height).toBe('3.00');
        api.cleanupInteractions();
    });

    it('throttles rapid MOUSE_MOVE bursts to at most 2 picks per 120ms window', () => {
        const hudVisible = ref(true);
        const h = createHarness([]);
        const api = useCesiumInteractions({
            getViewer: () => h.viewer,
            getCesium: () => h.Cesium,
            isCoordinateHudActive: () => hudVisible.value,
        });
        api.setupInteractions();
        const move = h.actions.get('MOUSE_MOVE')!;
        for (let i = 0; i < 20; i += 1) {
            move({ endPosition: { x: i, y: i } });
        }
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(120);
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(2);
        api.cleanupInteractions();
    });

    it('cancels pending trailing pick when HUD hides or cleanup runs', () => {
        const hudVisible = ref(true);
        const h = createHarness([]);
        const api = useCesiumInteractions({
            getViewer: () => h.viewer,
            getCesium: () => h.Cesium,
            isCoordinateHudActive: () => hudVisible.value,
        });
        api.setupInteractions();
        const move = h.actions.get('MOUSE_MOVE')!;
        move({ endPosition: { x: 1, y: 1 } });
        move({ endPosition: { x: 2, y: 2 } });
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(1);

        hudVisible.value = false;
        api.cancelPendingMove();
        vi.advanceTimersByTime(500);
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(1);

        hudVisible.value = true;
        vi.advanceTimersByTime(200);
        move({ endPosition: { x: 3, y: 3 } });
        move({ endPosition: { x: 4, y: 4 } });
        api.cleanupInteractions();
        vi.advanceTimersByTime(500);
        expect(h.scene.globe.pick).toHaveBeenCalledTimes(2);
    });
});
