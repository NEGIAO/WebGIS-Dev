/**
 * 疑似僵尸标签页真人验证模态（V3.7.39，2026-12-19 升级前后端协同与可关闭确认）
 *
 * 当「前后端同时判定空闲」或「前端主动判定空闲（高优先级）」时弹出倒计时模态。
 * 用户可点击主按钮完成 Turnstile（action=presence_verify），也可直接点击右上角
 * 关闭按钮或「我仍在操作」按钮确认恢复为真人（即使 Turnstile 正卡在验证中）。
 * 超时未响应时后端撤销会话令牌，前端既有 401 SESSION_EXPIRED 流程自动退出登录。
 */
import { computed, defineComponent, onBeforeUnmount, ref, watch } from 'vue';
import UiDialog from '@common/ui/UiDialog.vue';
import TurnstileWidget from './TurnstileWidget.vue';
import { useLocale } from '@common/app/useLocale';
import { useRealtimeStats } from '../composables/useRealtimeStats';

interface TurnstileWidgetExposed {
    requestToken: (action: 'presence_verify') => Promise<string>;
}

export default defineComponent({
    name: 'PresenceVerificationModal',
    components: { UiDialog, TurnstileWidget },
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

        const challenge = computed(() => presenceVerification.value);
        const open = computed(() => !!challenge.value);
        const remainingSeconds = computed(() => {
            const current = challenge.value;
            if (!current) return 0;
            return Math.max(0, Math.ceil((current.expiresAt - now.value) / 1000));
        });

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

        const markExpired = () => {
            if (expired.value) return;
            expired.value = true;
            if (tickTimer) {
                clearInterval(tickTimer);
                tickTimer = null;
            }
            expireHideTimer = setTimeout(() => {
                expireHideTimer = null;
                clearPresenceVerification();
            }, 1500);
        };

        watch(
            () => challenge.value?.challengeId || '',
            (challengeId) => {
                attemptSeq += 1;
                stopTimers();
                resetState();
                if (!challengeId) return;
                now.value = Date.now();
                if (remainingSeconds.value <= 0) {
                    markExpired();
                    return;
                }
                tickTimer = setInterval(() => {
                    // 已提交 Turnstile/后端校验中：冻结倒计时，避免 8s Siteverify
                    // 耗时导致弹层在等待响应期间被误判超时关闭。
                    if (submitting.value) return;
                    now.value = Date.now();
                    if (remainingSeconds.value <= 0) markExpired();
                }, 500);
            },
            { immediate: true },
        );

        const handleVerify = async () => {
            const current = challenge.value;
            if (!current || submitting.value || expired.value || success.value) return;
            const widget = turnstileRef.value;
            if (!widget) {
                error.value = t('auth.presenceVerifyMissing');
                return;
            }
            const seq = ++attemptSeq;
            submitting.value = true;
            error.value = '';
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
                    return;
                }
                success.value = true;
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
            } finally {
                if (seq === attemptSeq) {
                    submitting.value = false;
                }
            }
        };

        /** 关闭弹窗或点击「我仍在操作」：立即中断 Turnstile 等待并通知后端恢复在线。 */
        const handleDismiss = () => {
            const current = challenge.value;
            attemptSeq += 1;
            stopTimers();
            pendingSuccessChallengeId = null;
            submitting.value = false;
            error.value = '';
            if (!current || expired.value || success.value) {
                clearPresenceVerification(current?.challengeId);
                return;
            }
            void dismissPresenceVerification(current.challengeId);
        };

        onBeforeUnmount(() => {
            attemptSeq += 1;
            stopTimers();
            if (pendingSuccessChallengeId) {
                const id = pendingSuccessChallengeId;
                pendingSuccessChallengeId = null;
                clearPresenceVerification(id);
            }
        });

        return {
            t,
            turnstileRef,
            open,
            expired,
            remainingSeconds,
            submitting,
            error,
            success,
            handleVerify,
            handleDismiss,
        };
    },
});
