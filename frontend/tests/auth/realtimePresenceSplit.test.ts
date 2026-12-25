import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealtimePresenceController } from '@common/user/composables/useRealtimePresence';

vi.mock('@/api/backend/client', () => ({
    default: { post: vi.fn(async () => ({ data: { ok: true } })) },
    BACKEND_BASE_URL: 'https://example.test',
}));
vi.mock('@/api/backend/runtime', () => ({
    apiGetPublicConfig: vi.fn(async () => ({ data: { presence: { idle_challenge_seconds: 180 } } })),
}));
vi.mock('@common/user/services/auth', () => ({
    getBackendBearerToken: () => 'tok-123',
    getOrCreateGuestDeviceId: () => 'dev-1',
    getPresenceClientId: () => 'tab-1',
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: () => '',
}));

describe('R2-W3 useRealtimePresence controller', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it('updates presenceVerification ref reactively and honors frontend_idle upgrade', async () => {
        const recordActivity = vi.fn();
        const resetIdleReportedSeq = vi.fn();
        const ctrl = createRealtimePresenceController(
            {
                getSnapshot: () => ({ idleSeconds: 600, reason: 'none' }),
                recordActivity,
            } as any,
            {
                isDead: () => false,
                hasSentOfflineBeacon: () => false,
                markOfflineBeaconSent: vi.fn(),
                resetIdleReportedSeq,
            },
        );

        await ctrl.loadPresenceConfig();
        expect(ctrl.getIdleChallengeSeconds()).toBe(180);

        ctrl.setPresenceVerification('ch-1', 45, 'backend_idle');
        expect(ctrl.presenceVerification.value?.challengeId).toBe('ch-1');
        expect(ctrl.presenceVerification.value?.source).toBe('backend_idle');

        // Upgrading same challenge to frontend_idle keeps challengeId and updates source
        ctrl.setPresenceVerification('ch-1', 45, 'frontend_idle');
        expect(ctrl.presenceVerification.value?.source).toBe('frontend_idle');

        // Wrong id does not clear active challenge
        ctrl.clearPresenceVerification('other');
        expect(ctrl.presenceVerification.value?.challengeId).toBe('ch-1');

        const headers = ctrl.buildPresenceHeaders({ 'X-Test': '1' });
        expect(headers.Authorization).toBe('Bearer tok-123');
        expect(headers['X-Guest-Device-Id']).toBe('dev-1');
        expect(headers['X-Presence-Client-Id']).toBe('tab-1');

        const ok = await ctrl.submitPresenceVerification('ch-1', 'turnstile-tok');
        expect(ok).toBe(true);
        expect(recordActivity).toHaveBeenCalledWith('manual', true);
        expect(resetIdleReportedSeq).toHaveBeenCalled();
        expect(ctrl.presenceVerification.value).toBeNull();
    });
});
