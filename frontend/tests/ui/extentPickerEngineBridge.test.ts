import { effectScope, nextTick, reactive, ref } from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockWarning = vi.fn();
const injectedValues = new Map<string, any>();

afterEach(() => {
    injectedValues.clear();
});

vi.mock('vue', async (importOriginal) => {
    const actual = await importOriginal<typeof import('vue')>();
    return {
        ...actual,
        inject: (key: string, fallback: any = null) =>
            injectedValues.has(key) ? injectedValues.get(key) : fallback,
    };
});

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ success: vi.fn(), warning: mockWarning, error: vi.fn(), info: vi.fn() }),
}));
vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k, language: ref('zh-CN') }),
}));
vi.mock('@common/map-view/coordinateFormatter', () => ({
    formatCoordinateValue: (n: number) => Number(n.toFixed(4)),
}));

import { Instance as ExtentPickerInstance } from '../../src/domains/common/components/ExtentPicker';
import { createCesiumExtentFrame } from '../../src/domains/common/components/cesiumExtentFrame';

describe('ExtentPicker 2D/3D engine auto-bridge & zero-area guard', () => {
    it('guards ExtentPicker.getMapViewExtent against 0x0 hidden OL map and degenerate extents', () => {
        mockWarning.mockClear();
        const emit = vi.fn();
        const props = reactive({
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null,
            currentViewAspectRatio: 1,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [],
        });
        const scope = effectScope();
        let instance!: ExtentPickerInstance;
        scope.run(() => {
            instance = new ExtentPickerInstance(props as any, { emit } as any);
        });

        // Case 1: hidden OL container reports [0, 0] size -> refuse to commit zero-area bbox.
        (instance as any).olMapRef = ref({
            getSize: () => [0, 0],
            getView: () => ({ calculateExtent: () => [100, 100, 100, 100] }),
            addLayer: vi.fn(),
            removeLayer: vi.fn(),
            removeInteraction: vi.fn(),
        });
        instance.getMapViewExtent();
        expect(emit).not.toHaveBeenCalledWith('extent-change', expect.anything());
        expect(mockWarning).toHaveBeenCalledWith('extent.viewUnavailable');

        // Case 2: valid size but degenerate extent -> still refuse.
        mockWarning.mockClear();
        (instance as any).olMapRef = ref({
            getSize: () => [800, 600],
            getView: () => ({ calculateExtent: () => [12445900, 4369700, 12445900, 4369700] }),
            addLayer: vi.fn(),
            removeLayer: vi.fn(),
            removeInteraction: vi.fn(),
        });
        instance.getMapViewExtent();
        expect(emit).not.toHaveBeenCalledWith('extent-change', expect.anything());
        expect(mockWarning).toHaveBeenCalledWith('extent.viewUnavailable');
        scope.stop();
    });

    it('delegates all actions to CesiumExtentPicker and cleans OL overlay when switching to cesium', async () => {
        const layers: any[] = [];
        const olMap = {
            getSize: () => [800, 600],
            addLayer: vi.fn((l: any) => layers.push(l)),
            removeLayer: vi.fn((l: any) => {
                const idx = layers.indexOf(l);
                if (idx >= 0) layers.splice(idx, 1);
            }),
            removeInteraction: vi.fn(),
            getLayers: () => ({ getArray: () => layers }),
        };
        const engineRef = ref<'ol' | 'cesium'>('ol');
        const cesiumStub = {
            getMapViewExtent: vi.fn(),
            startPick: vi.fn(),
            hideOverlay: vi.fn(),
            revealOverlay: vi.fn(),
            setOverlayVisible: vi.fn(),
            toggleOverlayVisible: vi.fn(),
            clearExtent: vi.fn(),
            applyExtent4326: vi.fn(),
        };
        injectedValues.set('olMap', ref(olMap));
        injectedValues.set('activeMapEngine', engineRef);
        injectedValues.set('cesiumPickerBridge', { getViewer: () => ({}), getCesium: () => ({}) });
        const props = reactive({
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: null,
            currentViewAspectRatio: 1,
            allowFile: true,
            allowToc: true,
            tocExtentSources: [],
        });
        const scope = effectScope();
        let instance!: ExtentPickerInstance;
        scope.run(() => {
            instance = new ExtentPickerInstance(props as any, { emit: vi.fn() } as any);
        });
        instance.cesiumPickerRef.value = cesiumStub;

        // First select in OL -> creates overlay layer.
        instance.applyExtent4326([114.0, 34.0, 114.1, 34.1], 'draw');
        expect(layers).toHaveLength(1);
        expect(instance.useCesiumPicker.value).toBe(false);

        // Switch engine to Cesium -> clears OL overlay and delegates everything to Cesium.
        engineRef.value = 'cesium';
        await nextTick();
        expect(instance.useCesiumPicker.value).toBe(true);
        expect(layers).toHaveLength(0);
        expect(instance.hasExtent.value).toBe(false);

        instance.getMapViewExtent();
        instance.startPick();
        instance.hideOverlay();
        instance.revealOverlay();
        instance.setOverlayVisible(false);
        instance.toggleOverlayVisible();
        instance.clearExtent();
        instance.applyExtent4326([111.0, 36.0, 111.2, 36.2], 'view');

        expect(cesiumStub.getMapViewExtent).toHaveBeenCalledTimes(1);
        expect(cesiumStub.startPick).toHaveBeenCalledTimes(1);
        expect(cesiumStub.hideOverlay).toHaveBeenCalledTimes(1);
        expect(cesiumStub.revealOverlay).toHaveBeenCalledTimes(1);
        expect(cesiumStub.setOverlayVisible).toHaveBeenCalledWith(false);
        expect(cesiumStub.toggleOverlayVisible).toHaveBeenCalledTimes(1);
        expect(cesiumStub.clearExtent).toHaveBeenCalledTimes(1);
        expect(cesiumStub.applyExtent4326).toHaveBeenCalledWith([111.0, 36.0, 111.2, 36.2], 'view', '');
        scope.stop();
    });

    it('uses CallbackProperty for flicker-free Cesium drag preview and layers corner zIndex above border', () => {
        const added: any[] = [];
        const viewer = {
            entities: {
                add: vi.fn((def: any) => {
                    const e = { ...def, show: true };
                    added.push(e);
                    return e;
                }),
                remove: vi.fn((e: any) => {
                    const idx = added.indexOf(e);
                    if (idx >= 0) added.splice(idx, 1);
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
            CallbackProperty: class {
                constructor(public callback: () => any, public isConstant: boolean) {}
                getValue() { return this.callback(); }
            },
            PolylineOutlineMaterialProperty: class {
                constructor(public opts: any) {}
            },
            Color: { fromCssColorString: (css: string) => ({ css }) },
            Cartesian3: { fromDegreesArray: (arr: number[]) => arr },
        };

        const frame = createCesiumExtentFrame();
        frame.updatePreviewBorder(viewer, Cesium, [114.0, 34.0, 114.1, 34.1]);
        expect(added).toHaveLength(1);
        const posProp = added[0].polyline.positions;
        expect(posProp).toBeInstanceOf(Cesium.CallbackProperty);
        expect(posProp.isConstant).toBe(false);
        const firstVal = posProp.getValue();

        frame.updatePreviewBorder(viewer, Cesium, [114.0, 34.0, 114.2, 34.2]);
        expect(added).toHaveLength(1);
        expect(added[0].polyline.positions).toBe(posProp);
        expect(posProp.getValue()).not.toEqual(firstVal);
        expect(added[0].polyline.zIndex).toBe(0);

        frame.rebuildCommittedFrame(viewer, Cesium, [114.0, 34.0, 114.2, 34.2]);
        expect(added).toHaveLength(5);
        expect(added[0].polyline.zIndex).toBe(0);
        expect(added.slice(1).every((e) => e.polyline.zIndex === 1)).toBe(true);
    });

    it('provides activeMapEngine and cesiumPickerBridge in useHomeEngineSwitch', () => {
        const src = readFileSync(
            resolve(__dirname, '../../src/app/composables/useHomeEngineSwitch.ts'),
            'utf-8',
        );
        expect(src).toContain("provide('activeMapEngine', activeMapEngine)");
        expect(src).toContain("provide('cesiumPickerBridge',");
    });
});
