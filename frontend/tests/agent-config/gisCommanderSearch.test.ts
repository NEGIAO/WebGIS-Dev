import { describe, expect, it, vi } from 'vitest';
import {
    createSearchAndZoomHandler,
    isNearbyIntent,
    stripNearbyWords,
} from '@common/command-bus/gisCommanderSearch';

vi.mock('@/api/index', () => ({
    apiAddressGeocode: vi.fn(async () => ({ data: null })),
    apiReverseGeocodeWithFallback: vi.fn(async () => ({ data: { city: '开封市' } })),
}));
vi.mock('@/api/locationSearch', () => ({
    fetchLocationResultsByService: vi.fn(async () => ({ items: [] })),
    searchWithAmapAround: vi.fn(async () => ({
        items: [{ lon: 114.31, lat: 34.82, display_name: '校门口餐馆', name: '餐馆' }],
    })),
    searchWithNominatim: vi.fn(async () => ({ items: [] })),
}));

describe('R2-W3 gisCommanderSearch helpers', () => {
    it('identifies and strips nearby intent words', () => {
        expect(isNearbyIntent('搜索附近的餐馆')).toBe(true);
        expect(isNearbyIntent('河南大学')).toBe(false);
        expect(stripNearbyWords('搜索附近的餐馆')).toBe('餐馆');
    });

    it('rejects empty query and locates nearby POI using map center', async () => {
        const execute = vi.fn(async () => ({ success: true }));
        const addSearchResultLayer = vi.fn(async () => ({ success: true, layerName: '搜索结果' }));
        const searchAndZoom = createSearchAndZoomHandler({
            getMapContext: () => ({ center: { lng: 114.3, lat: 34.8 } }),
            execute,
            addSearchResultLayer,
        });

        const empty = await searchAndZoom({ query: '   ' });
        expect(empty.success).toBe(false);
        expect(empty.code).toBe('INVALID_ARGUMENT');

        const found = await searchAndZoom({ query: '搜索附近的餐馆', engine: 'amap' });
        expect(found.success).toBe(true);
        expect(found.location).toMatchObject({ lng: 114.31, lat: 34.82, provider: 'amap-around' });
        expect(execute).toHaveBeenCalledWith('setViewCenter', expect.objectContaining({ lng: 114.31, lat: 34.82 }));
    });
});
