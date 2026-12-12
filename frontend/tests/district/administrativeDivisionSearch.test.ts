import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createDebouncedDistrictSearch,
    parseDistrictCoordinateQuery,
    type DistrictSearchState,
} from '../../src/domains/ol/components/administrativeDivisionSearch';

describe('行政区划坐标查询输入', () => {
    it('解析 lng,lat 和空格分隔的经纬度', () => {
        expect(parseDistrictCoordinateQuery('121.4737, 31.2304')).toEqual({ lng: 121.4737, lat: 31.2304 });
        expect(parseDistrictCoordinateQuery('-73.9 40.7')).toEqual({ lng: -73.9, lat: 40.7 });
        expect(parseDistrictCoordinateQuery('121.4，31.2')).toEqual({ lng: 121.4, lat: 31.2 });
    });

    it('忽略名称、adcode、格式错误和越界坐标', () => {
        expect(parseDistrictCoordinateQuery('南京市')).toBeNull();
        expect(parseDistrictCoordinateQuery('310000')).toBeNull();
        expect(parseDistrictCoordinateQuery('181,31')).toBeNull();
        expect(parseDistrictCoordinateQuery('121,91')).toBeNull();
        expect(parseDistrictCoordinateQuery('121,31,9')).toBeNull();
    });
});

describe('行政区划跨级搜索调度', () => {
    afterEach(() => vi.useRealTimers());

    it('防抖期间只为最后一个关键词发出请求', async () => {
        vi.useFakeTimers();
        const search = vi.fn(async (keyword: string) => [{ name: keyword }]);
        const states: DistrictSearchState<{ name: string }>[] = [];
        const controller = createDebouncedDistrictSearch(search, (state) => states.push(state), 250);

        controller.schedule('南京');
        controller.schedule('南京市');
        await vi.advanceTimersByTimeAsync(250);

        expect(search).toHaveBeenCalledTimes(1);
        expect(search).toHaveBeenCalledWith('南京市', expect.any(AbortSignal));
        expect(states.at(-1)).toEqual({ results: [{ name: '南京市' }], loading: false, error: '' });
    });

    it('新关键词会中止旧请求，旧请求即使迟到也不能覆盖新结果', async () => {
        vi.useFakeTimers();
        let resolveOld!: (value: { name: string }[]) => void;
        let oldSignal: AbortSignal | undefined;
        const search = vi.fn((keyword: string, signal: AbortSignal) => {
            if (keyword === '旧结果') {
                oldSignal = signal;
                return new Promise<{ name: string }[]>((resolve) => {
                    resolveOld = resolve;
                });
            }
            return Promise.resolve([{ name: keyword }]);
        });
        const states: DistrictSearchState<{ name: string }>[] = [];
        const controller = createDebouncedDistrictSearch(search, (state) => states.push(state), 0);

        controller.schedule('旧结果');
        await vi.advanceTimersByTimeAsync(0);
        controller.schedule('新结果');
        expect(oldSignal?.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        resolveOld([{ name: '旧结果' }]);
        await Promise.resolve();

        expect(states.at(-1)).toEqual({ results: [{ name: '新结果' }], loading: false, error: '' });
    });

    it('短查询清空状态且不会请求服务端', async () => {
        vi.useFakeTimers();
        const search = vi.fn(async () => []);
        const states: DistrictSearchState<never>[] = [];
        const controller = createDebouncedDistrictSearch(search, (state) => states.push(state));

        controller.schedule('南京');
        controller.schedule('南');
        await vi.advanceTimersByTimeAsync(500);

        expect(search).not.toHaveBeenCalled();
        expect(states.at(-1)).toEqual({ results: [], loading: false, error: '' });
    });
});
