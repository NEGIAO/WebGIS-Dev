import { setCachedQuotaSnapshot } from '@/api/quotaNotice';
import { apiAuthMe } from '@/api/backend/auth';
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
// 注意：此处**不得**静态导入 `@/api/backend`。
// 该路径是 `export *` 聚合桶（13 个 API 模块 + axios 实例 + 拦截器副作用），
// 静态导入无法被 tree-shake，会把整个 API 层拖进入口 chunk（实测 +37.6 kB gzip）。
// 深导入轻量 auth 门面；仅调用时加载 HTTP 实现，无 token 时不会触发。
import {
    clearAuthSession,
    getAuthToken,
    isGuestSession,
    markSessionExpired,
    syncUserRoleToUrl,
} from '@common/user/services/auth';
import { EMERGENCY_GUEST_MODE } from '@/config/publicRuntime';

type AuthUser = {
    username?: string;
    role?: string;
    requires_email_binding?: boolean;
    guest_uid?: string;
    [key: string]: unknown;
};

const AUTH_CHECK_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, timeoutMs = AUTH_CHECK_TIMEOUT_MS): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error('AUTH_CHECK_TIMEOUT'));
        }, timeoutMs);

        promise
            .then((value) => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch((error) => {
                clearTimeout(timer);
                reject(error);
            });
    });
}

export const useAuthStore = defineStore('authStore', () => {
    const user = ref<AuthUser | null>(null);
    const validatedToken = ref('');
    const checkingCount = ref(0);

    const isAuthChecking = computed(() => checkingCount.value > 0);
    const requiresEmailBinding = computed(() => user.value?.requires_email_binding === true);

    function beginAuthCheck() {
        checkingCount.value += 1;
    }

    function endAuthCheck() {
        checkingCount.value = Math.max(0, checkingCount.value - 1);
    }

    function resetValidation() {
        user.value = null;
        validatedToken.value = '';
    }

    async function ensureValidSession() {
        const token = getAuthToken();

        if (!token) {
            resetValidation();
            return false;
        }

        // 应急游客强制模式下：游客会话直接信任，不再向后端 apiAuthMe 请求验证。
        // 否则后端离线时请求抛异常 → clearAuthSession → 拒绝放行，访客将无法浏览。
        if (EMERGENCY_GUEST_MODE && isGuestSession()) {
            return true;
        }

        if (validatedToken.value === token) {
            return true;
        }

        try {
            // 按需加载 API 层（见文件头注释）：无 token 时上面已提前 return，不会走到这里
            const result = await withTimeout(apiAuthMe());
            const payload =
                result && typeof result === 'object' && 'data' in result
                    ? (result as { data: { user?: AuthUser } | unknown }).data
                    : result;
            const nextUser = typeof payload === 'object' && payload !== null && 'user' in payload
                ? (payload as { user?: AuthUser }).user
                : null;
            user.value = nextUser && typeof nextUser === 'object' ? (nextUser as AuthUser) : null;
            if (payload && typeof payload === 'object') {
                const quotaObj = (payload as { quota?: Record<string, unknown> }).quota;
                if (quotaObj && typeof quotaObj === 'object') {
                    setCachedQuotaSnapshot(quotaObj);
                }
            }
            validatedToken.value = token;
            if (user.value) syncUserRoleToUrl(user.value);
            return true;
        } catch (error: any) {
            // 会话过期 / token 失效走统一出口（提示 + 跳 /register 由 main.ts 事件监听负责）。
            // 网络超时、后端不可用等其它错误仍按原逻辑只清本地会话，不弹“会话过期”。
            const detailCode = String(error?.detailCode || '');
            const status = Number(error?.status || 0);
            const isSessionExpired =
                status === 401 &&
                detailCode !== 'LOGIN_REQUIRED' &&
                detailCode !== 'GUEST_NO_TOKEN' &&
                detailCode !== 'GUEST_TOKEN_REQUIRED';
            if (isSessionExpired) {
                markSessionExpired();
            } else {
                clearAuthSession();
            }
            resetValidation();
            return false;
        }
    }

    return {
        user,
        isAuthChecking,
        requiresEmailBinding,
        beginAuthCheck,
        endAuthCheck,
        resetValidation,
        ensureValidSession,
    };
});
