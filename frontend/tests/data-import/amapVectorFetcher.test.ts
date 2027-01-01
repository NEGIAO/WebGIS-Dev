import { describe, expect, it } from 'vitest';
import { gcj02ToWgs84 } from '../../src/domains/common/data-import/crs/coordTransform';
import { clipFeatureToBbox, type Bbox } from '../../src/domains/common/data-import/parsers/amap/clip';
import {
    amapInnerToLngLat,
    amapLngLatToXyz,
    globalIntToGcj02,
    path2Coords,
    path2GlobalInt,
    tileBoundsInt,
} from '../../src/domains/common/data-import/parsers/amap/coords';
import {
    auditAmapPolygons,
    dedupAmapIntFeatures,
    dedupAmapRegionLod,
    dedupNearAmapBuildings,
    stitchAmapBuildings,
    stitchAmapRegions,
} from '../../src/domains/common/data-import/parsers/amap/topology';
import { BUILDING_USAGE_FIELD_KEYS } from '../../src/domains/cesium/composables/dataImport/buildingBatchStyling';
import { clipFeaturesToBbox } from '../../src/domains/common/data-import/useAmapBuildingFetch';
import {
    WGS_AREA_EPS,
    WGS_EPS,
    isRingSimple,
    polyNetArea,
    signedRingArea,
    type PolygonRings,
} from '../../src/domains/common/data-import/parsers/topology/planarRing';
import { clipPolygonToRect } from '../../src/domains/common/data-import/parsers/topology/planarBoolean';
import {
    REGION_CLASSES,
    layerFeatures,
    parseAmapTile,
    regionClassOf,
    resolveKeys,
} from '../../src/domains/common/data-import/parsers/amap/decode';
import { dedupeAmapFeatures } from '../../src/domains/common/data-import/parsers/amap/fetch';
import {
    ALL_AMAP_VECTOR_LAYERS,
    amapVariantsForLayers,
    amapVectorLayerOptions,
    normalizeAmapLayerSelection,
} from '../../src/domains/common/data-import/parsers/amapVectorLayers';

const TZ = 14;
const TX = 13720;
const TY = 5349;
const LZ = 15;
const LX = 27440;
const LY = 10699;
const RES = 12;

/* ---------------- 合成 protobuf 编码器（与 decode.ts 字段号互为镜像） ---------------- */

function varint(value: number): number[] {
    let v = value >>> 0;
    const out: number[] = [];
    do {
        let byte = v & 0x7f;
        v >>>= 7;
        if (v) byte |= 0x80;
        out.push(byte);
    } while (v);
    return out;
}

function zigzag(value: number): number {
    return value >= 0 ? value * 2 : -value * 2 - 1;
}

function fVarint(field: number, value: number): number[] {
    return [...varint((field << 3) | 0), ...varint(value)];
}

function fBytes(field: number, bytes: number[] | Uint8Array): number[] {
    const arr = [...bytes];
    return [...varint((field << 3) | 2), ...varint(arr.length), ...arr];
}

function fStr(field: number, value: string): number[] {
    return fBytes(field, [...new TextEncoder().encode(value)]);
}

function fPackedVarint(field: number, values: number[]): number[] {
    return fBytes(field, values.flatMap((v) => varint(v)));
}

function fPackedZig(field: number, values: number[]): number[] {
    return fBytes(field, values.flatMap((v) => varint(zigzag(v))));
}

function lang(name: string, code = 'zh'): number[] {
    return [...fStr(1, name), ...fStr(2, code)];
}

/** 点序列 → 差分坐标流（首点绝对，其后逐点差值） */
function pathStream(points: Array<[number, number]>): number[] {
    const out: number[] = [];
    let px = 0;
    let py = 0;
    points.forEach(([x, y], index) => {
        if (index === 0) {
            out.push(x, y);
        } else {
            out.push(x - px, y - py);
        }
        px = x;
        py = y;
    });
    return out;
}

function poiData(): number[] {
    const point = [
        ...fBytes(1, lang('测试公交站')),
        ...fVarint(2, 3),
        ...fPackedVarint(4, [1983, 948]),
        ...fVarint(6, 12345),
        ...fBytes(8, lang('测试公交站')),
    ];
    const pointMulti = [
        ...fVarint(1, 10),
        ...fVarint(2, 18),
        ...fVarint(3, 1),
        ...fBytes(4, point),
    ];
    const group = [
        ...fVarint(1, 10001),
        ...fVarint(2, 24),
        ...fVarint(3, RES),
        ...fBytes(4, pointMulti),
    ];
    return [...fBytes(1, group), ...fStr(2, 'Pii'), ...fStr(3, 'tile_region')];
}

function roadData(): number[] {
    const points: Array<[number, number]> = [[1983, 948], [1983, 950], [1985, 952]];
    const roadLine = [
        ...fBytes(1, lang('测试路')),
        ...fVarint(2, 4),
        ...fStr(3, 'G1'),
        ...fVarint(4, 1),
        ...fPackedZig(5, pathStream(points)),
        ...fVarint(7, 888),
        ...fBytes(9, lang('测试路')),
    ];
    const roadLineMulti = [
        ...fVarint(1, 12),
        ...fVarint(2, 16),
        ...fVarint(3, 2),
        ...fBytes(4, roadLine),
    ];
    const group = [
        ...fVarint(1, 20009),
        ...fVarint(3, RES),
        ...fBytes(4, roadLineMulti),
    ];
    return [...fBytes(1, group)];
}

function regionData(): number[] {
    const polyPoints: Array<[number, number]> = [
        [1983, 948],
        [1983, 952],
        [1988, 952],
        [1988, 948],
        [1983, 948],
    ];
    const geomPoly = fPackedZig(1, pathStream(polyPoints));
    const polyFeature = [
        ...fVarint(1, 12),
        ...fVarint(2, 18),
        ...fBytes(3, lang('测试湖')),
        ...fVarint(4, 10),
        ...fVarint(5, 5),
        ...fBytes(6, geomPoly),
        ...fBytes(7, lang('Test Lake', 'en')),
        ...fVarint(8, 777),
    ];
    const polyGroup = [
        ...fVarint(1, 30001),
        ...fVarint(2, 2),
        ...fVarint(3, RES),
        ...fBytes(4, polyFeature),
    ];
    const linePoints: Array<[number, number]> = [[1983, 948], [1985, 950]];
    const lineFeature = [
        ...fBytes(1, lang('区界线')),
        ...fVarint(2, 2),
        ...fPackedZig(3, pathStream(linePoints)),
        ...fVarint(5, 999),
    ];
    const lineMulti = [
        ...fVarint(1, 12),
        ...fVarint(2, 18),
        ...fVarint(3, 4),
        ...fBytes(4, lineFeature),
    ];
    const lineGroup = [
        ...fVarint(1, 20017),
        ...fVarint(3, RES),
        ...fBytes(4, lineMulti),
    ];
    return [...fBytes(1, polyGroup), ...fBytes(2, lineGroup)];
}

function buildingData(): number[] {
    const points: Array<[number, number]> = [
        [1983, 948],
        [1983, 950],
        [1985, 950],
        [1985, 948],
        [1983, 948],
    ];
    const shape = [
        ...fBytes(1, lang('测试楼')),
        ...fVarint(2, 7),
        ...fPackedZig(3, pathStream(points)),
        ...fVarint(4, 555),
        ...fVarint(5, 45),
        ...fBytes(9, lang('测试楼')),
    ];
    const shapeMulti = [
        ...fVarint(1, 14),
        ...fVarint(2, 18),
        ...fVarint(3, 1),
        ...fBytes(4, shape),
    ];
    const group = [...fVarint(3, RES), ...fBytes(4, shapeMulti)];
    return [...fBytes(1, group)];
}

function transitData(): number[] {
    const linePoints: Array<[number, number]> = [[1983, 948], [1990, 955]];
    const lineFeature = [
        ...fBytes(1, lang('地铁1号线')),
        ...fPackedZig(3, pathStream(linePoints)),
        ...fVarint(5, 321),
    ];
    const lineMulti = [
        ...fVarint(1, 12),
        ...fVarint(2, 18),
        ...fVarint(3, 1),
        ...fBytes(4, lineFeature),
    ];
    const lineGroup = [...fVarint(1, 20019), ...fVarint(3, RES), ...fBytes(4, lineMulti)];

    const point = [
        ...fBytes(1, lang('测试站')),
        ...fPackedVarint(4, [1983, 948]),
        ...fVarint(6, 654),
        ...fBytes(8, lang('测试站')),
    ];
    const pointMulti = [
        ...fVarint(1, 10),
        ...fVarint(2, 18),
        ...fVarint(3, 1),
        ...fBytes(4, point),
    ];
    const pointGroup = [
        ...fVarint(1, 10001),
        ...fVarint(2, 24),
        ...fVarint(3, RES),
        ...fBytes(4, pointMulti),
    ];

    const polyPoints: Array<[number, number]> = [
        [1983, 948],
        [1984, 948],
        [1984, 949],
        [1983, 949],
        [1983, 948],
    ];
    const polyFeature = [
        ...fVarint(1, 12),
        ...fVarint(2, 18),
        ...fVarint(4, 5),
        ...fVarint(5, 2),
        ...fBytes(6, fPackedZig(1, pathStream(polyPoints))),
    ];
    const polyGroup = [...fVarint(3, RES), ...fBytes(4, polyFeature)];
    return [...fBytes(1, lineGroup), ...fBytes(2, pointGroup), ...fBytes(3, polyGroup)];
}

function buildTile(layers: Array<{ type: number; data: number[] }>): Uint8Array {
    const tileBytes: number[] = [...fVarint(1, TZ), ...fVarint(2, TX), ...fVarint(3, TY)];
    for (const layer of layers) {
        const layerBytes = [
            ...fVarint(1, LZ),
            ...fVarint(2, LX),
            ...fVarint(3, LY),
            ...fVarint(4, layer.type),
            ...fBytes(5, layer.data),
        ];
        tileBytes.push(...fBytes(4, layerBytes));
    }
    const resultBytes = fBytes(1, tileBytes);
    const frame = new Uint8Array(4 + resultBytes.length);
    new DataView(frame.buffer).setUint32(0, resultBytes.length, false);
    frame.set(resultBytes, 4);
    return frame;
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
    const stream = new CompressionStream('gzip');
    const writer = stream.writable.getWriter();
    await writer.write(input as unknown as Uint8Array<ArrayBuffer>);
    await writer.close();
    return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

/* ---------------- 测试 ---------------- */

describe('Amap vector coordinate math', () => {
    it('converts tile inner coordinates to GCJ-02 (Shanghai Museum reference point)', () => {
        const p = amapInnerToLngLat(27440, 10699, 15, 1983, 948, 12);
        expect(Math.abs(p[0] - 121.475481)).toBeLessThan(1e-5);
        expect(Math.abs(p[1] - 31.22823)).toBeLessThan(1e-5);
        const viaPath = path2Coords([1983, 948], 27440, 10699, 15, 12)[0];
        expect(viaPath).toEqual(p);
    });

    it('computes Amap equirectangular tile numbers', () => {
        expect(amapLngLatToXyz(121.4707, 31.2287, 14)).toEqual([13720, 5349]);
    });

    it('drops an incomplete trailing coordinate pair instead of emitting NaN', () => {
        // 差分流按 (I, P) 成对编码；奇数长度/单值输入不得产出 NaN 坐标
        const pts = path2Coords([1983, 948, 10, 20, 30], 27440, 10699, 15, 12);
        expect(pts).toHaveLength(2);
        expect(pts.every(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))).toBe(true);
        expect(path2Coords([1983], 27440, 10699, 15, 12)).toEqual([]);
    });
});

describe('Amap vector tile decoding', () => {
    it('decodes all five layers with strictly one key attribute per layer (height_m or render_cls)', async () => {
        const buf = buildTile([
            { type: 0, data: poiData() },
            { type: 1, data: roadData() },
            { type: 2, data: regionData() },
            { type: 3, data: buildingData() },
            { type: 4, data: transitData() },
        ]);
        const parsed = await parseAmapTile(buf);
        expect(parsed.z).toBe(TZ);
        expect(parsed.x).toBe(TX);
        expect(parsed.y).toBe(TY);
        expect(parsed.layers.map((l) => l.name)).toEqual(['poi', 'road', 'region', 'building', 'transit']);

        // POI：点坐标纠偏 + 仅保留 render_cls
        const poi = layerFeatures(parsed, 'poi');
        expect(poi).toHaveLength(1);
        const expectedPoint = gcj02ToWgs84(...amapInnerToLngLat(LX, LY, LZ, 1983, 948, RES));
        expect(poi[0].geometry.type).toBe('Point');
        expect(poi[0].geometry.coordinates[0]).toBeCloseTo(expectedPoint[0], 9);
        expect(poi[0].geometry.coordinates[1]).toBeCloseTo(expectedPoint[1], 9);
        expect(Object.keys(poi[0].properties)).toEqual(['render_cls']);
        expect(poi[0].properties).toEqual({ render_cls: '公交站点' });

        // 道路：线差分解码 + 仅保留 render_cls
        const road = layerFeatures(parsed, 'road');
        expect(road).toHaveLength(1);
        expect(road[0].geometry.type).toBe('LineString');
        expect(road[0].geometry.coordinates).toHaveLength(3);
        const roadEnd = gcj02ToWgs84(...amapInnerToLngLat(LX, LY, LZ, 1985, 952, RES));
        expect(road[0].geometry.coordinates[2][0]).toBeCloseTo(roadEnd[0], 9);
        expect(road[0].geometry.coordinates[2][1]).toBeCloseTo(roadEnd[1], 9);
        expect(Object.keys(road[0].properties)).toEqual(['render_cls']);
        expect(road[0].properties).toEqual({ render_cls: '巷道/内部道路' });

        // region：按官方填色分 water / line，仅保留 render_cls
        const region = layerFeatures(parsed, 'region');
        expect(region).toHaveLength(2);
        const regionPoly = region.find((f) => f.geometry.type === 'Polygon');
        const regionLine = region.find((f) => f.geometry.type === 'LineString');
        expect(Object.keys(regionPoly?.properties || {})).toEqual(['render_cls']);
        expect(regionPoly?.properties).toEqual({ render_cls: '水面' });
        expect(regionPoly?.geometry.coordinates[0]).toHaveLength(5);
        expect(regionPoly?.geometry.coordinates[0][0]).toEqual(
            regionPoly?.geometry.coordinates[0][4],
        );
        expect(Object.keys(regionLine?.properties || {})).toEqual(['render_cls']);
        expect(regionLine?.properties).toEqual({ render_cls: '场地/设施线' });
        expect(layerFeatures(parsed, 'region_water')).toHaveLength(1);
        expect(layerFeatures(parsed, 'region_line')).toHaveLength(1);
        expect(layerFeatures(parsed, 'region_green')).toHaveLength(0);

        // 建筑：仅保留 height_m，绝不包含 BUILDING_USAGE_FIELD_KEYS
        const building = layerFeatures(parsed, 'building');
        expect(building).toHaveLength(1);
        expect(building[0].geometry.type).toBe('Polygon');
        expect(building[0].geometry.coordinates[0]).toHaveLength(5);
        expect(Object.keys(building[0].properties)).toEqual(['height_m']);
        expect(building[0].properties).toEqual({ height_m: 45 });
        for (const blocked of BUILDING_USAGE_FIELD_KEYS) {
            expect(building[0].properties[blocked]).toBeUndefined();
        }

        // transit：点/线/面三容器混合，仅保留 render_cls
        const transit = layerFeatures(parsed, 'transit');
        expect(transit.map((f) => f.geometry.type)).toEqual(['LineString', 'Point', 'Polygon']);
        expect(transit[0].properties).toEqual({ render_cls: '轨道交通线' });
        expect(transit[1].properties).toEqual({ render_cls: '公交站点' });
        expect(transit[2].properties).toEqual({ render_cls: '轨道交通场站' });
    });

    it('classifies region land-use parcels distinctly and resolves POI render_cls via iconClass', async () => {
        const makePolyGroup = (mk: number, sk: number, drawOrder = 20) => {
            const pts: Array<[number, number]> = [[100, 100], [100, 110], [110, 110], [110, 100], [100, 100]];
            const pf = [
                ...fVarint(1, 12),
                ...fVarint(2, 18),
                ...fVarint(4, drawOrder),
                ...fBytes(6, fPackedZig(1, pathStream(pts))),
            ];
            return fBytes(1, [...fVarint(1, mk), ...fVarint(2, sk), ...fVarint(3, RES), ...fBytes(4, pf)]);
        };
        const regionPayload = [
            ...makePolyGroup(30002, 11),
            ...makePolyGroup(30002, 8),
            ...makePolyGroup(30002, 3),
            ...makePolyGroup(30002, 4),
        ];
        const poiSchool = [
            ...fVarint(1, 12024),
            ...fVarint(2, 569),
            ...fVarint(3, RES),
            ...fBytes(4, [
                ...fVarint(1, 10),
                ...fVarint(2, 18),
                ...fBytes(4, [...fPackedVarint(4, [1983, 948])]),
            ]),
        ];
        const buf = buildTile([
            { type: 0, data: fBytes(1, poiSchool) },
            { type: 2, data: regionPayload },
        ]);
        const parsed = await parseAmapTile(buf);
        const parcels = layerFeatures(parsed, 'region_parcel').map((f) => f.properties.render_cls);
        expect(parcels).toEqual([
            '商业/综合体地块',
            '医疗/卫生地块',
            '科教/公共机构地块',
            '常规街区地块',
        ]);
        const pois = layerFeatures(parsed, 'poi');
        expect(pois[0].properties).toEqual({ render_cls: '学校/教育' });
    });

    it('skips both named and unnamed 20014|2 river and 20040|* mountain label splines', async () => {
        const namedLine = [
            ...fBytes(1, lang('黄河')),
            ...fPackedZig(3, pathStream([[100, 100], [120, 100]])),
        ];
        const unnamedLine = [
            ...fPackedZig(3, pathStream([[150, 150], [170, 150]])),
        ];
        const riverGroup = [
            ...fVarint(1, 20014),
            ...fVarint(2, 2),
            ...fVarint(3, 13),
            ...fBytes(4, [...fBytes(4, namedLine), ...fBytes(4, unnamedLine)]),
        ];
        const mountainGroup = [
            ...fVarint(1, 20040),
            ...fVarint(2, 1),
            ...fVarint(3, 13),
            ...fBytes(4, [...fBytes(4, namedLine)]),
        ];
        const buf = buildTile([{ type: 2, data: [...fBytes(2, riverGroup), ...fBytes(2, mountainGroup)] }]);
        const parsed = await parseAmapTile(buf);
        expect(layerFeatures(parsed, 'region_line')).toEqual([]);
    });

    it('dedupes identical lines fast using Set without mutating properties', () => {
        const merged = dedupAmapIntFeatures([
            {
                kind: 'line',
                line: [[0, 0], [10, 0]],
                properties: { layer: 'road', mainKey: 20001, subKey: 1, render_cls: '高速路' },
            },
            {
                kind: 'line',
                line: [[10, 0], [0, 0]],
                properties: { layer: 'road', mainKey: 20001, subKey: 1, render_cls: '高速路' },
            },
        ]);
        expect(merged.dedup).toBe(1);
        expect(merged.features).toHaveLength(1);
        expect(merged.features[0].properties.render_cls).toBe('高速路');
    });

    it('decodes gzip-compressed tile frames', async () => {
        const plain = buildTile([{ type: 3, data: buildingData() }]);
        const compressed = await gzipBytes(plain.subarray(4));
        const frame = new Uint8Array(4 + compressed.length);
        new DataView(frame.buffer).setUint32(0, compressed.length, false);
        frame.set(compressed, 4);
        const parsed = await parseAmapTile(frame);
        expect(layerFeatures(parsed, 'building')).toHaveLength(1);
    });

    it('decodes large gzip frames (>64KB inflated) without stream backpressure deadlock', async () => {
        const padding = [...new TextEncoder().encode('A'.repeat(200000))];
        const tileBytes = [...fVarint(1, TZ), ...fVarint(2, TX), ...fVarint(3, TY)];
        // 顶层未知字段 f9 填充 200KB 可打印文本：解压输出远超 TransformStream 队列阈值
        const resultBytes = [...fBytes(1, tileBytes), ...fBytes(9, padding)];
        const compressed = await gzipBytes(new Uint8Array(resultBytes));
        const frame = new Uint8Array(4 + compressed.length);
        new DataView(frame.buffer).setUint32(0, compressed.length, false);
        frame.set(compressed, 4);
        const parsed = await Promise.race([
            parseAmapTile(frame),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('decode timeout')), 2000)),
        ]);
        expect(parsed.z).toBe(TZ);
        expect(parsed.result?.f9?.[0]).toHaveLength(200000);
    });

    it('does not hang on unsupported wire types inside a layer payload', async () => {
        // wiretype 3（start group）为不支持类型：应按层解码失败记录 error，而不是死循环
        const buf = buildTile([{ type: 3, data: [43, 0] }]);
        const parsed = await Promise.race([
            parseAmapTile(buf),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('decode timeout')), 2000)),
        ]);
        expect(parsed.layers[0].error).toContain('wiretype');
    });

    it('keeps unknown layer types as raw_hex and reports per-layer decode errors without throwing', async () => {
        const buf = buildTile([{ type: 9, data: [1, 2, 3, 4] }]);
        const parsed = await parseAmapTile(buf);
        expect(parsed.layers[0].name).toBe('type9');
        expect(parsed.layers[0].raw_hex).toBe('01020304');
        expect(layerFeatures(parsed, 'poi')).toEqual([]);
    });
});

describe('Amap key completion and region classification', () => {
    it('resolves missing keys with documented defaults and source flags', () => {
        const r1 = resolveKeys('region', undefined, 3);
        expect(r1).toMatchObject({ mk: 30001, sk: 3, mkSrc: 'absent', skSrc: 'wire' });
        const r2 = resolveKeys('building', undefined, undefined);
        expect(r2).toMatchObject({ mk: 55001, sk: 1, mkSrc: 'absent', skSrc: 'default' });
        const r3 = resolveKeys('road', 20009, undefined);
        expect(r3).toMatchObject({ mk: 20009, sk: 1, mkSrc: 'wire', skSrc: 'default' });
        const r4 = resolveKeys('road', undefined, undefined);
        expect(r4).toMatchObject({ mk: null, sk: 1, mkSrc: 'absent', skSrc: 'default' });
    });

    it('classifies region features by official fill class first, geometry rules second', () => {
        expect(REGION_CLASSES).toContain('water');
        expect(regionClassOf(30001, 2, 10, false, '水面')).toBe('water');
        expect(regionClassOf(30001, 3, undefined, false, '绿地')).toBe('green');
        expect(regionClassOf(null, 3, undefined, false, null)).toBe('parcel');
        expect(regionClassOf(20017, undefined, undefined, true)).toBe('line');
        expect(regionClassOf(30004, 1, 10, false, null)).toBe('airport');
        expect(regionClassOf(30002, 6, 10, false, null)).toBe('harbor');
        expect(regionClassOf(30001, 1, 80, false, null)).toBe('top');
    });
});

describe('Amap bbox clipping', () => {
    const bbox: Bbox = [0, 0, 10, 10];
    const feature = (geometry: any) => ({ type: 'Feature', properties: {}, geometry });

    it('keeps boundary points and drops outside points', () => {
        expect(clipFeatureToBbox(feature({ type: 'Point', coordinates: [0, 5] }), bbox)).not.toBeNull();
        expect(clipFeatureToBbox(feature({ type: 'Point', coordinates: [10.01, 5] }), bbox)).toBeNull();
    });

    it('clips crossing lines to the bbox edge and splits disconnected parts', () => {
        const line = clipFeatureToBbox(
            feature({ type: 'LineString', coordinates: [[-5, 5], [5, 5], [15, 5]] }),
            bbox,
        );
        expect(line.geometry.type).toBe('LineString');
        expect(line.geometry.coordinates[0]).toEqual([0, 5]);
        expect(line.geometry.coordinates[line.geometry.coordinates.length - 1]).toEqual([10, 5]);
        const split = clipFeatureToBbox(
            feature({
                type: 'LineString',
                coordinates: [[-5, 2], [5, 2], [15, 2], [15, 8], [5, 8], [-5, 8]],
            }),
            bbox,
        );
        expect(split.geometry.type).toBe('MultiLineString');
        expect(split.geometry.coordinates).toHaveLength(2);
    });

    it('clips crossing polygons into the bbox', () => {
        const polygon = clipFeatureToBbox(
            feature({
                type: 'Polygon',
                coordinates: [[[-5, -5], [15, -5], [15, 15], [-5, 15], [-5, -5]]],
            }),
            bbox,
        );
        expect(polygon.geometry.type).toBe('Polygon');
        for (const p of polygon.geometry.coordinates[0]) {
            expect(p[0]).toBeGreaterThanOrEqual(0);
            expect(p[0]).toBeLessThanOrEqual(10);
            expect(p[1]).toBeGreaterThanOrEqual(0);
            expect(p[1]).toBeLessThanOrEqual(10);
        }
    });
});

describe('Amap layer selection and dedupe', () => {
    it('normalizes selection and maps layers to data variants', () => {
        expect(ALL_AMAP_VECTOR_LAYERS).toEqual(['poi', 'road', 'region', 'building', 'transit']);
        expect(normalizeAmapLayerSelection('')).toEqual([...ALL_AMAP_VECTOR_LAYERS]);
        expect(normalizeAmapLayerSelection('all')).toEqual([...ALL_AMAP_VECTOR_LAYERS]);
        expect(normalizeAmapLayerSelection(['POI', 'road', 'bad'])).toEqual(['poi', 'road']);
        expect(normalizeAmapLayerSelection(['bad'])).toEqual([...ALL_AMAP_VECTOR_LAYERS]);
        expect(amapVariantsForLayers(['poi'])).toEqual([2]);
        expect(amapVariantsForLayers(['building'])).toEqual([1]);
        expect(amapVariantsForLayers(['region'])).toEqual([1]);
        expect(amapVariantsForLayers(['road'])).toEqual([1]);
        expect(amapVariantsForLayers(['transit'])).toEqual([1]);
        expect(amapVariantsForLayers(['poi', 'road'])).toEqual([2, 1]);
        expect(amapVariantsForLayers(['poi', 'building'])).toEqual([2, 1]);
        expect(amapVectorLayerOptions().map((o) => o.value)).toEqual([
            'all',
            ...ALL_AMAP_VECTOR_LAYERS,
        ]);
    });

    it('dedupes identical geometries across tiles while keeping distinct ones', () => {
        const point = (coordinates: number[]) => ({
            type: 'Feature' as const,
            properties: {},
            geometry: { type: 'Point' as const, coordinates },
        });
        const polygon = (coordinates: number[][]) => ({
            type: 'Feature' as const,
            properties: {},
            geometry: { type: 'Polygon' as const, coordinates: [coordinates] },
        });
        const ring = [[0, 0], [1, 0], [1, 1], [0, 0]];
        const features = [
            point([121.47, 31.23]),
            point([121.47, 31.23]),
            point([121.48, 31.23]),
            polygon(ring),
            polygon(ring.map(([x, y]) => [x, y])),
        ];
        const deduped = dedupeAmapFeatures(features);
        expect(deduped).toHaveLength(3);
        expect(deduped[0]).toBe(features[0]);
    });
});

describe('Amap global integer grid topology', () => {
    it('roundtrips path2GlobalInt and aligns adjacent tile seam edges exactly', () => {
        const stream = [10, 20, 50, 0, 0, 40];
        const intPts = path2GlobalInt(stream, TX, TY, TZ, 12);
        const gcjFromInt = intPts.map(([r, n]) => globalIntToGcj02(r, n));
        const gcjDirect = path2Coords(stream, TX, TY, TZ, 12);
        gcjFromInt.forEach((pt, idx) => {
            expect(pt[0]).toBeCloseTo(gcjDirect[idx][0], 12);
            expect(pt[1]).toBeCloseTo(gcjDirect[idx][1], 12);
        });
        const westBounds = tileBoundsInt(TX, TY, TZ, 12);
        const eastBounds = tileBoundsInt(TX + 1, TY, TZ, 12);
        expect(westBounds.maxR).toBe(eastBounds.minR);
    });

    it('stitches split building halves across a tile seam only when heights match', () => {
        const bW = tileBoundsInt(TX, TY, TZ, 12);
        const bE = tileBoundsInt(TX + 1, TY, TZ, 12);
        const seamR = bW.maxR;
        const n0 = bW.minN + 100 * bW.step;
        const n1 = n0 + 100 * bW.step;
        const dx = 100 * bW.step;
        const leftHalf = {
            kind: 'polygon' as const,
            polys: [[[[seamR - dx, n0], [seamR, n0], [seamR, n1], [seamR - dx, n1], [seamR - dx, n0]] as [number, number][]]],
            bounds: bW,
            properties: { layer: 'building', layer_tile: `${TZ}_${TX}_${TY}`, subKey: 1, height_m: 30 },
        };
        const rightHalf = {
            kind: 'polygon' as const,
            polys: [[[[seamR, n0], [seamR + dx, n0], [seamR + dx, n1], [seamR, n1], [seamR, n0]] as [number, number][]]],
            bounds: bE,
            properties: { layer: 'building', layer_tile: `${TZ}_${TX + 1}_${TY}`, subKey: 1, height_m: 30 },
        };
        const diffHeight = {
            ...rightHalf,
            properties: { ...rightHalf.properties, height_m: 50 },
        };
        const stitched = stitchAmapBuildings([leftHalf, rightHalf]);
        expect(stitched.seamUnion).toBe(1);
        expect(stitched.features).toHaveLength(1);
        expect(stitched.features[0].properties._seam_merged).toBeUndefined();
        expect(stitched.features[0].properties._fused_from).toBeUndefined();
        expect(stitched.features[0].properties.height_m).toBe(30);

        const separated = stitchAmapBuildings([leftHalf, diffHeight]);
        expect(separated.seamUnion).toBe(0);
        expect(separated.features).toHaveLength(2);
    });

    it('dedupes same-height near-duplicate buildings and preserves richer vertex count', () => {
        const simple = {
            kind: 'polygon' as const,
            polys: [[[[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] as [number, number][]]],
            properties: { layer: 'building', layer_tile: '14_1_1', height_m: 20 },
        };
        const richer = {
            kind: 'polygon' as const,
            polys: [[[[1, 0], [50, 0], [100, 0], [100, 50], [100, 100], [1, 100], [1, 0]] as [number, number][]]],
            properties: { layer: 'building', layer_tile: '14_2_1', height_m: 20 },
        };
        const res = dedupNearAmapBuildings([simple, richer]);
        expect(res.nearDedup).toBe(1);
        expect(res.features).toHaveLength(1);
        expect(res.features[0]).toBe(richer);
    });

    it('dedupes multi-LOD region polygons without collapsing distinct region classes', () => {
        const coarseWater = {
            kind: 'polygon' as const,
            polys: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]] as [number, number][]]],
            properties: { layer: 'region', region_class: 'water', mainKey: 30001, subKey: 2, minZoom: 10, resolution: 12 },
        };
        const fineWater = {
            kind: 'polygon' as const,
            polys: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]] as [number, number][]]],
            properties: { layer: 'region', region_class: 'water', mainKey: 30001, subKey: 2, minZoom: 14, resolution: 12 },
        };
        const greenOverlap = {
            kind: 'polygon' as const,
            polys: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]] as [number, number][]]],
            properties: { layer: 'region', region_class: 'green', mainKey: 30001, subKey: 2, minZoom: 10, resolution: 12 },
        };
        const res = dedupAmapRegionLod([coarseWater, fineWater, greenOverlap]);
        expect(res.lodDedup).toBe(1);
        expect(res.features).toHaveLength(2);
        expect(res.features).toContain(fineWater);
        expect(res.features).toContain(greenOverlap);
    });

    it('clips concave U-shapes to valid MultiPolygon and preserves holes', () => {
        const uShape = {
            type: 'Feature',
            properties: {},
            geometry: {
                type: 'Polygon',
                coordinates: [[[0, 0], [10, 0], [10, 10], [8, 10], [8, 2], [2, 2], [2, 10], [0, 10], [0, 0]]],
            },
        };
        const clippedU = clipFeatureToBbox(uShape, [0, 5, 10, 10]);
        expect(clippedU.geometry.type).toBe('MultiPolygon');
        expect(clippedU.geometry.coordinates).toHaveLength(2);
        for (const poly of clippedU.geometry.coordinates) {
            expect(signedRingArea(poly[0])).toBeGreaterThan(0);
        }

        const withHole = {
            type: 'Feature',
            properties: {},
            geometry: {
                type: 'Polygon',
                coordinates: [
                    [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                    [[3, 3], [7, 3], [7, 7], [3, 7], [3, 3]],
                ],
            },
        };
        const clippedHole = clipFeatureToBbox(withHole, [1, 1, 9, 9]);
        expect(clippedHole.geometry.type).toBe('Polygon');
        expect(clippedHole.geometry.coordinates).toHaveLength(2);
        expect(signedRingArea(clippedHole.geometry.coordinates[0])).toBeGreaterThan(0);
        expect(signedRingArea(clippedHole.geometry.coordinates[1])).toBeLessThan(0);
    });

    it('retains MultiPolygon features in useAmapBuildingFetch clipFeaturesToBbox', () => {
        const multi = {
            type: 'Feature',
            properties: {},
            geometry: {
                type: 'MultiPolygon',
                coordinates: [
                    [[[120, 30], [120.001, 30], [120.001, 30.001], [120, 30.001], [120, 30]]],
                ],
            },
        };
        const outside = {
            type: 'Feature',
            properties: {},
            geometry: {
                type: 'MultiPolygon',
                coordinates: [
                    [[[122, 32], [122.001, 32], [122.001, 32.001], [122, 32.001], [122, 32]]],
                ],
            },
        };
        const kept = clipFeaturesToBbox([multi, outside], {
            minLng: 119.99,
            minLat: 29.99,
            maxLng: 120.01,
            maxLat: 30.01,
        });
        expect(kept).toEqual([multi]);
    });

    it('preserves real-scale WGS-84 courtyard buildings (~50m outer, ~5m wall) when wholly inside or partially clipped', () => {
        const courtyard: PolygonRings = [
            [
                [118.7800, 32.0600],
                [118.7805, 32.0600],
                [118.7805, 32.0605],
                [118.7800, 32.0605],
                [118.7800, 32.0600],
            ],
            [
                [118.78005, 32.06005],
                [118.78005, 32.06045],
                [118.78045, 32.06045],
                [118.78045, 32.06005],
                [118.78005, 32.06005],
            ],
        ];
        // 1) Wholly inside bbox: hole preserved without collapsing 5m walls
        const inside = clipPolygonToRect(courtyard, [118.779, 32.059, 118.782, 32.062], WGS_EPS, WGS_AREA_EPS);
        expect(inside).toHaveLength(1);
        expect(inside[0]).toHaveLength(2);
        expect(polyNetArea(inside[0])).toBeCloseTo(0.0005 * 0.0005 - 0.0004 * 0.0004, 12);
        expect(isRingSimple(inside[0][0], WGS_EPS)).toBe(true);
        expect(isRingSimple(inside[0][1], WGS_EPS)).toBe(true);

        // 2) Partially clipped shaving 2m off the 5m east wall (forces subtractPolygons at WGS-84 scale)
        const shavedWall = clipPolygonToRect(courtyard, [118.779, 32.059, 118.78048, 32.062], WGS_EPS, WGS_AREA_EPS);
        expect(shavedWall).toHaveLength(1);
        expect(shavedWall[0]).toHaveLength(2);
        expect(polyNetArea(shavedWall[0])).toBeCloseTo(0.00048 * 0.0005 - 0.0004 * 0.0004, 12);
        expect(isRingSimple(shavedWall[0][0], WGS_EPS)).toBe(true);
        expect(isRingSimple(shavedWall[0][1], WGS_EPS)).toBe(true);

        // 3) Partially clipped through the courtyard opening it into a C-shape
        const opened = clipPolygonToRect(courtyard, [118.779, 32.059, 118.78025, 32.062], WGS_EPS, WGS_AREA_EPS);
        expect(opened).toHaveLength(1);
        expect(opened[0]).toHaveLength(1);
        expect(polyNetArea(opened[0])).toBeCloseTo(0.00025 * 0.0005 - 0.0002 * 0.0004, 12);
        expect(isRingSimple(opened[0][0], WGS_EPS)).toBe(true);
    });

    it('stitches regions when layer_tile is undefined without injecting seam/auxiliary tags', () => {
        const bW = tileBoundsInt(TX, TY, TZ, 12);
        const bE = tileBoundsInt(TX + 1, TY, TZ, 12);
        const seamR = bW.maxR;
        const n0 = bW.minN + 100 * bW.step;
        const n1 = n0 + 100 * bW.step;
        const dx = 100 * bW.step;
        const west = {
            kind: 'polygon' as const,
            polys: [[[[seamR - dx, n0], [seamR, n0], [seamR, n1], [seamR - dx, n1], [seamR - dx, n0]] as [number, number][]]],
            bounds: bW,
            properties: {
                layer: 'region',
                region_class: 'water',
                mainKey: 30001,
                subKey: 2,
                drawOrder: 10,
                tile: `${TZ}_${TX}_${TY}`,
            },
        };
        const east = {
            kind: 'polygon' as const,
            polys: [[[[seamR, n0], [seamR + dx, n0], [seamR + dx, n1], [seamR, n1], [seamR, n0]] as [number, number][]]],
            bounds: bE,
            properties: {
                layer: 'region',
                region_class: 'water',
                mainKey: 30001,
                subKey: 2,
                drawOrder: 10,
                tile: `${TZ}_${TX + 1}_${TY}`,
            },
        };
        const stitched = stitchAmapRegions([west, east]);
        expect(stitched.seamUnion).toBe(1);
        expect(stitched.features).toHaveLength(1);
        expect(stitched.features[0].properties.region_class).toBe('water');
        expect(stitched.features[0].properties._seam_merged).toBeUndefined();
        expect(stitched.features[0].properties._fused_from).toBeUndefined();
    });

    it('reports auditAmapPolygons review/overlap counts without mutating feature properties', () => {
        const recs = [
            {
                kind: 'polygon' as const,
                polys: [[[[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] as [number, number][]]],
                properties: { layer: 'building', height_m: 20 } as Record<string, any>,
            },
            {
                kind: 'polygon' as const,
                polys: [[[[50, 0], [150, 0], [150, 100], [50, 100], [50, 0]] as [number, number][]]],
                properties: { layer: 'building', height_m: 20 } as Record<string, any>,
            },
            {
                kind: 'polygon' as const,
                polys: [[[[10, 10], [40, 10], [40, 40], [10, 40], [10, 10]] as [number, number][]]],
                properties: { layer: 'building', height_m: 80 } as Record<string, any>,
            },
        ];
        const stats = auditAmapPolygons(recs, true);
        expect(stats.review).toBe(2);
        expect(stats.overlap).toBe(1);
        expect(recs.every((r) => !r.properties._topo_review && !r.properties._topo_overlap)).toBe(true);
    });
});
