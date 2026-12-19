/**
 * CRS 引擎评审修复回归（V3.7.43 code review）
 *
 * - WKT 顶层 AUTHORITY / WKT2 ID 只认最外层 CRS 节点自身，不再误取内层 GEOGCS / VERTCS 编码；
 * - UTM by-name 识别兼容「UTM zone 48N」「UTM_Zone_48S」写法；
 * - PROJ 定义串保持大小写，不再被 normalizeCrs 整体大写后失效；
 * - 常见别名（CRS:84 / EPSG:900913 / 102100 / 102113）归一到 4326 / 3857，且视为原生坐标系；
 * - 歧义 GeoJSON 阻断提示（与 SHP 一致）。
 */
import { describe, expect, it } from 'vitest';
import {
    extractWktAuthorityCodeFromText,
    reprojectGeoJSON,
    resolveDatasetProjection,
} from '../../src/domains/common/data-import/crs/crs-engine';
import { isNativeCrs } from '../../src/domains/common/data-import/crs/crsConfirm';
import { isGeographicCrs, normalizeProjectionCode } from '../../src/domains/common/data-import/crs/crsUtils';

describe('extractWktAuthorityCodeFromText (top-level CRS node only)', () => {
    it('reads the outermost WKT1 PROJCS AUTHORITY', () => {
        const wkt =
            'PROJCS["CGCS2000_3_Degree_GK_CM_114E",GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",' +
            'DATUM["D_China_2000",SPHEROID["CGCS2000",6378137,298.257222101]],PRIMEM["Greenwich",0],' +
            'UNIT["Degree",0.0174532925199433],AUTHORITY["EPSG","4490"]],PROJECTION["Gauss_Kruger"],' +
            'PARAMETER["central_meridian",114],UNIT["Meter",1],AUTHORITY["EPSG","4547"]]';
        expect(extractWktAuthorityCodeFromText(wkt)).toBe('EPSG:4547');
    });

    it('does not fall back to an inner GEOGCS or trailing VERTCS authority', () => {
        const projectedWithoutOwnAuthority =
            'PROJCS["WGS_1984_UTM_Zone_50N",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",' +
            'SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],' +
            'UNIT["Degree",0.0174532925199433],AUTHORITY["EPSG","4326"]],PROJECTION["Transverse_Mercator"],' +
            'UNIT["Meter",1]]';
        expect(extractWktAuthorityCodeFromText(projectedWithoutOwnAuthority)).toBe('');

        const withVerticalAppended =
            'COMPD_CS["Beijing_1954_GK_Zone_3 + EGM96 height",PROJCS["Beijing_1954_GK_Zone_3",' +
            'GEOGCS["GCS_Beijing_1954",DATUM["D_Beijing_1954",SPHEROID["Krasovsky_1940",6378245,298.3]],' +
            'PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433],AUTHORITY["EPSG","4214"]],' +
            'PROJECTION["Gauss_Kruger"],UNIT["Meter",1]],VERTCS["EGM96_height",VERT_DATUM["EGM96",2005],' +
            'UNIT["metre",1],AUTHORITY["EPSG","5773"]]]';
        expect(extractWktAuthorityCodeFromText(withVerticalAppended)).toBe('');
    });

    it('reads WKT2 ID["EPSG",code] on the outermost node', () => {
        const wkt2 =
            'PROJCRS["CGCS2000 / 3-degree Gauss-Kruger CM 114E",BASEGEOGCRS["CGCS2000",' +
            'DATUM["China 2000",ELLIPSOID["CGCS2000",6378137,298.257222101]]],' +
            'CONVERSION["3-degree Gauss-Kruger CM 114E",METHOD["Transverse Mercator"]],' +
            'CS[Cartesian,2],AXIS["easting (X)",east],AXIS["northing (Y)",north],' +
            'ID["EPSG",4547]]';
        expect(extractWktAuthorityCodeFromText(wkt2)).toBe('EPSG:4547');
    });

    it('ignores AUTHORITY / ID text inside quoted names or remarks', () => {
        const noOuterId =
            'PROJCRS["Custom",BASEGEOGCRS["WGS 84"],' +
            'REMARK[\'see ID["EPSG","3857"]\'],CS[Cartesian,2]]';
        expect(extractWktAuthorityCodeFromText(noOuterId)).toBe('');

        const withOuterId =
            'PROJCRS["Custom",BASEGEOGCRS["WGS 84"],' +
            'REMARK[\'see ID["EPSG","3857"]\'],CS[Cartesian,2],ID["EPSG",4547]]';
        expect(extractWktAuthorityCodeFromText(withOuterId)).toBe('EPSG:4547');
    });

    it('reads the AUTHORITY of a geographic WKT1 node', () => {
        const wkt =
            'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],' +
            'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
        expect(extractWktAuthorityCodeFromText(wkt)).toBe('EPSG:4326');
    });
});

describe('UTM zone detection from .prj names', () => {
    it('recognises "UTM zone 48N" and "UTM_Zone_48S" without AUTHORITY', () => {
        const north =
            'PROJCS["WGS 84 / UTM zone 48N",GEOGCS["WGS 84",DATUM["WGS_1984",' +
            'SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],' +
            'PROJECTION["Transverse_Mercator"],PARAMETER["central_meridian",105],UNIT["metre",1]]';
        expect(resolveDatasetProjection({ prjText: north }).sourceCrs).toBe('EPSG:32648');

        const south =
            'PROJCS["WGS_1984_UTM_Zone_48S",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",' +
            'SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]],' +
            'PROJECTION["Transverse_Mercator"],UNIT["Meter",1]]';
        expect(resolveDatasetProjection({ prjText: south }).sourceCrs).toBe('EPSG:32748');
    });
});

describe('CRS aliases and PROJ strings', () => {
    it('canonicalises OL-only / OGC aliases to EPSG codes', () => {
        expect(normalizeProjectionCode('CRS:84')).toBe('EPSG:4326');
        expect(normalizeProjectionCode('urn:ogc:def:crs:OGC:1.3:CRS84')).toBe('EPSG:4326');
        expect(normalizeProjectionCode('EPSG:900913')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('EPSG:102100')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('EPSG:102113')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('900913')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('102100')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('102113')).toBe('EPSG:3857');
        expect(normalizeProjectionCode('EPSG:4547')).toBe('EPSG:4547');
        expect(resolveDatasetProjection({ overrideCrs: '102100', targetCrs: 'EPSG:4326' }).sourceCrs).toBe('EPSG:3857');
    });

    it('treats CRS:84 / legacy mercator aliases as native (no confirm overlay)', () => {
        expect(isNativeCrs('CRS:84')).toBe(true);
        expect(isNativeCrs('urn:ogc:def:crs:OGC:1.3:CRS84')).toBe(true);
        expect(isNativeCrs('EPSG:102100')).toBe(true);
        expect(isNativeCrs('EPSG:4547')).toBe(false);
    });

    it('keeps a +proj= source string intact and reprojects with it', () => {
        const proj = '+proj=utm +zone=50 +datum=WGS84 +units=m +no_defs';
        const resolved = resolveDatasetProjection({ overrideCrs: proj, targetCrs: 'EPSG:4326' });
        expect(resolved.confidence).toBe('override');
        // +proj= 定义注册为稳定别名（PROJ:<hash>），不再被整体大写
        expect(resolved.sourceCrs).toMatch(/^PROJ:[0-9a-f]{8}$/);
        expect(resolved.needsTransform).toBe(true);

        const geojson = { type: 'Point', coordinates: [500000, 3400000] };
        const out: any = reprojectGeoJSON(geojson, proj, 'EPSG:4326');
        // UTM 50N 中央经线 117°E：东坐标 500000 恰在中央经线上
        expect(out.coordinates[0]).toBeCloseTo(117, 3);
        expect(out.coordinates[1]).toBeGreaterThan(30);
        expect(out.coordinates[1]).toBeLessThan(32);

        // 已注册的别名同样可用于重投影
        const viaAlias: any = reprojectGeoJSON(geojson, resolved.sourceCrs, 'EPSG:4326');
        expect(viaAlias.coordinates[0]).toBeCloseTo(117, 3);
    });
});

describe('isGeographicCrs', () => {
    it('classifies geographic vs projected definitions', async () => {
        expect(await isGeographicCrs('EPSG:4326')).toBe(true);
        expect(await isGeographicCrs('EPSG:4490')).toBe(true);
        expect(await isGeographicCrs('EPSG:4547')).toBe(false);
        expect(await isGeographicCrs('EPSG:32650')).toBe(false);
        expect(await isGeographicCrs('+proj=longlat +datum=WGS84 +no_defs')).toBe(true);
        expect(await isGeographicCrs('+proj=utm +zone=50 +datum=WGS84')).toBe(false);
    });
});
