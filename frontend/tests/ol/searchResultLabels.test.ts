import { describe, expect, it, vi } from 'vitest';
import { resolvePresentation } from '../../src/domains/common/portrayal';
import { createMapSearchAndCoordinateInputFeature } from '../../src/domains/ol/search/composables/useMapSearchAndCoordinateInput';

/**
 * 搜索结果图层是「新建默认关闭标注」的性能例外：
 * 名称即检索命中目标，要素数量少且需即时可辨，故默认开启标注。
 * 本测试锁定建层点显式传入的 presentation，防止源头治理再次误伤。
 */
describe('搜索结果图层默认开启标注（性能例外）', () => {
    it('createSearchResultLayer 传入的 presentation 默认开启标注', async () => {
        const captured: any[] = [];
        const createManagedVectorLayer = vi.fn((options: any) => {
            captured.push(options);
            return 'layer_search_1';
        });

        const feature = createMapSearchAndCoordinateInputFeature({
            createManagedVectorLayer,
            message: { success: vi.fn(), warning: vi.fn() },
            onSearchPoiResolved: vi.fn(),
        });

        await feature.createSearchResultLayer({
            lng: 113.9,
            lat: 34.8,
            name: '测试搜索命中点',
            service: 'amap',
        });

        expect(captured).toHaveLength(1);
        const opts = captured[0];
        expect(opts.sourceType).toBe('search');
        expect(opts.autoLabel).toBe(true);
        // 搜索结果未显式传 labelVisible，TOC 初值由 presentation 派生，故文档须为开启。
        expect(Object.hasOwn(opts, 'labelVisible')).toBe(false);
        expect(resolvePresentation(opts.styleConfig.presentation).label.enabled).toBe(true);
    });

    it('搜索结果显式 labelField 仍生效（标注有可读文本）', async () => {
        const captured: any[] = [];
        const feature = createMapSearchAndCoordinateInputFeature({
            createManagedVectorLayer: (options: any) => {
                captured.push(options);
                return 'layer_search_2';
            },
        });

        await feature.createSearchResultLayer({ lng: 113.9, lat: 34.8, name: '名称验证点' });

        const resolved = resolvePresentation(captured[0].styleConfig.presentation);
        expect(resolved.label.field).toBe('名称');
        expect(resolved.label.enabled).toBe(true);
    });
});
