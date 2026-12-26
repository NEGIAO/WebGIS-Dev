import { effectScope, nextTick, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import {
    computeAnchoredLonLatAspectExtent,
    fitCenteredLonLatAspectExtent,
    lonLatToMercator,
} from '../../src/domains/common/data-import/utils/georefAspectRatio';

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k, language: ref('zh-CN') }),
}));

import { Instance as CesiumExtentPickerInstance } from '../../src/domains/common/components/CesiumExtentPicker';

function mercatorAspect(bbox: number[]): number {
    const [x0, y0] = lonLatToMercator(bbox[0], bbox[1]);
    const [x1, y1] = lonLatToMercator(bbox[2], bbox[3]);
    return (x1 - x0) / (y1 - y0);
}

describe('CesiumExtentPicker EPSG:3857 aspect ratio lock', () => {
    it('constrains anchored drag and centered refits in EPSG:3857 rather than raw degrees', () => {
        const dragged = computeAnchoredLonLatAspectExtent([112.1, 34.1], [113.1, 32.2], 1);
        expect(mercatorAspect(dragged)).toBeCloseTo(1, 3);
        // Mercator preserves 1:1 projected aspect matching ExtentPicker.ts and backend plan_export.
        const sq = fitCenteredLonLatAspectExtent([112.0, 32.0, 113.0, 34.0], 1, 'preserve-area', 1);
        expect(mercatorAspect(sq)).toBeCloseTo(1, 3);

        const wide = fitCenteredLonLatAspectExtent([112.0, 32.0, 113.0, 34.0], 16 / 9, 'inscribe', 0.92);
        expect(mercatorAspect(wide)).toBeCloseTo(16 / 9, 3);
    });

    it('enforces aspectRatio on 3D drag, applyExtent4326, getMapViewExtent, and preset switches', async () => {
        const handlers: Record<string, (m: any) => void> = {};
        const entities: any[] = [];
        const viewer = {
            scene: {
                canvas: {},
                globe: { ellipsoid: {} },
                screenSpaceCameraController: { enableRotate: true },
                requestRender: vi.fn(),
            },
            camera: {
                pickEllipsoid: (pos: any) => ({ lon: pos.x, lat: pos.y }),
                computeViewRectangle: () => ({
                    west: (111 * Math.PI) / 180,
                    south: (31 * Math.PI) / 180,
                    east: (115 * Math.PI) / 180,
                    north: (35 * Math.PI) / 180,
                }),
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
            ScreenSpaceEventHandler: class {
                setInputAction(fn: any, type: string) { handlers[type] = fn; }
                destroy() {}
            },
            ScreenSpaceEventType: { LEFT_DOWN: 'LEFT_DOWN', MOUSE_MOVE: 'MOUSE_MOVE', LEFT_UP: 'LEFT_UP' },
            Cartographic: {
                fromCartesian: (c: any) => ({ longitude: c.lon, latitude: c.lat }),
            },
            Math: { toDegrees: (v: number) => v },
            Rectangle: { fromDegrees: (w: number, s: number, e: number, n: number) => ({ w, s, e, n }) },
            Color: { fromCssColorString: () => ({}) },
            Cartesian3: { fromDegreesArray: (arr: number[]) => arr },
        };

        const props = reactive({
            getViewer: () => viewer,
            getCesium: () => Cesium,
            showOverlay: true,
            active: true,
            disabled: false,
            aspectRatio: 1 as number | null,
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

        // 1. Tall drag while locked to 1:1 -> committed box must still be 1:1 in EPSG:3857.
        instance.startPick();
        handlers.LEFT_DOWN({ position: { x: 112.17, y: 34.16 } });
        handlers.MOUSE_MOVE({ endPosition: { x: 113.12, y: 32.23 } });
        handlers.LEFT_UP({ position: { x: 113.12, y: 32.23 } });
        expect(instance.extent4326.value).not.toBeNull();
        expect(mercatorAspect(instance.extent4326.value!)).toBeCloseTo(1, 3);

        // 2. Switching preset to 16:9 refits existing 3D extent in-place.
        props.aspectRatio = 16 / 9;
        await nextTick();
        expect(mercatorAspect(instance.extent4326.value!)).toBeCloseTo(16 / 9, 3);

        // 3. applyExtent4326 with tall bbox respects current 16:9 lock.
        instance.applyExtent4326([112.0, 32.0, 113.0, 34.5], 'file');
        expect(mercatorAspect(instance.extent4326.value!)).toBeCloseTo(16 / 9, 3);

        // 4. getMapViewExtent respects 16:9 lock.
        instance.getMapViewExtent();
        expect(mercatorAspect(instance.extent4326.value!)).toBeCloseTo(16 / 9, 3);

        // 5. Free mode allows tall drag freely.
        props.aspectRatio = null;
        await nextTick();
        instance.startPick();
        handlers.LEFT_DOWN({ position: { x: 112.17, y: 34.16 } });
        handlers.LEFT_UP({ position: { x: 113.12, y: 32.23 } });
        expect(mercatorAspect(instance.extent4326.value!)).toBeLessThan(0.6);
        scope.stop();
    });
});
