import { describe, expect, it } from 'vitest';
import {
    ALL_BASEMAP_PRESETS,
} from '../../src/domains/common/basemap/definitions/basemapPresets';
import {
    HIDDEN_BASEMAP_URL_IDS,
    getBasemapIdByUrlLayerNumber,
} from '../../src/domains/common/basemap/basemapOptions';
import { createBasemapUrlMappingFeature } from '../../src/domains/common/url-state/useBasemapUrlMapping';

describe('已停用底图预设的 URL 编号占位', () => {
    it('占位编号解析为 null，让双引擎回退默认底图', () => {
        const index = ALL_BASEMAP_PRESETS.findIndex((preset) => preset.hidden === true);
        expect(index).toBeGreaterThanOrEqual(0);

        const hiddenId = ALL_BASEMAP_PRESETS[index].id;
        expect(HIDDEN_BASEMAP_URL_IDS.has(hiddenId)).toBe(true);
        expect(getBasemapIdByUrlLayerNumber(index + 1)).toBeNull();

        const mapping = createBasemapUrlMappingFeature({
            urlLayerOptions: ALL_BASEMAP_PRESETS.map((preset) => preset.id),
        });
        expect(mapping.getLayerIdByIndex(index + 1)).toBeNull();
    });

    it('正常预设编号仍可解析', () => {
        const index = ALL_BASEMAP_PRESETS.findIndex((preset) => preset.hidden !== true);
        const expectedId = ALL_BASEMAP_PRESETS[index].id;
        expect(getBasemapIdByUrlLayerNumber(index + 1)).toBe(expectedId);

        const mapping = createBasemapUrlMappingFeature({
            urlLayerOptions: ALL_BASEMAP_PRESETS.map((preset) => preset.id),
        });
        expect(mapping.getLayerIdByIndex(index + 1)).toBe(expectedId);
    });
});
