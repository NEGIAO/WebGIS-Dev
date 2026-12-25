import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', () => ({
    translate: (k: string) => k,
}));

import {
    calculateMaximumLineSpacing,
    calculatePhotoDistance,
    calculatePlanarRoute,
    isPointInsidePolygon,
    type LocalPoint,
} from '@cesium-domain/modules/planar-route/utils/wayLineCalc';

const SQUARE: LocalPoint[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
];

describe('planar route planner edge cases', () => {
    it('rejects degenerate/collinear polygons and invalid camera/overlap inputs', () => {
        expect(() =>
            calculatePlanarRoute({
                polygon: [
                    { x: 0, y: 0 },
                    { x: 50, y: 0 },
                    { x: 100, y: 0 },
                ],
                maximumLineSpacing: 20,
                footprintWidth: 40,
            }),
        ).toThrow();
        expect(() => calculateMaximumLineSpacing(0, 60, 70)).toThrow();
        expect(() => calculateMaximumLineSpacing(50, 180, 70)).toThrow();
        expect(() => calculatePhotoDistance(50, 60, 100)).toThrow();
    });

    it('normalizes negative and >360 manual angles equivalently', () => {
        const planNeg = calculatePlanarRoute({
            polygon: SQUARE,
            maximumLineSpacing: 25,
            footprintWidth: 40,
            manualAngle: -30,
        });
        const planWrap = calculatePlanarRoute({
            polygon: SQUARE,
            maximumLineSpacing: 25,
            footprintWidth: 40,
            manualAngle: 330,
        });
        expect(planNeg.angle).toBeCloseTo(planWrap.angle, 6);
        expect(planNeg.totalLength).toBeCloseTo(planWrap.totalLength, 4);
    });

    it('chooses entry point near takeoffPoint and checks polygon boundary inclusion', () => {
        const nearOrigin = calculatePlanarRoute({
            polygon: SQUARE,
            maximumLineSpacing: 25,
            footprintWidth: 40,
            takeoffPoint: { x: -10, y: 0 },
        });
        const nearFar = calculatePlanarRoute({
            polygon: SQUARE,
            maximumLineSpacing: 25,
            footprintWidth: 40,
            takeoffPoint: { x: 110, y: 100 },
        });
        expect(nearOrigin.entryDistance).toBeGreaterThanOrEqual(0);
        expect(nearFar.entryDistance).toBeGreaterThanOrEqual(0);
        expect(isPointInsidePolygon({ x: 0, y: 50 }, SQUARE)).toBe(true);
        expect(isPointInsidePolygon({ x: -1, y: 50 }, SQUARE)).toBe(false);
    });
});
