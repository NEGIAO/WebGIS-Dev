/**
 * 接口错误提示本地化（V3.7.43 修复「英文界面弹中文 toast」）
 *
 * 覆盖点：
 * - 英文界面下，已知后端结构化错误码（如游客访问账号级接口的 ACCOUNT_REQUIRED）
 *   用 core 文案替换服务端中文原文，拼接模板不再写死中文全角逗号；
 * - 未登记的错误码 / 纯字符串 detail 保留服务端原文；
 * - 中文界面行为不变；
 * - 无响应（网络异常）的客户端文案跟随界面语言。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    markSessionExpired: vi.fn(),
    getAuthToken: vi.fn(() => 'guest-token'),
    getBackendBearerToken: vi.fn(() => 'guest-token'),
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
vi.mock('@common/user/services/guestTokenStore', () => ({ getGuestToken: mocks.getGuestToken }));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ error: mocks.showError, warning: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../src/config/publicRuntime', () => ({
    BACKEND_BASE_URL: 'https://api.example.test',
    BACKEND_REQUEST_TIMEOUT_MS: 1000,
}));
vi.mock('../../src/api/quotaNotice', () => ({
    notifyQuotaExhausted: vi.fn(),
    setCachedQuotaSnapshot: vi.fn(),
    getQuotaSnapshotGeneration: vi.fn(() => 7),
}));

import backendAPI from '../../src/api/backend/client';
import { setLocaleLanguage } from '../../src/domains/common/app/useLocale';

function respondWith(status: number, data: unknown) {
    backendAPI.defaults.adapter = async (config: any) => {
        const error: any = new Error(`Request failed with status code ${status}`);
        error.isAxiosError = true;
        error.config = config;
        error.response = { status, statusText: '', headers: {}, config, data };
        return Promise.reject(error);
    };
}

function failWithoutResponse() {
    backendAPI.defaults.adapter = async (config: any) => {
        const error: any = new Error('Network Error');
        error.isAxiosError = true;
        error.config = config;
        error.request = {};
        return Promise.reject(error);
    };
}

const GUEST_403 = { detail: { code: 'ACCOUNT_REQUIRED', message: '该功能需要注册账号后使用' } };

beforeEach(() => {
    vi.clearAllMocks();
    mocks.showError.mockReset();
});

describe('backend client error toasts follow the UI language', () => {
    it('localizes a known structured code in the English UI (guest hitting an account endpoint)', async () => {
        setLocaleLanguage('en-US');
        respondWith(403, GUEST_403);

        await expect(backendAPI.post('/api/auth/preferences', { language: 'en-US' })).rejects.toMatchObject({
            status: 403,
            detailCode: 'ACCOUNT_REQUIRED',
            message: 'This feature requires a registered account',
            statusText: 'Access denied',
        });
        expect(mocks.showError).toHaveBeenCalledWith('403 — This feature requires a registered account', { duration: 6000 });
    });

    it('keeps the server text in the Chinese UI', async () => {
        setLocaleLanguage('zh-CN');
        respondWith(403, GUEST_403);

        await expect(backendAPI.post('/api/auth/preferences', { language: 'zh-CN' })).rejects.toMatchObject({
            message: '该功能需要注册账号后使用',
            statusText: '访问被拒绝',
        });
        expect(mocks.showError).toHaveBeenCalledWith('403，该功能需要注册账号后使用', { duration: 6000 });
    });

    it('keeps the server text for unknown codes and plain-string details', async () => {
        setLocaleLanguage('en-US');
        respondWith(403, { detail: { code: 'SOME_OTHER_CODE', message: '服务端自定义说明' } });
        await expect(backendAPI.get('/api/x')).rejects.toMatchObject({ message: '服务端自定义说明' });
        expect(mocks.showError).toHaveBeenLastCalledWith('403 — 服务端自定义说明', { duration: 6000 });

        respondWith(403, { detail: 'Forbidden' });
        await expect(backendAPI.get('/api/y')).rejects.toMatchObject({ message: 'Forbidden' });
        expect(mocks.showError).toHaveBeenLastCalledWith('403 — Forbidden', { duration: 6000 });
    });

    it('falls back to a localized status description when the body has no detail', async () => {
        setLocaleLanguage('en-US');
        respondWith(500, {});
        await expect(backendAPI.get('/api/z')).rejects.toMatchObject({ message: 'Internal server error [/api/z]' });
        expect(mocks.showError).toHaveBeenLastCalledWith('Internal server error [/api/z]', { duration: 6000 });
    });

    it('localizes network failures and stays silent when the caller opts out', async () => {
        setLocaleLanguage('en-US');
        failWithoutResponse();
        await expect(backendAPI.get('/api/net')).rejects.toMatchObject({ message: 'Network error, please check your connection' });
        expect(mocks.showError).toHaveBeenLastCalledWith('Network error, please check your connection', { duration: 6000 });

        mocks.showError.mockClear();
        await expect(backendAPI.get('/api/net', { silent: true })).rejects.toBeTruthy();
        expect(mocks.showError).not.toHaveBeenCalled();
    });
});
