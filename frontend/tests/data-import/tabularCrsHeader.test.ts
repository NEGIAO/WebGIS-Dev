import { File } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { detectSridHeader } from '../../src/domains/common/data-import/crs/crsUtils';
import { parseWktToGeoJSON } from '../../src/domains/common/data-import/parsers/tabularParser';
import { useGisLoader } from '../../src/domains/common/data-import/useGisLoader';

describe('WKT comment header attributes', () => {
    it('does not leak # @crs into feature properties while keeping other attributes', () => {
        const text = [
            '# @crs=EPSG:4547',
            '# @author=surveyor',
            'POINT(528000 3375000)',
        ].join('\n');

        expect(detectSridHeader(text)).toBe('EPSG:4547');
        const collection = parseWktToGeoJSON(text);
        expect(collection.features).toHaveLength(1);
        const properties = collection.features[0]!.properties as Record<string, unknown>;
        expect(properties.author).toBe('surveyor');
        expect(properties).not.toHaveProperty('crs');
    });

    it('skips srid / epsg keys case-insensitively', () => {
        const text = [
            '# @SRID=4547',
            '# @EPSG = EPSG:4547',
            '# @note=kept',
            'POINT(528000 3375000)',
        ].join('\n');

        const properties = parseWktToGeoJSON(text).features[0]!.properties as Record<string, unknown>;
        expect(properties.note).toBe('kept');
        expect(properties).not.toHaveProperty('SRID');
        expect(properties).not.toHaveProperty('EPSG');
    });

    it('blocks ambiguous planar CSV coordinates instead of silently loading them as EPSG:4326', async () => {
        const csv = 'lng,lat,name\n500000,3400000,planar\n';
        const result = await useGisLoader().dispatch({ resources: [new File([csv], 'planar.csv')] });
        expect(result.packets).toHaveLength(0);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].code).toBe('UNSUPPORTED_PROJECTED_CRS');
        expect(result.errors[0].message).toContain('指定');
    });
});
