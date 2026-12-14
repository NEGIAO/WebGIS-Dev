import type { Cesium3DTileset } from 'cesium';

type TilesetCacheBudget = Required<Pick<Cesium3DTileset.ConstructorOptions, 'cacheBytes' | 'maximumCacheOverflowBytes'>>;
type TilesetBudgetProfile = 'standard' | 'photorealistic';

const MEBIBYTE = 1024 * 1024;

/**
 * Named Cesium 1.146 tileset cache profiles. These are Cesium's estimated tile-cache
 * LOD budgets, not a hard limit for all GPU, terrain, imagery, or application memory.
 */
export const CESIUM_TILESET_CACHE_PROFILES: Readonly<Record<TilesetBudgetProfile, Readonly<TilesetCacheBudget>>> = Object.freeze({
    /** Preserve Cesium 1.146 defaults so centralization alone does not reduce detail. */
    standard: Object.freeze({ cacheBytes: 512 * MEBIBYTE, maximumCacheOverflowBytes: 512 * MEBIBYTE }),
    /** Preserve the existing Google Photorealistic cache allowance as an explicit profile. */
    photorealistic: Object.freeze({ cacheBytes: 1536 * MEBIBYTE, maximumCacheOverflowBytes: 512 * MEBIBYTE }),
});

/**
 * Terrain Globe's tileCacheSize is a tile-count setting (unlike tileset byte budgets).
 * Existing SSE/cache values are retained and named here to prevent profile drift.
 */
export const CESIUM_TERRAIN_SCENE_PROFILES = Object.freeze({
    standard: Object.freeze({ maximumScreenSpaceError: 2, tileCacheSize: 100 }),
    arcgisWorld: Object.freeze({
        settledMaximumScreenSpaceError: 3,
        movingMaximumScreenSpaceError: 6,
        tileCacheSize: 1000,
    }),
});

/** Accept finite non-negative Cesium cache values; invalid input falls back to the named profile. */
export function resolveCesiumTilesetCacheBudget(
    overrides: Partial<TilesetCacheBudget> | undefined,
    profile: TilesetBudgetProfile = 'standard',
): TilesetCacheBudget {
    const defaults = CESIUM_TILESET_CACHE_PROFILES[profile];
    const resolve = (candidate: unknown, fallback: number): number =>
        typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0 ? candidate : fallback;

    return {
        cacheBytes: resolve(overrides?.cacheBytes, defaults.cacheBytes),
        maximumCacheOverflowBytes: resolve(overrides?.maximumCacheOverflowBytes, defaults.maximumCacheOverflowBytes),
    };
}

/**
 * Apply a named 3D Tiles cache profile while preserving all caller options that Cesium accepts.
 * The obsolete maximumMemoryUsage field is intentionally removed; Cesium 1.146 uses byte budgets.
 */
export function withCesiumTilesetResourceBudget<T extends object>(
    options: T,
    profile: TilesetBudgetProfile = 'standard',
): Omit<T, 'maximumMemoryUsage'> & TilesetCacheBudget {
    const source = options as T & Partial<TilesetCacheBudget> & { maximumMemoryUsage?: unknown };
    const {
        maximumMemoryUsage: ignoredLegacyMemoryOption,
        cacheBytes,
        maximumCacheOverflowBytes,
        ...cesiumOptions
    } = source;
    void ignoredLegacyMemoryOption;
    return {
        ...cesiumOptions,
        ...resolveCesiumTilesetCacheBudget({ cacheBytes, maximumCacheOverflowBytes }, profile),
    } as Omit<T, 'maximumMemoryUsage'> & TilesetCacheBudget;
}
