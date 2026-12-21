import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { get as getProjection } from 'ol/proj.js';
import proj4 from 'proj4';
import { getLocaleLanguage, loadLocaleMessages, setLocaleLanguage } from '../../src/domains/common/app/useLocale';
import {
    buildCrsDatumWarning,
    buildProj4DefForCode,
    describeGaussKruger,
    listBeijing1954Presets,
    listCgcs2000Presets,
    listXian1980Presets,
} from '../../src/domains/common/data-import/crs/crsPresets';
import {
    extractWktAuthorityCodeFromText,
    reprojectGeoJSON,
    resolveDatasetProjection,
} from '../../src/domains/common/data-import/crs/crs-engine';
import {
    detectGeoJSONProjectionDetailed,
    detectSridHeader,
    ensureProjectionAvailable,
    normalizeProjectionCode,
} from '../../src/domains/common/data-import/crs/crsUtils';
import { parseWktToGeoJSON } from '../../src/domains/common/data-import/parsers/tabularParser';
import {
    confirmNonNativeCrs,
    describeCrsForConfirm,
    isNativeCrs,
} from '../../src/domains/common/data-import/crs/crsConfirm';
import {
    listImportTaskSummaries,
    startImport,
    submitImportInput,
} from '../../src/domains/common/data-import/pipeline';

const CGCS2000_4547_WKT =
    'PROJCS["CGCS2000_3_Degree_GK_CM_114E",' +
    'GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",' +
    'DATUM["D_China_2000",SPHEROID["CGCS2000",6378137.0,298.257222101,AUTHORITY["EPSG","1024"]],' +
    'AUTHORITY["EPSG","1043"]],PRIMEM["Greenwich",0.0,AUTHORITY["EPSG","8901"]],' +
    'UNIT["Degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4490"]],' +
    'PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],' +
    'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",114.0],' +
    'PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],' +
    'UNIT["Meter",1.0,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","4547"]]';

const CUSTOM_NO_EPSG_WKT =
    'PROJCS["Custom_TM_114E",' +
    'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
    'PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],' +
    'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",114.0],' +
    'PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

describe('CRS presets & pyproj parity', () => {
    it('classifies EPSG:2387-2390 accurately as Xian 1980 3-degree CM (not CGCS2000)', () => {
        const meta2387 = describeGaussKruger('EPSG:2387');
        expect(meta2387).toMatchObject({
            datum: 'xian1980',
            degree: 3,
            centralMeridian: 126,
            withZonePrefix: false,
            ellps: 'IAU76',
        });
        expect(buildProj4DefForCode('EPSG:2387')).toContain('+lon_0=126');
        expect(buildProj4DefForCode('EPSG:2387')).toContain('+x_0=500000');
        expect(buildProj4DefForCode('EPSG:2387')).toContain('+ellps=IAU76');
    });

    it('generates CGCS2000 / Xian 1980 / Beijing 1954 / regional defs', () => {
        expect(buildProj4DefForCode('EPSG:4547')).toContain('+lon_0=114');
        expect(buildProj4DefForCode('EPSG:4527')).toContain('+x_0=39500000');
        expect(buildProj4DefForCode('EPSG:2435')).toContain('+ellps=krass');
        expect(buildProj4DefForCode('EPSG:2326')).toContain('+x_0=836694.05');
        expect(buildProj4DefForCode('EPSG:3826')).toContain('+k=0.9999');
        expect(listCgcs2000Presets(3).length).toBeGreaterThan(10);
        expect(listCgcs2000Presets(3, true).length).toBeGreaterThan(10);
        expect(listXian1980Presets(3).length).toBeGreaterThan(10);
        expect(listBeijing1954Presets(3).length).toBeGreaterThan(10);
    });

    it('warns on legacy datums lacking towgs84', () => {
        expect(buildCrsDatumWarning('EPSG:4610')).toBeTruthy();
        expect(buildCrsDatumWarning('EPSG:2387')).toBeTruthy();
        expect(buildCrsDatumWarning('EPSG:2435')).toBeTruthy();
        expect(buildCrsDatumWarning('EPSG:4547')).toBe('');
    });
});

describe('WKT / AUTHORITY / Alias registration', () => {
    it('extracts the outer projected EPSG code instead of ellipsoid/datum code', () => {
        expect(extractWktAuthorityCodeFromText(CGCS2000_4547_WKT)).toBe('EPSG:4547');
        expect(normalizeProjectionCode(CGCS2000_4547_WKT)).toBe('EPSG:4547');
    });

    it('registers custom WKT aliases in both proj4 and OpenLayers', async () => {
        const resolved = resolveDatasetProjection({ prjText: CUSTOM_NO_EPSG_WKT });
        expect(resolved.prjResolved).toBe(true);
        expect(resolved.sourceCrs).toMatch(/^WKT:PRJ_/);
        expect(proj4.defs(resolved.sourceCrs)).toBeTruthy();

        const olCode = await ensureProjectionAvailable(resolved.sourceCrs);
        expect(olCode).toBe(resolved.sourceCrs);
        expect(getProjection(olCode!)).toBeTruthy();
    });

    it('reprojects CGCS2000 3-degree CM 114E point near Wuhan to WGS84', async () => {
        const available = await ensureProjectionAvailable('EPSG:4547');
        expect(available).toBe('EPSG:4547');
        const forward = proj4('EPSG:4326', 'EPSG:4547', [114.3, 30.5]);
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    properties: {},
                    geometry: { type: 'Point', coordinates: forward },
                },
            ],
        };
        const out = reprojectGeoJSON(fc, 'EPSG:4547', 'EPSG:4326');
        const [lon, lat] = out.features[0].geometry.coordinates;
        expect(lon).toBeCloseTo(114.3, 4);
        expect(lat).toBeCloseTo(30.5, 4);
    });
});

describe('Coordinate inference & EWKT header detection', () => {
    it('flags 13.5M-15.0M easting overlap as ambiguous instead of guessing 3857', () => {
        const geojson = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [14_200_000, 4_500_000] }, properties: {} },
            ],
        };
        const detected = detectGeoJSONProjectionDetailed(geojson);
        expect(detected.confidence).toBe('ambiguous');
        expect(detected.code).toBeNull();
    });

    it('hints candidate zone number for zone-prefixed eastings > 15.5M', () => {
        const geojson = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [39_528_000, 3_402_000] }, properties: {} },
            ],
        };
        const detected = detectGeoJSONProjectionDetailed(geojson);
        expect(detected.confidence).toBe('ambiguous');
        expect(detected.hint).toContain('39');
    });

    it('detects SRID= and # @crs= headers and parses EWKT geometry', () => {
        const ewkt = 'SRID=4547;POINT(528000 3375000)';
        expect(detectSridHeader(ewkt)).toBe('EPSG:4547');
        expect(detectSridHeader('# @crs=EPSG:32650\nPOINT(500000 3400000)')).toBe('EPSG:32650');

        const parsed = parseWktToGeoJSON(ewkt);
        expect(parsed.features).toHaveLength(1);
        expect(parsed.features[0].geometry).toEqual({
            type: 'Point',
            coordinates: [528000, 3375000],
        });
    });
});

describe('Non-native CRS overlay confirmation', () => {
    let previousLocale: ReturnType<typeof getLocaleLanguage>;

    beforeAll(async () => {
        previousLocale = getLocaleLanguage();
        setLocaleLanguage('zh-CN');
        await loadLocaleMessages(true);
    });

    afterAll(async () => {
        setLocaleLanguage(previousLocale);
        await loadLocaleMessages(true);
    });

    it('treats only EPSG:4326 / EPSG:3857 / CRS84 as native CRS', () => {
        expect(isNativeCrs('EPSG:4326')).toBe(true);
        expect(isNativeCrs('EPSG:3857')).toBe(true);
        expect(isNativeCrs('CRS84')).toBe(true);
        expect(isNativeCrs('EPSG:32650')).toBe(false);
        expect(isNativeCrs('EPSG:4547')).toBe(false);
        expect(isNativeCrs('EPSG:2387')).toBe(false);
    });

    it('formats human-readable metadata for UTM / CGCS2000 / Xian 1980', () => {
        const utm = describeCrsForConfirm({
            code: 'EPSG:32650',
            datasetName: 'roads.shp',
            confidence: 'declared',
            featureCount: 1200,
        });
        expect(utm.family).toBe('UTM 投影');
        expect(utm.label).toContain('UTM zone 50N');
        expect(utm.detail).toContain('117°E');
        expect(utm.featureCount).toBe(1200);

        const xian = describeCrsForConfirm({
            code: 'EPSG:2387',
            datasetName: 'legacy.shp',
            confidence: 'declared',
        });
        expect(xian.family).toBe('高斯-克吕格投影');
        expect(xian.label).toContain('西安 1980');
        expect(xian.datumWarning).toBeTruthy();
    });

    it('pauses import in overlay awaiting-input state until user confirms or cancels', async () => {
        const confirmHandle = startImport(
            { sceneId: 'test-crs', engine: 'ol', source: { kind: 'upload' }, displayName: 'utm.shp' },
            async (context) => {
                await confirmNonNativeCrs(context, {
                    code: 'EPSG:32650',
                    datasetName: 'utm.shp',
                    confidence: 'declared',
                    featureCount: 500,
                });
                return context.commit({ sceneId: 'test-crs', engine: 'ol', layerId: 'l1', tocNodeId: 'l1' });
            },
        );
        // Wait for overlay prompt to register
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pendingConfirm = confirmHandle.pendingInputs();
        expect(pendingConfirm).toHaveLength(1);
        expect(pendingConfirm[0].kind).toBe('crs-confirm');
        expect(pendingConfirm[0].display).toBe('overlay');
        expect((pendingConfirm[0].meta as any).code).toBe('EPSG:32650');

        const summary = listImportTaskSummaries().find((item) => item.taskId === confirmHandle.taskId);
        expect(summary?.stage).toBe('awaiting-input');
        expect(summary?.pendingInputs[0].display).toBe('overlay');

        await submitImportInput(confirmHandle.taskId, {
            itemId: pendingConfirm[0].itemId,
            requestId: pendingConfirm[0].requestId,
            value: { action: 'confirm' },
        });
        const confirmedResult = await confirmHandle.result;
        expect(confirmedResult.status).toBe('succeeded');

        const cancelHandle = startImport(
            { sceneId: 'test-crs', engine: 'ol', source: { kind: 'upload' }, displayName: 'utm2.shp' },
            async (context) => {
                await confirmNonNativeCrs(context, {
                    code: 'EPSG:4547',
                    datasetName: 'utm2.shp',
                    confidence: 'declared',
                });
                return context.commit({ sceneId: 'test-crs', engine: 'ol', layerId: 'l2', tocNodeId: 'l2' });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pendingCancel = cancelHandle.pendingInputs();
        expect(pendingCancel).toHaveLength(1);
        await submitImportInput(cancelHandle.taskId, {
            itemId: pendingCancel[0].itemId,
            requestId: pendingCancel[0].requestId,
            value: { action: 'cancel' },
        });
        const cancelledResult = await cancelHandle.result;
        expect(cancelledResult.status).toBe('cancelled');
    });

    it('still asks once in the overlay for a manual override when forceConfirm is set (backend reprojection)', async () => {
        const handle = startImport(
            { sceneId: 'test-crs-manual', engine: 'ol', source: { kind: 'upload' }, displayName: 'manual.tif' },
            async (context) => {
                await confirmNonNativeCrs(context, {
                    code: 'EPSG:4547',
                    datasetName: 'manual.tif',
                    confidence: 'override',
                    skipIfOverride: true,
                    forceConfirm: true,
                    sourceLabel: '手动指定',
                });
                return context.commit({ sceneId: 'test-crs-manual', engine: 'ol', layerId: 'l-manual', tocNodeId: 'l-manual' });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect(pending[0].kind).toBe('crs-confirm');
        expect(pending[0].display).toBe('overlay');
        expect((pending[0].meta as any).sourceLabel).toBe('手动指定');

        await submitImportInput(handle.taskId, {
            itemId: pending[0].itemId,
            requestId: pending[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');
    });

    it('recognizes ESRI:* authority codes and EPSG:a+b compound CRS codes', () => {
        expect(normalizeProjectionCode('ESRI:102003')).toBe('ESRI:102003');
        expect(normalizeProjectionCode('esri:54009')).toBe('ESRI:54009');
        expect(normalizeProjectionCode('urn:ogc:def:crs:ESRI::102003')).toBe('ESRI:102003');
        expect(normalizeProjectionCode('EPSG:4326+5773')).toBe('EPSG:4326+5773');
        expect(normalizeProjectionCode('urn:ogc:def:crs:EPSG::32650+5773')).toBe('EPSG:32650+5773');
        expect(detectSridHeader('# @crs=ESRI:102003\nPOINT(0 0)')).toBe('ESRI:102003');
        expect(detectSridHeader('# @crs=EPSG:4326+5773\nPOINT(114 30)')).toBe('EPSG:4326+5773');

        const esriWkt =
            'PROJCS["USA_Contiguous_Albers_Equal_Area_Conic",' +
            'GEOGCS["GCS_North_American_1983",AUTHORITY["EPSG","4269"]],' +
            'PROJECTION["Albers"],AUTHORITY["ESRI","102003"]]';
        expect(extractWktAuthorityCodeFromText(esriWkt)).toBe('ESRI:102003');
        expect(normalizeProjectionCode(esriWkt)).toBe('ESRI:102003');

        expect(isNativeCrs('ESRI:102003')).toBe(false);
        expect(isNativeCrs('EPSG:4326+5773')).toBe(false);
        expect(describeCrsForConfirm({ code: 'ESRI:102003', datasetName: 'usa.shp' }).family).toBe('ESRI 投影坐标系');
        const compoundDesc = describeCrsForConfirm({ code: 'EPSG:4326+5773', datasetName: 'dem.tif' });
        expect(compoundDesc.family).toBe('复合坐标系（水平 + 垂直）');
        expect(compoundDesc.detail).toContain('EPSG:5773');
    });
});
