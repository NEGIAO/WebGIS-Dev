import { describe, expect, it } from 'vitest';
import { calculatePlanarRoute, type LocalPoint } from '@cesium-domain/modules/planar-route/utils/wayLineCalc';
import { findShortestPathInsidePolygon, isSegmentInsidePolygon } from '@cesium-domain/modules/planar-route/utils/wayLine/path';

describe('planar route visibility cache & routing parity', () => {
    it('routes cleanly inside a concave courtyard polygon', () => {
        const concavePolygon: LocalPoint[] = [
            { x: 0, y: 0 },
            { x: 200, y: 0 },
            { x: 200, y: 80 },
            { x: 260, y: 80 },
            { x: 260, y: 0 },
            { x: 460, y: 0 },
            { x: 460, y: 220 },
            { x: 400, y: 260 },
            { x: 400, y: 360 },
            { x: 460, y: 400 },
            { x: 460, y: 520 },
            { x: 300, y: 520 },
            { x: 300, y: 320 },
            { x: 220, y: 300 },
            { x: 160, y: 320 },
            { x: 160, y: 520 },
            { x: 0, y: 520 },
            { x: 0, y: 340 },
            { x: 60, y: 240 },
            { x: 0, y: 140 },
        ];
        const plan = calculatePlanarRoute({
            polygon: concavePolygon,
            maximumLineSpacing: 20,
            footprintWidth: 40,
            takeoffPoint: { x: -20, y: -20 },
        });
        expect(plan.angle).toBe(0);
        expect(plan.segments.length).toBe(57);
        expect(plan.score).toBeCloseTo(12495.972, 2);
    });

    it('invalidates cached segment and vertex visibility when polygon is mutated in place', () => {
        const polygon: LocalPoint[] = [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 100 },
            { x: 0, y: 100 },
        ];
        const a = { x: 10, y: 90 };
        const b = { x: 90, y: 90 };
        expect(isSegmentInsidePolygon(a, b, polygon)).toBe(true);
        expect(findShortestPathInsidePolygon(a, b, polygon)).toHaveLength(2);

        // Mutate into a U-shape blocking the direct line between a and b
        polygon.splice(
            2,
            2,
            { x: 100, y: 100 },
            { x: 60, y: 100 },
            { x: 60, y: 20 },
            { x: 40, y: 20 },
            { x: 40, y: 100 },
            { x: 0, y: 100 },
        );
        expect(isSegmentInsidePolygon(a, b, polygon)).toBe(false);
        const detour = findShortestPathInsidePolygon(a, b, polygon);
        expect(detour.length).toBeGreaterThan(2);
    });
});
