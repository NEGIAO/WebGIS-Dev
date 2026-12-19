import { describe, expect, it } from 'vitest';
import {
    MIN_MIRROR_FOOTPRINT_METERS,
    applyMirrorFootprintFloor,
    cameraHeightForFootprint,
    mirrorFootprintMeters,
    resolveCesiumVerticalFov,
} from '../../src/domains/common/utils/viewScale/mirrorFraming';
import { convertOlViewToCesium } from '../../src/domains/common/utils/viewScale/conversion';
import { olZoomToResolution, webMercatorResolutionToGroundResolution } from '../../src/domains/common/utils/viewScale/webMercator';

const deg = (rad: number) => (rad * 180) / Math.PI;

/** 用户报告场景：河南大学金明校区（HENU 湖泊），二维 zoom 20，1536×754 视口 */
const HENU = { longitude: 114.304164, latitude: 34.818762 };
const VIEWPORT = { width: 1536, height: 754 };

function mirrorHeight(zoom: number, viewport = VIEWPORT, fovY?: number) {
    return convertOlViewToCesium({
        zoom,
        center: HENU,
        viewport,
        fovY,
        targetPitch: -90,
        targetHeading: 0,
        targetRoll: 0,
        earthModel: 'sphere',
    })!.cesium.height;
}

describe('resolveCesiumVerticalFov', () => {
    it('treats the 60° default FOV as horizontal on landscape viewports', () => {
        const fovY = resolveCesiumVerticalFov(VIEWPORT);
        // 实测 Cesium 1.146：1536×840（aspect≈1.83）下 fovy≈35.07°
        expect(deg(resolveCesiumVerticalFov({ width: 1536, height: 840 }))).toBeCloseTo(35.07, 1);
        expect(deg(fovY)).toBeLessThan(35.07);
        expect(deg(fovY)).toBeGreaterThan(0);
        // 由同一 fov 推回水平视场角应恒为 60°
        const aspect = VIEWPORT.width / VIEWPORT.height;
        expect(deg(2 * Math.atan(Math.tan(fovY / 2) * aspect))).toBeCloseTo(60, 6);
    });

    it('keeps 60° vertical on portrait viewports and falls back on invalid sizes', () => {
        expect(resolveCesiumVerticalFov({ width: 390, height: 780 })).toBeCloseTo(Math.PI / 3, 12);
        expect(resolveCesiumVerticalFov({ width: 0, height: 780 })).toBeCloseTo(Math.PI / 3, 12);
        expect(resolveCesiumVerticalFov(undefined)).toBeCloseTo(Math.PI / 3, 12);
        expect(resolveCesiumVerticalFov(null)).toBeCloseTo(Math.PI / 3, 12);
    });
});

describe('cameraHeightForFootprint', () => {
    it('derives the nadir height from the long-edge FOV only', () => {
        expect(cameraHeightForFootprint(1000)).toBeCloseTo(866.0254, 3);
        expect(cameraHeightForFootprint()).toBe(cameraHeightForFootprint(MIN_MIRROR_FOOTPRINT_METERS));
        expect(mirrorFootprintMeters(cameraHeightForFootprint(1000))).toBeCloseTo(1000, 6);
    });
});

describe('applyMirrorFootprintFloor', () => {
    it('reproduces the reported z=80.04 when the 60° FOV is mistaken for vertical', () => {
        // 旧口径：60° 当垂直视场角 → zoom 20 @754px 视口 → 80.04 米（用户报告值）
        expect(mirrorHeight(20, VIEWPORT, Math.PI / 3)).toBeCloseTo(80.04, 1);
    });

    it('lifts a too-close mirror to the minimum footprint', () => {
        const realFovY = resolveCesiumVerticalFov(VIEWPORT);
        const analytic = mirrorHeight(20, VIEWPORT, realFovY);
        // 真实视场角口径下已比旧口径远一倍（视野与二维一致），但仍是「贴脸」量级
        expect(analytic).toBeGreaterThan(80.04 * 1.9);
        expect(analytic).toBeLessThan(cameraHeightForFootprint());
        const framed = applyMirrorFootprintFloor(analytic)!;
        expect(framed.floored).toBe(true);
        expect(framed.height).toBeCloseTo(cameraHeightForFootprint(), 12);
        expect(framed.footprintMeters).toBe(MIN_MIRROR_FOOTPRINT_METERS);
        // 极端：二维缩到 22 级同样不低于下限
        expect(applyMirrorFootprintFloor(mirrorHeight(22, VIEWPORT, realFovY))!.height).toBeCloseTo(
            cameraHeightForFootprint(),
            12,
        );
        expect(applyMirrorFootprintFloor(1)!.floored).toBe(true);
    });

    it('leaves mirrors with enough context untouched', () => {
        const analytic = mirrorHeight(15);
        const framed = applyMirrorFootprintFloor(analytic)!;
        expect(framed).toEqual({ height: analytic, floored: false, footprintMeters: mirrorFootprintMeters(analytic) });
        expect(framed.footprintMeters).toBeGreaterThan(MIN_MIRROR_FOOTPRINT_METERS);
    });

    it('is continuous at the boundary (height equal to the floor is not flagged)', () => {
        const boundary = cameraHeightForFootprint();
        expect(applyMirrorFootprintFloor(boundary)!.floored).toBe(false);
        expect(applyMirrorFootprintFloor(boundary * 0.999)!.floored).toBe(true);
    });

    it('returns null for unusable heights so callers keep their own fallbacks', () => {
        expect(applyMirrorFootprintFloor(null)).toBeNull();
        expect(applyMirrorFootprintFloor(undefined)).toBeNull();
        expect(applyMirrorFootprintFloor(0)).toBeNull();
        expect(applyMirrorFootprintFloor(Number.NaN)).toBeNull();
        expect(applyMirrorFootprintFloor(-5)).toBeNull();
    });
});

describe('mirror footprint matches the 2D viewport', () => {
    it('shows the same ground extent as the 2D view on landscape and portrait viewports', () => {
        for (const viewport of [VIEWPORT, { width: 390, height: 780 }, { width: 1024, height: 1024 }]) {
            const ground = webMercatorResolutionToGroundResolution(olZoomToResolution(16), HENU.latitude);
            const longEdgeMeters = ground * Math.max(viewport.width, viewport.height);
            const framed = applyMirrorFootprintFloor(mirrorHeight(16, viewport, resolveCesiumVerticalFov(viewport)))!;
            expect(framed.floored).toBe(false);
            expect(framed.footprintMeters / longEdgeMeters).toBeCloseTo(1, 2);
        }
    });
});
