import { describe, expect, it, vi } from 'vitest';
import { fetchArcgisLayerAttributes } from '../../src/domains/common/basemap/arcgisAttributeQuery';
import { parseKmlBuffer } from '../../src/domains/common/data-import/parsers/kmlParser';
import { parseCsvToGeoJSON } from '../../src/domains/common/data-import/parsers/tabularParser';
import { resolveDatasetProjection } from '../../src/domains/common/data-import/crs/crs-engine';
import { detectDbfEncodingHint, resolveShpjsCpgEncoding } from '../../src/domains/common/data-import/parsers/shp/encoding';
import { parseShpPartsToGeoJSON } from '../../src/domains/common/data-import/parsers/shpParser';

describe('ArcGIS Web Mercator attribute latitude (regression: -90 offset)', () => {
    it('converts mercator y=0 to latitude 0', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({
                geometryType: 'esriGeometryPoint',
                spatialReference: { wkid: 3857 },
                objectIdFieldName: 'OBJECTID',
                fields: [{ name: 'NAME', alias: 'Name', type: 'esriFieldTypeString' }],
                features: [
                    { attributes: { NAME: 'equator' }, geometry: { x: 0, y: 0 } },
                    {
                        attributes: { NAME: 'beijing' },
                        // 北京 (116.4, 39.9) 的 Web 墨卡托 Y
                        geometry: { x: 12957742.24, y: 4851421.17 },
                    },
                ],
            }),
        })));

        const { records } = await fetchArcgisLayerAttributes({ endpoint: 'https://arcgis.test/MapServer', layerId: '0' });
        expect(records[0].geometry.coordinates).toEqual([0, 0]);
        const [, lat] = records[1].geometry.coordinates as [number, number];
        expect(lat).toBeGreaterThan(39);
        expect(lat).toBeLessThan(41);
        vi.unstubAllGlobals();
    });
});

describe('projected WKT AUTHORITY code selection', () => {
    it('prefers the outer PROJCS-level EPSG code over the ellipsoid/datum code', () => {
        const wkt = [
            'PROJCS["CGCS2000 / 3-degree Gauss-Kruger zone 39",',
            '  GEOGCS["CGCS2000",',
            '    DATUM["China_Geodetic_Coordinate_System_2000",',
            '      SPHEROID["CGCS2000",6378137,298.257222101,AUTHORITY["EPSG","1024"]],',
            '      AUTHORITY["EPSG","1044"]],',
            '    PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],',
            '    UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],',
            '    AUTHORITY["EPSG","4490"]],',
            '  PROJECTION["Gauss_Kruger"],',
            '  UNIT["metre",1,AUTHORITY["EPSG","9001"]],',
            '  AUTHORITY["EPSG","4527"]]',
        ].join(' ');
        expect(resolveDatasetProjection({ prjText: wkt }).sourceCrs).toBe('EPSG:4527');
    });
});

describe('GBK KML buffer decoding', () => {
    function gbkBytes(text: string, utf8Part: string): ArrayBuffer {
        // 简化构造：GBK 中文字符用两个高位字节占位（0xCE 0xF7 = 「文」），结构标记保持 ASCII
        const header = utf8Part.split('').map((ch) => ch.charCodeAt(0));
        const chinese = [0xCE, 0xF7]; // 「文」的 GBK 编码
        return new Uint8Array([...header, ...chinese]).buffer;
    }

    it('decodes a short GBK KML as GBK instead of UTF-16LE', () => {
        const buffer = gbkBytes('', '<?xml version="1.0"?><kml><Placemark><name>');
        const parsed = parseKmlBuffer(buffer);
        expect(parsed.content).toContain('<?xml');
        expect(parsed.content).toContain('<Placemark');
        // 两个高位字节应被 gbk 解为一个汉字，而不是 UTF-16LE 拆出的 CJK 区间随机字
        expect(parsed.content).toMatch(/[\u3400-\u9fff]/);
    });
});

describe('CSV quoted embedded newlines (RFC4180)', () => {
    it('keeps a quoted newline inside one record', () => {
        const csv = [
            'lng,lat,name,note',
            '121.0,31.0,point-a,"first line',
            'second line"',
            '122.0,32.0,point-b,plain',
        ].join('\n');

        const fc = parseCsvToGeoJSON(csv);
        expect(fc.features).toHaveLength(2);
        const propsA = fc.features[0].properties as Record<string, unknown>;
        expect(propsA.name).toBe('point-a');
        expect(propsA.note).toBe('first line\nsecond line');
        const propsB = fc.features[1].properties as Record<string, unknown>;
        expect(propsB.name).toBe('point-b');
    });
});

describe('DBF encoding hint normalization', () => {
    it('maps CP936 CPG content and LDID 0x4d to WHATWG-supported labels', () => {
        // 无 DBF 缓冲区时走 CPG 分支
        expect(detectDbfEncodingHint('CP936', undefined)).toBe('GBK');
        expect(detectDbfEncodingHint('"CP950"', undefined)).toBe('BIG5');
        // LDID 0x4d（GBK）直接映射 WHATWG 标签
        const buffer = new ArrayBuffer(64);
        new DataView(buffer).setUint8(29, 0x4d);
        expect(detectDbfEncodingHint('', buffer)).toBe('GBK');
        // 无 .cpg 时，resolveShpjsCpgEncoding 只信任多字节 LDID，避免误标 0x03 遮蔽 GBK 回退
        expect(resolveShpjsCpgEncoding('', buffer)).toBe('GBK');
        const latinBuffer = new ArrayBuffer(64);
        new DataView(latinBuffer).setUint8(29, 0x03);
        expect(resolveShpjsCpgEncoding('', latinBuffer)).toBe('');
        expect(resolveShpjsCpgEncoding('CP936', latinBuffer)).toBe('GBK');
    });
});

describe('SHP+DBF GBK decoding via parseShpPartsToGeoJSON', () => {
    function buildPointShp(lon: number, lat: number): ArrayBuffer {
        const buf = new ArrayBuffer(128);
        const v = new DataView(buf);
        v.setInt32(0, 9994, false);
        v.setInt32(24, 64, false);
        v.setInt32(28, 1000, true);
        v.setInt32(32, 1, true); // Point
        v.setFloat64(36, lon, true);
        v.setFloat64(44, lat, true);
        v.setFloat64(52, lon, true);
        v.setFloat64(60, lat, true);
        // Record 1 (offset 100): 8-byte header + 20-byte Point content
        v.setInt32(100, 1, false);
        v.setInt32(104, 10, false);
        v.setInt32(108, 1, true);
        v.setFloat64(112, lon, true);
        v.setFloat64(120, lat, true);
        return buf;
    }

    function buildNameDbf(ldid: number, gbkNameBytes: number[]): ArrayBuffer {
        const fieldLen = 16;
        const headerLen = 65; // 32 + 32 + 1
        const recLen = 1 + fieldLen;
        const buf = new ArrayBuffer(headerLen + recLen + 1);
        const u8 = new Uint8Array(buf);
        const v = new DataView(buf);
        v.setUint8(0, 0x03);
        v.setUint32(4, 1, true);
        v.setUint16(8, headerLen, true);
        v.setUint16(10, recLen, true);
        v.setUint8(29, ldid);
        const fname = 'NAME';
        for (let i = 0; i < fname.length; i += 1) u8[32 + i] = fname.charCodeAt(i);
        u8[32 + 11] = 'C'.charCodeAt(0);
        u8[32 + 16] = fieldLen;
        u8[64] = 0x0d;
        u8[headerLen] = 0x20;
        for (let i = 0; i < gbkNameBytes.length; i += 1) u8[headerLen + 1 + i] = gbkNameBytes[i]!;
        u8[headerLen + recLen] = 0x1a;
        return buf;
    }

    // 「寒温带」的 GBK 字节
    const hanWenDai = [0xba, 0xae, 0xce, 0xc2, 0xb4, 0xf8];

    it('decodes GBK DBF with LDID 0x4d and no .cpg', async () => {
        const fc = await parseShpPartsToGeoJSON({
            shp: buildPointShp(112, 32),
            dbf: buildNameDbf(0x4d, hanWenDai),
        });
        expect(fc.features[0].properties.NAME).toBe('寒温带');
    });

    it('normalizes CP936 .cpg label to GBK for shpjs', async () => {
        const cpg = new TextEncoder().encode('CP936').buffer;
        const fc = await parseShpPartsToGeoJSON({
            shp: buildPointShp(112, 32),
            dbf: buildNameDbf(0x00, hanWenDai),
            cpg,
        });
        expect(fc.features[0].properties.NAME).toBe('寒温带');
    });

    it('falls back to GBK when LDID is missing (0x00) and UTF-8 yields replacement chars', async () => {
        const fc = await parseShpPartsToGeoJSON({
            shp: buildPointShp(112, 32),
            dbf: buildNameDbf(0x00, hanWenDai),
        });
        expect(fc.features[0].properties.NAME).toBe('寒温带');
    });
});
