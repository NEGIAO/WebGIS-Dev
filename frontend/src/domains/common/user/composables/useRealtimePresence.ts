/**
 * 实时在线统计 — 僵尸验证挑战状态机与 Presence Beacon / Headers（从 useRealtimeStats.ts 拆分）。
 */
import { ref } from 'vue';
import backendAPI, { BACKEND_BASE_URL } from '@/api/backend/client';
import { apiGetPublicConfig } from '@/api/backend/runtime';
import {
    getBackendBearerToken,
    getOrCreateGuestDeviceId,
    getPresenceClientId,
} from '@common/user/services/auth';
import { getGuestToken } from '@common/user/services/guestTokenStore';
import type { getUserActivityTracker } from './useUserActivity';

export const PRESENCE_PING_ENDPOINT = '/api/statistics/presence/ping';
export const PRESENCE_OFFLINE_ENDPOINT = '/api/statistics/presence/offline';
export const PRESENCE_VERIFY_ENDPOINT = '/api/statistics/presence/verify';
export const DEFAULT_IDLE_CHALLENGE_SECONDS = 300;

export type PresenceChallengeSource = 'backend_idle' | 'frontend_idle';

export interface PresenceVerificationState {
    challengeId: string;
    expiresAt: number;
    receivedAt: number;
    source: PresenceChallengeSource;
}

export function createRealtimePresenceController(
    activity: ReturnType<typeof getUserActivityTracker>,
    hooks: {
        isDead: () => boolean;
        hasSentOfflineBeacon: () => boolean;
        markOfflineBeaconSent: () => void;
        resetIdleReportedSeq: () => void;
    },
) {
    const presenceVerification = ref<PresenceVerificationState | null>(null);
    const autoAckInFlight = new Set<string>();
    let idleChallengeSeconds = DEFAULT_IDLE_CHALLENGE_SECONDS;
    let presenceConfigLoaded = false;

    function getIdleChallengeSeconds(): number {
        return idleChallengeSeconds;
    }

    function buildPresenceHeaders(
        extra: Record<string, any> = {},
        tokenOverride?: string,
    ): Record<string, any> {
        const headers: Record<string, any> = { ...extra };
        const token =
            tokenOverride !== undefined
                ? tokenOverride
                : typeof getBackendBearerToken === 'function'
                    ? getBackendBearerToken()
                    : '';
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        } else {
            try {
                const guestToken = getGuestToken();
                if (guestToken) headers['X-Guest-Token'] = guestToken;
            } catch {
                /* storage 不可用时忽略 */
            }
        }
        try {
            const deviceId = getOrCreateGuestDeviceId();
            if (deviceId) headers['X-Guest-Device-Id'] = deviceId;
            const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
            if (clientId) headers['X-Presence-Client-Id'] = clientId;
        } catch {
            /* storage 不可用时忽略 */
        }
        return headers;
    }

    async function loadPresenceConfig(): Promise<void> {
        if (presenceConfigLoaded) return;
        presenceConfigLoaded = true;
        try {
            const resp = await apiGetPublicConfig({ silent: true });
            const data = resp?.data ?? resp;
            const idleSec = Number(data?.presence?.idle_challenge_seconds);
            if (Number.isFinite(idleSec) && idleSec >= 60 && idleSec <= 3600) {
                idleChallengeSeconds = Math.floor(idleSec);
            }
        } catch {
            presenceConfigLoaded = false;
        }
    }

    async function autoAckBackendChallenge(
        challengeId: string,
        idleSeconds: number,
        reason: string,
    ): Promise<void> {
        if (autoAckInFlight.has(challengeId)) return;
        autoAckInFlight.add(challengeId);
        try {
            const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
            await backendAPI.post(
                PRESENCE_VERIFY_ENDPOINT,
                {
                    challenge_id: challengeId,
                    mode: 'frontend_activity',
                    client_id: clientId || undefined,
                    client_idle_seconds: idleSeconds,
                    client_activity_reason: reason,
                },
                { headers: buildPresenceHeaders(), silent: true },
            );
        } catch {
            /* 网络波动静默忽略，后续 ping 继续同步 */
        } finally {
            autoAckInFlight.delete(challengeId);
        }
    }

    function setPresenceVerification(
        challengeId: string,
        expiresInSeconds: unknown,
        source: unknown = 'backend_idle',
    ): void {
        const normalized = String(challengeId || '').trim();
        if (!normalized) return;
        const normalizedSource: PresenceChallengeSource =
            source === 'frontend_idle' ? 'frontend_idle' : 'backend_idle';
        const existing = presenceVerification.value;
        if (existing && existing.challengeId === normalized) {
            if (normalizedSource === 'frontend_idle' && existing.source !== 'frontend_idle') {
                presenceVerification.value = { ...existing, source: 'frontend_idle' };
            }
            return;
        }

        if (normalizedSource !== 'frontend_idle' && !existing) {
            const snapshot = activity.getSnapshot();
            if (snapshot.idleSeconds < idleChallengeSeconds) {
                void autoAckBackendChallenge(normalized, snapshot.idleSeconds, snapshot.reason);
                return;
            }
        }

        const parsed = Number(expiresInSeconds);
        const seconds = Number.isFinite(parsed) ? Math.max(1, parsed) : 30;
        const receivedAt = Date.now();
        presenceVerification.value = {
            challengeId: normalized,
            expiresAt: receivedAt + seconds * 1000,
            receivedAt,
            source: normalizedSource,
        };
    }

    function clearPresenceVerification(challengeId?: string): void {
        if (!presenceVerification.value) return;
        if (challengeId && presenceVerification.value.challengeId !== String(challengeId)) return;
        presenceVerification.value = null;
    }

    async function submitPresenceVerification(
        challengeId: string,
        turnstileToken: string,
        options: { deferClear?: boolean } = {},
    ): Promise<boolean> {
        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        const resp = await backendAPI.post(
            PRESENCE_VERIFY_ENDPOINT,
            {
                challenge_id: challengeId,
                mode: 'turnstile',
                turnstile_token: turnstileToken,
                client_id: clientId || undefined,
            },
            { headers: buildPresenceHeaders(), silent: true },
        );
        const payload = resp?.data ?? resp;
        if (payload && typeof payload === 'object' && payload.ok === false) return false;
        activity.recordActivity('manual', true);
        hooks.resetIdleReportedSeq();
        if (!options.deferClear) {
            clearPresenceVerification(challengeId);
        }
        return true;
    }

    async function dismissPresenceVerification(challengeId?: string): Promise<boolean> {
        const targetId = String(challengeId || presenceVerification.value?.challengeId || '').trim();
        activity.recordActivity('modal_dismiss', true);
        hooks.resetIdleReportedSeq();
        clearPresenceVerification(targetId || undefined);
        if (!targetId) return true;
        try {
            const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
            const resp = await backendAPI.post(
                PRESENCE_VERIFY_ENDPOINT,
                {
                    challenge_id: targetId,
                    mode: 'user_dismiss',
                    client_id: clientId || undefined,
                },
                { headers: buildPresenceHeaders(), silent: true },
            );
            const payload = resp?.data ?? resp;
            if (payload && typeof payload === 'object' && payload.ok === false) return false;
            return true;
        } catch {
            return false;
        }
    }

    async function sendPresenceBeacon(
        path: string,
        {
            tokenOverride,
            force = false,
            preferBeacon = false,
        }: { tokenOverride?: string; force?: boolean; preferBeacon?: boolean } = {},
    ): Promise<void> {
        const isOfflinePath = path === PRESENCE_OFFLINE_ENDPOINT;
        if (isOfflinePath) {
            if (!force && (hooks.isDead() || hooks.hasSentOfflineBeacon())) return;
            hooks.markOfflineBeaconSent();
        }

        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        let deviceId = '';
        try {
            deviceId = getOrCreateGuestDeviceId();
        } catch {
            /* ignore */
        }

        const base = `${String(BACKEND_BASE_URL || '').replace(/\/$/, '')}${path}`;
        const url = clientId ? `${base}?client_id=${encodeURIComponent(clientId)}` : base;
        const token =
            tokenOverride !== undefined
                ? tokenOverride
                : typeof getBackendBearerToken === 'function'
                    ? getBackendBearerToken()
                    : '';
        const body = JSON.stringify({
            client_id: clientId || undefined,
            guest_device_id: deviceId || undefined,
        });

        const trySendTextBeacon = () => {
            if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
                return false;
            }
            const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
            return navigator.sendBeacon(url, blob);
        };

        const headers = buildPresenceHeaders({ 'Content-Type': 'application/json' }, tokenOverride);
        const fetchOptions: RequestInit = {
            method: 'POST',
            headers,
            credentials: 'include',
            body,
            keepalive: true,
        };
        try {
            if (preferBeacon && trySendTextBeacon()) return;
            if (token) {
                await fetch(url, fetchOptions);
                return;
            }
            if (trySendTextBeacon()) return;
            await fetch(url, fetchOptions);
        } catch {
            /* beacon 尽力而为 */
        }
    }

    function clearAutoAckInFlight(): void {
        autoAckInFlight.clear();
    }

    return {
        presenceVerification,
        getIdleChallengeSeconds,
        buildPresenceHeaders,
        loadPresenceConfig,
        setPresenceVerification,
        clearPresenceVerification,
        submitPresenceVerification,
        dismissPresenceVerification,
        sendPresenceBeacon,
        clearAutoAckInFlight,
    };
}
