import { describe, expect, it } from 'vitest';
import {
    createAutoTileSourceFromUrl,
    detectCustomTileServiceKind,
} from '@ol/tile-source/autoTileSource';

describe('autoTileSource', () => {
    it('classifies empty and invalid URLs as unknown', () => {
        expect(detectCustomTileServiceKind('').kind).toBe('unknown');
        expect(detectCustomTileServiceKind('not a url').kind).toBe('unknown');
    });

    it('detects vector tile, standard XYZ, and non-standard XYZ adapters', () => {
        expect(
            detectCustomTileServiceKind('https://tiles.example.com/planet/{z}/{x}/{y}.pbf').kind,
        ).toBe('vector-tile');
        expect(
            detectCustomTileServiceKind('https://tiles.example.com/{z}/{x}/{y}.png').kind,
        ).toBe('xyz');
        expect(
            detectCustomTileServiceKind('https://custom.example.com/special/{q}', {
                custom: {
                    pattern: /custom\.example\.com\/special/i,
                    name: 'Custom Adapter',
                    urlFunction: (tc) => `https://custom.example.com/${tc[0]}/${tc[1]}/${tc[2]}`,
                },
            }),
        ).toEqual({
            kind: 'non-standard-xyz',
            name: 'Custom Adapter（非标准XYZ）',
        });
    });

    it('detects ArcGIS REST, WMS, and WMTS endpoints', () => {
        expect(
            detectCustomTileServiceKind('https://gis.example.com/arcgis/rest/services/Demo/MapServer').kind,
        ).toBe('wms');
        expect(
            detectCustomTileServiceKind('https://gis.example.com/wms?SERVICE=WMS&REQUEST=GetCapabilities').kind,
        ).toBe('wms');
        expect(
            detectCustomTileServiceKind('https://gis.example.com/wmts?SERVICE=WMTS&REQUEST=GetTile').kind,
        ).toBe('wmts');
        expect(
            detectCustomTileServiceKind('https://gis.example.com/wmts?SERVICE=WMTS&REQUEST=GetCapabilities').kind,
        ).toBe('wmts');
    });

    it('creates XYZ source directly when URL is a standard template', async () => {
        const result = await createAutoTileSourceFromUrl('https://tiles.example.com/{z}/{x}/{y}.png');
        expect(result.kind).toBe('xyz');
        expect(result.detail).toBe('标准 XYZ');
    });

    it('rejects empty URL and aggregates errors on forced invalid kind', async () => {
        await expect(createAutoTileSourceFromUrl('   ')).rejects.toThrow(/URL 为空/);
        await expect(
            createAutoTileSourceFromUrl('https://tiles.example.com/no-template', { forcedKind: 'xyz' }),
        ).rejects.toThrow(/XYZ:/);
    });
});
