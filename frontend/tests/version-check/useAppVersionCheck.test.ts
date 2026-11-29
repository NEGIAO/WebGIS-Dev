import { describe, expect, it } from 'vitest';
import {
    compareVersionTuples,
    parseVersionTuple,
} from '../../src/domains/common/app/useAppVersionCheck';

describe('版本串解析与数字分段比较', () => {
    it('解析带 V 前缀与不带前缀的版本串', () => {
        expect(parseVersionTuple('V3.7.18')).toEqual([3, 7, 18]);
        expect(parseVersionTuple('3.7.18')).toEqual([3, 7, 18]);
        expect(parseVersionTuple(' v3.7.18 ')).toEqual([3, 7, 18]);
    });

    it('非法版本串返回 null', () => {
        expect(parseVersionTuple('V0.0.0')).toEqual([0, 0, 0]);
        expect(parseVersionTuple('V3.7')).toBeNull();
        expect(parseVersionTuple('latest')).toBeNull();
        expect(parseVersionTuple(null)).toBeNull();
    });

    it('数字分段比较：修订号 9 小于 17（字典序会误判）', () => {
        expect(compareVersionTuples([3, 7, 9], [3, 7, 17])).toBe(-1);
        expect(compareVersionTuples([3, 7, 17], [3, 7, 9])).toBe(1);
    });

    it('主/次版本号优先于修订号', () => {
        expect(compareVersionTuples([3, 7, 99], [3, 8, 0])).toBe(-1);
        expect(compareVersionTuples([4, 0, 0], [3, 99, 99])).toBe(1);
        expect(compareVersionTuples([3, 7, 18], [3, 7, 18])).toBe(0);
    });
});
