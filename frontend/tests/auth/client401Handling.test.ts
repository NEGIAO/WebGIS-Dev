import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    markSessionExpired: vi.fn(),
    getAuthToken: vi.fn(() => 'current-token'),
    getBackendBearerToken: vi.fn(() => 'current-token'),
    getOrCreateGuestDeviceId: vi.fn(() => 'device-1'),
    getPresenceClientId: vi.fn(() => 'presence-1'),
    readShareModeFromUrl: vi.fn(() => false),
    getGuestToken: vi.fn(() => ''),
    showError: vi.fn(),
}));

vi.mock('@common/user/services/auth', () => ({
    markSessionExpired: mocks.markSessionExpired,
    getAuthToken: mocks.getAuthToken,
    getBackendBearerToken: mocks.getBackendBearerToken,
    getOrCreateGuestDeviceId: mocks.getOrCreateGuestDeviceId,
    getPresenceClientId: mocks.getPresenceClientId,
    readShareModeFromUrl: mocks.readShareModeFromUrl,
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: mocks.getGuestToken,
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ error: mocks.showError, warning: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../src/config/publicRuntime', () => ({
    BACKEND_BASE_URL: 'https://api.example.test',
    BACKEND_REQUEST_TIMEOUT_MS: 1000,
}));
const quotaMocks = vi.hoisted(() => ({
    notifyQuotaExhausted: vi.fn(),
    setCachedQuotaSnapshot: vi.fn(),
    getQuotaSnapshotGeneration: vi.fn(() => 7),
}));
vi.mock('../../src/api/quotaNotice', () => quotaMocks);

import backendAPI from '../../src/api/backend/client';

function simulate401(detail: unknown) {
    backendAPI.defaults.adapter = async (config: any) => {
        const error: any = new Error('Request failed with status code 401');
        error.isAxiosError = true;
        error.config = config;
        error.response = {
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            config,
            data: { detail },
        };
        return Promise.reject(error);
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthToken.mockReturnValue('current-token');
    mocks.getBackendBearerToken.mockReturnValue('current-token');
    mocks.getGuestToken.mockReturnValue('');
});

describe('backendAPI 401 handling', () => {
    it('does not wipe the session on plain wrong-password 401', async () => {
        simulate401('账号或密码错误');

        const error: any = await backendAPI.post('/api/auth/login', {}).catch((e: any) => e);

        expect(error.status).toBe(401);
        expect(error.isCredentialError).toBe(true);
        expect(error.isSessionExpired).toBeUndefined();
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
        // 调用方（登录表单）自行提示错误，拦截器不重复弹全局 toast
        expect(mocks.showError).not.toHaveBeenCalled();
    });

    it('marks the session expired on structured SESSION_EXPIRED with current token', async () => {
        simulate401({ code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' });

        const error: any = await backendAPI.get('/api/auth/me').catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).toHaveBeenCalledTimes(1);
    });

    it('marks the session expired on structured SESSION_ERROR', async () => {
        simulate401({ code: 'SESSION_ERROR', message: '会话验证失败，请重新登录' });

        const error: any = await backendAPI.get('/api/auth/me').catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).toHaveBeenCalledTimes(1);
    });

    it('skips markSessionExpired when the 401 belongs to a stale token', async () => {
        mocks.getBackendBearerToken
            .mockReturnValueOnce('stale-token')
            .mockReturnValue('fresh-token');
        mocks.getAuthToken.mockReturnValue('fresh-token');
        simulate401({ code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' });

        const error: any = await backendAPI.get('/api/auth/me').catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });

    it('skips markSessionExpired when a stale guest 401 returns after logging into a user account', async () => {
        mocks.getBackendBearerToken.mockReturnValue('');
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('guest-token-1');
        backendAPI.defaults.adapter = async (config: any) => {
            // 请求发出后、响应到达前用户已登录（localStorage 中的 guestToken 尚未清除）
            mocks.getBackendBearerToken.mockReturnValue('fresh-user-token');
            mocks.getAuthToken.mockReturnValue('fresh-user-token');
            const error: any = new Error('Request failed with status code 401');
            error.isAxiosError = true;
            error.config = config;
            error.response = {
                status: 401,
                statusText: 'Unauthorized',
                headers: {},
                config,
                data: { detail: { code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' } },
            };
            return Promise.reject(error);
        };

        const error: any = await backendAPI.get('/api/auth/me').catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });

    it('marks the session expired when a current guest token gets SESSION_EXPIRED', async () => {
        mocks.getBackendBearerToken.mockReturnValue('');
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('guest-token-1');
        simulate401({ code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' });

        const error: any = await backendAPI.get('/api/auth/me').catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).toHaveBeenCalledTimes(1);
    });

    it('passes the request-time quota generation into the 402 snapshot write', async () => {
        backendAPI.defaults.adapter = async (config: any) => {
            const error: any = new Error('Request failed with status code 402');
            error.isAxiosError = true;
            error.config = config;
            error.response = {
                status: 402,
                statusText: 'Payment Required',
                headers: {},
                config,
                data: {
                    detail: {
                        code: 'QUOTA_EXCEEDED',
                        message: '额度已用完',
                        limit: 100,
                        used: 100,
                        remaining: 0,
                        role: 'guest',
                        can_upgrade: true,
                    },
                },
            };
            return Promise.reject(error);
        };

        await backendAPI.get('/api/search').catch(() => undefined);

        expect(quotaMocks.getQuotaSnapshotGeneration).toHaveBeenCalled();
        expect(quotaMocks.setCachedQuotaSnapshot).toHaveBeenCalledWith(
            expect.objectContaining({ role: 'guest', remaining: 0 }),
            7,
        );
    });

    it('treats GUEST_TOKEN_REQUIRED as guest-insufficient without clearing session', async () => {
        simulate401({ code: 'GUEST_TOKEN_REQUIRED', message: '请先获取访客身份或登录' });

        const error: any = await backendAPI.get('/api/v1/spatial/analysis').catch((e: any) => e);

        expect(error.isGuestInsufficient).toBe(true);
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
        expect(mocks.showError).toHaveBeenCalledTimes(1);
    });
});
