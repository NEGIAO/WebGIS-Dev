import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import { useMessage } from '@common/shell/useMessage';
import { loadLocaleMessages, translate } from '@common/app/useLocale';
import {
    AUTH_CHANGED_EVENT,
    getAuthToken,
    getAuthUser,
    SESSION_EXPIRED_EVENT,
    setGuestUserSnapshot,
    syncUserRoleToUrl,
} from '@common/user/services/auth';
import { apiAuthMe } from '@/api/backend/auth';
import { getGuestToken, getStoredGuestUser, setStoredGuestUser } from '@common/user/services/guestTokenStore';
// 深导入：禁止从 './stores' 聚合桶取 store。
// 该桶以 `export *` 汇总 14 个 store（含 OL / chat / data-import 域），
// `export *` 对含副作用的模块无法被 tree-shake，会把整张 store 图拖进入口 chunk。
import { useAppStore } from '@common/app/stores/useAppStore';
import { useAuthStore } from '@common/user/stores/useAuthStore';
import { canSyncPreferencesRemotely, useUserPreferencesStore } from '@common/user/stores/useUserPreferencesStore';
import { clearCachedQuotaSnapshot } from '@/api/quotaNotice';
import { injectAppVersionToUrl } from '@common/url-state/appVersionQuery';
import { installMobileViewportLock } from '@/utils/mobileViewportLock';
import { installChunkLoadRecovery } from '@/utils/chunkLoadRecovery';

// V3.7.40：移动端整页缩放锁（保留地图双指缩放），必须在应用挂载前安装。
installMobileViewportLock();

// V3.7.12：首页加载即把构建版本写入 URL search（?v=3.7.12），
// 供缓存标识与人工排查；replaceState 不新增历史记录、不触发路由重建。
injectAppVersionToUrl();

const app = createApp(App);
const pinia = createPinia();

// V3.7.48：发版后旧分片 404 / CDN 缓存 404 的整页恢复（vite:preloadError + router.onError）。
// 必须在 app.use(router) 之前安装：初始导航期间按需路由组件加载失败时也要能捕获。
installChunkLoadRecovery(router, {
    onBlocked: () => {
        const message = useMessage();
        message.ensureMessageHost('top-center');
        message.error(translate('common.chunkLoadRecoveryBlocked'), { duration: 6000 });
    },
});

app.use(pinia);
app.use(router);

// 会话过期统一出口：任意 API 检测到 token 失效后派发该事件，
// 这里统一弹提示并强制回注册/登录页，避免各调用点各弹一套文案、各跳各的页面。
window.addEventListener(SESSION_EXPIRED_EVENT, () => {
    clearCachedQuotaSnapshot();
    try {
        useAuthStore(pinia).resetValidation();
        useAppStore(pinia).resetGisInitComplete();
    } catch {
        // ignore if pinia unavailable
    }
    const message = useMessage();
    message.ensureMessageHost('top-center');
    message.error(translate('account.messages.sessionExpired'), { duration: 5000 });
    // 分片失败时由 chunkLoadRecovery 的 router.onError 触发整页恢复，这里只需吞掉拒绝
    void router.replace('/register').catch(() => {});
});

// 三类身份（admin / registered / guest）统一周期性会话体检：
// 页面长时间停留时用户可能不再触发业务 API，管理员删 token 或 token 到期就不会被发现。
// /api/auth/me 为免配额只读端点；仅在本地确实持有任一 token 时探测，失败由 API 拦截器
// 统一走 SESSION_EXPIRED → 提示 → /register。
const SESSION_CHECK_INTERVAL_MS = 60_000;
let _sessionCheckInFlight = false;
window.setInterval(async () => {
    if (_sessionCheckInFlight) return;
    if (!getAuthToken() && !getGuestToken()) return;
    _sessionCheckInFlight = true;
    try {
        // apiAuthMe 为轻量门面，调用时才按需加载 authEndpoints/axios 依赖链
        await apiAuthMe({ silent: true });
    } catch {
        /* 401 已由拦截器统一处理；其它失败静默，不打断浏览 */
    } finally {
        _sessionCheckInFlight = false;
    }
}, SESSION_CHECK_INTERVAL_MS);

// 尽早拉完整语言包，避免登录页等首屏在 preferences 网络返回前泄漏 auth.* key
void loadLocaleMessages();

function runWhenIdle(fn: () => void, fallbackMs: number) {
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(fn, { timeout: 4000 });
    } else {
        window.setTimeout(fn, fallbackMs);
    }
}

const userPreferencesStore = useUserPreferencesStore(pinia);
// 本地偏好同步读取避免闪主题/语言；远端 /api/auth/preferences 延后至非 / 路由空闲后同步
void userPreferencesStore.bootstrap({ deferRemote: true });

let lastSyncedRemotePrefsScope: string | null = null;
function currentRemotePrefsScope(): string | null {
    const token = getAuthToken();
    if (token) return `auth:${token.slice(-16)}`;
    const guestToken = getGuestToken();
    if (guestToken) return `guest:${guestToken.slice(-16)}`;
    return null;
}
function scheduleRemotePreferencesSync() {
    if (!canSyncPreferencesRemotely()) {
        lastSyncedRemotePrefsScope = null;
        return;
    }
    const scope = currentRemotePrefsScope();
    if (!scope || lastSyncedRemotePrefsScope === scope) return;
    lastSyncedRemotePrefsScope = scope;
    runWhenIdle(() => {
        if (currentRemotePrefsScope() !== scope) return;
        void userPreferencesStore.loadPreferences({ force: true, silent: true });
    }, 2000);
}
let _guestUserBackfillInFlight = false;
function syncHomeUserRoleToUrl(): void {
    const authStore = useAuthStore(pinia);
    const activeUser = authStore.user || getAuthUser();
    if (activeUser) {
        syncUserRoleToUrl(activeUser);
        return;
    }
    if (getAuthToken()) return;
    const guestToken = getGuestToken();
    if (!guestToken) return;
    const storedGuest = getStoredGuestUser();
    if (storedGuest) {
        authStore.user = storedGuest;
        setGuestUserSnapshot(storedGuest);
        syncUserRoleToUrl(storedGuest);
        return;
    }
    if (_guestUserBackfillInFlight) return;
    _guestUserBackfillInFlight = true;
    void apiAuthMe({ silent: true })
        .then((result: any) => {
            const payload =
                result && typeof result === 'object' && 'data' in result ? result.data : result;
            const nextUser =
                payload && typeof payload === 'object' && 'user' in payload ? payload.user : null;
            if (!nextUser || typeof nextUser !== 'object') return;
            if (getAuthToken() || getGuestToken() !== guestToken) return;
            setStoredGuestUser(nextUser);
            useAuthStore(pinia).user = nextUser;
            setGuestUserSnapshot(nextUser);
            if (router.currentRoute.value?.path === '/home') syncUserRoleToUrl(nextUser);
        })
        .catch(() => undefined)
        .finally(() => {
            _guestUserBackfillInFlight = false;
        });
}

window.addEventListener(AUTH_CHANGED_EVENT, () => {
    if (router.currentRoute.value?.path === '/home') {
        syncHomeUserRoleToUrl();
    }
    if (router.currentRoute.value?.path !== '/') {
        scheduleRemotePreferencesSync();
    } else if (!canSyncPreferencesRemotely()) {
        lastSyncedRemotePrefsScope = null;
    }
});

// V3.7.13 架构收敛：游客身份不再在应用入口无条件签发。
// landing 根目录是纯展示页，零签发零验证；只有进入 /home 时由路由守卫按需签发，
// 避免自动化脚本访问首页即获得有效 token 并计入在线人数。

// 进入地图主页后自动定位标记（V3.7.13）：后端 IP 定位成功即写 loc=ip；
// 仅 /home 触发（落地页 / 不需要定位标记），GPS 授权仍由既有流程覆盖为 loc=gps。
// 失败静默不写 loc；markIpLocationFromBackend 内部保证整页只执行一次。
router.afterEach((to) => {
    if (to.path !== '/') {
        scheduleRemotePreferencesSync();
    }
    if (to.path === '/home') {
        syncHomeUserRoleToUrl();
        void import('@common/map-view/services/autoLocationMark')
            .then(({ markIpLocationFromBackend }) => markIpLocationFromBackend(to.path))
            .catch(() => {
                /* 分片失败由 chunkLoadRecovery 统一整页恢复，避免未捕获拒绝 */
            });
    }
});

// Mount immediately so RouterView and GlobalLoading can render during async guards.
app.mount('#app');

// Keep message host initialization after router ready.
// 初始导航失败（如分片 404）时 isReady 会 reject，须先 catch 再 finally，避免未捕获拒绝。
router.isReady()
    .catch(() => undefined)
    .finally(() => {
        queueMicrotask(() => {
            const message = useMessage();
            message.ensureMessageHost('top-center');
            // V3.7.18：宿主就位后延后至空闲期按需加载并查版本（原生 fetch，不引入 axios / client.ts）。
            // 内部全程静默降级（后端未就绪 / 超时 / 版本回退均跳过），不阻断首屏。
            runWhenIdle(() => {
                void import('@common/app/useAppVersionCheck')
                    .then(({ checkAppVersionStale }) => checkAppVersionStale())
                    .catch(() => undefined);
            }, 2500);
        });
    });
