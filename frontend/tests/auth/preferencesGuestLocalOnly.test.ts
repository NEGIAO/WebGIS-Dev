/**
 * 游客偏好只存本机（V3.7.43 修复「游客偏好 403」）
 *
 * 背景：游客 token 同样是 Bearer。偏好写接口 `POST /auth/preferences` 是账号级依赖
 * （游客 403 ACCOUNT_REQUIRED），读接口对游客只返回默认值。旧实现只判断「有 token」，
 * 于是游客登录后被远端默认值覆盖本机偏好、并回写语言必然 403 弹 toast。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
    apiAuthGetPreferences: vi.fn(),
    apiAuthUpdatePreferences: vi.fn(),
    setLocaleLanguage: vi.fn(),
    getAuthToken: vi.fn(() => 'guest-token'),
    getAuthUser: vi.fn(() => ({ role: 'guest', username: 'guest_2771' }) as any),
}));

vi.mock('@/api/backend/auth', () => ({
    apiAuthGetPreferences: mocks.apiAuthGetPreferences,
    apiAuthUpdatePreferences: mocks.apiAuthUpdatePreferences,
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
    it('is false for guests, legacy visitors and signed-out users, true for accounts', () => {
        expect(canSyncPreferencesRemotely()).toBe(false); // role = guest
        mocks.getAuthUser.mockReturnValue({ role: 'visitor' });
        expect(canSyncPreferencesRemotely()).toBe(false);
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: 'guest_abc' });
        expect(canSyncPreferencesRemotely()).toBe(false);
        // 后端 _public_user_payload 对普通账号返回 guest_uid: ""，不能被误判为游客
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: '' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'registered', guest_uid: null });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'admin', guest_uid: '' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthUser.mockReturnValue({ role: 'admin' });
        expect(canSyncPreferencesRemotely()).toBe(true);
        mocks.getAuthToken.mockReturnValue('');
        expect(canSyncPreferencesRemotely()).toBe(false);
    });
});

describe('guest preferences stay local', () => {
    it('does not fetch or write remote preferences on load and keeps local values', async () => {
        seedLocalPreferences();
        const store = useUserPreferencesStore();

        const loaded = await store.loadPreferences({ force: true });

        expect(mocks.apiAuthGetPreferences).not.toHaveBeenCalled();
        expect(mocks.apiAuthUpdatePreferences).not.toHaveBeenCalled();
        expect(loaded).toEqual({
            default_basemap: 'imagery_amap_preset',
            language: 'en-US',
            unit_system: 'imperial',
            preferred_agent_model: 'gpt-x',
        });
        // 远端默认值没有写回本机缓存
        expect(JSON.parse(storage.getItem('webgis_user_preferences_cache') || '{}').unit_system).toBe('imperial');
    });

    it('applies a language switch locally without the account-level write (no 403 toast)', async () => {
        const store = useUserPreferencesStore();
        await store.loadPreferences({ force: true });

        await store.setLanguagePreference('en-US');

        expect(mocks.apiAuthUpdatePreferences).not.toHaveBeenCalled();
        expect(mocks.setLocaleLanguage).toHaveBeenCalledWith('en-US');
        expect(store.preferences.language).toBe('en-US');
        expect(storage.getItem(USER_PREFERENCE_LANGUAGE_KEY)).toBe('en-US');
    });

    it('saves other preferences locally for guests and signed-out users', async () => {
        const store = useUserPreferencesStore();
        await store.loadPreferences({ force: true });

        await expect(store.savePreferences({ unit_system: 'imperial', default_basemap: 'tdt' })).resolves.toMatchObject({
            unit_system: 'imperial',
            default_basemap: 'tdt',
        });
        expect(mocks.apiAuthUpdatePreferences).not.toHaveBeenCalled();
        expect(JSON.parse(storage.getItem('webgis_user_preferences_cache') || '{}')).toMatchObject({
            unit_system: 'imperial',
            default_basemap: 'tdt',
        });

        mocks.getAuthToken.mockReturnValue('');
        mocks.getAuthUser.mockReturnValue(null);
        await expect(store.savePreferences({ unit_system: 'metric' })).resolves.toMatchObject({ unit_system: 'metric' });
        expect(mocks.apiAuthUpdatePreferences).not.toHaveBeenCalled();
    });
});

describe('account preferences keep syncing', () => {
    beforeEach(() => {
        mocks.getAuthToken.mockReturnValue('account-token');
        // 模拟后端 _public_user_payload 的真实账号 payload（guest_uid 为空串）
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
