// 应用路由表：登录/落地/主页等页面入口，含分享模式与鉴权守卫逻辑
import {
    createRouter,
    createWebHashHistory,
    type RouteLocationNormalized,
} from 'vue-router';

// RouteMeta 模块增强：路由守卫使用的自定义元字段（纯类型声明，无运行时影响）
declare module 'vue-router' {
    interface RouteMeta {
        requiresAuth?: boolean;
        skipAuthCheck?: boolean;
    }
}
const LandingView = () => import('../app/LandingView.vue');
// RegisterView 仅 /register 路由使用，改为按需加载：
// 避免把 2600+ 行组件及其 api/backend→axios 依赖链拉入首屏关键路径（性能追踪实测）。
const RegisterView = () => import('../app/RegisterView.vue');
import { useAuthStore } from '@common/user/stores/useAuthStore';
import { useAppStore } from '@common/app/stores/useAppStore';
import { useUrlParamStore } from '@common/url-state/stores/useUrlParamStore';
import { hideLoading, showLoading } from '@common/ui/loading';
import { translate as t } from '@common/app/useLocale';
import {
    buildUserTypeTag,
    persistPositionCode,
    persistPositionCodeFromUrl,
    getAuthToken,
    getAuthUser,
} from '@common/user/services/auth';
import { injectGuestTokenForShareMode } from '@common/user/services/guestIdentity';
import { EMERGENCY_GUEST_MODE } from '@/config/publicRuntime';

const HomeView = () => import('./lazyHomeViewLoader').then((mod) => mod.loadHomeView());

//首屏延迟map，遮罩，避免网络不好白屏
// 首屏 Loading 隐藏延迟：map-core-ready（首屏关键瓦片就绪）后保留短缓冲 280ms，
// 供遮罩平滑淡出并避免刚就绪时硬切闪烁。
const MAP_ENGINE_LOADING_HIDE_DELAY_MS = 280;

const router = createRouter({
    history: createWebHashHistory(),
    routes: [
        {
            path: '/',
            name: 'landing',
            component: LandingView,
            meta: { requiresAuth: false },
        },
        {
            path: '/register',
            name: 'register',
            component: RegisterView,
            meta: { requiresAuth: false },
        },
        {
            path: '/oauth/callback',
            name: 'oauth-callback',
            component: () => import('../app/OAuthCallbackView.vue'),
            meta: { requiresAuth: false, skipAuthCheck: true },
        },
        {
            path: '/home',
            name: 'home',
            component: HomeView,
            meta: { requiresAuth: true },
        },
        {
            path: '/terms',
            name: 'terms',
            component: () => import('../app/TermsOfService.vue'),
            meta: { requiresAuth: false },
        },
        {
            path: '/privacy',
            name: 'privacy',
            component: () => import('../app/PrivacyPolicy.vue'),
            meta: { requiresAuth: false },
        },
        {
            path: '/:pathMatch(.*)*',
            name: 'not-found',
            component: () => import('../app/NotFoundView.vue'),
            meta: { requiresAuth: false },
        },
    ],
});

import { normalizeBinaryFlag } from '@common/utils/normalize';

function readRouteQueryValue(route: RouteLocationNormalized, key: string) {
    const raw = route?.query?.[key];
    if (Array.isArray(raw)) {
        return String(raw[0] ?? '').trim();
    }
    return String(raw ?? '').trim();
}

function readShareFlagFromRoute(route: RouteLocationNormalized) {
    const routeShareFlag = readRouteQueryValue(route, 's');
    if (routeShareFlag) {
        return normalizeBinaryFlag(routeShareFlag, '0') === '1';
    }

    if (typeof window === 'undefined') return false;

    // hash 内的查询参数已由 vue-router 解析进 route.query；此处再读 window.location.hash
    // 会在守卫重定向期间读到尚未更新的旧分享 URL（s=1），导致反复签发/重定向。
    // 仅保留 hash 外层 search 的兜底（兼容 ?s=1#/home 形式）。
    const searchParams = new URLSearchParams(
        String(window.location.search || '').replace(/^\?/, ''),
    );
    const shareFlag = searchParams.get('s');
    return normalizeBinaryFlag(shareFlag, '0') === '1';
}

function stripUtFromPath(fullPath: string): string {
    const raw = String(fullPath || '/home');
    const hashIdx = raw.indexOf('#');
    const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const hashFragment = hashIdx >= 0 ? raw.slice(hashIdx) : '';
    const queryIdx = withoutHash.indexOf('?');
    if (queryIdx < 0) return raw || '/home';
    const pathPart = withoutHash.slice(0, queryIdx);
    const queryPart = withoutHash.slice(queryIdx + 1);
    if (!queryPart) return `${pathPart || '/home'}${hashFragment}`;
    const params = new URLSearchParams(queryPart);
    if (!params.has('ut')) return fullPath;
    params.delete('ut');
    const nextQuery = params.toString();
    return `${nextQuery ? `${pathPart}?${nextQuery}` : pathPart}${hashFragment}`;
}

function cacheRoutePositionCode(route: RouteLocationNormalized) {
    const routePosCode = readRouteQueryValue(route, 'p');
    if (routePosCode) {
        persistPositionCode(routePosCode);
        return;
    }
    persistPositionCodeFromUrl();
}

export async function authNavigationGuard(
    to: RouteLocationNormalized,
    from: RouteLocationNormalized,
) {
    const requiresAuth = !!to.meta?.requiresAuth;
    const isHomeRoute = to.name === 'home';
    // 分享模式仅对 /home 生效：避免重定向到 /register 期间仍按旧 URL 的 s=1 反复注入。
    const shareModeEnabled = isHomeRoute && readShareFlagFromRoute(to);
    const shouldCheckAuth = (requiresAuth || to.name === 'register') && !to.meta?.skipAuthCheck;
    let shouldRelayLoadingToHome = false;

    const urlParamStore = useUrlParamStore();
    const routeQueryParams = {
        lng: readRouteQueryValue(to, 'lng'),
        lat: readRouteQueryValue(to, 'lat'),
        z: readRouteQueryValue(to, 'z'),
        l: readRouteQueryValue(to, 'l'),
        s: readRouteQueryValue(to, 's'),
        loc: readRouteQueryValue(to, 'loc'),
        p: readRouteQueryValue(to, 'p'),
        view: readRouteQueryValue(to, 'view'),
    };

    if (isHomeRoute) {
        // 同一路由 query/hash 变化也需要刷新 pending params，供刷新恢复与前进/后退同步使用。
        urlParamStore.extractAndStorePendingParams(routeQueryParams);
    }

    // Guard 1: Ignore pure query/hash changes (parameter updates only).
    // 注意：分享模式注入必须放在该早退之前——/home → /home?s=1 属于纯 query 变化，
    // 此前会在注入前直接 return true，导致分享链接进入时缺少游客身份。
    const isRealNavigation = !from || from.path !== to.path;

    // 真实导航进入 /home 时经 lazyHomeViewLoader 并行预取 HomeView 与 runtimeMapTokens（仅已有 token 时抢跑，
    // 避免 router/index.ts 直接引用 runtimeMapTokens 给 entry chunk 增加 preload 依赖表）。
    const prefetchHome = (withTokens: boolean) => {
        void import('./lazyHomeViewLoader')
            .then((m) => m.preloadHomeEntry(withTokens))
            .catch(() => undefined);
    };

    if (isHomeRoute && isRealNavigation) {
        const hasBearerToken = Boolean(getAuthToken());
        if (hasBearerToken || shareModeEnabled || EMERGENCY_GUEST_MODE) {
            prefetchHome(hasBearerToken);
        }
    }

    // ========== CRITICAL: Share Mode Bypass (Highest Priority) ==========
    // [优先级 1] 如果 s=1（分享模式），直接注入访客令牌，绕过登录
    if (shareModeEnabled && !getAuthToken()) {
        const guestInjected = await injectGuestTokenForShareMode();
        if (guestInjected) {
            console.warn('[Router] Share mode detected: Guest token injected');
            if (isRealNavigation) {
                prefetchHome(true);
            }
            // 继续到下一步（参数提取）
        } else {
            // V3.7.16：无 token 不再允许匿名浏览（后端所有 API 返回 401）。
            // 签发失败（未配置 GUEST_TOKEN_SECRET / 限频 / 网络异常）必须重定向登录页。
            console.warn('[Router] Failed to inject guest token for share mode; redirecting to register');
            cacheRoutePositionCode(to);
            return {
                name: 'register',
                query: { redirect: stripUtFromPath(to.fullPath) },
            };
        }
    }

    if (!isRealNavigation) {
        return true;
    }

    // ========== Standard Authentication Flow ==========
    if (!shouldCheckAuth) {
        return true;
    }

    const appStore = useAppStore();
    const skipAuthLoading = appStore.isInitialGisLoadComplete && isHomeRoute;
    const authStore = useAuthStore();
    authStore.beginAuthCheck();
    if (!skipAuthLoading) {
        showLoading(t('loading.authCheck'));
    }
    try {
        const isLoggedIn = await authStore.ensureValidSession();
        const bindingRequired =
            authStore.requiresEmailBinding === true ||
            getAuthUser()?.requires_email_binding === true;

        // 未登录时：应急游客强制模式下直接注入游客令牌放行浏览；否则走原登录流程重定向 register。
        if (requiresAuth && !isLoggedIn && !shareModeEnabled) {
            cacheRoutePositionCode(to);
            if (EMERGENCY_GUEST_MODE) {
                await injectGuestTokenForShareMode();
                // 不返回重定向；游客令牌已注入，继续走下方 home 逻辑放行
            } else {
                return {
                    name: 'register',
                    query: { redirect: stripUtFromPath(to.fullPath) },
                };
            }
        }

        if (requiresAuth && isLoggedIn && bindingRequired && !shareModeEnabled) {
            cacheRoutePositionCode(to);
            return {
                name: 'register',
                query: { redirect: stripUtFromPath(to.fullPath) },
            };
        }

        if (to.name === 'register' && isLoggedIn && !bindingRequired && !shareModeEnabled) {
            showLoading(t('loading.mapEngine'), {
                hideDelayMs: MAP_ENGINE_LOADING_HIDE_DELAY_MS,
            });
            shouldRelayLoadingToHome = true;
            const ut = buildUserTypeTag(authStore.user || getAuthUser());
            return ut ? { name: 'home', query: { ut } } : { name: 'home' };
        }

        if (isHomeRoute) {
            // V3.7.13：能到达这里的游客身份均已在上方注入（分享模式 / 应急游客模式），
            // 已登录用户走 /auth/me 验证。landing / register 一律不签发 guest token。
            showLoading(t('loading.mapEngine'), {
                hideDelayMs: MAP_ENGINE_LOADING_HIDE_DELAY_MS,
            });
            shouldRelayLoadingToHome = true;
        }

        return true;
    } finally {
        authStore.endAuthCheck();
        if (!shouldRelayLoadingToHome) {
            hideLoading();
        }
    }
}

router.beforeEach(authNavigationGuard);

export default router;
