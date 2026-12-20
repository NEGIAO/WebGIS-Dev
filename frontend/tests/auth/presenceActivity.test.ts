import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserActivityTracker, getUserActivityTracker } from '@common/user/composables/useUserActivity';

const mockGet = vi.fn();
const mockPost = vi.fn();

vi.mock('@/api/backend/client', () => ({
    BACKEND_BASE_URL: 'http://localhost:7860',
    default: {
        get: (...args: any[]) => mockGet(...args),
        post: (...args: any[]) => mockPost(...args),
    },
}));

vi.mock('@common/user/services/auth', () => ({
    AUTH_CHANGED_EVENT: 'auth-changed',
    getBackendBearerToken: () => 'tok-test',
    getOrCreateGuestDeviceId: () => 'gd_test_device',
    getPresenceClientId: () => 'c_test_tab',
}));

vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: () => '',
}));

class FakeEventSource {
    static instances: FakeEventSource[] = [];
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private listeners = new Map<string, Array<(event: { data: string }) => void>>();

    constructor(public url: string) {
        FakeEventSource.instances.push(this);
    }

    addEventListener(type: string, cb: (event: { data: string }) => void) {
        const list = this.listeners.get(type) || [];
        list.push(cb);
        this.listeners.set(type, list);
    }

    emit(type: string, data: unknown) {
        const event = { data: JSON.stringify(data) };
        for (const cb of this.listeners.get(type) || []) {
            cb(event);
        }
    }

    close() {}
}

describe('useUserActivity', () => {
    it('tracks clicks, throttled pointer events, and non-invasive URL changes', () => {
        let now = 10_000;
        let href = 'https://example.com/#/home?z=10';
        const tracker = createUserActivityTracker({
            now: () => now,
            getHref: () => href,
            throttleMs: 1000,
        });

        expect(tracker.getIdleSeconds()).toBe(0);

        now = 25_000;
        expect(tracker.getIdleSeconds()).toBe(15);

        // 非侵入式比对 location.href 变更（例如地图平移触发 history.replaceState）
        href = 'https://example.com/#/home?z=12';
        expect(tracker.checkUrlChanged()).toBe(true);
        expect(tracker.getIdleSeconds()).toBe(0);
        expect(tracker.getSnapshot().reason).toBe('url');

        const ping1 = tracker.consumeForPing();
        expect(ping1.client_has_activity).toBe(true);
        expect(ping1.client_activity_reason).toBe('url');

        // 未产生新活动时 has_activity 为 false
        now = 35_000;
        const ping2 = tracker.consumeForPing();
        expect(ping2.client_has_activity).toBe(false);
        expect(ping2.client_idle_seconds).toBe(10);

        // 节流窗口内的 pointer 不重复推进，click 立即记录
        now = 35_200;
        tracker.recordActivity('pointer');
        expect(tracker.consumeForPing().client_has_activity).toBe(true);
        now = 35_500;
        tracker.recordActivity('pointer');
        expect(tracker.consumeForPing().client_has_activity).toBe(false);
        tracker.recordActivity('click');
        const pingClick = tracker.consumeForPing();
        expect(pingClick.client_has_activity).toBe(true);
        expect(pingClick.client_activity_reason).toBe('click');
    });
});

describe('useRealtimeStats dual idle verification', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-19T14:00:00Z'));
        mockGet.mockReset();
        mockPost.mockReset();
        FakeEventSource.instances = [];
        vi.stubGlobal('EventSource', FakeEventSource as any);
        mockGet.mockImplementation((url: string) => {
            if (url === '/api/statistics/ticket') return Promise.resolve({ ticket: 'tkt_1' });
            if (url === '/api/config/public') {
                return Promise.resolve({ presence: { idle_challenge_seconds: 300, challenge_timeout_seconds: 30 } });
            }
            return Promise.resolve({});
        });
        mockPost.mockResolvedValue({ ok: true });
    });

    afterEach(async () => {
        const { useRealtimeStats } = await import('@common/user/composables/useRealtimeStats');
        useRealtimeStats().disconnect({ sendOffline: false });
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('auto-acks backend_idle challenge silently when frontend is active', async () => {
        const { useRealtimeStats } = await import('@common/user/composables/useRealtimeStats');
        const stats = useRealtimeStats();
        stats.reconnect();
        await vi.advanceTimersByTimeAsync(0);

        const es = FakeEventSource.instances[0];
        expect(es).toBeDefined();
        es.onopen?.();

        // 模拟前端在 5 分钟内发生点击
        getUserActivityTracker().recordActivity('click', true);
        es.emit('presence_verify', {
            challenge_id: 'pv_backend_1',
            expires_in: 30,
            source: 'backend_idle',
        });
        await vi.advanceTimersByTimeAsync(0);

        // 不弹窗，而是自动回传 mode=frontend_activity
        expect(stats.presenceVerification.value).toBeNull();
        expect(mockPost).toHaveBeenCalledWith(
            '/api/statistics/presence/verify',
            expect.objectContaining({
                challenge_id: 'pv_backend_1',
                mode: 'frontend_activity',
            }),
            expect.any(Object),
        );
    });

    it('triggers frontend_idle challenge with priority and lets user dismiss immediately', async () => {
        mockPost.mockImplementation((url: string, body: any) => {
            if (url === '/api/statistics/presence/ping' && body?.client_idle) {
                return Promise.resolve({
                    ok: true,
                    verification: {
                        challenge_id: 'pv_frontend_1',
                        expires_in: 30,
                        source: 'frontend_idle',
                    },
                });
            }
            return Promise.resolve({ ok: true });
        });

        const { useRealtimeStats } = await import('@common/user/composables/useRealtimeStats');
        const stats = useRealtimeStats();
        stats.reconnect();
        await vi.advanceTimersByTimeAsync(0);
        FakeEventSource.instances[0]?.onopen?.();

        // 推进 305 秒无任何交互/URL 变化 → 前端主动上报 client_idle=true 并弹出验证模态
        await vi.advanceTimersByTimeAsync(305_000);
        expect(stats.presenceVerification.value?.challengeId).toBe('pv_frontend_1');
        expect(stats.presenceVerification.value?.source).toBe('frontend_idle');

        // 用户点击关闭 / 我仍在操作 → 立即关闭本地模态并调用 mode=user_dismiss
        const dismissPromise = stats.dismissPresenceVerification('pv_frontend_1');
        expect(stats.presenceVerification.value).toBeNull();
        await dismissPromise;
        expect(mockPost).toHaveBeenCalledWith(
            '/api/statistics/presence/verify',
            expect.objectContaining({
                challenge_id: 'pv_frontend_1',
                mode: 'user_dismiss',
            }),
            expect.any(Object),
        );
    });

    it('retries frontend_idle trigger ping on next tick after a transient failure', async () => {
        let idleAttempts = 0;
        mockPost.mockImplementation((url: string, body: any) => {
            if (url === '/api/statistics/presence/ping' && body?.client_idle) {
                idleAttempts += 1;
                if (idleAttempts === 1) {
                    return Promise.reject(new Error('network blip'));
                }
                return Promise.resolve({
                    ok: true,
                    verification: {
                        challenge_id: 'pv_frontend_retry',
                        expires_in: 30,
                        source: 'frontend_idle',
                    },
                });
            }
            return Promise.resolve({ ok: true });
        });

        const { useRealtimeStats } = await import('@common/user/composables/useRealtimeStats');
        const stats = useRealtimeStats();
        stats.reconnect();
        await vi.advanceTimersByTimeAsync(0);
        FakeEventSource.instances[0]?.onopen?.();

        await vi.advanceTimersByTimeAsync(300_000);
        expect(idleAttempts).toBe(1);
        expect(stats.presenceVerification.value).toBeNull();

        await vi.advanceTimersByTimeAsync(5_000);
        expect(idleAttempts).toBe(2);
        expect(stats.presenceVerification.value?.challengeId).toBe('pv_frontend_retry');
    });
});
