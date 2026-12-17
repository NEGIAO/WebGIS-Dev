import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createTurnstileChallenge,
    createTurnstileGate,
    type TurnstileConfig,
} from '../../src/domains/common/user/composables/useTurnstile';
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
function setupGate(mode: TurnstileConfig['mode'] = 'enforce', siteKey = 'public-test-key') {
    const renders: Array<Record<string, any>> = [];
    const api = { render: vi.fn((_host: HTMLElement, options: Record<string, any>) => { renders.push(options); return 'widget-' + renders.length; }), remove: vi.fn() };
    const loadApi = vi.fn(async () => api);
    const state = vi.fn();
    const controller = createTurnstileGate({ getConfig: async () => ({ mode, siteKey }), getContainer: () => ({} as HTMLElement), loadApi, onState: state, timeoutMs: 1000 });
    return { controller, renders, api, loadApi, state };
}
async function flush() { for (let index = 0; index < 6; index++) await Promise.resolve(); }

describe('one-time authentication challenges', () => {
    it('does not load or render a widget when mode is off', async () => {
        const { controller, loadApi } = setup('off');
        expect(await controller.requestToken('send_code')).toBe('');
        expect(loadApi).not.toHaveBeenCalled();
    });
    it('requires a site key in enforce mode', async () => {
        const { controller, loadApi } = setup('enforce', '');
        await expect(controller.requestToken('send_code')).rejects.toThrow('auth.turnstileUnavailable');
        expect(loadApi).not.toHaveBeenCalled();
    });
    it('uses a new action-bound widget and token for each sensitive request', async () => {
        const { controller, renders, api } = setup();
        const presence = controller.requestToken('presence_verify');
        await flush();
        expect(renders[0].action).toBe('presence_verify');
        renders[0].callback('presence-token');
        expect(await presence).toBe('presence-token');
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
        const first = controller.requestToken('presence_verify');
        const result = expect(first).rejects.toThrow('auth.turnstileCancelled');
        await flush();
        await expect(controller.requestToken('send_code')).rejects.toThrow('auth.turnstileBusy');
        controller.dispose();
        await result;
        expect(api.remove).toHaveBeenCalledTimes(1);
    });
    it('rejects expired widgets and permits a fresh retry', async () => {
        const { controller, renders, api } = setup();
        const first = controller.requestToken('send_code');
        const result = expect(first).rejects.toThrow('auth.turnstileExpired');
        await flush();
        renders[0]['expired-callback']();
        await result;
        expect(api.remove).toHaveBeenCalledOnce();
        const retry = controller.requestToken('send_code');
        await flush();
        renders[1].callback('fresh');
        expect(await retry).toBe('fresh');
    });
    it('times out challenges and removes their widget', async () => {
        vi.useFakeTimers();
        const { controller, api } = setup();
        const result = expect(controller.requestToken('send_code')).rejects.toThrow('auth.turnstileExpired');
        await flush();
        await vi.advanceTimersByTimeAsync(1000);
        await result;
        expect(api.remove).toHaveBeenCalledOnce();
    });
    it('makes observation-mode failures visible while allowing the request', async () => {
        const { controller, renders, state } = setup('log');
        const result = controller.requestToken('send_code');
        await flush();
        renders[0]['error-callback']();
        expect(await result).toBe('');
        expect(state).toHaveBeenLastCalledWith(false, 'auth.turnstileObserved');
    });
    it('does not render after disposal while a script is still loading', async () => {
        let finish!: (value: any) => void;
        const api = { render: vi.fn(), remove: vi.fn() };
        const controller = createTurnstileChallenge({ getConfig: async () => ({ mode: 'enforce', siteKey: 'public' }), getContainer: () => ({} as HTMLElement), loadApi: () => new Promise((resolve) => { finish = resolve; }), onState: vi.fn() });
        const result = expect(controller.requestToken('send_code')).rejects.toThrow('auth.turnstileCancelled');
        await flush();
        controller.dispose();
        finish(api);
        await result;
        expect(api.render).not.toHaveBeenCalled();
    });
});

describe('send-code inline gate', () => {
    it('is ready without rendering when mode is off', async () => {
        const { controller, loadApi, state } = setupGate('off');
        await controller.start('send_code');
        expect(state).toHaveBeenLastCalledWith('off', '');
        expect(controller.getToken()).toBe('');
        expect(controller.takeToken('send_code')).toBe('');
        expect(loadApi).not.toHaveBeenCalled();
    });
    it('holds a token after solving and rebuilds after consumption', async () => {
        const { controller, renders, api, state } = setupGate();
        await controller.start('send_code');
        expect(renders[0].action).toBe('send_code');
        expect(state).toHaveBeenLastCalledWith('loading', '');
        expect(controller.takeToken('send_code')).toBeNull();
        renders[0].callback('code-token-1');
        expect(state).toHaveBeenLastCalledWith('ready', '');
        expect(controller.getToken()).toBe('code-token-1');
        expect(controller.takeToken('send_code')).toBe('code-token-1');
        expect(api.remove).toHaveBeenCalledWith('widget-1');
        await flush();
        expect(api.render).toHaveBeenCalledTimes(2);
        expect(state).toHaveBeenLastCalledWith('loading', '');
        renders[1].callback('code-token-2');
        expect(controller.getToken()).toBe('code-token-2');
    });
    it('clears token on expiry and recovers through reset', async () => {
        const { controller, renders, state } = setupGate();
        await controller.start('send_code');
        renders[0].callback('code-token');
        renders[0]['expired-callback']();
        expect(state).toHaveBeenLastCalledWith('error', 'auth.turnstileExpired');
        expect(controller.getToken()).toBeNull();
        expect(controller.takeToken('send_code')).toBeNull();
        controller.reset('send_code');
        await flush();
        expect(renders).toHaveLength(2);
        renders[1].callback('fresh-token');
        expect(controller.getToken()).toBe('fresh-token');
    });
    it('allows observation-mode failures and does not rebuild on empty token consumption', async () => {
        const { controller, renders, state } = setupGate('log');
        await controller.start('send_code');
        renders[0]['error-callback']();
        expect(state).toHaveBeenLastCalledWith('ready', 'auth.turnstileObserved');
        expect(controller.takeToken('send_code')).toBe('');
        await flush();
        expect(renders).toHaveLength(1);
    });
    it('times out and removes the widget on disposal', async () => {
        vi.useFakeTimers();
        const { controller, api, state } = setupGate();
        await controller.start('send_code');
        await vi.advanceTimersByTimeAsync(1000);
        expect(state).toHaveBeenLastCalledWith('error', 'auth.turnstileExpired');
        expect(controller.getToken()).toBeNull();
        controller.dispose();
        expect(api.remove).toHaveBeenCalledOnce();
    });
});

describe('authentication API payloads', () => {
    it('sends the challenge token with code requests and not with registration', async () => {
        await apiAuthSendCode('test@example.com', 'register', 'Nickname', 'email-token');
        expect(h.post).toHaveBeenLastCalledWith('/api/auth/send-code', expect.objectContaining({ turnstile_token: 'email-token' }), { timeout: 30000 });
        await apiAuthRegister({ email: 'test@example.com', email_code: '123456', password: 'irrelevant' });
        const registerPayload = h.post.mock.calls[h.post.mock.calls.length - 1][1];
        expect(registerPayload).not.toHaveProperty('turnstile_token');
    });
});
