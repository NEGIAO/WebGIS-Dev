import { describe, expect, it, vi } from 'vitest';
import { fetchArcgisLayerAttributes } from '../../src/domains/common/basemap/arcgisAttributeQuery';
import { parseKmlBuffer } from '../../src/domains/common/data-import/parsers/kmlParser';
import { parseCsvToGeoJSON } from '../../src/domains/common/data-import/parsers/tabularParser';
import { resolveDatasetProjection } from '../../src/domains/common/data-import/crs/crs-engine';
import { detectDbfEncodingHint } from '../../src/domains/common/data-import/parsers/shp/encoding';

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
    });
});
