import { describe, expect, it } from 'vitest';
import { buildWmsFeatureInfoUrl } from '../../src/domains/common/basemap/wms/getFeatureInfo';

const view = {
    extent: [116.0, 39.0, 117.0, 40.0],
    width: 1000,
    height: 800,
};

describe('WMS GetFeatureInfo URL 契约', () => {
    it('1.1.1 使用 SRS 与 X/Y', () => {
        const url = new URL(buildWmsFeatureInfoUrl({
            endpoint: 'https://example.com/wms',
            layers: 'roads',
            version: '1.1.1',
            srs: 'EPSG:4326',
            queryable: true,
        }, 116.5, 39.5, view));

        expect(url.searchParams.get('REQUEST')).toBe('GetFeatureInfo');
        expect(url.searchParams.get('SRS')).toBe('EPSG:4326');
        expect(url.searchParams.has('X')).toBe(true);
        expect(url.searchParams.has('I')).toBe(false);
        expect(url.searchParams.get('QUERY_LAYERS')).toBe('roads');
    });

    it('1.3.0 使用 CRS/I/J，EPSG:4326 的 BBOX 为 lat,lon 轴序', () => {
        const url = new URL(buildWmsFeatureInfoUrl({
            endpoint: 'https://example.com/wms',
            selectedIds: ['roads', 'water'],
            version: '1.3.0',
            crs: 'EPSG:4326',
            queryable: true,
        }, 116.5, 39.5, view));

        expect(url.searchParams.get('CRS')).toBe('EPSG:4326');
        expect(url.searchParams.get('BBOX')).toBe('39,116,40,117');
        // 视图 lon 116..117 / lat 39..40，点击 (116.5,39.5)：
        // 1.3.0+4326 的 I 随纬度（39.5 → 500），J 随经度（116.5 → 400）。
        // 回归 V3.7.17：旧实现把纬度减去经度跨度，I/J 均被钳制到角落。
        expect(url.searchParams.get('I')).toBe('500');
        expect(url.searchParams.get('J')).toBe('400');
        expect(url.searchParams.has('X')).toBe(false);
        expect(url.searchParams.get('QUERY_LAYERS')).toBe('roads,water');
    });

    it('保留端点鉴权参数并覆盖同名旧 WMS 参数', () => {
        const url = new URL(buildWmsFeatureInfoUrl({
            endpoint: 'https://example.com/wms?token=abc123&REQUEST=Map&SRS=EPSG:4326',
            layers: 'roads',
            version: '1.1.1',
            srs: 'EPSG:3857',
            queryable: true,
        }, 116.5, 39.5, view));

        expect(url.searchParams.get('token')).toBe('abc123');
        expect(url.searchParams.get('REQUEST')).toBe('GetFeatureInfo');
        expect(url.searchParams.get('SRS')).toBe('EPSG:3857');
    });

    it('声明 EPSG:3857 时把度范围投影为米制 BBOX', () => {
        const url = new URL(buildWmsFeatureInfoUrl({
            endpoint: 'https://example.com/wms',
            layers: 'roads',
            version: '1.1.1',
            srs: 'EPSG:3857',
            queryable: true,
        }, 116.5, 39.5, view));

        const bbox = (url.searchParams.get('BBOX') || '').split(',').map(Number);
        expect(bbox).toHaveLength(4);
        expect(bbox[0]).toBeGreaterThan(10000000);
        expect(bbox[1]).toBeGreaterThan(4000000);
        expect(Number(url.searchParams.get('X'))).toBeGreaterThanOrEqual(0);
        expect(Number(url.searchParams.get('X'))).toBeLessThanOrEqual(1000);
    });

    it('缺少 QUERY_LAYERS 时拒绝请求', () => {
        expect(() => buildWmsFeatureInfoUrl({
            endpoint: 'https://example.com/wms',
            version: '1.1.1',
            queryable: true,
        }, 116.5, 39.5, view)).toThrow(/QUERY_LAYERS/);
    });
});
