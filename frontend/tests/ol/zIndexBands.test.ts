import { describe, expect, it } from 'vitest';
import {
    allocateBasemapZIndex,
    BASEMAP_CAPACITY,
    Z_BAND,
    Z_BASEMAP_SWIPE_OFFSET,
} from '../../src/domains/ol/layer/zIndexBands';

describe('OL layer z-index bands', () => {
    it('keeps dense basemap stacks below swipe comparison layers', () => {
        const basemaps = Array.from({ length: 80 }, (_, index) => ({
            id: `basemap-${index}`,
            visible: true,
        }));
        const allocated = allocateBasemapZIndex(basemaps, () => 'basemap');
        const values = [...allocated.values()];

        expect(BASEMAP_CAPACITY).toBe(50);
        expect(Math.max(...values)).toBeLessThan(Z_BAND.BASEMAP_SWIPE);
        expect(Math.min(...values)).toBeGreaterThanOrEqual(Z_BAND.BASEMAP);
        expect(Z_BASEMAP_SWIPE_OFFSET).toBe(Z_BAND.BASEMAP_SWIPE);
        expect(Z_BAND.BASEMAP_SWIPE + 1).toBeLessThan(Z_BAND.REMOTE_SERVICES);
        expect(Z_BAND.REMOTE_SERVICES + 49).toBeLessThan(Z_BAND.LABEL);
    });
});
