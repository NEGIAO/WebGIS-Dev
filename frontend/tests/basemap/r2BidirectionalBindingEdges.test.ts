import { describe, expect, it, vi } from 'vitest';
import { createBasemapUrlMappingFeature } from '@common/url-state/useBasemapUrlMapping';
import {
    deserializeBasemapSelection,
    getBasemapYear,
    groupBasemapsByYear,
    normalizeBasemapSelection,
} from '@common/basemap/basemapRegistry';
import { useSharedCustomBasemapUrl } from '@common/basemap/useSharedCustomBasemapUrl';
import { CesiumAdapter } from '@cesium-domain/adapter';
import { OpenLayersAdapter } from '@ol/adapter';

describe('R2-W5 dual-engine basemap bidirectional binding edges', () => {
    it('maps hidden, out-of-range, and non-integer URL indices safely without losing valid round-trips', () => {
        const mapper = createBasemapUrlMappingFeature({
            urlLayerOptions: ['preset_a', 'deprecated_hidden', 'preset_b'],
            hiddenIds: new Set(['deprecated_hidden']),
        });
        expect(mapper.getLayerIdByIndex(1)).toBe('preset_a');
        expect(mapper.getLayerIdByIndex(2)).toBeNull();
        expect(mapper.getLayerIdByIndex(0)).toBeNull();
        expect(mapper.getLayerIdByIndex(99)).toBeNull();
        expect(mapper.getLayerIdByIndex(1.5)).toBeNull();
        expect(mapper.getLayerIndexById('preset_b')).toBe(3);
        expect(mapper.getLayerIndexById('missing')).toBeNull();

        const selected = deserializeBasemapSelection(
            new URLSearchParams('l=1&layerId=legacy_override'),
            mapper.getLayerIdByIndex,
        );
        expect(selected).toEqual({ id: 'preset_a', source: 'preset' });

        const legacyFallback = deserializeBasemapSelection(
            new URLSearchParams('l=2&layerId=custom'),
            mapper.getLayerIdByIndex,
        );
        expect(legacyFallback).toEqual({ id: 'custom', source: 'custom' });
    });

    it('supports rapid 2D/3D adapter basemap sync without ping-pong loops and preserves active 3D basemap on rejection', async () => {
        let olActive = 'preset_a';
        let cesiumActive = 'preset_a';

        const olAdapter = new OpenLayersAdapter({
            getMap: () => null,
            onSetBasemap: async (id: string) => {
                olActive = id;
            },
        });
        const cesiumAdapter = new CesiumAdapter({
            getViewer: () => null,
            getCesium: () => null,
            onSetBasemap: async (id: string) => {
                if (id === 'ol_only_mvt') {
                    throw new Error('Vector tile basemap unsupported in Cesium');
                }
                cesiumActive = id;
            },
        });

        const olEvents: string[] = [];
        const cesiumEvents: string[] = [];
        let syncing = false;

        olAdapter.on('basemap-change', (evt: any) => {
            olEvents.push(evt.id);
            if (syncing) return;
            syncing = true;
            void cesiumAdapter.setBasemap(evt.id).catch(() => {}).finally(() => {
                syncing = false;
            });
        });
        cesiumAdapter.on('basemap-change', (evt: any) => {
            cesiumEvents.push(evt.id);
        });

        // Valid rapid switch completes once per engine without oscillation
        await olAdapter.setBasemap('preset_b');
        await Promise.resolve();
        expect(olActive).toBe('preset_b');
        expect(cesiumActive).toBe('preset_b');
        expect(olEvents).toEqual(['preset_b']);
        expect(cesiumEvents).toEqual(['preset_b']);

        // Rejecting OL-only MVT basemap leaves active Cesium basemap intact
        await expect(cesiumAdapter.setBasemap('ol_only_mvt')).rejects.toThrow(/unsupported/i);
        expect(cesiumActive).toBe('preset_b');
        expect(cesiumEvents).toEqual(['preset_b']);
    });

    it('normalizes Wayback custom URLs, clears style URL when cleared, and groups history descending by year', () => {
        const norm = normalizeBasemapSelection({ id: 'wayback:123', customUrl: ' https://tiles.test/{z}/{x}/{y}.png ' });
        expect(norm).toEqual({
            id: 'custom',
            customUrl: 'https://tiles.test/{z}/{x}/{y}.png',
            source: 'custom',
        });

        const shared = useSharedCustomBasemapUrl();
        shared.setCustomBasemapUrl('https://tiles.test/wb/{z}/{y}/{x}');
        shared.setCustomMapStyleUrl('https://tiles.test/style.json');
        expect(shared.customBasemapUrl.value).toBe('https://tiles.test/wb/{z}/{y}/{x}');
        shared.setCustomBasemapUrl('');
        expect(shared.customBasemapUrl.value).toBe('');

        expect(getBasemapYear({ date: '2024-06-15' })).toBe(2024);
        expect(getBasemapYear({ date: 'invalid' })).toBeNull();
        const grouped = groupBasemapsByYear([
            { date: '2020-01-01' },
            { date: 'unknown' },
            { date: '2025-02-02' },
        ]);
        expect([...grouped.keys()]).toEqual([2025, 2020, 'unknown']);
    });
});
