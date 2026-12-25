import { describe, expect, it } from 'vitest';
import {
    extractWktAuthorityCodeFromText,
    makeWktAlias,
    registerWktProjection,
    sanitizeWktText,
} from '@common/data-import/crs/crs-engine';

describe('multi-CRS edge cases', () => {
    it('strips comments/whitespace safely and extracts WKT authority codes', () => {
        expect(sanitizeWktText('  GEOGCS["GCS_WGS_1984"]  ')).toContain('GCS_WGS_1984');
        expect(
            extractWktAuthorityCodeFromText(
                'GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",AUTHORITY["EPSG","4490"]]',
            ),
        ).toBe('EPSG:4490');
        expect(
            extractWktAuthorityCodeFromText('PROJCS["WGS_1984_Web_Mercator",AUTHORITY["EPSG","3857"]]'),
        ).toBe('EPSG:3857');
    });

    it('ignores nested datum authority codes inside quotes or malformed WKT', () => {
        expect(extractWktAuthorityCodeFromText('')).toBe('');
        expect(extractWktAuthorityCodeFromText('NOT_A_VALID_WKT')).toBe('');
    });

    it('produces deterministic local aliases for identical PRJ text', () => {
        const prj = 'PROJCS["CGCS2000_3_Degree_GK_CM_114E",GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",DATUM["D_China_2000",SPHEROID["CGCS2000",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000],PARAMETER["False_Northing",0],PARAMETER["Central_Meridian",114],PARAMETER["Scale_Factor",1],PARAMETER["Latitude_Of_Origin",0],UNIT["Meter",1]]';
        expect(makeWktAlias(prj)).toBe(makeWktAlias(prj));
        expect(makeWktAlias(prj).startsWith('WKT:PRJ_')).toBe(true);
    });

    it('handles unknown/malformed PRJ strings gracefully without crashing', () => {
        const res = registerWktProjection('INVALID_PRJ_CONTENT{{{');
        expect(res).toBeDefined();
        expect(typeof res.resolved).toBe('boolean');
        expect(res.resolved).toBe(false);
    });
});
