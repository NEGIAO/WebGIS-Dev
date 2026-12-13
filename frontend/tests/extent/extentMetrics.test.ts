import { describe, expect, it } from 'vitest';
import {
    computeExtentMetrics,
    formatExtentKm,
    trimExtentNumber,
} from '../../src/domains/common/data-import/utils/extentMetrics';

/**
 * 范围度量回归。
 *
 * 背景：下载面板的「跨度 + 约多少 km + 比例缩略框」是用户判断「这块范围多大」的
 * 主要依据，现抽成纯函数供二三维选择器共用。数值错一位小数或缩略框比例算反，
 * 用户在界面上很难察觉，因此逐项锁住。
 */

describe('computeExtentMetrics', () => {
    it('按中心纬度做经度收缩修正', () => {
        // 赤道附近：1° 经度约 111.32km，1° 纬度约 110.574km
        const equator = computeExtentMetrics([0, 0, 1, 1]);
        expect(equator.valid).toBe(true);
        expect(equator.widthKm).toBeCloseTo(111.32, 1);
        expect(equator.heightKm).toBeCloseTo(110.574, 1);

        // 60°N：cos(60°)=0.5，经度向应减半
        const high = computeExtentMetrics([0, 59.5, 1, 60.5]);
        expect(high.widthKm).toBeCloseTo(111.32 * Math.cos((60 * Math.PI) / 180), 1);
        expect(high.heightKm).toBeCloseTo(110.574, 1);
    });

    it('跨度直接取差值（度）', () => {
        const result = computeExtentMetrics([113.9, 34.8, 113.9163, 34.8084]);
        expect(result.dxDeg).toBeCloseTo(0.0163, 6);
        expect(result.dyDeg).toBeCloseTo(0.0084, 6);
    });

    it('缩略框按真实宽高比缩放且不超出最大框', () => {
        const wide = computeExtentMetrics([0, 0, 4, 1]);
        expect(wide.previewWidthPx).toBeGreaterThan(wide.previewHeightPx);
        expect(wide.previewWidthPx).toBeLessThanOrEqual(44);
        expect(wide.previewHeightPx).toBeLessThanOrEqual(28);

        const tall = computeExtentMetrics([0, 0, 1, 4]);
        expect(tall.previewHeightPx).toBeGreaterThan(tall.previewWidthPx);
        expect(tall.previewHeightPx).toBeLessThanOrEqual(28);
    });

    it('极扁范围不退化成一条线（最小边兜底）', () => {
        const result = computeExtentMetrics([0, 0, 10, 0.0001]);
        expect(result.previewWidthPx).toBeGreaterThanOrEqual(4);
        expect(result.previewHeightPx).toBeGreaterThanOrEqual(4);
    });

    it('无效输入返回 valid=false 且尺寸归零', () => {
        expect(computeExtentMetrics(null).valid).toBe(false);
        expect(computeExtentMetrics(undefined).valid).toBe(false);
        expect(computeExtentMetrics([]).valid).toBe(false);
        expect(computeExtentMetrics([0, 0, 0, 0]).valid).toBe(false);
        expect(computeExtentMetrics([1, 1, 0, 0]).valid).toBe(false);
        expect(computeExtentMetrics([0, 0, NaN, 1]).valid).toBe(false);
        expect(computeExtentMetrics([0, 0, 1, 1]).widthKm).toBeGreaterThan(0);
        expect(computeExtentMetrics(null).widthKm).toBe(0);
    });
});

describe('trimExtentNumber / formatExtentKm', () => {
    it('跨度最多 4 位小数并去尾随 0', () => {
        expect(trimExtentNumber(0.0163)).toBe('0.0163');
        expect(trimExtentNumber(0.01630)).toBe('0.0163');
        expect(trimExtentNumber(1)).toBe('1');
        expect(trimExtentNumber(Number.NaN)).toBe('—');
    });

    it('km 按量级取不同精度', () => {
        expect(formatExtentKm(0.934)).toBe('0.93');
        expect(formatExtentKm(1.49)).toBe('1.49');
        expect(formatExtentKm(12.34)).toBe('12.3');
        expect(formatExtentKm(123.4)).toBe('123');
        expect(formatExtentKm(Number.NaN)).toBe('—');
    });
});
