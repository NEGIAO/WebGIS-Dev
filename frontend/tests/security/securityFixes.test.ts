import { describe, expect, it } from 'vitest';
import { mergeLocaleMessages } from '@common/app/useLocale';
import { isOpenStreetMapUrl, isOsmTileUrl } from '@common/basemap/osmTileFallback';

describe('security fixes regressions', () => {
    it('blocks prototype pollution keys when merging locale messages', () => {
        const target: Record<string, any> = { safe: { hello: 'hi' } };
        const malicious = JSON.parse(
            '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"ctorPolluted":"yes"}},"prototype":{"protoKey":"yes"},"safe":{"world":"earth"}}',
        );

        mergeLocaleMessages(target, malicious);

        expect(({} as Record<string, any>).polluted).toBeUndefined();
        expect(({} as Record<string, any>).ctorPolluted).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(target, 'prototype')).toBe(false);
        expect(target.safe).toEqual({ hello: 'hi', world: 'earth' });
    });

    it('validates OSM hosts strictly by URL hostname instead of substring matching', () => {
        expect(isOsmTileUrl('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
        expect(isOsmTileUrl('https://a.tile.openstreetmap.org/12/1/2.png')).toBe(true);
        expect(isOsmTileUrl('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
        expect(isOsmTileUrl('https://vpn.negiao.cn/proxy/tile.openstreetmap.org/12/1/2.png')).toBe(true);
        expect(isOsmTileUrl('https://vpn.negiao.cn/proxy/https://tile.openstreetmap.org/12/1/2.png')).toBe(true);
        expect(isOsmTileUrl('/proxy/tile.openstreetmap.org/12/1/2.png')).toBe(true);

        expect(isOsmTileUrl('https://evil.com/?u=tile.openstreetmap.org')).toBe(false);
        expect(isOsmTileUrl('https://tile.openstreetmap.org.evil.com/12/1/2.png')).toBe(false);
        expect(isOsmTileUrl('https://not-tile.openstreetmap.org/12/1/2.png')).toBe(false);
        expect(isOsmTileUrl('https://evil.com/tile.openstreetmap.org/12/1/2.png')).toBe(false);
        expect(isOsmTileUrl('https://vpn.negiao.cn/proxy/tile.openstreetmap.org.evil.com/12/1/2.png')).toBe(false);
        expect(isOsmTileUrl('https://vpn.negiao.cn/proxy/evil.com/?q=tile.openstreetmap.org')).toBe(false);
        expect(isOsmTileUrl('not a url')).toBe(false);

        expect(isOpenStreetMapUrl('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
        expect(isOpenStreetMapUrl('https://{a-c}.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
        expect(isOpenStreetMapUrl('https://vpn.negiao.cn/proxy/tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
        expect(isOpenStreetMapUrl('https://evil.com/openstreetmap.org/1/2/3.png')).toBe(false);
        expect(isOpenStreetMapUrl('https://openstreetmap.org.evil.com/1/2/3.png')).toBe(false);
        expect(isOpenStreetMapUrl('https://fakeopenstreetmap.org/1/2/3.png')).toBe(false);
        expect(isOpenStreetMapUrl('https://tile.openstreetmap.fr/1/2/3.png')).toBe(false);
    });
});
