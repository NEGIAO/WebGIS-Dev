/**
 * 构建分片加载失败恢复（发版后旧 hash 404 / 边缘缓存 404）
 *
 * ## 背景
 * 前端产物按内容哈希分片（`assets/RegisterView-<hash>.js` 等）。发版后旧分片被整体替换，
 * 仍持有旧入口 / 旧分片的页面（长时间停留的标签页、缓存了旧 index.html 的客户端）在按需
 * 加载路由时会拿到 404，浏览器抛出 `Failed to fetch dynamically imported module`
 * （Firefox / Safari 文案不同）。若 CDN 同时把 404 当作长缓存响应（实测生产
 * `webgis.negiao.cn` 的 404 带 `Cache-Control: max-age=31536000`），同一 URL 会在浏览器
 * 与边缘节点被长期钉死，仅靠用户再次点击永远无法恢复。
 *
 * ## 策略
 * 仅对「分片加载失败」类错误做一次受保护的整页重载：
 *   1. `vite:preloadError`：Vite 预加载助手在 modulepreload / CSS 预加载或动态 `import()`
 *      失败时派发（构建产物覆盖全部动态导入）；
 *   2. `router.onError`：路由导航期间的错误（含按需路由组件加载失败）。
 * 重载前把失败导航的目标路由写入 URL hash（`history.replaceState`，不触发 `hashchange`
 * 与路由跳转），重载后直接落在目标页；并用 `sessionStorage` 记录最近一次恢复时间，
 * 保护窗口内再次失败不再重载（避免分片确实缺失、或 404 已被浏览器缓存时的无限刷新循环），
 * 改为回调 `onBlocked` 提示用户强制刷新。
 *
 * 离线（`navigator.onLine === false`）不重载，也不消耗保护窗口；存储不可用（隐私模式等
 * 无法持久化保护时间戳）时同样不重载，直接按 `onBlocked` 提示手动处理。
 */

import type { Router } from 'vue-router';

/** 最近一次自动恢复的时间戳（跨整页重载保留，用于阻止刷新循环） */
const RELOAD_GUARD_KEY = 'webgis:chunk-recovery-at';

/** 保护窗口：窗口期内同一会话只自动重载一次 */
export const CHUNK_RECOVERY_GUARD_WINDOW_MS = 30_000;

/** 各浏览器 / 构建工具的分片加载失败文案（匹配为尽力而为，未命中仅退化为不自动恢复） */
const CHUNK_ERROR_MARKERS = [
    'Failed to fetch dynamically imported module', // Chromium
    'error loading dynamically imported module', // Firefox
    'Importing a module script failed', // Safari
    'Unable to preload CSS', // Vite 预加载助手：CSS 预加载失败
    'Loading chunk', // 通用分片加载失败（webpack 风格文案）
    'Loading CSS chunk',
];

export type ChunkRecoveryResult = 'skipped' | 'reloaded' | 'blocked';

export type ChunkRecoveryStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface ChunkRecoveryOptions {
    /** 失败导航的目标路由（`to.fullPath`）：重载前写入 hash，重载后直达 */
    targetPath?: string;
    /** 整页重载实现（测试注入） */
    reload?: (targetPath?: string) => void;
    /** 当前时间（测试注入） */
    now?: () => number;
    /** 保护窗口存储；显式传 `null` 表示不可用（测试注入） */
    storage?: ChunkRecoveryStorage | null;
    /** 在线判定（测试注入） */
    isOnline?: () => boolean;
}

/** 是否属于「动态分片 / 预加载资源加载失败」类错误 */
export function isChunkLoadError(error: unknown): boolean {
    const name = String((error as { name?: unknown } | null)?.name ?? '');
    if (name === 'ChunkLoadError') return true;
    const message = String((error as { message?: unknown } | null)?.message ?? error ?? '');
    return CHUNK_ERROR_MARKERS.some((marker) => message.includes(marker));
}

/** 本页面实例是否已发起过重载（同一导航的 preloadError 与 router.onError 只重载一次） */
let reloadRequested = false;

function defaultStorage(): ChunkRecoveryStorage | null {
    if (typeof window === 'undefined') return null;
    try {
        return window.sessionStorage ?? null;
    } catch {
        return null;
    }
}

function defaultIsOnline(): boolean {
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
}

function readLastRecoveryAt(storage: ChunkRecoveryStorage | null): number | null {
    if (!storage) return null;
    try {
        const raw = storage.getItem(RELOAD_GUARD_KEY);
        if (!raw) return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    } catch {
        return null;
    }
}

function writeLastRecoveryAt(storage: ChunkRecoveryStorage, timestamp: number): void {
    try {
        storage.setItem(RELOAD_GUARD_KEY, String(timestamp));
    } catch {
        /* 存储写入失败不影响重载本身 */
    }
}

/** 整页重载；有目标路由时先改 hash（replaceState 不触发路由监听），重载后直达目标页 */
function defaultReload(targetPath?: string): void {
    if (typeof window === 'undefined') return;
    if (targetPath && targetPath.startsWith('/') && !targetPath.startsWith('//')) {
        try {
            const url = new URL(window.location.href);
            url.hash = `#${targetPath}`;
            window.history.replaceState(window.history.state, '', url.toString());
        } catch {
            /* 地址改写失败时仍按当前地址整页重载 */
        }
    }
    window.location.reload();
}

/**
 * 对分片加载失败执行受保护的整页重载。
 *
 * @returns
 *  - `'skipped'`：非分片错误 / 离线 / 本页已发起过重载；
 *  - `'reloaded'`：已写入保护时间戳并触发重载；
 *  - `'blocked'`：保护窗口内（上次自动重载未恢复）或存储不可用，未重载，
 *    调用方应提示用户强制刷新。
 */
export function recoverFromChunkLoadError(
    error: unknown,
    options: ChunkRecoveryOptions = {},
): ChunkRecoveryResult {
    if (!isChunkLoadError(error)) return 'skipped';
    if (reloadRequested) return 'skipped';
    if (!(options.isOnline ?? defaultIsOnline)()) return 'skipped';

    const storage = options.storage !== undefined ? options.storage : defaultStorage();
    if (!storage) return 'blocked';

    const now = (options.now ?? Date.now)();
    const last = readLastRecoveryAt(storage);
    if (last !== null && now - last >= 0 && now - last < CHUNK_RECOVERY_GUARD_WINDOW_MS) {
        return 'blocked';
    }

    reloadRequested = true;
    writeLastRecoveryAt(storage, now);
    (options.reload ?? defaultReload)(options.targetPath);
    return 'reloaded';
}

export interface InstallChunkRecoveryOptions extends Omit<ChunkRecoveryOptions, 'targetPath'> {
    /** 保护窗口拦截（或存储不可用）时的用户提示入口 */
    onBlocked?: () => void;
}

/**
 * 安装全局分片加载失败恢复：`vite:preloadError` + `router.onError`。
 *
 * @returns 卸载函数（测试 / 热更新使用）
 */
export function installChunkLoadRecovery(
    router: Router,
    options: InstallChunkRecoveryOptions = {},
): () => void {
    if (typeof window === 'undefined') return () => {};
    const { onBlocked, ...recoveryOptions } = options;
    const handle = (error: unknown, targetPath?: string) => {
        const result = recoverFromChunkLoadError(error, { ...recoveryOptions, targetPath });
        if (result === 'blocked') onBlocked?.();
    };

    const onPreloadError = (event: Event) => {
        // Vite 在 vite:preloadError 事件对象上附带 payload（原始错误）
        const payload = (event as Event & { payload?: unknown }).payload;
        handle(payload ?? event);
    };
    window.addEventListener('vite:preloadError', onPreloadError);
    const removeRouterError = router.onError((error, to) => {
        if (!isChunkLoadError(error)) {
            // vue-router 注册了 onError 监听后不再自行 console.error，这里补回非分片错误的可见性
            console.error(error);
            return;
        }
        handle(error, to?.fullPath);
    });

    return () => {
        window.removeEventListener('vite:preloadError', onPreloadError);
        removeRouterError();
    };
}
