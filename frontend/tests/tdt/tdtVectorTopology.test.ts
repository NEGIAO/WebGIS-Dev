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

describe('TDT polygon properties', () => {
    it('retains original decoded CE fields while numeric height/floors stay compatible', () => {
        const source = { elemid: '31000001379373', H: '12m', floor: '4', A6: '003103', Z5: '和平新村２栋', I8: '无底座' };
        const records = decodeTdtVectorTile(ceTile(source), 50000, 26000, ZOOM);
        expect(records).toHaveLength(1);
        expect(records[0].rawProps).toEqual(source);
        expect(records[0].props).toMatchObject({ h: 12, floors: 4 });
        expect(records[0].props).not.toHaveProperty('H');
        expect(records[0].props).not.toHaveProperty('floor');

        const [feature] = topology('CE', records);
        expect(feature.properties).toMatchObject({ ...source, height_m: 12, floors: 4, name: '和平新村２栋', _layer: 'CE' });
        expect(records[0].rawProps).toEqual(source);
    });

    it('fills same-id CE fields without overwriting first non-nullish values or mutating inputs', () => {
        const first = polygon({ elemid: 'ce-same', h: 18, floor: null, I8: null, Z5: '首片楼名', count: 0, enabled: false, note: '' });
        const second = polygon({ elemid: 'ce-same', h: 24, floor: '6', I8: '无底座', Z5: '后片楼名', count: 7, enabled: true, note: 'changed', extra: 'kept' }, 400);
        const original = JSON.stringify([first, second]);
        const [feature] = topology('CE', [first, second]);
        expect(feature.properties).toMatchObject({
            elemid: 'ce-same', h: 18, floor: '6', height_m: 18, floors: 6,
            I8: '无底座', Z5: '首片楼名', name: '首片楼名', count: 0, enabled: false, note: '', extra: 'kept',
        });
        expect(JSON.stringify([first, second])).toBe(original);
    });

    it('uses respt labels only when CE has no valid own name', () => {
        const named = polygon({ elemid: 'named', Z5: ' 自带楼名 ' });
        const unnamed = polygon({ elemid: 'unnamed', Z5: '' }, 400);
        const labels = [{ type: 4, paths: [], props: { elemid: 'named', Z5: '标注覆盖' } }, { type: 4, paths: [], props: { elemid: 'unnamed', Z5: '挂接楼名' } }];
        const features = topoTdtVectorLayers(new Map([['CE', [named, unnamed]], ['respt', labels]]), ZOOM).layers.CE.features;
        expect(features.map((feature: any) => feature.properties.name)).toEqual(['自带楼名', '挂接楼名']);
        expect(features[0].properties.Z5).toBe(' 自带楼名 ');
    });

    it('keeps a later same-id CE own label ahead of an earlier respt fallback', () => {
        const parts = [polygon({ elemid: 'same' }), polygon({ elemid: 'same', Z5: '后片自带楼名' }, 400)];
        const labels = [{ type: 4, paths: [], props: { elemid: 'same', Z5: '标注楼名' } }];
        const [feature] = topoTdtVectorLayers(new Map([['CE', parts], ['respt', labels]]), ZOOM).layers.CE.features;
        expect(feature.properties.name).toBe('后片自带楼名');
    });

    it('retains and complements all AP attributes with the existing numeric objectid contract', () => {
        const first = polygon({ objectid: '123', Z5: '片区', A6: '003103', note: null });
        const second = polygon({ objectid: '123', Z5: '后片', note: '补充', extra: { source: 'tile' } }, 400);
        const [feature] = topology('AP', [first, second]);
        expect(feature.properties).toMatchObject({ objectid: 123, Z5: '片区', A6: '003103', note: '补充', extra: { source: 'tile' }, _layer: 'AP' });
        expect(first.props.note).toBeNull();
    });

    it.each(['CK', 'BM'])('retains %s connected-ring attributes and takes first non-nullish values', (layer) => {
        const first = polygon({ S8: '01', Z5: '首片', nullable: null, count: 0, enabled: false, note: '' });
        const second = polygon({ S8: '01', Z5: '后片', nullable: '补齐', count: 9, enabled: true, note: 'changed', extra: 'kept' }, 200);
        const features = topology(layer, [first, second]);
        expect(features).toHaveLength(1);
        expect(features[0].properties).toMatchObject({ S8: '01', Z5: '首片', nullable: '补齐', count: 0, enabled: false, note: '', extra: 'kept', _fused_from: 2 });
        expect(first.props.nullable).toBeNull();
    });

    it('complements attributes before discarding duplicate CK geometry', () => {
        const first = polygon({ S8: '01', Z5: '同一面', extra: null });
        const duplicate = polygon({ S8: '01', Z5: '重复面', extra: '来自重复瓦片', I8: '原始键' });
        const [feature] = topology('CK', [first, duplicate]);
        expect(feature.properties).toMatchObject({ S8: '01', Z5: '同一面', extra: '来自重复瓦片', I8: '原始键' });
        expect(feature.properties).not.toHaveProperty('_fused_from');
    });

    it('keeps input property precedence when a later record repeats earlier geometry', () => {
        const first = polygon({ S8: '01', extra: null });
        const second = polygon({ S8: '01', extra: 'second record' }, 200);
        const laterDuplicate = polygon({ S8: '01', extra: 'third record' });
        const [feature] = topology('CK', [first, second, laterDuplicate]);
        expect(feature.properties.extra).toBe('second record');
    });

    it('does not leak properties between disconnected rings or different S8 groups', () => {
        const features = topology('BM', [
            polygon({ S8: '01', firstOnly: 'a' }),
            polygon({ S8: '01', secondOnly: 'b' }, 500),
            polygon({ S8: '02', thirdOnly: 'c' }, 1000),
        ]);
        expect(features).toHaveLength(3);
        expect(features.map((feature: any) => Object.keys(feature.properties).filter((key) => key.endsWith('Only'))))
            .toEqual([['firstOnly'], ['secondOnly'], ['thirdOnly']]);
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
        expect(out.layers.CE.features.every((f: any) => f.properties._topo_review === 1)).toBe(true);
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
        expect(out.layers.CK.features[0].properties._seam_merged).toBe(1);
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
