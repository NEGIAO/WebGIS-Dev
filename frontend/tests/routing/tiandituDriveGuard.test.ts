import { describe, expect, it } from 'vitest';

import {
    parseTiandituLinePoint,
    pickTiandituDriveLine,
} from '../../src/domains/ol/routing/services/tiandituDirection';

/** 天地图驾车「假成功」空结果：HTTP 200 + `<result></result>`，无 status、无 routelatlon */
const EMPTY_DRIVE_RESULT = {
    origText: '',
    destText: '',
    distanceKm: 0,
    durationSec: 0,
    durationText: '',
    routeLatLon: '',
    segments: [],
    statusCode: '',
    statusMessage: '',
};

describe('天地图驾车取线守卫（禁止静默兜底成起终点直线）', () => {
    it('上游空结果必须显式报错，而不是画起终点直线', () => {
        expect(() => pickTiandituDriveLine(EMPTY_DRIVE_RESULT, [])).toThrow(/天地图未返回路线/);
    });

    it('只有一个坐标点同样不允许兜底', () => {
        expect(() =>
            pickTiandituDriveLine({ ...EMPTY_DRIVE_RESULT, routeLatLon: '114.3,34.8' }, []),
        ).toThrow(/天地图未返回路线/);
    });

    it('上游显式错误码透出原因', () => {
        expect(() =>
            pickTiandituDriveLine(
                { ...EMPTY_DRIVE_RESULT, statusCode: '1', statusMessage: '参数错误' },
                [],
            ),
        ).toThrow(/参数错误/);
    });

    it('status 码为 0 视为正常，不误报', () => {
        const line = pickTiandituDriveLine(
            { ...EMPTY_DRIVE_RESULT, statusCode: '0', routeLatLon: '114.3,34.8;113.6,34.7' },
            [],
        );
        expect(line).toEqual([
            [114.3, 34.8],
            [113.6, 34.7],
        ]);
    });

    it('routelatlon 可用时直接使用，忽略分段几何', () => {
        const line = pickTiandituDriveLine(
            { ...EMPTY_DRIVE_RESULT, routeLatLon: '114.3,34.8;113.6,34.7' },
            [[[999, 999]]],
        );
        expect(line).toEqual([
            [114.3, 34.8],
            [113.6, 34.7],
        ]);
    });

    it('缺 routelatlon 但分段有几何时按分段拼接', () => {
        const line = pickTiandituDriveLine(EMPTY_DRIVE_RESULT, [
            [
                [114.3, 34.8],
                [114.0, 34.75],
            ],
            [
                [114.0, 34.75],
                [113.6, 34.7],
            ],
        ]);
        expect(line).toHaveLength(4);
        expect(line[0]).toEqual([114.3, 34.8]);
        expect(line[3]).toEqual([113.6, 34.7]);
    });

    it('parseTiandituLinePoint 仍兼容 lat,lng 颠倒', () => {
        expect(parseTiandituLinePoint('33.4,117.2')).toEqual([[117.2, 33.4]]);
    });
});
