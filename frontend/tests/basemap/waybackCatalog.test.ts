import { describe, expect, it } from 'vitest';
import { resolveWaybackTileUrl } from '../../src/api/backend/historicalImagery';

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
