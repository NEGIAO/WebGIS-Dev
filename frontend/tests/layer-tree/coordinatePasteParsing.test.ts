/**
 * 坐标粘贴解析回归（V3.7.43 新增 parseCoordinatePairText 复审修复）
 *
 * 覆盖常见复制格式：纯数值、带标签/JSON、半球字母、度分秒（含中文方位前缀空白分隔）。
 * 重点回归：前一坐标的正则不得吞掉后一坐标的中文/字母方位前缀（否则西经被丢成正数）。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', () => ({ translate: (key: string) => key }));

import { parseCoordinatePairText } from '../../src/domains/common/map-view/coordinateInputHandler';

describe('parseCoordinatePairText', () => {
    it('parses plain, swapped and labelled pairs', () => {
        expect(parseCoordinatePairText('116.397128, 39.916527')).toMatchObject({ lng: 116.397128, lat: 39.916527 });
        expect(parseCoordinatePairText('39.916527, 116.397128')).toMatchObject({ lng: 116.397128, lat: 39.916527, swapped: true });
        expect(parseCoordinatePairText('{"lng":116.397128,"lat":39.916527}')).toMatchObject({ lng: 116.397128, lat: 39.916527 });
        expect(parseCoordinatePairText('经度：116.39 纬度：39.91')).toMatchObject({ lng: 116.39, lat: 39.91 });
        expect(parseCoordinatePairText('纬度：39.91 经度：116.39')).toMatchObject({ lng: 116.39, lat: 39.91 });
    });

    it('parses hemisphere letters and DMS in either order', () => {
        expect(parseCoordinatePairText('116.39°E 39.91°N')).toMatchObject({ lng: 116.39, lat: 39.91 });
        expect(parseCoordinatePairText('N39.916527 E116.397128')).toMatchObject({ lng: 116.397128, lat: 39.916527 });
        expect(parseCoordinatePairText('116°23\'49.66"E, 39°54\'59.50"N')).toMatchObject({ lng: 116.397128, lat: 39.916528 });
        expect(parseCoordinatePairText('39°54\'59.50"N, 116°23\'49.66"E')).toMatchObject({ lng: 116.397128, lat: 39.916528, swapped: true });
    });

    it('keeps the leading hemisphere of the second DMS coordinate when separated by whitespace', () => {
        expect(parseCoordinatePairText('北纬39°54\'59.50" 西经73°59\'00.00"')).toMatchObject({
            lng: -73.983333,
            lat: 39.916528,
        });
        expect(parseCoordinatePairText('北纬39°54\'59.50" 东经116°23\'49.66"')).toMatchObject({
            lng: 116.397128,
            lat: 39.916528,
        });
    });

    it('detects explicit CRS hints without treating them as hemisphere tokens', () => {
        expect(parseCoordinatePairText('GCJ-02 116.39,39.91')).toMatchObject({ lng: 116.39, lat: 39.91, crsType: 'gcj02' });
        expect(parseCoordinatePairText('WGS84 116.39 39.91')).toMatchObject({ lng: 116.39, lat: 39.91, crsType: 'wgs84' });
        expect(parseCoordinatePairText('EPSG:4326 116.39,39.91')).toMatchObject({ lng: 116.39, lat: 39.91, crsType: 'wgs84' });
    });

    it('returns null for single values and out-of-range pairs', () => {
        expect(parseCoordinatePairText('116.39')).toBeNull();
        expect(parseCoordinatePairText('')).toBeNull();
        expect(parseCoordinatePairText('200, 39')).toBeNull();
        expect(parseCoordinatePairText('116, 95')).toBeNull();
    });
});
