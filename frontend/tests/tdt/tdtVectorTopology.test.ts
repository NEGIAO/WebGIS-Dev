import { describe, expect, it } from 'vitest';
import { decodeTdtVectorTile } from '../../src/domains/common/data-import/parsers/tdt/decode';
import { topoTdtVectorLayers } from '../../src/domains/common/data-import/parsers/tdtVectorTopology';
import {
    clipRingToTile,
    mergeTdtBuildings,
    unionRings,
} from '../../src/domains/common/data-import/parsers/tdtBuildingTopology';
import {
    GEOM_EPS,
    WGS_EPS,
    interiorPointOfPoly,
    isRingSimple,
    nestRingsToPolygons,
    normalizeWgsPolygons,
    pointInPoly,
    polygonsStrictlyOverlap,
    ringArea,
    signedRingArea,
    type PolygonRings,
} from '../../src/domains/common/data-import/parsers/topology/planarRing';
import {
    cleanRingToPolygons,
    clipRingHalfPlane,
} from '../../src/domains/common/data-import/parsers/topology/planarBoolean';

const ZOOM = 16;

/** Minimal polygon record using the decoder's documented tile-coordinate contract. */
function polygon(props: Record<string, unknown>, x = 100, y = 100, size = 100) {
    return {
        type: 2,
        paths: [{ points: [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]], closed: true }],
        props,
        tx: 50000,
        ty: 26000,
        zoom: ZOOM,
        partial: false,
    };
}

/** Return the public topology output for one layer, without duplicating merge logic in tests. */
function topology(layer: string, records: any[]) {
    return topoTdtVectorLayers(new Map([[layer, records]]), ZOOM).layers[layer].features;
}

/** Encode unsigned protobuf varints so the decoder test exercises a real standard-layer payload. */
function varint(value: number): number[] {
    const bytes = [];
    do {
        const byte = value % 128;
        value = Math.floor(value / 128);
        bytes.push(byte | (value ? 0x80 : 0));
    } while (value);
    return bytes;
}

/** Encode a length-delimited protobuf field. */
function bytesField(field: number, bytes: number[]): number[] {
    return [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];
}

/** Encode a UTF-8 protobuf string field. */
function stringField(field: number, value: string): number[] {
    return bytesField(field, [...new TextEncoder().encode(value)]);
}

/** Build one CE feature in the actual f1 geometry/f2 type/f3 tags and standard-layer layout. */
function ceTile(rawProps: Record<string, string>): Uint8Array {
    const entries = Object.entries(rawProps);
    const commands = [10, 200, 200, 27, 200, 0, 0, 200, 199, 0, 15];
    const tags = entries.flatMap((_, index) => [index, index]).flatMap(varint);
    const feature = [...bytesField(1, commands.flatMap(varint)), 16, 2, ...bytesField(3, tags)];
    const layer = [
        ...bytesField(1, feature),
        ...stringField(2, 'CE'),
        ...entries.flatMap(([, value]) => bytesField(3, stringField(1, value))),
        ...entries.flatMap(([key]) => stringField(4, key)),
        40, ...varint(4096), 120, 2,
    ];
    const raw = Uint8Array.from([0, 0, 0, 0, 0, ...bytesField(3, layer)]);
    if (raw.length > 99) raw[99] ^= 0xff;
    return raw;
}

describe('TDT minimal output properties', () => {
    it('emits only height_m for decoded CE buildings without rawProps or auxiliary metadata', () => {
        const source = { elemid: '31000001379373', H: '12m', floor: '4', A6: '003103', Z5: '和平新村２栋', I8: '无底座' };
        const records = decodeTdtVectorTile(ceTile(source), 50000, 26000, ZOOM);
        expect(records).toHaveLength(1);
        expect(records[0]).not.toHaveProperty('rawProps');
        expect(records[0].props).toMatchObject({ h: 12, floors: 4 });
        expect(records[0].props).not.toHaveProperty('H');
        expect(records[0].props).not.toHaveProperty('floor');

        const [feature] = topology('CE', records);
        expect(feature.properties).toEqual({ height_m: 12 });
    });

    it('keeps first non-nullish height_m when merging same-id CE parts without leaking other fields', () => {
        const first = polygon({ elemid: 'ce-same', h: null, floor: '4', Z5: '首片楼名', I8: '无底座' });
        const second = polygon({ elemid: 'ce-same', h: 24, floor: '6', Z5: '后片楼名', extra: 'dropped' }, 400);
        const third = polygon({ elemid: 'ce-same', h: 36 }, 800);
        const [feature] = topology('CE', [first, second, third]);
        expect(feature.properties).toEqual({ height_m: 24 });
    });

    it('outputs empty properties for CE buildings without positive height and omits respt joins', () => {
        const unnamed = polygon({ elemid: 'unnamed', Z5: '楼名', h: 0 }, 400);
        const labels = [{ type: 4, paths: [{ points: [[1, 1]], closed: false }], props: { elemid: 'unnamed', lzh: '12栋', Z5: '挂接楼名' } }];
        const out = topoTdtVectorLayers(new Map([['CE', [unnamed]], ['respt', labels]]), ZOOM);
        expect(out.layers.CE.features[0].properties).toEqual({});
    });

    it('emits only height_m in mergeTdtBuildings', () => {
        const fc = mergeTdtBuildings([
            {
                id: 'b-1',
                rings: [[[100, 100], [200, 100], [200, 200], [100, 200], [100, 100]]],
                tx: 50000,
                ty: 26000,
                zoom: ZOOM,
                h: 32,
            },
        ]);
        expect(fc.features).toHaveLength(1);
        expect(fc.features[0].properties).toEqual({ height_m: 32 });
    });

    it('emits only numeric objectid for AP without raw or auxiliary fields', () => {
        const first = polygon({ objectid: '123', Z5: '片区', A6: '003103', note: null });
        const second = polygon({ objectid: '123', Z5: '后片', note: '补充', extra: { source: 'tile' } }, 400);
        const [feature] = topology('AP', [first, second]);
        expect(feature.properties).toEqual({ objectid: 123 });
    });

    it.each(['CK', 'BM'])('emits only S8 for %s connected-ring polygons', (layer) => {
        const first = polygon({ S8: '01', Z5: '首片', nullable: null, count: 0, enabled: false, note: '' });
        const second = polygon({ S8: '01', Z5: '后片', nullable: '补齐', extra: 'dropped' }, 200);
        const features = topology(layer, [first, second]);
        expect(features).toHaveLength(1);
        expect(features[0].properties).toEqual({ S8: '01' });
    });

    it('keeps a single primary key for point, line, and passthrough layers without _tile/_layer/_geom_partial', () => {
        const mkPoint = (props: Record<string, unknown>, x = 100) => ({
            type: 4,
            paths: [{ points: [[x, 100]], closed: false }],
            props,
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: true,
        });
        const mkLine = (props: Record<string, unknown>, x = 100) => ({
            type: 1,
            paths: [{ points: [[x, 100], [x + 100, 100]], closed: false }],
            props,
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: true,
        });
        const out = topoTdtVectorLayers(
            new Map<string, any[]>([
                ['BI', [mkPoint({ Z5: '中心医院', B1: '090100', F5: 'id-1', S8: '9' })]],
                ['AF', [mkPoint({ B7: '上海市', O4: 2, I8: 'x' })]],
                ['BN', [mkPoint({ B7: '黄河', S8: '1' })]],
                ['respt', [mkPoint({ elemid: '123', lzh: '5号楼', Z5: '冗余' })]],
                ['AA', [mkLine({ Z5: '中山路', A6: 'batch', X3: '1', J9: 'G1' })]],
                ['AB', [mkLine({ X3: '4', V1: 'batch', D3: '2' })]],
                ['AN', [mkLine({ S8: '3', extra: 'x' })]],
                ['BV', [{ ...polygon({ Z5: '中国', extra: 'x' }), partial: true }]],
                ['AR', [{ ...polygon({ S8: 2, Z8: 'drop' }), partial: true }]],
            ]),
            ZOOM,
        );
        expect(out.layers.BI.features[0].properties).toEqual({ Z5: '中心医院' });
        expect(out.layers.AF.features[0].properties).toEqual({ B7: '上海市' });
        expect(out.layers.BN.features[0].properties).toEqual({ B7: '黄河' });
        expect(out.layers.respt.features[0].properties).toEqual({ lzh: '5号楼' });
        expect(out.layers.AA.features[0].properties).toEqual({ Z5: '中山路' });
        expect(out.layers.AB.features[0].properties).toEqual({ X3: '4' });
        expect(out.layers.AN.features[0].properties).toEqual({ S8: '3' });
        expect(out.layers.BV.features[0].properties).toEqual({ Z5: '中国' });
        expect(out.layers.AR.features[0].properties).toEqual({ S8: 2 });
    });

    it('isolates different S8 groups when merging polygons', () => {
        const features = topology('BM', [
            polygon({ S8: '01', firstOnly: 'a' }),
            polygon({ S8: '01', secondOnly: 'b' }, 500),
            polygon({ S8: '02', thirdOnly: 'c' }, 1000),
        ]);
        expect(features).toHaveLength(3);
        expect(features.map((feature: any) => feature.properties)).toEqual([
            { S8: '01' },
            { S8: '01' },
            { S8: '02' },
        ]);
    });
});

describe('TDT global-grid topology invariants', () => {
    it('unions overlapping polygons without creating an XOR hole', () => {
        const a = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] as [number, number][];
        const b = [[50, 0], [150, 0], [150, 100], [50, 100], [50, 0]] as [number, number][];
        const merged = unionRings([a, b]);
        expect(merged).toHaveLength(1);
        expect(Math.abs(signedRingArea(merged[0]))).toBeCloseTo(15000, 1);
    });

    it('preserves courtyard holes across seam union in mergeTdtBuildings and CE topology', () => {
        const leftOuter: [number, number][] = [[3800, 1000], [4096, 1000], [4096, 1400], [3800, 1400], [3800, 1000]];
        const leftHole: [number, number][] = [[3900, 1100], [4000, 1100], [4000, 1300], [3900, 1300], [3900, 1100]];
        const rightOuter: [number, number][] = [[0, 1000], [300, 1000], [300, 1400], [0, 1400], [0, 1000]];
        const fc = mergeTdtBuildings([
            { id: 'court-1', rings: [leftOuter, leftHole], tx: 50000, ty: 26000, zoom: ZOOM, h: 20 },
            { id: 'court-1', rings: [rightOuter], tx: 50001, ty: 26000, zoom: ZOOM, h: 20 },
        ]);
        expect(fc.features).toHaveLength(1);
        const geom = fc.features[0].geometry;
        expect(geom.type).toBe('Polygon');
        expect(geom.coordinates).toHaveLength(2);
        expect(signedRingArea(geom.coordinates[0] as [number, number][])).toBeGreaterThan(0);
        expect(signedRingArea(geom.coordinates[1] as [number, number][])).toBeLessThan(0);
    });

    it('strips 180-degree fold-back spikes during tile clipping', () => {
        const spiked: [number, number][] = [
            [100, 100], [500, 100], [500, 200], [900, 200], [500, 200], [500, 500], [100, 500], [100, 100],
        ];
        const clipped = clipRingToTile(spiked);
        expect(clipped).toHaveLength(1);
        expect(clipped[0].some(([x]) => x > 500)).toBe(false);
        expect(clipped[0].length).toBeLessThanOrEqual(6);
        expect(isRingSimple(clipped[0])).toBe(true);
        expect(Math.abs(signedRingArea(clipped[0]))).toBeCloseTo(160000, 1);
    });

    it('cleans figure-8 pinch rings and produces valid RFC 7946 winding', () => {
        const fig8: [number, number][] = [
            [0, 0], [100, 0], [100, 100], [200, 100], [200, 200], [100, 200], [100, 100], [0, 100], [0, 0],
        ];
        const cleaned = cleanRingToPolygons(fig8);
        expect(cleaned).toHaveLength(2);
        const areas = cleaned.map((p) => Math.abs(signedRingArea(p[0]))).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(10000, 1);
        expect(areas[1]).toBeCloseTo(10000, 1);
        const cornerTouchA: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
        const cornerTouchB: [number, number][] = [[100, 100], [200, 100], [200, 200], [100, 200], [100, 100]];
        const unioned = unionRings([cornerTouchA, cornerTouchB]);
        expect(unioned).toHaveLength(2);
    });

    it('nests 3-level island-in-hole rings into two polygons regardless of input order', () => {
        const outer: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]];
        const hole: [number, number][] = [[100, 100], [900, 100], [900, 900], [100, 900], [100, 100]];
        const island: [number, number][] = [[300, 300], [700, 300], [700, 700], [300, 700], [300, 300]];
        const nested = nestRingsToPolygons([island, hole, outer]);
        expect(nested).toHaveLength(2);
        expect(nested[0]).toHaveLength(2);
        expect(nested[1]).toHaveLength(1);
    });

    it('flags plus-shaped cross overlaps with zero vertices inside either polygon', () => {
        const horiz = {
            type: 2,
            paths: [{ points: [[100, 400], [900, 400], [900, 600], [100, 600], [100, 400]], closed: true }],
            props: { elemid: 'cross-h' },
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: false,
        };
        const vert = {
            type: 2,
            paths: [{ points: [[400, 100], [600, 100], [600, 900], [400, 900], [400, 100]], closed: true }],
            props: { elemid: 'cross-v' },
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: false,
        };
        const out = topoTdtVectorLayers(new Map([['CE', [horiz, vert]]]), ZOOM);
        expect(out.stats.CE.review).toBe(2);
        expect(out.layers.CE.features.every((f: any) => Object.keys(f.properties).length === 0)).toBe(true);
    });

    it('fuses plus-crossing same-S8 polygons into one polygon with conserved area', () => {
        const horiz = {
            type: 2,
            paths: [{ points: [[100, 400], [900, 400], [900, 600], [100, 600], [100, 400]], closed: true }],
            props: { S8: 'water' },
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: false,
        };
        const vert = {
            type: 2,
            paths: [{ points: [[400, 100], [600, 100], [600, 900], [400, 900], [400, 100]], closed: true }],
            props: { S8: 'water' },
            tx: 50000,
            ty: 26000,
            zoom: ZOOM,
            partial: false,
        };
        const out = topoTdtVectorLayers(new Map([['CK', [horiz, vert]]]), ZOOM);
        expect(out.layers.CK.features).toHaveLength(1);
        expect(out.layers.CK.features[0].properties).toEqual({ S8: 'water' });
        expect(out.stats.CK.fused).toBe(1);
        expect(out.stats.CK.review).toBe(0);
    });

    it('handles clipRingHalfPlane deadband vertices (|den| <= eps) and boundary reflex vertices without corruption', () => {
        const eps = GEOM_EPS;
        // Deadband vertex at x = 0.5*eps followed by x = 1.2*eps so |den| = 0.7*eps <= eps
        const deadbandRing: [number, number][] = [
            [-10, 0],
            [0.5 * eps, 0],
            [1.2 * eps, 20],
            [10, 20],
            [10, 80],
            [-10, 80],
            [-10, 0],
        ];
        const clippedDeadband = clipRingHalfPlane(deadbandRing, 0, 0, true, eps, 1e-3);
        expect(clippedDeadband).toHaveLength(1);
        expect(isRingSimple(clippedDeadband[0], eps)).toBe(true);
        expect(ringArea(clippedDeadband[0])).toBeCloseTo(600, 3);
        expect(clippedDeadband[0].every(([x]) => x >= -eps)).toBe(true);

        // Concave M/V-shape with a reflex vertex sitting directly on the clip line x = 10
        const reflexOnBound: [number, number][] = [
            [0, 0],
            [30, 0],
            [30, 100],
            [0, 100],
            [0, 70],
            [10, 50],
            [0, 30],
            [0, 0],
        ];
        const splitLeft = clipRingHalfPlane(reflexOnBound, 0, 10, false, eps, 1e-3);
        expect(splitLeft).toHaveLength(2);
        for (const r of splitLeft) {
            expect(isRingSimple(r, eps)).toBe(true);
            expect(ringArea(r)).toBeCloseTo(400, 1);
        }
    });

    it('distinguishes island-in-hole (false) from identical holed polygons (true) in polygonsStrictlyOverlap', () => {
        const outer: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
        const hole: [number, number][] = [[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]];
        const island: [number, number][] = [[35, 35], [65, 35], [65, 65], [35, 65], [35, 35]];
        const holedPoly: PolygonRings = [outer, hole];
        const islandPoly: PolygonRings = [island];

        const interior = interiorPointOfPoly(holedPoly);
        expect(interior).not.toBeNull();
        expect(pointInPoly(holedPoly, interior!)).toBe(true);
        expect(polygonsStrictlyOverlap(holedPoly, islandPoly, GEOM_EPS)).toBe(false);
        expect(polygonsStrictlyOverlap(islandPoly, holedPoly, GEOM_EPS)).toBe(false);

        const holedCopy: PolygonRings = [
            outer.map(([x, y]) => [x, y]),
            hole.map(([x, y]) => [x, y]),
        ];
        expect(polygonsStrictlyOverlap(holedPoly, holedCopy, GEOM_EPS)).toBe(true);
    });

    it('enforces normalizeWgsPolygons outer-ring failure abort, NaN rejection, and exact RFC 7946 closure', () => {
        // Degenerate outer ring + valid hole must drop the entire polygon, never emit the hole as exterior
        const degenOuterWithHole: PolygonRings = [
            [[118.78, 32.06], [118.78, 32.06], [118.78, 32.06], [118.78, 32.06]],
            [[118.781, 32.061], [118.781, 32.062], [118.782, 32.062], [118.782, 32.061], [118.781, 32.061]],
        ];
        expect(normalizeWgsPolygons([degenOuterWithHole])).toEqual([]);

        // Non-finite coordinates must be rejected
        const nanPoly: PolygonRings = [
            [[118.78, 32.06], [Number.NaN, 32.06], [118.79, 32.07], [118.78, 32.07], [118.78, 32.06]],
        ];
        expect(normalizeWgsPolygons([nanPoly])).toEqual([]);

        // Near-closed ring within WGS_EPS snaps to bit-for-bit exact RFC 7946 closure
        const nearClosed: PolygonRings = [
            [
                [118.78, 32.06],
                [118.78, 32.061],
                [118.781, 32.061],
                [118.781, 32.06],
                [118.78 + WGS_EPS * 0.4, 32.06 - WGS_EPS * 0.4],
            ],
        ];
        const norm = normalizeWgsPolygons([nearClosed]);
        expect(norm).toHaveLength(1);
        const r = norm[0][0];
        expect(signedRingArea(r)).toBeGreaterThan(0);
        expect(r[0][0]).toBe(r[r.length - 1][0]);
        expect(r[0][1]).toBe(r[r.length - 1][1]);
    });
});
