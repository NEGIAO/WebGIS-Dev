/**
 * useUserActivity — 前端真人交互与 URL 变化追踪器
 *
 * WebGIS 场景下，用户在前端持续平移/缩放地图、切换视角、点击按钮、
 * 实时更新地址栏 URL（history.replaceState / hashchange），但底图瓦片多走
 * 第三方或缓存，几乎不触发后端业务 API。本模块在不劫持 history.replaceState
 * （避免与 51.la hashMode 统计冲突）的前提下，以 DOM 交互事件 + location.href
 * 增量比对实时判断前端是否仍处于真人操作中。
 */

export type UserActivityReason =
    | 'init'
    | 'click'
    | 'pointer'
    | 'key'
    | 'wheel'
    | 'touch'
    | 'url'
    | 'modal_dismiss'
    | 'manual';

export interface UserActivitySnapshot {
    lastActivityAt: number;
    idleSeconds: number;
    hasActivity: boolean;
    reason: UserActivityReason;
    seq: number;
}

export interface UserActivityTrackerOptions {
    now?: () => number;
    getHref?: () => string;
    throttleMs?: number;
}

export interface UserActivityTracker {
    start: () => void;
    stop: () => void;
    reset: (reason?: UserActivityReason) => void;
    recordActivity: (reason?: UserActivityReason, force?: boolean) => void;
    checkUrlChanged: () => boolean;
    getIdleSeconds: (nowMs?: number) => number;
    getSnapshot: (nowMs?: number) => UserActivitySnapshot;
    consumeForPing: (nowMs?: number) => {
        client_has_activity: boolean;
        client_idle_seconds: number;
        client_activity_reason: string;
        seq: number;
    };
}

const DEFAULT_THROTTLE_MS = 1000;

/** 创建可测试的前端用户活跃追踪实例。 */
export function createUserActivityTracker(
    options: UserActivityTrackerOptions = {},
): UserActivityTracker {
    const nowFn = options.now ?? (() => Date.now());
    const getHref = options.getHref ?? (() => (
        typeof window !== 'undefined' ? String(window.location?.href || '') : ''
    ));
    const throttleMs = Math.max(0, Number(options.throttleMs ?? DEFAULT_THROTTLE_MS));

    let started = false;
    let lastActivityAt = nowFn();
    let lastReportedSeq = 0;
    let seq = 0;
    let lastReason: UserActivityReason = 'init';
    let lastObservedHref = getHref();

    const recordActivity = (reason: UserActivityReason = 'manual', force = false) => {
        const current = nowFn();
        const isImmediate = force || reason === 'click' || reason === 'url' || reason === 'modal_dismiss' || reason === 'manual';
        if (!isImmediate && current - lastActivityAt < throttleMs) {
            return;
        }
        lastActivityAt = current;
        lastReason = reason;
        seq += 1;
    };

    const checkUrlChanged = (): boolean => {
        const currentHref = getHref();
        if (!currentHref || currentHref === lastObservedHref) {
            return false;
        }
        lastObservedHref = currentHref;
        recordActivity('url', true);
        return true;
    };

    const getIdleSeconds = (nowMs: number = nowFn()): number => {
        return Math.max(0, Math.floor((nowMs - lastActivityAt) / 1000));
    };

    const getSnapshot = (nowMs: number = nowFn()): UserActivitySnapshot => {
        checkUrlChanged();
        return {
            lastActivityAt,
            idleSeconds: getIdleSeconds(nowMs),
            hasActivity: seq > lastReportedSeq,
            reason: lastReason,
            seq,
        };
    };

    const consumeForPing = (nowMs: number = nowFn()) => {
        checkUrlChanged();
        const hasActivity = seq > lastReportedSeq;
        lastReportedSeq = seq;
        return {
            client_has_activity: hasActivity,
            client_idle_seconds: getIdleSeconds(nowMs),
            client_activity_reason: lastReason,
            seq,
        };
    };

    const reset = (reason: UserActivityReason = 'init') => {
        lastActivityAt = nowFn();
        lastObservedHref = getHref();
        lastReason = reason;
        seq += 1;
        lastReportedSeq = seq;
    };

    const onPointerDown = () => recordActivity('pointer');
    const onClick = () => recordActivity('click', true);
    const onKeyDown = () => recordActivity('key');
    const onWheel = () => recordActivity('wheel');
    const onTouchStart = () => recordActivity('touch');
    const onUrlEvent = () => {
        lastObservedHref = getHref();
        recordActivity('url', true);
    };

    const start = () => {
        if (started) return;
        started = true;
        reset('init');
        if (typeof window === 'undefined') return;
        window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
        window.addEventListener('click', onClick, { passive: true, capture: true });
        window.addEventListener('keydown', onKeyDown, { passive: true, capture: true });
        window.addEventListener('wheel', onWheel, { passive: true, capture: true });
        window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
        window.addEventListener('hashchange', onUrlEvent, { passive: true });
        window.addEventListener('popstate', onUrlEvent, { passive: true });
    };

    const stop = () => {
        if (!started) return;
        started = false;
        if (typeof window === 'undefined') return;
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('wheel', onWheel, true);
        window.removeEventListener('touchstart', onTouchStart, true);
        window.removeEventListener('hashchange', onUrlEvent);
        window.removeEventListener('popstate', onUrlEvent);
    };

    return {
        start,
        stop,
        reset,
        recordActivity,
        checkUrlChanged,
        getIdleSeconds,
        getSnapshot,
        consumeForPing,
    };
}

let _singleton: UserActivityTracker | null = null;

/** 获取全局单例前端用户活跃追踪器。 */
export function getUserActivityTracker(): UserActivityTracker {
    if (!_singleton) {
        _singleton = createUserActivityTracker();
    }
    return _singleton;
}
