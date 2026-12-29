import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as historicalApi from '../../src/api/backend/historicalImagery';
import { resolveWaybackTileUrl } from '../../src/api/backend/historicalImagery';
import { selectWaybackRelease } from '../../src/domains/common/basemap/waybackDateMatch';
import { useWaybackCatalog } from '../../src/domains/common/basemap/useWaybackCatalog';

beforeEach(() => {
    vi.restoreAllMocks();
});

/**
 * Wayback 目录瓦片模板字段契约：
 * 后端以 tile_url_template 为规范字段（占位符顺序 {z}/{y}/{x}），
 * xyz_url 仅作旧消费方兼容别名；前端统一经 resolveWaybackTileUrl 读取。
 */
describe('resolveWaybackTileUrl', () => {
    it('优先使用规范字段 tile_url_template', () => {
        expect(
            resolveWaybackTileUrl({
                id: 'esri-wayback-18',
                tile_url_template: 'https://example.test/tile/18/{z}/{y}/{x}',
                xyz_url: 'https://legacy.test/tile/18/{z}/{y}/{x}',
            }),
        ).toBe('https://example.test/tile/18/{z}/{y}/{x}');
    });

    it('缺失规范字段时回退旧 xyz_url 别名并去除首尾空白', () => {
        expect(
            resolveWaybackTileUrl({
                id: 'esri-wayback-18',
                xyz_url: '  https://legacy.test/tile/18/{z}/{y}/{x}  ',
            }),
        ).toBe('https://legacy.test/tile/18/{z}/{y}/{x}');
    });

    it('空值或空字段返回空字符串', () => {
        expect(resolveWaybackTileUrl(null)).toBe('');
        expect(resolveWaybackTileUrl(undefined)).toBe('');
        expect(resolveWaybackTileUrl({ id: 'esri-wayback-18' })).toBe('');
    });
});

describe('selectWaybackRelease', () => {
    const layers = [
        { id: 'esri-wayback-30', layer_id: '30', date: '2025-06-10' },
        { id: 'esri-wayback-20', layer_id: '20', date: '2025-06-01' },
        { id: 'esri-wayback-10', layer_id: '10', date: '2025-06-20' },
    ];

    it('supports on_or_before, on_or_after, exact and closest tie-break', () => {
        expect(selectWaybackRelease(layers)?.layer_id).toBe('10');
        expect(selectWaybackRelease(layers, { targetDate: '2025-06-10', policy: 'exact' })?.layer_id).toBe('30');
        expect(selectWaybackRelease(layers, { targetDate: '2025-06-05', policy: 'on_or_before' })?.layer_id).toBe('20');
        expect(selectWaybackRelease(layers, { targetDate: '2025-06-05', policy: 'on_or_after' })?.layer_id).toBe('30');
        // 2025-06-15 距离 06-10 与 06-20 等距（5 天），closest 优先较早版本 06-10
        expect(selectWaybackRelease(layers, { targetDate: '2025-06-15', policy: 'closest' })?.layer_id).toBe('30');
        expect(selectWaybackRelease(layers, { targetDate: '2025-06-15', policy: 'closest', maxDiffDays: 2 })).toBeNull();
    });
});

describe('useWaybackCatalog change filter', () => {
    it('filters dynamicEntries to changed releases and restores all on clear', async () => {
        vi.spyOn(historicalApi, 'apiGetHistoricalImageryLayers').mockResolvedValue({
            layers: [
                { id: 'esri-wayback-100', layer_id: '100', date: '2025-06-01', tile_url_template: 'https://t/100/{z}/{y}/{x}' },
                { id: 'esri-wayback-90', layer_id: '90', date: '2025-05-01', tile_url_template: 'https://t/90/{z}/{y}/{x}' },
            ],
        });
        vi.spyOn(historicalApi, 'apiGetWaybackViewportChanges').mockResolvedValue({
            z: 12,
            total_tiles: 4,
            sampled_tiles: 4,
            total_releases: 2,
            changed_count: 1,
            mode: 'block',
            changes: [{
                id: 'esri-wayback-90',
                layer_id: '90',
                release_num: 90,
                date: '2025-05-01',
                tile_url_template: 'https://t/90/{z}/{y}/{x}',
                tile_scheme: 'zyx',
                coverage_ratio: 0.75,
            }],
        });

        const catalog = useWaybackCatalog();
        await catalog.load();
        expect(catalog.dynamicEntries.value).toHaveLength(2);

        const ok = await catalog.applyViewChangeFilter([116.38, 39.9, 116.42, 39.93], 12);
        expect(ok).toBe(true);
        expect(catalog.changeFilterActive.value).toBe(true);
        expect(catalog.dynamicEntries.value).toHaveLength(1);
        expect(catalog.dynamicEntries.value[0].label).toContain('75%');

        catalog.clearChangeFilter();
        expect(catalog.changeFilterActive.value).toBe(false);
        expect(catalog.dynamicEntries.value).toHaveLength(2);
    });

    it('aborts in-flight filter and ignores stale response after clearChangeFilter', async () => {
        vi.spyOn(historicalApi, 'apiGetHistoricalImageryLayers').mockResolvedValue({
            layers: [
                { id: 'esri-wayback-100', layer_id: '100', date: '2025-06-01', tile_url_template: 'https://t/100/{z}/{y}/{x}' },
                { id: 'esri-wayback-90', layer_id: '90', date: '2025-05-01', tile_url_template: 'https://t/90/{z}/{y}/{x}' },
            ],
        });
        let capturedSignal: AbortSignal | undefined;
        let resolvePending!: (val: historicalApi.WaybackViewportChangesResponse) => void;
        vi.spyOn(historicalApi, 'apiGetWaybackViewportChanges').mockImplementation((_params, options) => {
            capturedSignal = options?.signal;
            return new Promise((resolve) => {
                resolvePending = resolve;
            });
        });

        const catalog = useWaybackCatalog();
        await catalog.load();

        const pending = catalog.applyViewChangeFilter([116.38, 39.9, 116.42, 39.93], 12);
        await Promise.resolve();
        expect(catalog.changeFilterLoading.value).toBe(true);

        catalog.clearChangeFilter();
        expect(capturedSignal?.aborted).toBe(true);
        expect(catalog.changeFilterLoading.value).toBe(false);

        resolvePending({
            z: 12,
            total_tiles: 4,
            sampled_tiles: 4,
            total_releases: 2,
            changed_count: 1,
            mode: 'block',
            changes: [{
                id: 'esri-wayback-90',
                layer_id: '90',
                release_num: 90,
                date: '2025-05-01',
                tile_url_template: 'https://t/90/{z}/{y}/{x}',
                tile_scheme: 'zyx',
                coverage_ratio: 0.75,
            }],
        });
        expect(await pending).toBe(false);
        expect(catalog.changeFilterActive.value).toBe(false);
        expect(catalog.dynamicEntries.value).toHaveLength(2);
    });
});
