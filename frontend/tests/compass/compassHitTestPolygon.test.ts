import { describe, expect, it } from 'vitest';
import { resolveCompassPalaceByPolar } from '../../src/domains/common/compass/services/compassHitTest';

const RADIUS = 100;

function makeConfig(outerShape: 'circle' | 'polygon') {
    return {
        compassSize: { width: 1000, height: 1000, tianChiRadius: 100 },
        isShowScale: true,
        data: [
            {
                shape: 'circle',
                startAngle: 0,
                data: ['A', 'B', 'C', 'D'],
            },
            {
                shape: outerShape,
                startAngle: 0,
                data: ['P0', 'P1', 'P2', 'P3'],
            },
        ],
    } as any;
}

// radius=100 → tianChi=10, contentOuter=82, band=36
// layer 0: 10..46 (circle); layer 1: 46..82 (circle or square with vertices N/E/S/W,
// apothem = 82*cos(45°) ≈ 57.98)

describe('resolveCompassPalaceByPolar polygon layers', () => {
    it('matches circle layers with radial bands (regression)', () => {
        const hit = resolveCompassPalaceByPolar({
            distance: 70,
            bearingRad: Math.PI / 4,
            radius: RADIUS,
            config: makeConfig('circle'),
            rotationDeg: 0,
        });
        expect(hit).toEqual({ layerIndex: 1, segmentIndex: 0, data: 'P0' });
    });

    it('treats the region outside a polygon edge (but inside its circumcircle) as outside the compass', () => {
        const hit = resolveCompassPalaceByPolar({
            distance: 70,
            bearingRad: Math.PI / 4,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 0,
        });
        expect(hit).toBeNull();
    });

    it('hits the polygon layer inside its real boundary at an edge midpoint', () => {
        const hit = resolveCompassPalaceByPolar({
            distance: 52,
            bearingRad: Math.PI / 4,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 0,
        });
        expect(hit).toEqual({ layerIndex: 1, segmentIndex: 0, data: 'P0' });
    });

    it('reaches the full circumradius along a polygon vertex direction', () => {
        const hit = resolveCompassPalaceByPolar({
            distance: 78,
            bearingRad: 0,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 0,
        });
        expect(hit).toEqual({ layerIndex: 1, segmentIndex: 0, data: 'P0' });
    });

    it('still hits the inner circle layer near an edge midpoint', () => {
        const hit = resolveCompassPalaceByPolar({
            distance: 40,
            bearingRad: Math.PI / 4,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 0,
        });
        expect(hit).toEqual({ layerIndex: 0, segmentIndex: 0, data: 'A' });
    });

    it('rotates the polygon boundary together with the segment index', () => {
        const outside = resolveCompassPalaceByPolar({
            distance: 70,
            bearingRad: 0,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 45,
        });
        expect(outside).toBeNull();

        const inside = resolveCompassPalaceByPolar({
            distance: 52,
            bearingRad: 0,
            radius: RADIUS,
            config: makeConfig('polygon'),
            rotationDeg: 45,
        });
        // bearing 0° - rotation 45° = -45° → segment 3
        expect(inside).toEqual({ layerIndex: 1, segmentIndex: 3, data: 'P3' });
    });

    it('returns null inside the tianchi core and outside the outermost layer', () => {
        expect(
            resolveCompassPalaceByPolar({
                distance: 5,
                bearingRad: 0,
                radius: RADIUS,
                config: makeConfig('polygon'),
                rotationDeg: 0,
            }),
        ).toBeNull();
        expect(
            resolveCompassPalaceByPolar({
                distance: 90,
                bearingRad: 0,
                radius: RADIUS,
                config: makeConfig('polygon'),
                rotationDeg: 0,
            }),
        ).toBeNull();
    });
});
