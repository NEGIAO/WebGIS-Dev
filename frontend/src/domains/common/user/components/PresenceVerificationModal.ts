/**
 * 疑似僵尸标签页真人验证遮罩（V3.7.39，2026-12-30 收敛至 GlobalLoading 统一遮罩）
 *
 * 当「前后端同时判定空闲」或「前端主动判定空闲（高优先级）」时，
 * 复用 GlobalLoading 统一 HUD 遮罩渲染倒计时、状态、操作按钮，
 * 并将 TurnstileWidget 通过 portalTarget 挂载进同一遮罩卡片。
 */
import { computed, defineComponent, onBeforeUnmount, ref, watch } from 'vue';
import TurnstileWidget from './TurnstileWidget.vue';
import { useLocale } from '@common/app/useLocale';
import {
    hideOverlay,
    OVERLAY_PORTAL_ID,
    overlayPortalReady,
    showOverlay,
    updateOverlay,
    type OverlayButton,
} from '@common/ui/loading';
import { useRealtimeStats } from '../composables/useRealtimeStats';

interface TurnstileWidgetExposed {
    requestToken: (action: 'presence_verify') => Promise<string>;
}

export default defineComponent({
    name: 'PresenceVerificationModal',
    components: { TurnstileWidget },
    setup() {
        const { t } = useLocale();
        const {
            presenceVerification,
            submitPresenceVerification,
            dismissPresenceVerification,
            clearPresenceVerification,
        } = useRealtimeStats();

        const turnstileRef = ref<TurnstileWidgetExposed | null>(null);
        const now = ref(Date.now());
        const submitting = ref(false);
        const error = ref('');
        const success = ref(false);
        const expired = ref(false);
        let attemptSeq = 0;
        let tickTimer: ReturnType<typeof setInterval> | null = null;
        let expireHideTimer: ReturnType<typeof setTimeout> | null = null;
        let pendingSuccessChallengeId: string | null = null;
        const overlayId = ref('');

        const challenge = computed(() => presenceVerification.value);
        const remainingSeconds = computed(() => {
            const current = challenge.value;
            if (!current) return 0;
            return Math.max(0, Math.ceil((current.expiresAt - now.value) / 1000));
        });
        const portalReady = computed(() => !!overlayId.value && overlayPortalReady.value);

        const stopTimers = () => {
            if (tickTimer) {
                clearInterval(tickTimer);
                tickTimer = null;
            }
            if (expireHideTimer) {
                clearTimeout(expireHideTimer);
                expireHideTimer = null;
            }
        };

        const resetState = () => {
            error.value = '';
            success.value = false;
            expired.value = false;
            submitting.value = false;
        };

        const buildButtons = (): OverlayButton[] => {
            if (expired.value || success.value) return [];
            return [
                {
                    id: 'dismiss',
                    label: t('auth.presenceVerifyDismiss'),
                    variant: 'secondary',
                    onClick: () => {
                        handleDismiss();
                        return false;
                    },
                },
                {
                    id: 'verify',
                    label: submitting.value ? t('auth.presenceVerifyChecking') : t('auth.presenceVerifyButton'),
                    variant: 'primary',
                    icon: 'shield',
                    loading: submitting.value,
                    disabled: submitting.value,
                    closeOnClick: false,
                    onClick: () => {
                        void handleVerify();
                        return false;
                    },
                },
            ];
        };

        const buildPatch = () => ({
            title: t('auth.presenceVerifyTitle'),
            message: t('auth.presenceVerifyDesc'),
            countdown: expired.value
                ? t('auth.presenceVerifyExpired')
                : t('auth.presenceVerifyCountdown', { seconds: remainingSeconds.value }),
            countdownExpired: expired.value,
            error: error.value,
            success: success.value ? t('auth.presenceVerifySuccess') : '',
            tone: (expired.value ? 'danger' : success.value ? 'success' : 'brand') as 'danger' | 'success' | 'brand',
            buttons: buildButtons(),
            buttonLayout: 'stack' as const,
            portalTarget: true,
        });

        const syncOverlay = () => {
            if (!overlayId.value) return;
            updateOverlay(overlayId.value, buildPatch());
        };

        const closeOverlay = () => {
            if (!overlayId.value) return;
            const id = overlayId.value;
            overlayId.value = '';
            hideOverlay(id, 'action');
        };

        const markExpired = () => {
            if (expired.value) return;
            expired.value = true;
            if (tickTimer) {
                clearInterval(tickTimer);
                tickTimer = null;
            }
            syncOverlay();
            expireHideTimer = setTimeout(() => {
                expireHideTimer = null;
                clearPresenceVerification();
            }, 1500);
        };

        const handleDismiss = () => {
            const current = challenge.value;
            attemptSeq += 1;
            stopTimers();
            pendingSuccessChallengeId = null;
            submitting.value = false;
            error.value = '';
            closeOverlay();
            if (!current || expired.value || success.value) {
                clearPresenceVerification(current?.challengeId);
                return;
            }
            void dismissPresenceVerification(current.challengeId);
        };

        const handleVerify = async () => {
            const current = challenge.value;
            if (!current || submitting.value || expired.value || success.value) return;
            const widget = turnstileRef.value;
            if (!widget) {
                error.value = t('auth.presenceVerifyMissing');
                syncOverlay();
                return;
            }
            const seq = ++attemptSeq;
            submitting.value = true;
            error.value = '';
            syncOverlay();
            try {
                const token = await widget.requestToken('presence_verify');
                if (seq !== attemptSeq) return;
                now.value = Date.now();
                if (expired.value || remainingSeconds.value <= 0) {
                    markExpired();
                    return;
                }
                const ok = await submitPresenceVerification(current.challengeId, token, { deferClear: true });
                if (seq !== attemptSeq) return;
                if (!ok) {
                    error.value = t('auth.presenceVerifyFailed');
                    syncOverlay();
                    return;
                }
                success.value = true;
                syncOverlay();
                pendingSuccessChallengeId = current.challengeId;
                expireHideTimer = setTimeout(() => {
                    expireHideTimer = null;
                    const id = pendingSuccessChallengeId || current.challengeId;
                    pendingSuccessChallengeId = null;
                    clearPresenceVerification(id);
                }, 700);
            } catch (e: any) {
                if (seq !== attemptSeq) return;
                const message = String(e?.message || '').trim();
                error.value = message || t('auth.presenceVerifyFailed');
                now.value = Date.now();
                if (remainingSeconds.value <= 0) markExpired();
                else syncOverlay();
            } finally {
                if (seq === attemptSeq) {
                    submitting.value = false;
                    syncOverlay();
                }
            }
        };

        watch(
            () => challenge.value?.challengeId || '',
            (challengeId) => {
                attemptSeq += 1;
                stopTimers();
                resetState();
                if (!challengeId) {
                    closeOverlay();
                    return;
                }
                now.value = Date.now();
                const handle = showOverlay({
                    id: 'presence-verification',
                    icon: 'shield',
                    size: 'sm',
                    showClose: true,
                    closeOnOverlay: false,
                    closeOnEsc: true,
                    ...buildPatch(),
                    onClose: (reason) => {
                        overlayId.value = '';
                        // 其他弹层临时顶替时绝不误向后端取消人机验证挑战
                        if (reason === 'replace') return;
                        handleDismiss();
                    },
                });
                overlayId.value = handle.id;

                if (remainingSeconds.value <= 0) {
                    markExpired();
                    return;
                }
                tickTimer = setInterval(() => {
                    // 已提交 Turnstile/后端校验中：冻结倒计时，避免 8s Siteverify 耗时误判超时
                    if (submitting.value) return;
                    now.value = Date.now();
                    if (remainingSeconds.value <= 0) {
                        markExpired();
                    } else {
                        syncOverlay();
                    }
                }, 500);
            },
            { immediate: true },
        );

        onBeforeUnmount(() => {
            attemptSeq += 1;
            stopTimers();
            closeOverlay();
            if (pendingSuccessChallengeId) {
                const id = pendingSuccessChallengeId;
                pendingSuccessChallengeId = null;
                clearPresenceVerification(id);
            }
        });

        return {
            turnstileRef,
            portalReady,
            portalId: OVERLAY_PORTAL_ID,
        };
    },
});
