import { describe, expect, it } from 'vitest';
import {
    formatCoordinate,
    isValidCoordinate,
    normalizeCoordinate,
    parseCoordinate,
} from '../../src/domains/common/map-view/coordinateFormatter';

/**
 * 坐标格式往返与越界拒绝回归。
 *
 * 背景：format_1/format_2 只输出绝对值且无方向后缀，西/南半球坐标显示后复制再粘贴会跳到东/北半球；
 * parseCoordinate 对越界纬度静默接受，normalizeCoordinate 把 |lat|>90 镜像成另一个有效地点。
 * 本测试锁定「显示即规范、解析不折叠」的用户可见契约。
 */
describe('coordinateFormatter 符号往返', () => {
    it('format_1/format_2 保留西经南纬符号且无方向后缀', () => {
        expect(formatCoordinate(-73.9854, -40.7128, 'format_1', 4)).toBe('-73.9854, -40.7128');
        expect(formatCoordinate(-73.9854, -40.7128, 'format_2', 4)).toBe('-40.7128, -73.9854');
        // 东/北半球仍不带正号，保持既有视觉习惯
        expect(formatCoordinate(114.3024, 34.8146, 'format_1', 4)).toBe('114.3024, 34.8146');
        expect(formatCoordinate(114.3024, 34.8146, 'format_2', 4)).toBe('34.8146, 114.3024');
    });

    it('format_1/format_2 默认 6 位小数复制后按同格式解析可往返', () => {
        const cases = [
            { lng: -73.985432, lat: -40.712834, formatId: 'format_1' },
            { lng: -73.985432, lat: -40.712834, formatId: 'format_2' },
            { lng: 151.2093, lat: -33.8688, formatId: 'format_1' },
            { lng: 151.2093, lat: -33.8688, formatId: 'format_2' },
        ];

        for (const { lng, lat, formatId } of cases) {
            const text = formatCoordinate(lng, lat, formatId, 6);
            expect(parseCoordinate(text, formatId)).toEqual({ lng, lat });
        }
    });

    it('带方向的 format_3/format_4 解析不丢精度（数值不被再次除 3600）', () => {
        expect(parseCoordinate('116.397451E, 39.909236N')).toEqual({ lng: 116.397451, lat: 39.909236 });
        expect(parseCoordinate('73.985400W, 40.712800S')).toEqual({ lng: -73.9854, lat: -40.7128 });
        expect(parseCoordinate('40.712800S, 73.985400W')).toEqual({ lng: -73.9854, lat: -40.7128 });
    });

    it('支持前缀方向与混合格式（如 W122.4, -33.9），不静默丢掉 W/S 符号', () => {
        expect(parseCoordinate('W122.4, -33.9')).toEqual({ lng: -122.4, lat: -33.9 });
        expect(parseCoordinate('W122.4, S33.9')).toEqual({ lng: -122.4, lat: -33.9 });
        expect(parseCoordinate('N34.8146, E114.3024')).toEqual({ lng: 114.3024, lat: 34.8146 });
        expect(parseCoordinate('-33.9, W122.4')).toEqual({ lng: -122.4, lat: -33.9 });
        expect(parseCoordinate('E114°18\'08.64", N34°48\'52.56"')).toEqual({
            lng: parseCoordinate('114°18\'08.64"E, 34°48\'52.56"N')?.lng,
            lat: parseCoordinate('114°18\'08.64"E, 34°48\'52.56"N')?.lat,
        });
        // 含方向字母但不合法时直接返回 null，不再回落纯十进制丢方向
        expect(parseCoordinate('W-122.4, -33.9')).toBeNull();
        expect(parseCoordinate('W122.4, E10.0')).toBeNull();
    });
});

describe('坐标范围校验', () => {
    it('format_1/format_2 显式格式下越界纬度/经度返回 null 而不是静默接受', () => {
        // format_1 经度在前：第二项为纬度，|lat|>90 越界
        expect(parseCoordinate('30, 120', 'format_1')).toBeNull();
        expect(parseCoordinate('30, -120', 'format_1')).toBeNull();
        // 经度越界
        expect(parseCoordinate('181, 30', 'format_1')).toBeNull();
        expect(parseCoordinate('-181, 30', 'format_1')).toBeNull();
        // format_2 纬度在前：第一项为纬度，|lat|>90 越界
        expect(parseCoordinate('120, 30', 'format_2')).toBeNull();
        expect(parseCoordinate('-120, 30', 'format_2')).toBeNull();
        expect(parseCoordinate('30, 181', 'format_2')).toBeNull();
    });

    it('无格式提示时越界纬度不被误判为经度', () => {
        expect(parseCoordinate('100, 120')).toBeNull();
        expect(parseCoordinate('30, 200')).toBeNull();
    });

    it('normalizeCoordinate 不再把 |lat|>90 镜像折叠为另一个地点', () => {
        expect(normalizeCoordinate(120, 100)).toBeNull();
        expect(normalizeCoordinate(0, -91)).toBeNull();
        // 经度越界同样拒绝，不再循环移位（静默改位置）
        expect(normalizeCoordinate(181, 30)).toBeNull();
        expect(normalizeCoordinate(-181, 30)).toBeNull();
        // 合法值原样通过
        expect(normalizeCoordinate(-73.5, -40.2)).toEqual({ lng: -73.5, lat: -40.2 });
    });

    it('isValidCoordinate 是 normalizeCoordinate 接受性的前置契约', () => {
        expect(isValidCoordinate(180, 90)).toBe(true);
        expect(isValidCoordinate(-180, -90)).toBe(true);
        expect(isValidCoordinate(0, 90.0001)).toBe(false);
        expect(isValidCoordinate(180.0001, 0)).toBe(false);
    });
});
