import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import {
    ENABLE_REQUEST_RENDER_MODE,
    getContinuousRenderSnapshot,
    initRequestRenderMode,
} from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import { useCesiumCameraEnhanced } from '@cesium-domain/composables/camera/useCesiumCameraEnhanced';
import { FirstPersonFlyController } from '@cesium-domain/modules/route-fly/firstPersonFlyController';
import { createCesiumDrawMeasureFeature } from '@cesium-domain/composables/draw/useCesiumDrawMeasure';
import { useCesiumDataImport } from '@cesium-domain/composables/dataImport/useCesiumDataImport';

function createFakeViewer() {
    const requestRender = vi.fn();
    return {
        isDestroyed: () => false,
        scene: {
            canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
            requestRenderMode: false,
            maximumRenderTimeChange: 0,
            requestRender,
            pickPositionSupported: false,
            globe: { pick: () => ({ x: 1, y: 2, z: 3 }), ellipsoid: {} },
            screenSpaceCameraController: { enableRotate: true, enableTilt: true, enableTranslate: true, enableLook: true },
            terrainProviderChanged: { addEventListener: vi.fn(() => () => {}) },
            primitives: { add: vi.fn(), remove: vi.fn(), length: 0, get: () => null },
        },
        camera: {
            heading: 0,
            pitch: -0.5,
            roll: 0,
            positionWC: { x: 1, y: 2, z: 3, clone: () => ({ x: 1, y: 2, z: 3 }) },
            setView: vi.fn(),
            getPickRay: () => ({}),
            pickEllipsoid: () => ({ x: 1, y: 2, z: 3 }),
            lookAtTransform: vi.fn(),
        },
        clock: {
            shouldAnimate: false,
            multiplier: 1,
            onTick: { addEventListener: vi.fn(() => () => {}), removeEventListener: vi.fn() },
        },
        dataSources: { add: vi.fn(), remove: vi.fn(), length: 0, get: () => null },
        entities: { add: vi.fn((e: any) => ({ ...e, label: e.label || {} })), remove: vi.fn(), contains: () => false },
        cesiumWidget: { screenSpaceEventHandler: { getInputAction: () => undefined, removeInputAction: vi.fn(), setInputAction: vi.fn() } },
    };
}

function createFakeCesium() {
    class FakeCartesian3 {
        constructor(public x = 0, public y = 0, public z = 0) {}
        clone() { return new FakeCartesian3(this.x, this.y, this.z); }
        static ZERO = new FakeCartesian3(0, 0, 0);
        static lerp(a: any, b: any, t: number) { return new FakeCartesian3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t); }
        static fromDegrees(x: number, y: number, z = 0) { return new FakeCartesian3(x, y, z); }
        static fromRadians(x: number, y: number, z = 0) { return new FakeCartesian3(x, y, z); }
        static fromDegreesArray(arr: number[]) { return arr.map((v) => new FakeCartesian3(v, 0, 0)); }
        static clone(c: any) { return new FakeCartesian3(c.x, c.y, c.z); }
        static distance() { return 10; }
    }
    return {
        Cartesian3: FakeCartesian3,
        Cartographic: {
            fromCartesian: () => ({ longitude: 1, latitude: 0.5, height: 100 }),
        },
        Color: {
            WHITE: { withAlpha: () => ({}) },
            BLACK: { withAlpha: () => ({}) },
            fromCssColorString: () => ({ withAlpha: () => ({}) }),
        },
        ColorMaterialProperty: class { constructor(public color: any) {} },
        PolylineDashMaterialProperty: class { constructor(public options: any) {} },
        ConstantProperty: class { constructor(public value: any) {} },
        Cartesian2: class { constructor(public x = 0, public y = 0) {} },
        HorizontalOrigin: { CENTER: 0, LEFT: 1, RIGHT: -1 },
        VerticalOrigin: { CENTER: 0, BOTTOM: 1, TOP: -1 },
        LabelStyle: { FILL: 0, FILL_AND_OUTLINE: 2 },
        HeightReference: { NONE: 0, CLAMP_TO_GROUND: 1 },
        DistanceDisplayCondition: class { constructor(public near = 0, public far = 1) {} },
        NearFarScalar: class { constructor(public near = 0, public nearValue = 1, public far = 1, public farValue = 1) {} },
        Math: { toRadians: (d: number) => d * (Math.PI / 180), toDegrees: (r: number) => r * (180 / Math.PI) },
        Matrix4: { IDENTITY: {} },
        ClassificationType: { TERRAIN: 0 },
        PolygonHierarchy: class { constructor(public positions: any) {} },
        Rectangle: { fromDegrees: () => ({}) },
        CallbackProperty: class { constructor(public fn: any, public isConstant: boolean) {} },
        ScreenSpaceEventHandler: class {
            handlers = new Map<string, Function>();
            setInputAction(fn: Function, type: string) { this.handlers.set(type, fn); }
            destroy = vi.fn();
        },
        ScreenSpaceEventType: {
            LEFT_CLICK: 'LEFT_CLICK',
            MOUSE_MOVE: 'MOUSE_MOVE',
            LEFT_DOUBLE_CLICK: 'LEFT_DOUBLE_CLICK',
            RIGHT_CLICK: 'RIGHT_CLICK',
            LEFT_DOWN: 'LEFT_DOWN',
            LEFT_UP: 'LEFT_UP',
        },
        Ellipsoid: { WGS84: { cartesianToCartographic: () => ({ longitude: 1, latitude: 0.5, height: 100 }) } },
        defined: (v: any) => v !== undefined && v !== null,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Cesium requestRenderMode consumer leases & frame requests (P2.2)', () => {
    it('enables global requestRenderMode flag as reversible switch', () => {
        expect(ENABLE_REQUEST_RENDER_MODE).toBe(true);
    });

    it('acquires and releases lease around useCesiumCameraEnhanced enhancedFlyTo', () => {
        let rafCb: FrameRequestCallback | null = null;
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            rafCb = cb;
            return 1;
        });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const viewer = createFakeViewer();
        const Cesium = createFakeCesium();
        initRequestRenderMode(viewer);
        expect(viewer.scene.requestRenderMode).toBe(true);

        const cam = useCesiumCameraEnhanced({ getViewer: () => viewer, getCesium: () => Cesium });
        cam.enhancedFlyTo({ destination: { longitude: 114, latitude: 34, height: 500 }, duration: 1 });
        expect(viewer.scene.requestRenderMode).toBe(false);
        expect(getContinuousRenderSnapshot(viewer).tags['camera-enhanced']).toBe(1);

        rafCb!(0);
        expect(viewer.scene.requestRender).toHaveBeenCalled();
        rafCb!(1500);
        expect(viewer.scene.requestRenderMode).toBe(true);
        expect(getContinuousRenderSnapshot(viewer).total).toBe(0);

        cam.enhancedFlyTo({ destination: { longitude: 115, latitude: 35, height: 500 }, duration: 2 });
        expect(viewer.scene.requestRenderMode).toBe(false);
        cam.cleanup();
        expect(viewer.scene.requestRenderMode).toBe(true);
    });

    it('pairs FirstPersonFlyController flight lease across suspend, resume, and stop', () => {
        const viewer = createFakeViewer();
        const Cesium = createFakeCesium();
        initRequestRenderMode(viewer);
        const ctrl = new FirstPersonFlyController({ getCesium: () => Cesium });
        (ctrl as any)._viewer = viewer;
        (ctrl as any)._isFlying = true;
        viewer.clock.shouldAnimate = true;
        (ctrl as any)._acquireFlightRenderLease(viewer);
        expect(getContinuousRenderSnapshot(viewer).tags['route-fly']).toBe(1);
        expect(viewer.scene.requestRenderMode).toBe(false);

        // pause
        expect(ctrl.suspend()).toBe(false);
        expect(getContinuousRenderSnapshot(viewer).total).toBe(0);
        expect(viewer.scene.requestRenderMode).toBe(true);

        // resume
        expect(ctrl.suspend()).toBe(true);
        expect(getContinuousRenderSnapshot(viewer).tags['route-fly']).toBe(1);
        expect(viewer.scene.requestRenderMode).toBe(false);

        // stop
        ctrl.stop();
        expect(getContinuousRenderSnapshot(viewer).total).toBe(0);
        expect(viewer.scene.requestRenderMode).toBe(true);
    });

    it('requests render on draw/measure interaction updates and teardown', () => {
        const viewer = createFakeViewer();
        const Cesium = createFakeCesium();
        const store = {
            getRecord: () => null,
            registerDrawing: vi.fn(),
            remove: vi.fn(),
            purgeRecord: vi.fn(),
        };
        const feature = createCesiumDrawMeasureFeature({
            getCesium: () => Cesium,
            getViewer: () => viewer,
            cesiumLayersStore: store,
        });
        expect(feature.activateInteraction('LineString')).toBe(true);
        viewer.scene.requestRender.mockClear();
        feature.cancel();
        expect(viewer.scene.requestRender).toHaveBeenCalled();
    });

    it('holds continuous lease only for visible active time-dynamic CZML records', async () => {
        const viewer = createFakeViewer();
        const Cesium = createFakeCesium();
        initRequestRenderMode(viewer);
        const isActive = ref(true);
        const scope = effectScope();
        const dataImport = scope.run(() =>
            useCesiumDataImport({
                getViewer: () => viewer,
                getCesium: () => Cesium,
                message: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() },
                isActive: () => isActive.value,
            }),
        )!;
        try {
            // Static GeoJSON must NOT hold continuous lease
            dataImport.loadedDataSources.value = [
                { id: 'geo_1', name: 'Static', type: 'geojson', entity: { entities: { values: [{ position: { isConstant: true } }] } } },
            ];
            await nextTick();
            expect(getContinuousRenderSnapshot(viewer).total).toBe(0);
            expect(viewer.scene.requestRenderMode).toBe(true);

            // CZML acquires lease
            dataImport.loadedDataSources.value = [
                ...dataImport.loadedDataSources.value,
                { id: 'czml_1', name: 'Dynamic', type: 'czml', visible: true, entity: { show: true, entities: { values: [] } } },
            ];
            await nextTick();
            expect(getContinuousRenderSnapshot(viewer).tags['datasource:czml_1']).toBe(1);
            expect(viewer.scene.requestRenderMode).toBe(false);

            // Hiding engine releases lease
            isActive.value = false;
            await nextTick();
            expect(getContinuousRenderSnapshot(viewer).total).toBe(0);
            expect(viewer.scene.requestRenderMode).toBe(true);

            // Restoring engine re-acquires lease
            isActive.value = true;
            await nextTick();
            expect(getContinuousRenderSnapshot(viewer).tags['datasource:czml_1']).toBe(1);

            // Removing CZML releases lease
            dataImport.loadedDataSources.value = [];
            await nextTick();
            expect(getContinuousRenderSnapshot(viewer).total).toBe(0);
            expect(viewer.scene.requestRenderMode).toBe(true);
        } finally {
            scope.stop();
        }
    });
});
