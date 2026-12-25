import { describe, expect, it, vi } from 'vitest';

const backendMocks = vi.hoisted(() => ({
    post: vi.fn(async () => {
        throw new Error('offline');
    }),
    get: vi.fn(async () => {
        throw new Error('offline');
    }),
}));

vi.mock('@/api/backend/client', () => ({ default: backendMocks }));
vi.mock('shpjs', () => ({
    default: async () => ({
        type: 'FeatureCollection',
        features: [
            {
                type: 'Feature',
                properties: { name: 'sample' },
                geometry: { type: 'Point', coordinates: [500000, 3400000] },
            },
        ],
    }),
}));

import { parseShpPartsToGeoJSON } from '../../src/domains/common/data-import/parsers/shpParser';

const ESRI_AUTHORITY_PRJ =
    'PROJCS["CGCS2000_3_Degree_GK_CM_114E",' +
    'GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",' +
    'DATUM["D_China_2000",SPHEROID["CGCS2000",6378137.0,298.257222101]],' +
    'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
    'PROJECTION["Gauss_Kruger"],PARAMETER["False_Easting",500000.0],' +
    'PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",114.0],' +
    'PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],' +
    'UNIT["Meter",1.0],AUTHORITY["ESRI","4547"]]';

function minimalPointShp(): ArrayBuffer {
    const buffer = new ArrayBuffer(100);
    const view = new DataView(buffer);
    view.setInt32(0, 9994, false);
    view.setInt32(24, 50, false); // 50 个 16 位字 = 100 字节
    view.setInt32(28, 1000, true);
    view.setInt32(32, 1, true); // Point
    return buffer;
}

describe('SHP .prj authority-code fallback', () => {
    it('registers the .prj WKT locally when an ESRI authority code cannot be resolved offline', async () => {
        const collection = await parseShpPartsToGeoJSON({
            shp: minimalPointShp(),
            prjText: ESRI_AUTHORITY_PRJ,
        });

        expect(backendMocks.post).toHaveBeenCalled();
        expect(collection.features).toHaveLength(1);
        const [lon, lat] = collection.features[0].geometry.coordinates as [number, number];
        expect(lon).toBeCloseTo(114, 2);
        expect(lat).toBeGreaterThan(30);
        expect(lat).toBeLessThan(31.5);
    });
});
