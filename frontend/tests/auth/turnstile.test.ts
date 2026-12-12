import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTurnstileChallenge, type TurnstileConfig } from '../../src/domains/common/user/composables/useTurnstile';
import { apiAuthRegister, apiAuthSendCode } from '../../src/api/backend/auth';

const h = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../../src/api/backend/client', () => ({ default: { post: h.post }, BACKEND_BASE_URL: '' }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

/** Inject the official widget boundary; tests exercise lifecycle without solving challenges. */
function setup(mode: TurnstileConfig['mode'] = 'enforce', siteKey = 'public-test-key') {
    const renders: Array<Record<string, any>> = [];
    const api = { render: vi.fn((_host: HTMLElement, options: Record<string, any>) => { renders.push(options); return 'widget-' + renders.length; }), remove: vi.fn() };
    const loadApi = vi.fn(async () => api);
    const state = vi.fn();
    const controller = createTurnstileChallenge({ getConfig: async () => ({ mode, siteKey }), getContainer: () => ({} as HTMLElement), loadApi, onState: state, timeoutMs: 1000 });
    return { controller, renders, api, loadApi, state };
}
async function flush() { for (let index = 0; index < 6; index++) await Promise.resolve(); }

describe('one-time authentication challenges', () => {
    it('does not load or render a widget when mode is off', async () => {
        const { controller, loadApi } = setup('off');
        expect(await controller.requestToken('login')).toBe('');
        expect(loadApi).not.toHaveBeenCalled();
    });
    it('requires a site key in enforce mode', async () => {
        const { controller, loadApi } = setup('enforce', '');
        await expect(controller.requestToken('login')).rejects.toThrow('auth.turnstileUnavailable');
        expect(loadApi).not.toHaveBeenCalled();
    });
    it('uses a new action-bound widget and token for each sensitive request', async () => {
        const { controller, renders, api } = setup();
        const login = controller.requestToken('login');
        await flush();
        expect(renders[0].action).toBe('login');
        renders[0].callback('login-token');
        expect(await login).toBe('login-token');
        expect(api.remove).toHaveBeenCalledWith('widget-1');
        const sendCode = controller.requestToken('send_code');
        await flush();
        expect(renders[1].action).toBe('send_code');
        renders[1].callback('new-code-token');
        expect(await sendCode).toBe('new-code-token');
        expect(api.render).toHaveBeenCalledTimes(2);
        expect(api.remove).toHaveBeenCalledTimes(2);
    });
    it('rejects concurrent requests and cancels the active widget on unmount', async () => {
        const { controller, api } = setup();
        const first = controller.requestToken('register');
        const result = expect(first).rejects.toThrow('auth.turnstileCancelled');
        await flush();
        await expect(controller.requestToken('send_code')).rejects.toThrow('auth.turnstileBusy');
        controller.dispose();
        await result;
        expect(api.remove).toHaveBeenCalledTimes(1);
    });
    it('rejects expired widgets and permits a fresh retry', async () => {
        const { controller, renders, api } = setup();
        const first = controller.requestToken('login');
        const result = expect(first).rejects.toThrow('auth.turnstileExpired');
        await flush();
        renders[0]['expired-callback']();
        await result;
        expect(api.remove).toHaveBeenCalledOnce();
        const retry = controller.requestToken('login');
        await flush();
        renders[1].callback('fresh');
        expect(await retry).toBe('fresh');
    });
    it('times out challenges and removes their widget', async () => {
        vi.useFakeTimers();
        const { controller, api } = setup();
        const result = expect(controller.requestToken('login')).rejects.toThrow('auth.turnstileExpired');
        await flush();
        await vi.advanceTimersByTimeAsync(1000);
        await result;
        expect(api.remove).toHaveBeenCalledOnce();
    });
    it('makes observation-mode failures visible while allowing the request', async () => {
        const { controller, renders, state } = setup('log');
        const result = controller.requestToken('login');
        await flush();
        renders[0]['error-callback']();
        expect(await result).toBe('');
        expect(state).toHaveBeenLastCalledWith(false, 'auth.turnstileObserved');
    });
    it('does not render after disposal while a script is still loading', async () => {
        let finish!: (value: any) => void;
        const api = { render: vi.fn(), remove: vi.fn() };
        const controller = createTurnstileChallenge({ getConfig: async () => ({ mode: 'enforce', siteKey: 'public' }), getContainer: () => ({} as HTMLElement), loadApi: () => new Promise((resolve) => { finish = resolve; }), onState: vi.fn() });
        const result = expect(controller.requestToken('login')).rejects.toThrow('auth.turnstileCancelled');
        await flush();
        controller.dispose();
        finish(api);
        await result;
        expect(api.render).not.toHaveBeenCalled();
    });
});

describe('authentication API payloads', () => {
    it('forwards fresh challenge tokens for registration and sending codes', async () => {
        await apiAuthRegister({ email: 'test@example.com', password: 'irrelevant', turnstile_token: 'registration-token' });
        expect(h.post).toHaveBeenLastCalledWith('/api/auth/register', expect.objectContaining({ turnstile_token: 'registration-token' }));
        await apiAuthSendCode('test@example.com', 'register', 'Nickname', 'email-token');
        expect(h.post).toHaveBeenLastCalledWith('/api/auth/send-code', expect.objectContaining({ turnstile_token: 'email-token' }), { timeout: 30000 });
    });
});
