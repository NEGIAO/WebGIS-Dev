import { describe, expect, it } from 'vitest';
import {
    TX_BUILDING_ID,
    TX_TILE_VERSION,
    parseTxTileBuildings,
    parseTxTileBuildingsInt,
    processTxBuildingIntRecords,
} from '../../src/domains/common/data-import/parsers/tencentBuildingFetcher';
import {
    isRingSimple,
    signedRingArea,
} from '../../src/domains/common/data-import/parsers/topology/planarRing';

const ZOOM = 18;
const TX = 219500;
const TY = 107000;

/** Convert absolute local ring vertices into Tencent delta-encoded flat array. */
function encodeDelta(pts: [number, number][]): number[] {
    const out: number[] = [];
    let px = 0;
    let py = 0;
    pts.forEach(([x, y], i) => {
        if (i === 0) out.push(x, y);
        else out.push(x - px, y - py);
        px = x;
        py = y;
    });
    return out;
}

describe('Tencent building integer-grid pipeline', () => {
    it('uses current tile version and emits single closing vertex without duplication', () => {
        expect(TX_TILE_VERSION).toBe(2271);
        const payload = {
            ret: 0,
            features: [
                [TX_BUILDING_ID, encodeDelta([[10, 10], [60, 10], [60, 50], [10, 50], [10, 10]]), 24],
            ],
        };
        const legacy = parseTxTileBuildings(payload, TX, TY, ZOOM);
        expect(legacy).toHaveLength(1);
        const lr = legacy[0].ring;
        expect(lr).toHaveLength(5);
        expect(lr[0]).toEqual(lr[lr.length - 1]);
        expect(lr[lr.length - 2]).not.toEqual(lr[lr.length - 1]);

        const fc = processTxBuildingIntRecords(parseTxTileBuildingsInt(payload, TX, TY, ZOOM), ZOOM);
        expect(fc.crs).toEqual({ type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } });
        const wr = fc.features[0].geometry.coordinates[0] as [number, number][];
        expect(wr).toHaveLength(5);
        expect(wr[0]).toEqual(wr[wr.length - 1]);
        expect(wr[wr.length - 2]).not.toEqual(wr[wr.length - 1]);
        expect(signedRingArea(wr)).toBeGreaterThan(0);
    });

    it('sanitizes 180-degree spike and T-pinch self-intersecting rings', () => {
        const spiked: [number, number][] = [
            [10, 10], [100, 10], [100, 50], [140, 50], [100, 50], [100, 100], [10, 100], [10, 10],
        ];
        const payload = {
            ret: 0,
            features: [[TX_BUILDING_ID, encodeDelta(spiked), 18]],
        };
        const fc = processTxBuildingIntRecords(parseTxTileBuildingsInt(payload, TX, TY, ZOOM), ZOOM);
        expect(fc.stats.sanitized).toBe(1);
        expect(fc.features).toHaveLength(1);
        expect(fc.features[0].properties._sanitized).toBe(1);
        const coords = fc.features[0].geometry.coordinates[0] as [number, number][];
        expect(coords.length).toBeLessThan(8);
        expect(coords.length).toBeLessThanOrEqual(6);
        expect(isRingSimple(coords, 1e-11)).toBe(true);
    });

    it('deduplicates identical footprints regardless of start vertex or CW/CCW winding', () => {
        const r1 = parseTxTileBuildingsInt(
            {
                ret: 0,
                features: [[TX_BUILDING_ID, encodeDelta([[0, 0], [80, 0], [80, 80], [0, 80]]), 30]],
            },
            TX,
            TY,
            ZOOM,
        );
        // Same global integer box expressed from adjacent tile with reversed winding & rotated start
        const r2 = parseTxTileBuildingsInt(
            {
                ret: 0,
                features: [[TX_BUILDING_ID, encodeDelta([[-176, 80], [-176, 0], [-256, 0], [-256, 80]]), 30]],
            },
            TX + 1,
            TY,
            ZOOM,
        );
        const fc = processTxBuildingIntRecords([...r1, ...r2], ZOOM);
        expect(fc.stats.dedup).toBe(1);
        expect(fc.features).toHaveLength(1);
    });

    it('dedupes cross-tile same-height high-IoU near-duplicates and retains stacked diff-height buildings', () => {
        const simple = parseTxTileBuildingsInt(
            {
                ret: 0,
                features: [[TX_BUILDING_ID, encodeDelta([[0, 0], [100, 0], [100, 100], [0, 100]]), 25]],
            },
            TX,
            TY,
            ZOOM,
        );
        const richer = parseTxTileBuildingsInt(
            {
                ret: 0,
                features: [[TX_BUILDING_ID, encodeDelta([[-254, 0], [-206, 0], [-156, 0], [-156, 50], [-156, 100], [-254, 100]]), 25]],
            },
            TX + 1,
            TY,
            ZOOM,
        );
        const tower = parseTxTileBuildingsInt(
            {
                ret: 0,
                features: [[TX_BUILDING_ID, encodeDelta([[20, 20], [80, 20], [80, 80], [20, 80]]), 120]],
            },
            TX,
            TY,
            ZOOM,
        );
        const fc = processTxBuildingIntRecords([...simple, ...richer, ...tower], ZOOM);
        expect(fc.stats.near_dedup).toBe(1);
        expect(fc.features).toHaveLength(2);
        expect(fc.features.every((f: any) => f.properties._topo_overlap === 1)).toBe(true);
        expect(fc.features.some((f: any) => f.geometry.coordinates[0].length >= 6)).toBe(true);
    });

    it('flags same-height plus-shaped cross overlaps with _topo_review', () => {
        const payload = {
            ret: 0,
            features: [
                [TX_BUILDING_ID, encodeDelta([[10, 40], [90, 40], [90, 60], [10, 60]]), 20],
                [TX_BUILDING_ID, encodeDelta([[40, 10], [60, 10], [60, 90], [40, 90]]), 20],
            ],
        };
        const fc = processTxBuildingIntRecords(parseTxTileBuildingsInt(payload, TX, TY, ZOOM), ZOOM);
        expect(fc.stats.review).toBe(2);
        expect(fc.features.every((f: any) => f.properties._topo_review === 1)).toBe(true);
    });

    it('normalizes polygons with holes to RFC 7946 CCW outer and CW hole winding', () => {
        const fc = processTxBuildingIntRecords(
            [
                {
                    polys: [
                        [
                            [[TX * 256, TY * 256], [TX * 256, TY * 256 + 100], [TX * 256 + 100, TY * 256 + 100], [TX * 256 + 100, TY * 256], [TX * 256, TY * 256]],
                            [[TX * 256 + 30, TY * 256 + 30], [TX * 256 + 70, TY * 256 + 30], [TX * 256 + 70, TY * 256 + 70], [TX * 256 + 30, TY * 256 + 70], [TX * 256 + 30, TY * 256 + 30]],
                        ],
                    ],
                    height: 15,
                    tile: `${ZOOM}_${TX}_${TY}`,
                },
            ],
            ZOOM,
        );
        expect(fc.features).toHaveLength(1);
        const coords = fc.features[0].geometry.coordinates as [number, number][][];
        expect(coords).toHaveLength(2);
        expect(signedRingArea(coords[0])).toBeGreaterThan(0);
        expect(signedRingArea(coords[1])).toBeLessThan(0);
    });

    it('does not flag an island strictly inside a courtyard hole as overlapping', () => {
        const ox = TX * 256;
        const oy = TY * 256;
        const fc = processTxBuildingIntRecords(
            [
                {
                    polys: [
                        [
                            [[ox, oy], [ox + 120, oy], [ox + 120, oy + 120], [ox, oy + 120], [ox, oy]],
                            [[ox + 20, oy + 20], [ox + 100, oy + 20], [ox + 100, oy + 100], [ox + 20, oy + 100], [ox + 20, oy + 20]],
                        ],
                    ],
                    height: 20,
                    tile: `${ZOOM}_${TX}_${TY}`,
                },
                {
                    polys: [
                        [
                            [[ox + 40, oy + 40], [ox + 80, oy + 40], [ox + 80, oy + 80], [ox + 40, oy + 80], [ox + 40, oy + 40]],
                        ],
                    ],
                    height: 20,
                    tile: `${ZOOM}_${TX}_${TY}`,
                },
            ],
            ZOOM,
        );
        expect(fc.features).toHaveLength(2);
        expect(fc.stats.review).toBe(0);
        expect(fc.stats.overlap).toBe(0);
        expect(fc.features.every((f: any) => !f.properties._topo_review && !f.properties._topo_overlap)).toBe(true);
    });

    it('aligns stats.overlap with actual _topo_overlap tags and guards non-finite heights', () => {
        const payload = {
            ret: 0,
            features: [
                [TX_BUILDING_ID, encodeDelta([[0, 0], [100, 0], [100, 100], [0, 100]]), 20],
                [TX_BUILDING_ID, encodeDelta([[50, 0], [150, 0], [150, 100], [50, 100]]), 20],
                [TX_BUILDING_ID, encodeDelta([[10, 10], [40, 10], [40, 40], [10, 40]]), Number.NaN],
            ],
        };
        const parsed = parseTxTileBuildingsInt(payload, TX, TY, ZOOM);
        expect(parsed[2].height).toBe(0);
        const fc = processTxBuildingIntRecords(parsed, ZOOM);
        const taggedReview = fc.features.filter((f: any) => f.properties._topo_review === 1).length;
        const taggedOverlap = fc.features.filter((f: any) => f.properties._topo_overlap === 1).length;
        expect(fc.stats.review).toBe(2);
        expect(fc.stats.overlap).toBe(1);
        expect(fc.stats.review).toBe(taggedReview);
        expect(fc.stats.overlap).toBe(taggedOverlap);
    });
});
