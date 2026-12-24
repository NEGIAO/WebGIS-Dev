import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

type RecoveryModule = typeof import('../../src/utils/chunkLoadRecovery');

function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
            map.set(key, value);
        },
    };
}

function chunkError(message = 'Failed to fetch dynamically imported module: https://webgis.negiao.cn/assets/RegisterView-CL6_0Bws.js') {
    return new TypeError(message);
}

/** 模拟整页重载后的新页面实例：模块级 reloadRequested 归零，sessionStorage 跨重载保留 */
async function loadFreshModule(): Promise<RecoveryModule> {
    vi.resetModules();
    return import('../../src/utils/chunkLoadRecovery');
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('isChunkLoadError', () => {
    it('recognizes dynamic-import failures across browsers and Vite CSS preload failures', async () => {
        const { isChunkLoadError } = await loadFreshModule();
        expect(isChunkLoadError(chunkError())).toBe(true);
        expect(isChunkLoadError(chunkError('error loading dynamically imported module'))).toBe(true);
        expect(isChunkLoadError(chunkError('Importing a module script failed.'))).toBe(true);
        expect(isChunkLoadError(chunkError('Unable to preload CSS for /assets/x.css'))).toBe(true);
        expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 12 failed' })).toBe(true);
        expect(isChunkLoadError(new Error('boom'))).toBe(false);
        expect(isChunkLoadError(null)).toBe(false);
        expect(isChunkLoadError(undefined)).toBe(false);
    });
});

describe('recoverFromChunkLoadError', () => {
    it('skips non-chunk errors without touching the guard or reloading', async () => {
        const { recoverFromChunkLoadError } = await loadFreshModule();
        const storage = createMemoryStorage();
        const reload = vi.fn();
        const result = recoverFromChunkLoadError(new Error('unrelated'), {
            storage,
            reload,
            now: () => 1_000,
            isOnline: () => true,
        });
        expect(result).toBe('skipped');
        expect(reload).not.toHaveBeenCalled();
        expect(storage.getItem('webgis:chunk-recovery-at')).toBeNull();
    });

    it('skips offline failures without consuming the guard window', async () => {
        const { recoverFromChunkLoadError } = await loadFreshModule();
        const storage = createMemoryStorage();
        const reload = vi.fn();
        const result = recoverFromChunkLoadError(chunkError(), {
            storage,
            reload,
            now: () => 1_000,
            isOnline: () => false,
        });
        expect(result).toBe('skipped');
        expect(reload).not.toHaveBeenCalled();
        expect(storage.getItem('webgis:chunk-recovery-at')).toBeNull();
    });

    it('blocks when the guard storage is unavailable', async () => {
        const { recoverFromChunkLoadError } = await loadFreshModule();
        const reload = vi.fn();
        const result = recoverFromChunkLoadError(chunkError(), {
            storage: null,
            reload,
            now: () => 1_000,
            isOnline: () => true,
        });
        expect(result).toBe('blocked');
        expect(reload).not.toHaveBeenCalled();
    });

    it('reloads once per page instance and ignores concurrent chunk errors', async () => {
        const { recoverFromChunkLoadError, CHUNK_RECOVERY_GUARD_WINDOW_MS } = await loadFreshModule();
        const storage = createMemoryStorage();
        const reload = vi.fn();
        const options = { storage, reload, now: () => 1_000, isOnline: () => true };

        expect(recoverFromChunkLoadError(chunkError(), { ...options, targetPath: '/register' })).toBe('reloaded');
        expect(reload).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledWith('/register');
        expect(storage.getItem('webgis:chunk-recovery-at')).toBe('1000');

        // 同一页面生命周期内（同一导航的 preloadError + router.onError）只重载一次
        expect(recoverFromChunkLoadError(chunkError(), { ...options, targetPath: '/register' })).toBe('skipped');
        expect(reload).toHaveBeenCalledTimes(1);

        // 重载后的新页面实例：窗口期内再次失败 → blocked（不循环刷新）
        const fresh = await loadFreshModule();
        const blockedReload = vi.fn();
        const blocked = fresh.recoverFromChunkLoadError(chunkError(), {
            storage,
            reload: blockedReload,
            now: () => 1_000 + CHUNK_RECOVERY_GUARD_WINDOW_MS - 1,
            isOnline: () => true,
        });
        expect(blocked).toBe('blocked');
        expect(blockedReload).not.toHaveBeenCalled();

        // 窗口过期后允许再次尝试恢复
        const fresh2 = await loadFreshModule();
        const secondReload = vi.fn();
        const second = fresh2.recoverFromChunkLoadError(chunkError(), {
            storage,
            reload: secondReload,
            now: () => 1_000 + CHUNK_RECOVERY_GUARD_WINDOW_MS,
            isOnline: () => true,
        });
        expect(second).toBe('reloaded');
        expect(secondReload).toHaveBeenCalledTimes(1);
    });

    it('default reload writes the target route into the hash before reloading', async () => {
        const { recoverFromChunkLoadError } = await loadFreshModule();
        const location = {
            href: 'https://webgis.negiao.cn/?v=3.7.48#/',
            reload: vi.fn(),
        };
        const history = { state: { back: null }, replaceState: vi.fn() };
        const storage = createMemoryStorage();
        vi.stubGlobal('window', { location, history });

        const result = recoverFromChunkLoadError(chunkError(), {
            storage,
            targetPath: '/register?redirect=%2Fhome',
            now: () => 1_000,
            isOnline: () => true,
        });
        expect(result).toBe('reloaded');
        expect(history.replaceState).toHaveBeenCalledWith(
            { back: null },
            '',
            'https://webgis.negiao.cn/?v=3.7.48#/register?redirect=%2Fhome',
        );
        expect(location.reload).toHaveBeenCalledTimes(1);
    });

    it('default reload ignores unsafe target paths but still reloads', async () => {
        const { recoverFromChunkLoadError } = await loadFreshModule();
        const location = { href: 'https://webgis.negiao.cn/#/', reload: vi.fn() };
        const history = { state: null, replaceState: vi.fn() };
        vi.stubGlobal('window', { location, history });

        const result = recoverFromChunkLoadError(chunkError(), {
            storage: createMemoryStorage(),
            targetPath: '//evil.example/x',
            now: () => 1_000,
            isOnline: () => true,
        });
        expect(result).toBe('reloaded');
        expect(history.replaceState).not.toHaveBeenCalled();
        expect(location.reload).toHaveBeenCalledTimes(1);
    });
});

describe('installChunkLoadRecovery', () => {
    it('reloads on vite:preloadError and removes the listener on uninstall', async () => {
        const { installChunkLoadRecovery } = await loadFreshModule();
        const win = new EventTarget();
        vi.stubGlobal('window', win);
        const router = { onError: vi.fn(() => () => {}) } as unknown as Router;
        const reload = vi.fn();
        const uninstall = installChunkLoadRecovery(router, {
            storage: createMemoryStorage(),
            reload,
            now: () => 1_000,
            isOnline: () => true,
        });

        const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), {
            payload: chunkError(),
        });
        win.dispatchEvent(event);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledWith(undefined);

        uninstall();
        win.dispatchEvent(
            Object.assign(new Event('vite:preloadError'), { payload: chunkError() }),
        );
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads on router.onError with the failed navigation target and reports blocked recoveries', async () => {
        const { installChunkLoadRecovery } = await loadFreshModule();
        const win = new EventTarget();
        vi.stubGlobal('window', win);
        const storage = createMemoryStorage();
        const reload = vi.fn();
        const onBlocked = vi.fn();
        let errorHandler: ((error: unknown, to: { fullPath: string }) => void) | null = null;
        const router = {
            onError: vi.fn((handler: (error: unknown, to: { fullPath: string }) => void) => {
                errorHandler = handler;
                return () => {
                    errorHandler = null;
                };
            }),
        } as unknown as Router;

        installChunkLoadRecovery(router, {
            storage,
            reload,
            now: () => 1_000,
            isOnline: () => true,
            onBlocked,
        });

        // 非分片错误不重载、不提示，但仍输出到控制台（保持原有可见性）
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        errorHandler!(new Error('guard failed'), { fullPath: '/home' });
        expect(reload).not.toHaveBeenCalled();
        expect(onBlocked).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalledTimes(1);
        consoleError.mockRestore();

        // 分片错误 → 带着目标路由整页重载
        errorHandler!(chunkError(), { fullPath: '/register?redirect=%2Fhome' });
        expect(reload).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledWith('/register?redirect=%2Fhome');

        // 重载后的新页面实例在保护窗口内再次失败 → 不重载，提示强制刷新
        const fresh = await loadFreshModule();
        let freshHandler: ((error: unknown, to: { fullPath: string }) => void) | null = null;
        const freshRouter = {
            onError: vi.fn((handler: (error: unknown, to: { fullPath: string }) => void) => {
                freshHandler = handler;
                return () => {
                    freshHandler = null;
                };
            }),
        } as unknown as Router;
        const freshReload = vi.fn();
        const freshBlocked = vi.fn();
        fresh.installChunkLoadRecovery(freshRouter, {
            storage,
            reload: freshReload,
            now: () => 1_000 + 5_000,
            isOnline: () => true,
            onBlocked: freshBlocked,
        });
        freshHandler!(chunkError(), { fullPath: '/register' });
        expect(freshReload).not.toHaveBeenCalled();
        expect(freshBlocked).toHaveBeenCalledTimes(1);
    });

    it('recovers real vue-router navigation failures for lazy route components', async () => {
        const { installChunkLoadRecovery } = await loadFreshModule();
        vi.stubGlobal('window', new EventTarget());
        const router = createRouter({
            history: createMemoryHistory(),
            routes: [
                { path: '/', component: { template: '<div />' } },
                {
                    path: '/broken',
                    component: () => Promise.reject(chunkError()),
                },
            ],
        });
        const reload = vi.fn();
        installChunkLoadRecovery(router, {
            storage: createMemoryStorage(),
            reload,
            now: () => 1_000,
            isOnline: () => true,
        });

        await expect(router.push('/broken')).rejects.toThrow('Failed to fetch dynamically imported module');
        expect(reload).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledWith('/broken');
    });
});

describe('useViewTransitionNavigation chunk failure handling', () => {
    it('does not retry router.push on chunk errors and does not reject', async () => {
        vi.resetModules();
        const { useViewTransitionNavigation } = await import(
            '../../src/app/composables/useViewTransitionNavigation'
        );
        const push = vi.fn().mockRejectedValue(chunkError());
        const router = {
            push,
            currentRoute: { value: { path: '/' } },
        } as unknown as Router;
        const goRegister = useViewTransitionNavigation(router, { ready: () => false });

        await expect(goRegister('/register')).resolves.toBeUndefined();
        expect(push).toHaveBeenCalledTimes(1);
        expect(push).toHaveBeenCalledWith('/register');
    });

    it('still retries non-chunk transition failures without surfacing unhandled rejections', async () => {
        vi.resetModules();
        const { useViewTransitionNavigation } = await import(
            '../../src/app/composables/useViewTransitionNavigation'
        );
        const push = vi
            .fn()
            .mockRejectedValueOnce(new Error('transition aborted'))
            .mockResolvedValueOnce(undefined);
        const router = {
            push,
            currentRoute: { value: { path: '/' } },
        } as unknown as Router;
        const goRegister = useViewTransitionNavigation(router, { ready: () => false });

        await expect(goRegister('/register')).resolves.toBeUndefined();
        expect(push).toHaveBeenCalledTimes(2);
    });
});
