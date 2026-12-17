/**
 * 疑似僵尸标签页真人验证模态（V3.7.39）
 *
 * 后端在检测到标签页长时间无业务 API 活动后下发挑战（SSE presence_verify
 * 或 presence/ping 响应）。本组件以不可点击遮罩关闭的模态展示倒计时，
 * 用户点击按钮后唤起 Turnstile（action=presence_verify）并提交结果。
 * 超时未响应时后端会撤销会话令牌，前端既有 401 SESSION_EXPIRED 流程
 * 自动清会话并跳转登录页。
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
            clearPresenceVerification,
        } = useRealtimeStats();

        const turnstileRef = ref<TurnstileWidgetExposed | null>(null);
        const now = ref(Date.now());
        const submitting = ref(false);
        const error = ref('');
        const success = ref(false);
        const expired = ref(false);
        let tickTimer: ReturnType<typeof setInterval> | null = null;
        let expireHideTimer: ReturnType<typeof setTimeout> | null = null;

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
            submitting.value = true;
            error.value = '';
            try {
                const token = await widget.requestToken('presence_verify');
                now.value = Date.now();
                if (expired.value || remainingSeconds.value <= 0) {
                    markExpired();
                    return;
                }
                const ok = await submitPresenceVerification(current.challengeId, token);
                if (!ok) {
                    error.value = t('auth.presenceVerifyFailed');
                    return;
                }
                success.value = true;
                expireHideTimer = setTimeout(() => {
                    expireHideTimer = null;
                    clearPresenceVerification(current.challengeId);
                }, 700);
            } catch (e: any) {
                const message = String(e?.message || '').trim();
                error.value = message || t('auth.presenceVerifyFailed');
                now.value = Date.now();
                if (remainingSeconds.value <= 0) markExpired();
            } finally {
                submitting.value = false;
            }
        };

        onBeforeUnmount(() => {
            stopTimers();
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
        };
    },
});
