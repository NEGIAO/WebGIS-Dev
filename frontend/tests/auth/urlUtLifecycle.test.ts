import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
    apiAuthGuestSession: vi.fn(),
    apiAuthMe: vi.fn(),
}));

vi.mock('@/api/backend/auth', () => ({
    apiAuthGuestSession: apiMocks.apiAuthGuestSession,
    apiAuthMe: apiMocks.apiAuthMe,
}));
vi.mock('@/config/publicRuntime', () => ({
    EMERGENCY_GUEST_MODE: false,
}));

function createMemoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear: () => {
            data.clear();
        },
        key: (index: number) => Array.from(data.keys())[index] ?? null,
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        setItem: (key: string, value: string) => {
            data.set(key, String(value));
        },
        removeItem: (key: string) => {
            data.delete(key);
        },
    };
}

function createWindowStub(initialHref = 'https://example.test/?v=3.7.63#/home') {
    const parsed = new URL(initialHref);
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    const location = {
        pathname: parsed.pathname,
        search: parsed.search,
        hash: parsed.hash,
    };
    const replaceState = vi.fn((_state: unknown, _title: string, nextUrl: string) => {
        const next = new URL(nextUrl, 'https://example.test');
        location.pathname = next.pathname;
        location.search = next.search;
        location.hash = next.hash;
    });
    const stub = {
        localStorage,
        sessionStorage,
        location,
        history: {
            state: null as unknown,
            replaceState,
        },
        dispatchEvent: vi.fn(),
    };
    return { stub, localStorage, sessionStorage, location, replaceState };
}

import {
    buildUserTypeTag,
    injectPositionCodeToPath,
    setAuthSession,
    syncUserRoleToUrl,
} from '@common/user/services/auth';
import { ensureGuestSession } from '@common/user/services/guestIdentity';
import {
    clearGuestToken,
    getGuestToken,
    getStoredGuestUser,
    setGuestToken,
    setStoredGuestUser,
} from '@common/user/services/guestTokenStore';
import { useAuthStore } from '@common/user/stores/useAuthStore';

let env: ReturnType<typeof createWindowStub>;

beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    env = createWindowStub('https://example.test/?v=3.7.63#/home');
    vi.stubGlobal('window', env.stub);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('buildUserTypeTag', () => {
    it('builds tags for admin, guest/visitor/guest_uid, registered, and empty inputs', () => {
        expect(buildUserTypeTag({ role: 'admin', username: 'admin' })).toBe('admin');
        expect(buildUserTypeTag({ role: 'guest', guest_no: 42, username: 'guest_abc' })).toBe('guest_42');
        expect(buildUserTypeTag({ role: 'guest', username: 'guest_108' })).toBe('guest_108');
        expect(buildUserTypeTag({ role: 'guest', username: 'guest_abcdef123456' })).toBe('guest');
        expect(buildUserTypeTag({ role: 'visitor', guest_no: 7 })).toBe('guest_7');
        expect(buildUserTypeTag({ role: '', guest_uid: 'gd_123456', guest_no: 9 })).toBe('guest_9');
        expect(
            buildUserTypeTag({
                role: 'registered',
                display_name: '  Alice\u0001   Smith\u007f  ',
                username: 'alice_033f72',
            }),
        ).toBe('registered_Alice Smith');
        expect(
            buildUserTypeTag({
                role: 'registered',
                display_name: 'A'.repeat(40),
                username: 'alice',
            }),
        ).toBe(`registered_${'A'.repeat(32)}`);
        expect(buildUserTypeTag({ role: 'registered', display_name: '   ', username: 'bob' })).toBe(
            'registered_bob',
        );
        expect(buildUserTypeTag({ role: 'registered' })).toBe('registered');
        expect(buildUserTypeTag(null)).toBe('');
        expect(buildUserTypeTag(undefined)).toBe('');
        expect(buildUserTypeTag({})).toBe('');
    });
});

describe('syncUserRoleToUrl', () => {
    it('writes ut on /home, preserves valid params, and strips placeholders', () => {
        env.location.hash = '#/home?l=1&lng=116.000000&s=0&v=3.7.63&cs=compass1&ui=panel1';

        expect(syncUserRoleToUrl({ role: 'admin', username: 'admin' })).toBe(true);
        expect(env.location.hash).toBe('#/home?l=1&lng=116.000000&cs=compass1&ui=panel1&ut=admin');
        expect(env.replaceState).toHaveBeenCalledTimes(1);
    });

    it('overwrites stale or forged ut=admin on /home and is idempotent when matching', () => {
        env.location.hash = '#/home?ut=admin&lng=116';

        expect(
            syncUserRoleToUrl({ role: 'registered', display_name: 'Alice', username: 'alice_1' }),
        ).toBe(true);
        expect(env.location.hash).toBe('#/home?ut=registered_Alice&lng=116');
        expect(env.replaceState).toHaveBeenCalledTimes(1);

        expect(
            syncUserRoleToUrl({ role: 'registered', display_name: 'Alice', username: 'alice_1' }),
        ).toBe(false);
        expect(env.replaceState).toHaveBeenCalledTimes(1);

        expect(syncUserRoleToUrl({ role: 'guest', guest_no: 42 })).toBe(true);
        expect(env.location.hash).toBe('#/home?ut=guest_42&lng=116');
    });

    it('does not write on non-/home routes or empty user objects', () => {
        for (const hash of ['#/register', '#/oauth/callback?status=success', '#/', '']) {
            env.location.hash = hash;
            expect(syncUserRoleToUrl({ role: 'admin' })).toBe(false);
        }
        env.location.hash = '#/home';
        expect(syncUserRoleToUrl(null)).toBe(false);
        expect(syncUserRoleToUrl({})).toBe(false);
        expect(env.replaceState).not.toHaveBeenCalled();
    });
});

describe('injectPositionCodeToPath', () => {
    it('strips stale ut and injects active session ut only for /home while preserving p', () => {
        setAuthSession({
            token: 'tok-1',
            user: { role: 'registered', display_name: 'Bob', username: 'bob_1' },
        });
        expect(injectPositionCodeToPath('/home?ut=admin&lng=116', 'pos123')).toBe(
            '/home?lng=116&p=pos123&ut=registered_Bob',
        );
        expect(injectPositionCodeToPath('/register?ut=admin&foo=bar', 'pos123')).toBe(
            '/register?foo=bar&p=pos123',
        );

        env.sessionStorage.clear();
        expect(injectPositionCodeToPath('/home?ut=admin&lng=116', '')).toBe('/home?lng=116');
    });
});

describe('guestTokenStore and ensureGuestSession', () => {
    it('persists guest user on mint, hydrates and syncs ut in a new tab without refetch, and clears on rotation/clear', async () => {
        env.location.hash = '#/home?s=1';
        const guestUser = { role: 'guest', guest_no: 12, username: 'guest_12', guest_uid: 'gu_12' };
        apiMocks.apiAuthGuestSession.mockResolvedValueOnce({
            token: 'guest-tok-1',
            user: guestUser,
            expires_in_hours: 4,
        });

        const minted = await ensureGuestSession();
        expect(minted?.user).toEqual(guestUser);
        expect(getGuestToken()).toBe('guest-tok-1');
        expect(getStoredGuestUser()).toEqual(guestUser);
        expect(env.location.hash).toBe('#/home?s=1&ut=guest_12');

        // 模拟新标签页：sessionStorage 为空，地址栏被带上伪造 ut=admin，但 localStorage 保留 token 与 user
        env.sessionStorage.clear();
        env.location.hash = '#/home?s=1&ut=admin';
        const reused = await ensureGuestSession();
        expect(apiMocks.apiAuthGuestSession).toHaveBeenCalledTimes(1);
        expect(reused?.user).toEqual(guestUser);
        expect(JSON.parse(env.sessionStorage.getItem('webgis_auth_user') || 'null')).toEqual(guestUser);
        expect(env.location.hash).toBe('#/home?s=1&ut=guest_12');

        // 轮换 token 与清空 token 必须清除旧游客 user 快照
        setGuestToken('guest-tok-2');
        expect(getStoredGuestUser()).toBeNull();
        setStoredGuestUser(guestUser);
        clearGuestToken();
        expect(getStoredGuestUser()).toBeNull();
    });
});

describe('useAuthStore.ensureValidSession', () => {
    it('corrects forged ut=admin on /home after /api/auth/me validates a registered user', async () => {
        env.location.hash = '#/home?ut=admin&lng=116';
        setAuthSession({
            token: 'valid-tok',
            user: { role: 'registered', display_name: 'Temp', username: 'temp' },
        });
        apiMocks.apiAuthMe.mockResolvedValueOnce({
            user: { role: 'registered', display_name: 'Carol', username: 'carol_1' },
        });

        const store = useAuthStore();
        await expect(store.ensureValidSession()).resolves.toBe(true);
        expect(env.location.hash).toBe('#/home?ut=registered_Carol&lng=116');
    });
});
