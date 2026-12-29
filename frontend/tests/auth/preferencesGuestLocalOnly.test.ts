/**
 * 游客与登录账号偏好同步契约（2026-12-29：移除游客偏好 403 限制）
 *
 * 后端 POST /api/auth/preferences 已对游客开放：
 * - 有效登录会话与游客会话（Bearer 或 X-Guest-Token）均同步远端偏好；
 * - 未登录（无任何 token）或历史占位 token 保持纯本机存储，不发远端请求；
 * - 应急游客离线模式下游客保持本地存储，避免后端离线时阻塞。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
    apiAuthGetPreferences: vi.fn(),
    apiAuthUpdatePreferences: vi.fn(),
    setLocaleLanguage: vi.fn(),
    getAuthToken: vi.fn(() => 'guest-token'),
    getAuthUser: vi.fn(() => ({ role: 'guest', username: 'guest_2771' }) as any),
    getGuestToken: vi.fn(() => ''),
}));

vi.mock('@/api/backend/auth', () => ({
    apiAuthGetPreferences: mocks.apiAuthGetPreferences,
    apiAuthUpdatePreferences: mocks.apiAuthUpdatePreferences,
}));
vi.mock('@/config/publicRuntime', () => ({
    EMERGENCY_GUEST_MODE: false,
}));
vi.mock('@common/app/useLocale', () => ({
    normalizeLocaleLanguage: (value: unknown) => (String(value || '').toLowerCase() === 'en-us' ? 'en-US' : 'zh-CN'),
    setLocaleLanguage: mocks.setLocaleLanguage,
    loadLocaleMessages: vi.fn(async () => {}),
    detectSystemLanguage: () => 'zh-CN',
}));
vi.mock('@common/user/services/auth', () => ({
    getAuthToken: mocks.getAuthToken,
    getAuthUser: mocks.getAuthUser,
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: mocks.getGuestToken,
}));

import {
    USER_PREFERENCE_BASEMAP_KEY,
    USER_PREFERENCE_LANGUAGE_KEY,
    canSyncPreferencesRemotely,
    useUserPreferencesStore,
} from '../../src/domains/common/user/stores/useUserPreferencesStore';

function createMemoryStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

let storage: ReturnType<typeof createMemoryStorage>;

beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiAuthGetPreferences.mockResolvedValue({
        preferences: { default_basemap: '', language: 'zh-CN', unit_system: 'metric', preferred_agent_model: '' },
    });
    mocks.apiAuthUpdatePreferences.mockResolvedValue({});
    mocks.getAuthToken.mockReturnValue('guest-token');
    mocks.getAuthUser.mockReturnValue({ role: 'guest', username: 'guest_2771' });
    mocks.getGuestToken.mockReturnValue('');
    storage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage: storage });
    setActivePinia(createPinia());
});

function seedLocalPreferences() {
    storage.setItem(
        'webgis_user_preferences_cache',
        JSON.stringify({
            default_basemap: 'imagery_amap_preset',
            language: 'en-US',
            unit_system: 'imperial',
            preferred_agent_model: 'gpt-x',
        }),
    );
    storage.setItem(USER_PREFERENCE_LANGUAGE_KEY, 'en-US');
    storage.setItem(USER_PREFERENCE_BASEMAP_KEY, 'imagery_amap_preset');
}

describe('canSyncPreferencesRemotely', () => {
    it('is true for guests (bearer or X-Guest-Token), registered users, and admins; false when signed out or legacy placeholder', () => {
        // 游客 Bearer token
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'visitor' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: 'guest_abc' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: '' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: null });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'admin', guest_uid: '' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'admin' });
        expect(canSyncPreferencesRemotely()).toBe(true);

        // 分享模式 X-Guest-Token（无 authToken）
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('gt1_signed_token');
        mocks.getAuthUser.mockReturnValue({ role: 'guest', guest_uid: 'guest_abc' });
        expect(canSyncPreferencesRemotely()).toBe(true);

        // 历史占位 token（无 guestToken）
        mocks.getGuestToken.mockReturnValue('');
        mocks.getAuthToken.mockReturnValue('guest_123456_device');
        mocks.getAuthUser.mockReturnValue({ role: 'guest' });
        expect(canSyncPreferencesRemotely()).toBe(false);

        // 未登录（无任何凭证）
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('');
        mocks.getAuthUser.mockReturnValue(null);
        expect(canSyncPreferencesRemotely()).toBe(false);
    });
});

describe('active guest preferences sync with backend', () => {
    it('loads remote preferences and silently writes local language back for guest sessions', async () => {
        seedLocalPreferences();
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('gt1_signed_token');
        const store = useUserPreferencesStore();

        const loaded = await store.loadPreferences({ force: true });

        expect(mocks.apiAuthGetPreferences).toHaveBeenCalledTimes(1);
        expect(mocks.apiAuthUpdatePreferences).toHaveBeenCalledWith({ language: 'en-US' }, { silent: true });
        expect(loaded.language).toBe('en-US');
    });

    it('saves preferences through the remote endpoint for guest sessions', async () => {
        const store = useUserPreferencesStore();
        await store.loadPreferences({ force: true });

        await store.savePreferences({ unit_system: 'imperial', default_basemap: 'tdt' });

        expect(mocks.apiAuthUpdatePreferences).toHaveBeenCalledWith({
            unit_system: 'imperial',
            default_basemap: 'tdt',
        });
    });

    it('keeps signed-out preferences local without hitting the backend', async () => {
        mocks.getAuthToken.mockReturnValue('');
        mocks.getGuestToken.mockReturnValue('');
        mocks.getAuthUser.mockReturnValue(null);
        seedLocalPreferences();
        const store = useUserPreferencesStore();

        await store.loadPreferences({ force: true });
        await expect(store.savePreferences({ unit_system: 'metric' })).resolves.toMatchObject({
            unit_system: 'metric',
        });

        expect(mocks.apiAuthGetPreferences).not.toHaveBeenCalled();
        expect(mocks.apiAuthUpdatePreferences).not.toHaveBeenCalled();
    });
});

describe('account preferences keep syncing', () => {
    beforeEach(() => {
        mocks.getAuthToken.mockReturnValue('account-token');
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: '' });
    });

    it('loads remote preferences and writes the local language back silently', async () => {
        seedLocalPreferences();
        const store = useUserPreferencesStore();

        await store.loadPreferences({ force: true });

        expect(mocks.apiAuthGetPreferences).toHaveBeenCalledTimes(1);
        expect(mocks.apiAuthUpdatePreferences).toHaveBeenCalledWith({ language: 'en-US' }, { silent: true });
        expect(store.preferences.language).toBe('en-US');
    });

    it('saves through the remote endpoint', async () => {
        const store = useUserPreferencesStore();
        await store.loadPreferences({ force: true });

        await store.savePreferences({ unit_system: 'imperial' });

        expect(mocks.apiAuthUpdatePreferences).toHaveBeenCalledWith({ unit_system: 'imperial' });
    });
});
