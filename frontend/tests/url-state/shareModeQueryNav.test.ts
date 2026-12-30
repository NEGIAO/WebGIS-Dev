import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getAuthToken: vi.fn(() => ''),
    getAuthUser: vi.fn(() => null as Record<string, any> | null),
    ensureValidSession: vi.fn(async () => false),
    authStoreUser: null as Record<string, any> | null,
    buildUserTypeTag: vi.fn((user: any) => (user?.role === 'admin' ? 'admin' : '')),
    injectGuestTokenForShareMode: vi.fn(async () => true),
    loadHomeView: vi.fn(async () => ({})),
    preloadHomeEntry: vi.fn(),
    loadRuntimeMapTokens: vi.fn(async () => ({})),
}));

vi.mock('vue-router', () => ({
    createRouter: () => ({ beforeEach: vi.fn() }),
    createWebHashHistory: () => ({}),
}));
vi.mock('../../src/app/LandingView.vue', () => ({ default: {} }));
vi.mock('../../src/router/lazyHomeViewLoader', () => ({
    loadHomeView: mocks.loadHomeView,
    preloadHomeEntry: mocks.preloadHomeEntry,
}));
vi.mock('@common/services/runtimeMapTokens', () => ({
    loadRuntimeMapTokens: mocks.loadRuntimeMapTokens,
}));
vi.mock('@common/user/stores/useAuthStore', () => ({
    useAuthStore: () => ({
        get user() {
            return mocks.authStoreUser;
        },
        beginAuthCheck: vi.fn(),
        endAuthCheck: vi.fn(),
        ensureValidSession: mocks.ensureValidSession,
        requiresEmailBinding: false,
    }),
}));
vi.mock('@common/app/stores/useAppStore', () => ({
    useAppStore: () => ({ isInitialGisLoadComplete: false }),
}));
vi.mock('@common/url-state/stores/useUrlParamStore', () => ({
    useUrlParamStore: () => ({ extractAndStorePendingParams: vi.fn() }),
}));
vi.mock('@common/ui/loading', () => ({ showLoading: vi.fn(), hideLoading: vi.fn() }));
vi.mock('@common/app/useLocale', () => ({ translate: (key: string) => key }));
vi.mock('@common/user/services/auth', () => ({
    buildUserTypeTag: mocks.buildUserTypeTag,
    persistPositionCode: vi.fn(),
    persistPositionCodeFromUrl: vi.fn(),
    readPositionCodeFromUrl: vi.fn(() => ''),
    getAuthToken: mocks.getAuthToken,
    getAuthUser: mocks.getAuthUser,
}));
vi.mock('@common/user/services/guestIdentity', () => ({
    injectGuestTokenForShareMode: mocks.injectGuestTokenForShareMode,
}));
vi.mock('../../src/config/publicRuntime', () => ({ EMERGENCY_GUEST_MODE: false }));

import { authNavigationGuard } from '../../src/router/index';

function route(path: string, query: Record<string, string> = {}, name = 'home') {
    const qs = new URLSearchParams(query).toString();
    return {
        path,
        name,
        query,
        fullPath: qs ? `${path}?${qs}` : path,
        meta: { requiresAuth: name === 'home' },
    } as any;
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthToken.mockReturnValue('');
    mocks.getAuthUser.mockReturnValue(null);
    mocks.ensureValidSession.mockResolvedValue(false);
    mocks.authStoreUser = null;
    mocks.buildUserTypeTag.mockImplementation((user: any) => (user?.role === 'admin' ? 'admin' : ''));
    mocks.injectGuestTokenForShareMode.mockResolvedValue(true);
});

describe('share mode guest injection on query-only /home navigation', () => {
    it('injects a guest token when /home?s=1 is reached by query-only navigation', async () => {
        const result = await authNavigationGuard(route('/home', { s: '1' }), route('/home'));

        expect(mocks.injectGuestTokenForShareMode).toHaveBeenCalledTimes(1);
        expect(result).toBe(true);
    });

    it('redirects to register when share-mode injection fails on query-only navigation', async () => {
        mocks.injectGuestTokenForShareMode.mockResolvedValue(false);

        const result = await authNavigationGuard(route('/home', { s: '1' }), route('/home'));

        expect(result).toEqual({ name: 'register', query: { redirect: '/home?s=1' } });
    });

    it('skips injection for query-only navigation without s=1', async () => {
        const result = await authNavigationGuard(route('/home', { lng: '121' }), route('/home'));

        expect(mocks.injectGuestTokenForShareMode).not.toHaveBeenCalled();
        expect(result).toBe(true);
    });

    it('skips injection when an auth token is already present', async () => {
        mocks.getAuthToken.mockReturnValue('session-token');

        const result = await authNavigationGuard(route('/home', { s: '1' }), route('/home'));

        expect(mocks.injectGuestTokenForShareMode).not.toHaveBeenCalled();
        expect(result).toBe(true);
    });

    it('still injects on real navigation into /home?s=1 and triggers preloadHomeEntry(false) then (true)', async () => {
        const result = await authNavigationGuard(
            route('/home', { s: '1' }),
            route('/register', {}, 'register'),
        );

        expect(mocks.injectGuestTokenForShareMode).toHaveBeenCalledTimes(1);
        expect(result).toBe(true);
        await vi.waitFor(() => {
            expect(mocks.preloadHomeEntry.mock.calls).toEqual([[false], [true]]);
        });
    });

    it('prefetches HomeView and runtimeMapTokens via preloadHomeEntry(true) with an existing bearer token and survives throws', async () => {
        mocks.getAuthToken.mockReturnValue('session-token');
        mocks.preloadHomeEntry.mockImplementationOnce(() => {
            throw new Error('preload glitch');
        });

        await expect(
            authNavigationGuard(route('/home'), route('/register', {}, 'register')),
        ).resolves.toEqual({ name: 'register', query: { redirect: '/home' } });
        await vi.waitFor(() => {
            expect(mocks.preloadHomeEntry).toHaveBeenCalledWith(true);
        });
    });

    it('does not prefetch without a token or share flag', async () => {
        mocks.getAuthToken.mockReturnValue('');

        await authNavigationGuard(
            route('/home'),
            route('/register', {}, 'register'),
        );
        await Promise.resolve();
        await Promise.resolve();

        expect(mocks.preloadHomeEntry).not.toHaveBeenCalled();
    });

    it('strips stale ut from redirect when unauthenticated user visits /home?ut=admin&lng=116', async () => {
        const result = await authNavigationGuard(
            route('/home', { ut: 'admin', lng: '116' }),
            route('/register', {}, 'register'),
        );

        expect(result).toEqual({ name: 'register', query: { redirect: '/home?lng=116' } });
    });

    it('strips stale ut from redirect when share-mode guest injection fails', async () => {
        mocks.injectGuestTokenForShareMode.mockResolvedValue(false);

        const result = await authNavigationGuard(
            route('/home', { s: '1', ut: 'admin' }),
            route('/register', {}, 'register'),
        );

        expect(result).toEqual({ name: 'register', query: { redirect: '/home?s=1' } });
    });

    it('carries current ut when redirecting logged-in user away from /register', async () => {
        mocks.getAuthToken.mockReturnValue('session-token');
        mocks.ensureValidSession.mockResolvedValue(true);
        mocks.authStoreUser = { username: 'admin', role: 'admin' };

        const result = await authNavigationGuard(
            route('/register', {}, 'register'),
            route('/', {}, 'landing'),
        );

        expect(result).toEqual({ name: 'home', query: { ut: 'admin' } });
    });

    it('real lazyHomeViewLoader.preloadHomeEntry(true) loads HomeView and runtimeMapTokens without unhandled rejections', async () => {
        vi.doMock('../../src/app/HomeView.vue', () => ({ default: { name: 'MockHomeView' } }));
        mocks.loadRuntimeMapTokens.mockRejectedValueOnce(new Error('network glitch'));
        const actual = await vi.importActual<typeof import('../../src/router/lazyHomeViewLoader')>(
            '../../src/router/lazyHomeViewLoader',
        );

        actual.preloadHomeEntry(true);
        await vi.waitFor(() => {
            expect(mocks.loadRuntimeMapTokens).toHaveBeenCalledWith({ silent: true });
        });
    });
});
