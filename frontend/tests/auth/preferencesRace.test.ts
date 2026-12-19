import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({
    apiAuthGetPreferences: vi.fn(),
    apiAuthUpdatePreferences: vi.fn(),
    setLocaleLanguage: vi.fn(),
    getAuthToken: vi.fn(() => 'token-1'),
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
    getAuthUser: () => ({ role: 'registered' }),
}));

import { useUserPreferencesStore } from '../../src/domains/common/user/stores/useUserPreferencesStore';

function createMemoryStorage() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => { data.set(key, String(value)); },
        removeItem: (key: string) => { data.delete(key); },
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiAuthUpdatePreferences.mockResolvedValue({});
    mocks.getAuthToken.mockReturnValue('token-1');
    vi.stubGlobal('window', { localStorage: createMemoryStorage() });
    setActivePinia(createPinia());
});

describe('user preferences load/save races', () => {
    it('keeps a language switch made while the remote load is in flight', async () => {
        let resolveRemoteGet!: (value: any) => void;
        mocks.apiAuthGetPreferences.mockReturnValueOnce(
            new Promise((resolve) => { resolveRemoteGet = resolve; }),
        );

        const store = useUserPreferencesStore();
        const loadPromise = store.loadPreferences({ force: true, silent: true });
        const switchPromise = store.setLanguagePreference('en-US');

        resolveRemoteGet({
            preferences: {
                default_basemap: 'tdt',
                language: 'zh-CN',
                unit_system: 'metric',
                preferred_agent_model: '',
            },
        });
        await Promise.all([loadPromise, switchPromise]);

        expect(store.preferences.language).toBe('en-US');
        // 远端其它字段仍然生效
        expect(store.preferences.default_basemap).toBe('tdt');
    });

    it('does not let an in-flight save response revert a newer language switch', async () => {
        let resolveBasemapSave!: (value: any) => void;
        mocks.apiAuthUpdatePreferences
            .mockReturnValueOnce(new Promise((resolve) => { resolveBasemapSave = resolve; }))
            .mockResolvedValueOnce({ preferences: { language: 'en-US' } });

        const store = useUserPreferencesStore();
        const basemapSave = store.savePreferences({ default_basemap: 'tdt' });
        const languageSwitch = store.setLanguagePreference('en-US');

        resolveBasemapSave({
            preferences: {
                default_basemap: 'tdt',
                language: 'zh-CN',
                unit_system: 'metric',
                preferred_agent_model: '',
            },
        });
        await Promise.all([basemapSave, languageSwitch]);

        expect(store.preferences.language).toBe('en-US');
        expect(store.preferences.default_basemap).toBe('tdt');
    });
});
