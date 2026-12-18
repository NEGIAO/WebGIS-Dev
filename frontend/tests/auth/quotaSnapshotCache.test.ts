import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    apiGet: vi.fn(),
    clearAuthSession: vi.fn(),
    setAuthSession: vi.fn(),
    syncUserRoleToUrl: vi.fn(),
    resetValidation: vi.fn(),
}));

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }),
}));
vi.mock('@common/app/useLocale', () => ({ translate: (key: string) => key }));
vi.mock('../../src/api/backend/client', () => ({ default: { get: mocks.apiGet } }));
vi.mock('@common/user/services/auth', () => ({
    clearAuthSession: mocks.clearAuthSession,
    setAuthSession: mocks.setAuthSession,
    syncUserRoleToUrl: mocks.syncUserRoleToUrl,
}));
vi.mock('@common/user/stores/useAuthStore', () => ({
    useAuthStore: () => ({ user: null, resetValidation: mocks.resetValidation }),
}));

import {
    clearCachedQuotaSnapshot,
    getCachedQuotaSnapshot,
    getQuotaSnapshotGeneration,
    setCachedQuotaSnapshot,
} from '../../src/api/quotaNotice';
import { fetchQuotaSnapshot } from '../../src/api/quotaGuard';
import { commitLoginSession, resetAuthSessionState } from '../../src/domains/common/user/services/sessionCommit';

beforeEach(() => {
    vi.clearAllMocks();
    clearCachedQuotaSnapshot();
});

describe('quota snapshot cache invalidation', () => {
    it('clears the cached snapshot when a login session is committed', () => {
        setCachedQuotaSnapshot({ limit: 100, used: 100, remaining: 0, role: 'guest' });
        expect(getCachedQuotaSnapshot()).not.toBeNull();

        commitLoginSession('token-1', { username: 'alice', role: 'registered' });

        expect(getCachedQuotaSnapshot()).toBeNull();
        expect(mocks.setAuthSession).toHaveBeenCalledWith({
            token: 'token-1',
            user: { username: 'alice', role: 'registered' },
        });
    });

    it('clears the cached snapshot when the auth session is reset', () => {
        setCachedQuotaSnapshot({ limit: 1000, used: 1000, remaining: 0, role: 'registered' });

        resetAuthSessionState();

        expect(getCachedQuotaSnapshot()).toBeNull();
        expect(mocks.clearAuthSession).toHaveBeenCalled();
    });

    it('re-fetches /api/auth/me after the cache is cleared', async () => {
        setCachedQuotaSnapshot({ limit: 100, used: 100, remaining: 0, role: 'guest' });
        clearCachedQuotaSnapshot();
        mocks.apiGet.mockResolvedValueOnce({
            user: { role: 'registered' },
            quota: { limit: 1000, used: 1, remaining: 999 },
        });

        const snapshot = await fetchQuotaSnapshot();

        expect(snapshot?.remaining).toBe(999);
        expect(snapshot?.role).toBe('registered');
        expect(mocks.apiGet).toHaveBeenCalledTimes(1);
    });

    it('discards a late 402 snapshot written with a stale generation', () => {
        const generationAtRequest = getQuotaSnapshotGeneration();

        // 身份切换：登录提交时清空快照并递增代际
        clearCachedQuotaSnapshot();

        // 迟到的游客 402 快照带着请求发出时的代际写回，必须被丢弃
        setCachedQuotaSnapshot(
            { limit: 100, used: 100, remaining: 0, role: 'guest', can_upgrade: true },
            generationAtRequest,
        );

        expect(getCachedQuotaSnapshot()).toBeNull();
    });

    it('accepts a 402 snapshot when the generation is still current', () => {
        const generationAtRequest = getQuotaSnapshotGeneration();

        setCachedQuotaSnapshot(
            { limit: 1000, used: 500, remaining: 500, role: 'registered' },
            generationAtRequest,
        );

        expect(getCachedQuotaSnapshot()?.role).toBe('registered');
    });

    it('discards an in-flight pre-login response after the cache is cleared', async () => {
        let resolveOld!: (value: any) => void;
        mocks.apiGet.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));

        const oldRequest = fetchQuotaSnapshot(true);
        clearCachedQuotaSnapshot();
        resolveOld({ user: { role: 'guest' }, quota: { limit: 100, used: 99, remaining: 1 } });

        expect(await oldRequest).toBeNull();
        expect(getCachedQuotaSnapshot()).toBeNull();
    });

    it('starts a fresh request for a new generation instead of reusing stale inflight', async () => {
        let resolveOld!: (value: any) => void;
        mocks.apiGet.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
        const oldRequest = fetchQuotaSnapshot(true);

        clearCachedQuotaSnapshot();
        mocks.apiGet.mockResolvedValueOnce({
            user: { role: 'registered' },
            quota: { limit: 1000, used: 10, remaining: 990 },
        });
        const newRequest = fetchQuotaSnapshot(true);

        expect(mocks.apiGet).toHaveBeenCalledTimes(2);
        resolveOld({ user: { role: 'guest' }, quota: { limit: 100, used: 99, remaining: 1 } });

        expect(await oldRequest).toBeNull();
        const fresh = await newRequest;
        expect(fresh?.remaining).toBe(990);
        expect(getCachedQuotaSnapshot()?.remaining).toBe(990);
    });
});
