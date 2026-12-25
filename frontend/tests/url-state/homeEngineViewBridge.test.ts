import { describe, expect, it } from 'vitest';
import {
    buildOlQueryPatchFromCesiumState,
    buildOlRuntimeSnapshot,
    computeCesiumQueryPatchFromOl,
    isUnchangedCesiumPose,
    normalizeViewportSize,
} from '@/app/composables/homeEngineViewBridge';

describe('R2-W3 homeEngineViewBridge pure helpers', () => {
    it('normalizes viewport sizes safely', () => {
        expect(normalizeViewportSize([1280, 720])).toEqual({ width: 1280, height: 720 });
        expect(normalizeViewportSize([0, 720])).toBeUndefined();
        expect(normalizeViewportSize(null)).toBeUndefined();
    });

    it('builds OL runtime snapshot and computes Cesium query patch', () => {
        const snap = buildOlRuntimeSnapshot(
            { lng: 114.3, lat: 34.8, zoom: 12, resolution: 30, size: [1200, 800], layerIndex: 2 },
            (idx) => (idx === 2 ? 'tianditu_img_w' : null),
        );
        expect(snap.basemap).toEqual({ index: 2, id: 'tianditu_img_w' });

        const res = computeCesiumQueryPatchFromOl({
            isAlreadyCesium: false,
            liveState: { lng: 114.3, lat: 34.8, zoom: 12, resolution: 30, size: [1200, 800], layerIndex: 2 },
            settled: true,
            readQueryValue: () => undefined,
        });
        expect(res.patch.lng).toBe('114.300000');
        expect(res.patch.lat).toBe('34.800000');
        expect(res.patch.l).toBe('2');
        expect(res.olViewUsed).toEqual({ lng: 114.3, lat: 34.8, zoom: 12 });
    });

    it('detects unchanged round-trip Cesium pose and builds OL query patch', () => {
        const base = {
            center: { lng: 114.3, lat: 34.8 },
            cesium: { cameraHeight: 5000, heading: 0, pitch: -90 },
        };
        expect(isUnchangedCesiumPose(base, base)).toBe(true);
        expect(
            isUnchangedCesiumPose(
                { ...base, cesium: { ...base.cesium, cameraHeight: 5010 } },
                base,
            ),
        ).toBe(false);

        const patch = buildOlQueryPatchFromCesiumState({
            equivalent: { lng: 114.3, lat: 34.8, zoom: 10 },
            cesiumLayerIndex: null,
            fallbackLayerIndex: 4,
        });
        expect(patch).toEqual({
            lng: '114.300000',
            lat: '34.800000',
            z: '10.00',
            layerId: '',
            customUrl: '',
            l: '4',
        });
    });
});
