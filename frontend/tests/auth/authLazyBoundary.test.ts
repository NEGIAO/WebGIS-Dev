import { afterEach, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({ initialized: 0, get: vi.fn(), post: vi.fn() }));
vi.mock('../../src/config/publicRuntime', () => ({ BACKEND_BASE_URL: 'https://api.example.test' }));
vi.mock('../../src/api/backend/client', () => {
    http.initialized += 1;
    return { default: { get: http.get, post: http.post } };
});
afterEach(() => vi.unstubAllGlobals());

it('defers HTTP initialization, shares concurrent loads, and preserves results and errors', async () => {
    const auth = await import('../../src/api/backend/auth');
    expect(http.initialized).toBe(0);
    vi.stubGlobal('window', { location: { href: '' } });
    auth.redirectToOAuthProvider('github');
    expect(window.location.href).toBe('https://api.example.test/api/auth/oauth/github/start');
    auth.redirectToOAuthProvider('unsupported');
    expect(window.location.href).toBe('https://api.example.test/api/auth/oauth/google/start');
    expect(http.initialized).toBe(0);

    const user = { user: { username: 'test' } };
    const login = { token: 'session' };
    http.get.mockResolvedValueOnce(user);
    http.post.mockResolvedValueOnce(login);
    expect(await Promise.all([auth.apiAuthMe(), auth.apiAuthLogin({ username: 'test' })])).toEqual([user, login]);
    expect(http.initialized).toBe(1);
    expect(http.post).toHaveBeenCalledWith('/api/auth/login', { username: 'test' });
    const error = new Error('HTTP unavailable');
    http.get.mockRejectedValueOnce(error);
    await expect(auth.apiAuthMe()).rejects.toBe(error);
    expect(http.initialized).toBe(1);
});

it('forwards request config from apiAuthMe so periodic checks can stay silent', async () => {
    const auth = await import('../../src/api/backend/auth');
    http.get.mockResolvedValueOnce({ user: null });
    await auth.apiAuthMe({ silent: true });
    expect(http.get).toHaveBeenLastCalledWith('/api/auth/me', { silent: true });
});
