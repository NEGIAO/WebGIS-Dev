import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { effectScope, nextTick, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import Feature from 'ol/Feature';
import Polygon from 'ol/geom/Polygon';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import zhMisc from '../../src/locales/zh-CN/misc';
import enMisc from '../../src/locales/en-US/misc';

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    }),
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({
        t: (key: string) => key,
        language: ref('zh-CN'),
    }),
    translate: (key: string) => key,
}));

vi.mock('@common/map-view/coordinateFormatter', () => ({
    formatCoordinateValue: (n: number) => Number(n.toFixed(4)),
}));

const mockResolve = vi.fn(async () => ({ fields: [] }));

vi.mock('@common/data-protocol/querySource', () => ({
    listQuerySources: () => [],
    matchQuerySource: () => ({ id: 'mock-source', resolve: mockResolve }),
}));

vi.mock('@ol/layer/composables/compassIdentifyGuard', () => ({
    shouldSkipIdentifyForCompass: () => false,
}));

vi.mock('@ol/layer/composables/useTileHDRendering', () => ({
    tileHDRendering: { isEnabled: () => false },
}));

import { Instance as ExtentPickerInstance } from '../../src/domains/common/components/ExtentPicker';
import { Instance as CesiumExtentPickerInstance } from '../../src/domains/common/components/CesiumExtentPicker';
import {
    cancelCesiumExtentRenderPump,
    flushCesiumExtentRender,
    readCesiumViewExtent,
} from '../../src/domains/common/components/cesiumExtentFrame';
import { createMapEventHandlers } from '../../src/domains/ol/composables/useMapEventHandlers';
import { useCesiumInteractions } from '../../src/domains/cesium/composables/interaction/useCesiumInteractions';

describe('ExtentPicker / CesiumExtentPicker overlay click-through & lifecycle', () => {
    it('skips isSystemOverlay / nonInteractive layers in OL singleclick and contextmenu', async () => {
        const listeners: Record<string, any> = {};
        const viewportListeners: Record<string, any> = {};
        const overlayFeature = new Feature({
            geometry: new Polygon([[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]),
        });
        const overlayLayer = new VectorLayer({
            source: new VectorSource({ features: [overlayFeature] }),
            properties: { isSystemOverlay: true, nonInteractive: true },
        });
        const realFeature = new Feature({
            geometry: new Polygon([[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]),
        });
        realFeature.setId('f-1');
        const realLayer = new VectorLayer({
            source: new VectorSource({ features: [realFeature] }),
            properties: { managedLayerId: 'layer-1' },
        });

        const map = {
            getViewport: () => ({
                addEventListener: (ev: string, fn: any) => { viewportListeners[ev] = fn; },
                removeEventListener: vi.fn(),
            }),
            on: (ev: string, fn: any) => {
                listeners[ev] = fn;
                return { ev, fn };
            },
            getEventPixel: () => [10, 10],
            getEventCoordinate: () => [0, 0],
            getView: () => ({
                getProjection: () => 'EPSG:3857',
                getCenter: () => [0, 0],
                getZoom: () => 12,
                on: vi.fn(() => ({})),
            }),
            forEachFeatureAtPixel: (_pixel: any, cb: any) => {
                const hit1 = cb(overlayFeature, overlayLayer);
                if (hit1) return hit1;
                return cb(realFeature, realLayer);
            },
        };

        const highlightManagedFeature = vi.fn();
        mockResolve.mockClear();
        const handlers = createMapEventHandlers({
            mapInstanceRef: ref(map),
            currentCoordinateRef: ref(null),
            currentZoomRef: ref(null),
            emit: vi.fn(),
            isAttributeQueryEnabledRef: ref(true),
            highlightManagedFeature,
        });
        handlers.bindMapEvents();

        await listeners.singleclick({ coordinate: [0, 0], pixel: [10, 10] });
        expect(highlightManagedFeature).toHaveBeenCalledTimes(1);
        expect(highlightManagedFeature).toHaveBeenCalledWith({
            layerId: 'layer-1',
            featureId: 'f-1',
            mode: 'replace',
        });

        await viewportListeners.contextmenu({ preventDefault: vi.fn() });
        expect(mockResolve).toHaveBeenCalledWith(
            expect.objectContaining({ feature: realFeature, layer: realLayer, nodeId: 'layer-1' }),
        );
    });

    it('lets Cesium coordinate picking fall through system overlay entities', () => {
        let mouseMoveAction: any = null;
        const overlayEntity = {
            name: '__extent_picker_overlay__',
            properties: {
                isSystemOverlay: { getValue: () => true },
                nonInteractive: { getValue: () => true },
            },
        };
        const globeHit = { x: 1, y: 2, z: 3 };
        const scene = {
            canvas: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
            pickPositionSupported: true,
            pick: vi.fn(() => ({ id: overlayEntity })),
            drillPick: vi.fn(() => [{ id: overlayEntity }]),
            pickPosition: vi.fn(() => ({ x: 9, y: 9, z: 9 })),
            globe: {
                ellipsoid: {},
                pick: vi.fn(() => globeHit),
            },
        };
        const viewer = {
            scene,
            terrainProvider: {},
            camera: {
                getPickRay: vi.fn(() => ({})),
                pickEllipsoid: vi.fn(() => null),
            },
        };
        const Cesium = {
            defined: (v: any) => v !== undefined && v !== null,
            ScreenSpaceEventHandler: class {
                setInputAction(fn: any, type: string) {
                    if (type === 'MOUSE_MOVE') mouseMoveAction = fn;
                }
                destroy() {}
            },
            ScreenSpaceEventType: {
                MOUSE_MOVE: 'MOUSE_MOVE',
                RIGHT_DRAG: 'RIGHT_DRAG',
                RIGHT_DOWN: 'RIGHT_DOWN',
                RIGHT_UP: 'RIGHT_UP',
            },
            Cartographic: {
                fromCartesian: (pos: any) => ({
                    longitude: pos.x * 0.1,
                    latitude: pos.y * 0.1,
                    height: pos.z,
                }),
            },
            Math: { toDegrees: (rad: number) => rad },
        };

        const origRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { cb(0); return 1; }) as any;
        const onCoordinatePick = vi.fn();
        try {
            const inter = useCesiumInteractions({
                getViewer: () => viewer,
                getCesium: () => Cesium,
                onCoordinatePick,
            });
            inter.setupInteractions();
            mouseMoveAction({ endPosition: { x: 10, y: 20 } });
            // P2.1: MOUSE_MOVE 不再无条件调用 scene.pick/pickPosition，直接回退 CPU globe.pick 穿透非交互叠加层
            expect(scene.pick).not.toHaveBeenCalled();
            expect(scene.pickPosition).not.toHaveBeenCalled();
            expect(scene.globe.pick).toHaveBeenCalledTimes(1);
            expect(onCoordinatePick).toHaveBeenCalledWith({
                lng: expect.any(Number),
                lat: expect.any(Number),
                height: 3,
            });

            // V3.7.63: 存在可见 3D Tileset 且有可见非交互叠加层时，须先 scene.pick 过滤虚假深度
            const overlayViewer = {
                ...viewer,
                entities: { values: [overlayEntity] },
                scene: {
                    ...scene,
                    primitives: {
                        length: 1,
                        get: () => ({ show: true, isCesium3DTileset: true, root: {} }),
                    },
                    pick: vi.fn(() => ({ id: overlayEntity })),
                    pickPosition: vi.fn(() => ({ x: 9, y: 9, z: 9 })),
                    globe: { ellipsoid: {}, pick: vi.fn(() => globeHit) },
                },
            };
            const overlayInter = useCesiumInteractions({
                getViewer: () => overlayViewer,
                getCesium: () => Cesium,
                onCoordinatePick,
            });
            overlayInter.setupInteractions();
            mouseMoveAction({ endPosition: { x: 12, y: 24 } });
            expect(overlayViewer.scene.pick).toHaveBeenCalledTimes(1);
            expect(overlayViewer.scene.pickPosition).not.toHaveBeenCalled();
            expect(overlayViewer.scene.globe.pick).toHaveBeenCalledTimes(1);
        } finally {
            globalThis.requestAnimationFrame = origRaf;
        }
    });

    it('manages ExtentPicker overlay hide/reveal/active pause without losing bbox state', async () => {
        const layers: any[] = [];
        const map = {
            addLayer: vi.fn((l: any) => layers.push(l)),
            removeLayer: vi.fn((l: any) => {
                const idx = layers.indexOf(l);
                if (idx >= 0) layers.splice(idx, 1);
            }),
            addInteraction: vi.fn(),
            removeInteraction: vi.fn(),
            getLayers: () => ({ getArray: () => layers }),
        };

        const props = reactive({
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null as number | null,
            currentViewAspectRatio: 1 as number | null,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [] as any[],
        });
        const emit = vi.fn();
        const scope = effectScope();
        let instance!: ExtentPickerInstance;
        scope.run(() => {
            instance = new ExtentPickerInstance(props as any, { emit } as any);
        });
        (instance as any).olMapRef = ref(map);

        instance.applyExtent4326([114.0, 34.0, 114.1, 34.1], 'draw');
        expect(layers).toHaveLength(1);
        expect(layers[0].get('isSystemOverlay')).toBe(true);
        expect(layers[0].get('nonInteractive')).toBe(true);
        expect(layers[0].getVisible()).toBe(true);
        expect(instance.hasExtent.value).toBe(true);

        // Temporarily switching tabs hides overlay but keeps overlayVisible=true so returning restores it.
        props.active = false;
        await nextTick();
        expect(layers[0].getVisible()).toBe(false);
        expect(instance.hasExtent.value).toBe(true);
        expect(instance.extent4326.value).not.toBeNull();

        props.active = true;
        await nextTick();
        expect(layers[0].getVisible()).toBe(true);

        // Auto-hide after task completion keeps bbox and stays hidden even across tab switches.
        instance.hideOverlay();
        expect(instance.overlayVisible.value).toBe(false);
        expect(layers[0].getVisible()).toBe(false);
        expect(instance.hasExtent.value).toBe(true);
        expect(emit).toHaveBeenCalledWith('update:overlay-visible', false);

        props.active = false;
        await nextTick();
        props.active = true;
        await nextTick();
        expect(layers[0].getVisible()).toBe(false);

        // Explicit reveal or applying a new extent restores visibility.
        instance.revealOverlay();
        expect(instance.overlayVisible.value).toBe(true);
        expect(layers[0].getVisible()).toBe(true);
        expect(emit).toHaveBeenCalledWith('update:overlay-visible', true);

        instance.hideOverlay();
        instance.applyExtent4326([114.2, 34.2, 114.3, 34.3], 'view');
        expect(instance.overlayVisible.value).toBe(true);
        expect(layers[0].getVisible()).toBe(true);

        instance.clearExtent();
        expect(instance.hasExtent.value).toBe(false);
        expect(instance.extent4326.value).toBeNull();
        expect(layers).toHaveLength(0);
        scope.stop();
    });

    it('manages CesiumExtentPicker overlay metadata, selectedEntity guard, hide/reveal, and active pause', async () => {
        const entities: any[] = [];
        const listeners: Array<(e: any) => void> = [];
        const viewer: any = {
            selectedEntity: undefined,
            selectedEntityChanged: {
                addEventListener: (fn: any) => listeners.push(fn),
                removeEventListener: (fn: any) => {
                    const idx = listeners.indexOf(fn);
                    if (idx >= 0) listeners.splice(idx, 1);
                },
            },
            scene: { requestRender: vi.fn() },
            entities: {
                add: vi.fn((def: any) => {
                    const entity = { ...def, show: true };
                    entities.push(entity);
                    return entity;
                }),
                contains: (e: any) => entities.includes(e),
                remove: vi.fn((e: any) => {
                    const idx = entities.indexOf(e);
                    if (idx >= 0) entities.splice(idx, 1);
                }),
            },
        };
        const Cesium = {
            PropertyBag: class {
                [k: string]: any;
                constructor(obj: Record<string, any>) {
                    for (const [k, v] of Object.entries(obj)) this[k] = { getValue: () => v };
                }
            },
            Rectangle: { fromDegrees: (w: number, s: number, e: number, n: number) => ({ w, s, e, n }) },
            Color: { fromCssColorString: () => ({ withAlpha: () => ({}) }) },
        };
        const props = reactive({
            getViewer: () => viewer,
            getCesium: () => Cesium,
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null as number | null,
            currentViewAspectRatio: 1 as number | null,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [] as any[],
        });
        const emit = vi.fn();
        const scope = effectScope();
        let instance!: CesiumExtentPickerInstance;
        scope.run(() => {
            instance = new CesiumExtentPickerInstance(props as any, { emit } as any);
        });

        instance.applyExtent4326([114.0, 34.0, 114.1, 34.1], 'draw');
        // 1 fill rectangle + 1 outlined border polyline + 4 L corner brackets (no Cartesian3.fromDegrees -> no label).
        expect(entities).toHaveLength(6);
        expect(entities.every((e) => e.name === '__extent_picker_overlay__')).toBe(true);
        expect(entities.every((e) => e.properties.isSystemOverlay.getValue() === true)).toBe(true);
        expect(entities.every((e) => e.properties.nonInteractive.getValue() === true)).toBe(true);
        expect(entities.every((e) => e.show === true)).toBe(true);

        // Selecting the overlay clears selectedEntity to avoid a blank InfoBox.
        viewer.selectedEntity = entities[0];
        listeners.forEach((fn) => fn(entities[0]));
        expect(viewer.selectedEntity).toBeUndefined();

        props.active = false;
        await nextTick();
        expect(entities.every((e) => e.show === false)).toBe(true);
        expect(instance.hasExtent.value).toBe(true);

        props.active = true;
        await nextTick();
        expect(entities.every((e) => e.show === true)).toBe(true);

        instance.hideOverlay();
        expect(entities.every((e) => e.show === false)).toBe(true);
        expect(instance.hasExtent.value).toBe(true);
        expect(emit).toHaveBeenCalledWith('update:overlay-visible', false);

        props.active = false;
        await nextTick();
        props.active = true;
        await nextTick();
        expect(entities.every((e) => e.show === false)).toBe(true);

        instance.revealOverlay();
        expect(entities.every((e) => e.show === true)).toBe(true);
        scope.stop();
    });

    it('wires active props, auto-hide calls, and bilingual toggle labels across all four consumers', () => {
        expect(zhMisc.extent.hideOverlay).toBeTruthy();
        expect(zhMisc.extent.showOverlay).toBeTruthy();
        expect(enMisc.extent.hideOverlay).toBeTruthy();
        expect(enMisc.extent.showOverlay).toBeTruthy();

        const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');
        const sidePanel = read('src/domains/common/shell/SidePanel.vue');
        expect(sidePanel).toContain(":active=\"!isCollapsed && activeTab === 'buildings'\"");
        expect(sidePanel).toContain(":active=\"!isCollapsed && activeTab === 'georef'\"");

        const buildingTs = read('src/domains/common/data-import/components/BuildingFetchPanel.ts');
        const buildingVue = read('src/domains/common/data-import/components/BuildingFetchPanel.vue');
        expect(buildingVue.match(/ref="extentPickerRef"/g)).toHaveLength(2);
        expect(buildingVue.match(/:active="isExtentPickerActive"/g)).toHaveLength(2);
        expect(buildingTs.match(/this\.hideExtentOverlay\(\)/g)?.length).toBeGreaterThanOrEqual(2);

        const georefTs = read('src/domains/common/data-import/components/GeorefStudio.ts');
        const georefVue = read('src/domains/common/data-import/components/GeorefStudio.vue');
        expect(georefVue).toContain('ref="extentPickerRef"');
        expect(georefVue).toContain(':active="isExtentPickerActive"');
        expect(georefTs.match(/this\.hideExtentOverlay\(\)/g)?.length).toBeGreaterThanOrEqual(2);

        const dlTs = read('src/domains/ol/components/MapDownloader.ts');
        const dlVue = read('src/domains/ol/components/MapDownloader.vue');
        expect(dlVue).toContain('ref="extentPickerRef"');
        expect(dlVue).toContain(":active=\"visible && activeTab === 'config'\"");
        expect(dlTs).toContain('this.extentPickerRef.value?.hideOverlay?.()');

        const saTs = read('src/domains/ol/components/SpatialAnalysisPanel.ts');
        const saVue = read('src/domains/ol/components/SpatialAnalysisPanel.vue');
        expect(saVue).toContain('ref="extentPickerRef"');
        expect(saTs.match(/this\.extentPickerRef\.value\?\.hideOverlay\?\.\(\)/g)).toHaveLength(2);
    });

    it('pumps bounded postRender frames and calls dataSourceDisplay.update without stacking listeners', () => {
        const postRenderListeners: Array<() => void> = [];
        const update = vi.fn();
        const requestRender = vi.fn();
        const viewer = {
            clock: { currentTime: { tick: 1 } },
            dataSourceDisplay: { update },
            scene: {
                requestRender,
                postRender: {
                    addEventListener: vi.fn((fn: () => void) => {
                        postRenderListeners.push(fn);
                        return () => {
                            const idx = postRenderListeners.indexOf(fn);
                            if (idx >= 0) postRenderListeners.splice(idx, 1);
                        };
                    }),
                    removeEventListener: vi.fn((fn: () => void) => {
                        const idx = postRenderListeners.indexOf(fn);
                        if (idx >= 0) postRenderListeners.splice(idx, 1);
                    }),
                },
            },
        };

        flushCesiumExtentRender(viewer, 3);
        flushCesiumExtentRender(viewer, 2);
        expect(update).toHaveBeenCalledTimes(2);
        expect(update).toHaveBeenCalledWith(viewer.clock.currentTime);
        expect(postRenderListeners).toHaveLength(1);
        expect(requestRender).toHaveBeenCalledTimes(2);

        // Pump until remaining reaches 0 -> listener removes itself cleanly.
        postRenderListeners[0]();
        postRenderListeners[0]();
        postRenderListeners[0]();
        expect(postRenderListeners).toHaveLength(0);
        expect(requestRender).toHaveBeenCalledTimes(4);

        // Manual cancel detaches active pump immediately.
        flushCesiumExtentRender(viewer, 5);
        expect(postRenderListeners).toHaveLength(1);
        cancelCesiumExtentRenderPump(viewer);
        expect(postRenderListeners).toHaveLength(0);
    });

    it('falls back to viewport sampling when computeViewRectangle returns null and rebuilds stale Cesium overlays', async () => {
        const entities: any[] = [];
        const handlers: Record<string, (m?: any) => void> = {};
        const requestRender = vi.fn();
        const controller = { enableRotate: true, enableTranslate: true, enableTilt: true };
        const viewer: any = {
            clock: { currentTime: 1 },
            dataSourceDisplay: { update: vi.fn() },
            scene: {
                canvas: { clientWidth: 1000, clientHeight: 800 },
                globe: {
                    ellipsoid: {},
                    pick: vi.fn((ray: any) => ({ x: 112 + ray.x / 1000, y: 34 + (800 - ray.y) / 800 })),
                },
                screenSpaceCameraController: controller,
                requestRender,
            },
            camera: {
                computeViewRectangle: vi.fn(() => undefined),
                getPickRay: vi.fn((pos: any) => pos),
                pickEllipsoid: vi.fn(() => null),
            },
            entities: {
                add: vi.fn((def: any) => {
                    const e = { ...def, show: true };
                    entities.push(e);
                    return e;
                }),
                contains: (e: any) => entities.includes(e),
                remove: vi.fn((e: any) => {
                    const idx = entities.indexOf(e);
                    if (idx >= 0) entities.splice(idx, 1);
                }),
            },
        };
        const Cesium = {
            Cartesian2: class { constructor(public x: number, public y: number) {} },
            Cartographic: { fromCartesian: (p: any) => ({ longitude: p.x, latitude: p.y }) },
            Math: { toDegrees: (v: number) => v },
            Rectangle: { fromDegrees: (w: number, s: number, e: number, n: number) => ({ w, s, e, n }) },
            Color: { fromCssColorString: () => ({}) },
            ScreenSpaceEventHandler: class {
                setInputAction(fn: any, type: string) { handlers[type] = fn; }
                destroy() {}
            },
            ScreenSpaceEventType: {
                LEFT_DOWN: 'LEFT_DOWN',
                MOUSE_MOVE: 'MOUSE_MOVE',
                LEFT_UP: 'LEFT_UP',
                RIGHT_CLICK: 'RIGHT_CLICK',
            },
        };

        const sampled = readCesiumViewExtent(
            viewer,
            null,
            (b) => b,
            (b) => b,
            Cesium,
        );
        expect(sampled).not.toBeNull();
        expect(sampled![2]).toBeGreaterThan(sampled![0]);
        expect(sampled![3]).toBeGreaterThan(sampled![1]);

        const props = reactive({
            getViewer: () => viewer,
            getCesium: () => Cesium,
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null as number | null,
            currentViewAspectRatio: null as number | null,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [] as any[],
        });
        const scope = effectScope();
        let instance!: CesiumExtentPickerInstance;
        scope.run(() => {
            instance = new CesiumExtentPickerInstance(props as any, { emit: vi.fn() } as any);
        });

        instance.getMapViewExtent();
        expect(entities.length).toBeGreaterThan(0);
        expect(viewer.dataSourceDisplay.update).toHaveBeenCalled();

        // Simulate external entities.removeAll() -> revealOverlay must rebuild entities rather than toggling ghosts.
        instance.hideOverlay();
        entities.length = 0;
        instance.revealOverlay();
        expect(entities.length).toBeGreaterThan(0);
        expect(entities.every((e) => e.show === true)).toBe(true);

        // startPick locks all three camera controls; RIGHT_CLICK cancels, restores controls and previous overlay.
        instance.startPick();
        expect(instance.picking.value).toBe(true);
        expect(controller.enableRotate).toBe(false);
        expect(controller.enableTranslate).toBe(false);
        expect(controller.enableTilt).toBe(false);
        handlers.RIGHT_CLICK();
        expect(instance.picking.value).toBe(false);
        expect(controller.enableRotate).toBe(true);
        expect(controller.enableTranslate).toBe(true);
        expect(controller.enableTilt).toBe(true);
        expect(entities.length).toBeGreaterThan(0);
        scope.stop();
    });

    it('recovers OL ExtentPicker on DragBox boxcancel and rebuilds detached overlay layer on reveal', () => {
        const layers: any[] = [];
        let activeInteraction: any = null;
        const render = vi.fn();
        const map = {
            addLayer: vi.fn((l: any) => layers.push(l)),
            removeLayer: vi.fn((l: any) => {
                const idx = layers.indexOf(l);
                if (idx >= 0) layers.splice(idx, 1);
            }),
            addInteraction: vi.fn((inter: any) => { activeInteraction = inter; }),
            removeInteraction: vi.fn((inter: any) => {
                if (activeInteraction === inter) activeInteraction = null;
            }),
            getLayers: () => ({ getArray: () => layers }),
            render,
        };
        const props = reactive({
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null as number | null,
            currentViewAspectRatio: 1 as number | null,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [] as any[],
        });
        const scope = effectScope();
        let instance!: ExtentPickerInstance;
        scope.run(() => {
            instance = new ExtentPickerInstance(props as any, { emit: vi.fn() } as any);
        });
        (instance as any).olMapRef = ref(map);

        instance.applyExtent4326([114.0, 34.0, 114.1, 34.1], 'draw');
        expect(layers).toHaveLength(1);
        expect(render).toHaveBeenCalled();

        // Short click triggers boxcancel -> picking must exit and prior overlay must be restored.
        const origDocument = (globalThis as any).document;
        (globalThis as any).document = {
            createElement: () => ({ className: '', style: {} }),
            documentElement: { dataset: {}, className: '' },
        };
        try {
            instance.startPick();
            expect(instance.picking.value).toBe(true);
            expect(layers[0].getVisible()).toBe(false);
            activeInteraction.dispatchEvent({ type: 'boxcancel' });
            expect(instance.picking.value).toBe(false);
            expect(layers[0].getVisible()).toBe(true);
        } finally {
            (globalThis as any).document = origDocument;
        }

        // External removal of overlay layer -> revealOverlay must recreate it and trigger render.
        instance.hideOverlay();
        layers.length = 0;
        render.mockClear();
        instance.revealOverlay();
        expect(layers).toHaveLength(1);
        expect(layers[0].getVisible()).toBe(true);
        expect(render).toHaveBeenCalled();
        scope.stop();
    });
});
