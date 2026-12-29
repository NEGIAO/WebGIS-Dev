import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const messageWarning = vi.fn();

vi.mock('@/config/publicRuntime', () => ({
    backendUrl: (path: string) => `https://api.example.test${path}`,
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ warning: messageWarning }),
}));
vi.mock('../../src/domains/common/app/useLocale', () => ({
    translate: (key: string, params?: Record<string, string>) =>
        `${key}:${params?.latest ?? ''}:${params?.current ?? ''}`,
    loadLocaleMessages: vi.fn(async () => {}),
}));

import {
    checkAppVersionStale,
    compareVersionTuples,
    parseVersionTuple,
} from '../../src/domains/common/app/useAppVersionCheck';

describe('版本串解析与数字分段比较', () => {
    beforeEach(() => {
        messageWarning.mockReset();
        const store = new Map<string, string>();
        vi.stubGlobal('__APP_VERSION__', 'V3.7.18');
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
            setItem: (key: string, val: string) => {
                store.set(key, String(val));
            },
            removeItem: (key: string) => {
                store.delete(key);
            },
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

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

    it('使用原生 fetch 检测过期版本且不依赖 @/api/backend/client', async () => {
        const src = readFileSync(
            resolve(process.cwd(), 'src/domains/common/app/useAppVersionCheck.ts'),
            'utf-8',
        );
        expect(src).not.toContain('@/api/backend/runtime');
        expect(src).not.toContain('@/api/backend/client');

        const fetchMock = vi.fn().mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: { version: 'V3.7.20' } }),
        });
        vi.stubGlobal('fetch', fetchMock);

        await checkAppVersionStale();
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.example.test/api/config/public',
            expect.objectContaining({ method: 'GET', credentials: 'omit' }),
        );
        expect(messageWarning).toHaveBeenCalledTimes(1);

        // 同一标签会话内相同远端版本只提醒一次
        fetchMock.mockResolvedValueOnce({
            ok: true,
            json: async () => ({ data: { version: 'V3.7.20' } }),
        });
        await checkAppVersionStale();
        expect(messageWarning).toHaveBeenCalledTimes(1);
    });

    it('远端非 200 或网络/AbortError 异常时静默降级不抛错', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockRejectedValueOnce(new Error('network down'))
            .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(checkAppVersionStale()).resolves.toBeUndefined();
        await expect(checkAppVersionStale()).resolves.toBeUndefined();
        await expect(checkAppVersionStale()).resolves.toBeUndefined();
        expect(messageWarning).not.toHaveBeenCalled();
    });
});
