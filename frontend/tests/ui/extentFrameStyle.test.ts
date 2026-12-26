import { effectScope, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import Feature from 'ol/Feature';
import { fromExtent as polygonFromExtent } from 'ol/geom/Polygon';
import {
    buildCornerBracketCoords,
    buildNonInteractiveOverlayMeta,
    buildRectRingCoords,
    computeAdaptiveCornerLength,
    formatExtentFrameLabel,
    resolveExtentFramePalette,
} from '../../src/domains/common/data-import/utils/extentFrameStyle';
import { createCesiumExtentFrame } from '../../src/domains/common/components/cesiumExtentFrame';

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k, language: ref('zh-CN') }),
}));
vi.mock('@common/map-view/coordinateFormatter', () => ({
    formatCoordinateValue: (n: number) => Number(n.toFixed(4)),
}));

import { Instance as ExtentPickerInstance } from '../../src/domains/common/components/ExtentPicker';

describe('extentFrameStyle & 2D/3D viewfinder rendering', () => {
    it('builds theme-driven non-hex palette and formats m/km labels', () => {
        const p = resolveExtentFramePalette();
        expect(p.overlayFill).toContain('0.065');
        expect(p.overlayHalo).toContain('rgba(255, 255, 255');
        expect(JSON.stringify(p)).not.toMatch(/#[0-9a-fA-F]{6}\b/);

        expect(formatExtentFrameLabel([114.0, 34.0, 114.005, 34.004])).toMatch(/× .* m$/);
        expect(formatExtentFrameLabel([114.0, 34.0, 114.1, 34.1])).toMatch(/× .* km$/);
        expect(formatExtentFrameLabel([114.1, 34.0, 114.0, 34.1])).toBe('');
    });

    it('computes closed rings, clamped corner brackets, and pixel-adaptive corner lengths', () => {
        const ring = buildRectRingCoords(0, 0, 10, 5);
        expect(ring).toHaveLength(5);
        expect(ring[0]).toEqual(ring[4]);

        const brackets = buildCornerBracketCoords(0, 0, 10, 10, 99, 99);
        expect(brackets).toHaveLength(4);
        // Clamped to 34% so opposing brackets never touch or overlap.
        expect(brackets[0][2][0]).toBeCloseTo(3.4, 6);
        expect(brackets[0][0][1]).toBeCloseTo(6.6, 6);

        expect(computeAdaptiveCornerLength(10, 1)).toBe(0);
        const arm = computeAdaptiveCornerLength(200, 1, 10, 22);
        expect(arm).toBeGreaterThanOrEqual(10);
        expect(arm).toBeLessThanOrEqual(22);
    });

    it('builds non-interactive Cesium frame entities, toggles visibility, and cleans up', () => {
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
            PolylineOutlineMaterialProperty: class {
                constructor(public opts: any) {}
            },
            Color: { fromCssColorString: (css: string) => ({ css }) },
            Cartesian3: {
                fromDegreesArray: (arr: number[]) => arr,
                fromDegrees: (x: number, y: number) => ({ x, y }),
            },
            Cartesian2: class { constructor(public x: number, public y: number) {} },
            ArcType: { RHUMB: 'RHUMB', GEODESIC: 'GEODESIC' },
            HorizontalOrigin: { CENTER: 'CENTER' },
            VerticalOrigin: { BOTTOM: 'BOTTOM' },
        };

        const meta = buildNonInteractiveOverlayMeta(Cesium);
        expect(meta.isSystemOverlay.getValue()).toBe(true);
        expect(meta.nonInteractive.getValue()).toBe(true);

        const frame = createCesiumExtentFrame();
        frame.updatePreviewBorder(viewer, Cesium, [114.0, 34.0, 114.1, 34.1]);
        expect(added).toHaveLength(1);
        expect(added[0].polyline.clampToGround).toBe(true);
        expect(added[0].polyline.arcType).toBe('RHUMB');

        frame.rebuildCommittedFrame(viewer, Cesium, [114.0, 34.0, 114.1, 34.1]);
        // 1 outer border + 4 L corners + 1 dimension badge label = 6 entities.
        expect(added).toHaveLength(6);
        expect(added.slice(0, 5).every((e) => e.polyline.arcType === 'RHUMB')).toBe(true);
        expect(added.every((e) => e.name === '__extent_picker_overlay__')).toBe(true);
        expect(added.every((e) => e.properties.nonInteractive.getValue() === true)).toBe(true);
        expect(added[5].label.text).toMatch(/km$/);

        frame.setVisible(false);
        expect(added.every((e) => e.show === false)).toBe(true);
        expect(frame.contains(added[0])).toBe(true);

        frame.clear(viewer);
        expect(added).toHaveLength(0);
    });

    it('renders layered OL styles with corner brackets, crosshair, and dimension label when large enough', () => {
        const layers: any[] = [];
        const map = {
            addLayer: vi.fn((l: any) => layers.push(l)),
            removeLayer: vi.fn(),
            addInteraction: vi.fn(),
            removeInteraction: vi.fn(),
            getLayers: () => ({ getArray: () => layers }),
        };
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
        (instance as any).olMapRef = ref(map);
        instance.applyExtent4326([114.0, 34.0, 114.1, 34.1], 'draw');

        const styleFn = layers[0].getStyle();
        expect(typeof styleFn).toBe('function');

        const f = new Feature({ geometry: polygonFromExtent([0, 0, 200, 120]) });
        f.set('frameLabel', '1.49 × 0.93 km');

        // Large screen box (200x120 px): halo + core + 2 corner + 2 crosshair + 1 label = 7 styles.
        const largeStyles = styleFn(f, 1);
        expect(largeStyles).toHaveLength(7);
        expect(largeStyles[largeStyles.length - 1].getText()?.getText()).toBe('1.49 × 0.93 km');

        // Tiny screen box (10x6 px): only halo + core border (no crowding).
        const tinyStyles = styleFn(f, 20);
        expect(tinyStyles).toHaveLength(2);
        scope.stop();
    });
});
