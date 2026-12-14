import { describe, expect, it } from 'vitest';
import {
    CESIUM_TILESET_CACHE_PROFILES,
    resolveCesiumTilesetCacheBudget,
    withCesiumTilesetResourceBudget,
} from '../../src/domains/cesium/composables/resourceBudget';

describe('Cesium 1.146 tileset resource budgets', () => {
    it('keeps Cesium defaults and the existing photorealistic allowance as named profiles', () => {
        expect(CESIUM_TILESET_CACHE_PROFILES.standard).toEqual({
            cacheBytes: 512 * 1024 * 1024,
            maximumCacheOverflowBytes: 512 * 1024 * 1024,
        });
        expect(CESIUM_TILESET_CACHE_PROFILES.photorealistic).toEqual({
            cacheBytes: 1536 * 1024 * 1024,
            maximumCacheOverflowBytes: 512 * 1024 * 1024,
        });
    });

    it('preserves caller cache overrides and falls back per field for invalid values', () => {
        expect(resolveCesiumTilesetCacheBudget({ cacheBytes: 0, maximumCacheOverflowBytes: 256 })).toEqual({
            cacheBytes: 0,
            maximumCacheOverflowBytes: 256,
        });
        expect(resolveCesiumTilesetCacheBudget({ cacheBytes: Number.NaN, maximumCacheOverflowBytes: -1 })).toEqual(
            CESIUM_TILESET_CACHE_PROFILES.standard,
        );
    });

    it('removes the obsolete memory option but preserves all other Cesium options', () => {
        const options = withCesiumTilesetResourceBudget({
            maximumScreenSpaceError: 8,
            maximumMemoryUsage: 5120,
            cacheBytes: 1024,
            customOption: 'preserved',
        });

        expect(options).toEqual({
            maximumScreenSpaceError: 8,
            customOption: 'preserved',
            cacheBytes: 1024,
            maximumCacheOverflowBytes: 512 * 1024 * 1024,
        });
        expect(options).not.toHaveProperty('maximumMemoryUsage');
    });

    it('allows an explicit profile to be selectively overridden', () => {
        expect(withCesiumTilesetResourceBudget({ cacheBytes: 2 }, 'photorealistic')).toMatchObject({
            cacheBytes: 2,
            maximumCacheOverflowBytes: 512 * 1024 * 1024,
        });
    });
});
