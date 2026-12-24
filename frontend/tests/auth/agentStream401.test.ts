import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getAuthToken: vi.fn(() => 'current-token'),
    getBackendBearerToken: vi.fn(() => 'current-token'),
    getOrCreateGuestDeviceId: vi.fn(() => 'device-1'),
    getPresenceClientId: vi.fn(() => 'presence-1'),
    markSessionExpired: vi.fn(),
    getGuestToken: vi.fn(() => ''),
}));

vi.mock('../../src/api/backend/client', () => ({
    default: { defaults: { baseURL: 'https://api.example.test' }, get: vi.fn(), post: vi.fn() },
}));
vi.mock('@common/user/services/auth', () => ({
    getAuthToken: mocks.getAuthToken,
    getBackendBearerToken: mocks.getBackendBearerToken,
    getOrCreateGuestDeviceId: mocks.getOrCreateGuestDeviceId,
    getPresenceClientId: mocks.getPresenceClientId,
    markSessionExpired: mocks.markSessionExpired,
    readShareModeFromUrl: () => false,
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: mocks.getGuestToken,
}));
vi.mock('../../src/config/publicRuntime', () => ({ AGENT_REQUEST_TIMEOUT_MS: 1000 }));

import { defaultProxyChatStream } from '../../src/api/backend/agent';

function mockFetchError(status: number, body: any) {
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
            ok: false,
            status,
            body: null,
            json: async () => body,
        })),
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthToken.mockReturnValue('current-token');
    mocks.getBackendBearerToken.mockReturnValue('current-token');
    mocks.getGuestToken.mockReturnValue('');
});

afterEach(() => vi.unstubAllGlobals());

describe('agent streaming 401 handling', () => {
    it('triggers the unified session-expired flow on SESSION_EXPIRED', async () => {
        mockFetchError(401, { detail: { code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' } });

        const error: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);

        expect(error.status).toBe(401);
        expect(error.detailCode).toBe('SESSION_EXPIRED');
        expect(error.isSessionExpired).toBe(true);
        expect(error.message).toBe('会话过期，请重新登陆');
        expect(mocks.markSessionExpired).toHaveBeenCalledTimes(1);
    });

    it('does not clear the session on a plain 401 credential error', async () => {
        mockFetchError(401, { detail: '账号或密码错误' });

        const error: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);

        expect(error.status).toBe(401);
        expect(error.isSessionExpired).toBeUndefined();
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });

    it('skips markSessionExpired when the failing request carried a stale token', async () => {
        mocks.getBackendBearerToken
            .mockReturnValueOnce('stale-token')
            .mockReturnValue('fresh-token');
        mocks.getAuthToken.mockReturnValue('fresh-token');
        mockFetchError(401, { detail: { code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' } });

        const error: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });

    it('skips markSessionExpired when a stale guest stream 401 arrives after user login', async () => {
        mocks.getBackendBearerToken.mockReturnValue('');
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('guest-token-1');
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                // 请求发出后用户已登录，但旧 guestToken 仍在存储中
                mocks.getBackendBearerToken.mockReturnValue('fresh-user-token');
                mocks.getAuthToken.mockReturnValue('fresh-user-token');
                return {
                    ok: false,
                    status: 401,
                    body: null,
                    json: async () => ({
                        detail: { code: 'SESSION_EXPIRED', message: '会话过期，请重新登陆' },
                    }),
                };
            }),
        );

        const error: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);

        expect(error.isSessionExpired).toBe(true);
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });

    it('keeps the guest-insufficient code without clearing the session', async () => {
        mockFetchError(401, { detail: { code: 'GUEST_TOKEN_REQUIRED', message: '请先获取访客身份或登录' } });

        const error: any = await defaultProxyChatStream({ message: 'hi' }).catch((e: any) => e);

        expect(error.detailCode).toBe('GUEST_TOKEN_REQUIRED');
        expect(mocks.markSessionExpired).not.toHaveBeenCalled();
    });
});
