import { describe, expect, it } from 'vitest';
import { decodeTdtVectorTile } from '../../src/domains/common/data-import/parsers/tdt/decode';
import { topoTdtVectorLayers } from '../../src/domains/common/data-import/parsers/tdtVectorTopology';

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
