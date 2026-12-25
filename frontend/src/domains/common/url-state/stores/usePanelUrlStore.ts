/**
 * UI 面板 URL 状态聚合 Store 与三阶段懒恢复队列。
 *
 * 独立读写 hash query 的 `ui` 参数，不经 router/main/useUrlParamStore 引入，
 * 避免增加首屏 entry chunk 体积；保留 `?v=...` 与所有地图视图参数。
 */

import { ref } from 'vue';
import { defineStore } from 'pinia';
import { createQuerySyncScheduler } from '../querySyncScheduler';
import { isSearchOnlyQueryKey, sanitizeUrlParams } from '../urlParamSanitizer';
import { decodePanelState, encodePanelState } from '../panelCodec';
import { dispatchPanelPortClaim } from '../panelPort';
import { getConflictIds, getGroupNodeIds, getPanelNode } from '../panelRegistry';

export const PANEL_UI_QUERY_KEY = 'ui';
export const PANEL_RESTORE_FALLBACK_MS = 3000;

export type PanelUrlEvent =
    | { type: 'share-restore'; ids: string[]; engine: 'ol' | 'cesium'; isShareMode: boolean }
    | { type: 'panel-change'; id: string; active: boolean; activeIds: string[] };

export type PanelUrlEventListener = (event: PanelUrlEvent) => void;

const panelUrlListeners = new Set<PanelUrlEventListener>();

/** 订阅面板 URL 统一事件出口（share-restore / 去重后的 panel-change）。 */
export function onPanelUrlEvent(listener: PanelUrlEventListener): () => void {
    panelUrlListeners.add(listener);
    return () => {
        panelUrlListeners.delete(listener);
    };
}

function emitPanelUrlEvent(event: PanelUrlEvent): void {
    for (const listener of Array.from(panelUrlListeners)) {
        try {
            listener(event);
        } catch {
            /* 监听方异常不得阻塞 URL 状态同步 */
        }
    }
}

function isShareModeFromLocation(): boolean {
    if (typeof window === 'undefined') return false;
    const hash = String(window.location.hash || '');
    const hashText = hash.startsWith('#') ? hash.slice(1) : hash;
    const [, queryRaw = ''] = hashText.split('?');
    if (new URLSearchParams(queryRaw).get('s') === '1') return true;
    return new URLSearchParams(String(window.location.search || '').replace(/^\?/, '')).get('s') === '1';
}

function readUiParamFromLocation(): string {
    if (typeof window === 'undefined') return '';
    const hash = String(window.location.hash || '#/home');
    const hashText = hash.startsWith('#') ? hash.slice(1) : hash;
    const [, queryRaw = ''] = hashText.split('?');
    const query = new URLSearchParams(queryRaw);
    const fromHash = String(query.get(PANEL_UI_QUERY_KEY) || '').trim();
    if (fromHash) return fromHash;
    const search = new URLSearchParams(String(window.location.search || '').replace(/^\?/, ''));
    return String(search.get(PANEL_UI_QUERY_KEY) || '').trim();
}

function writeUiParamToHash(encoded: string): boolean {
    if (typeof window === 'undefined' || !window.history?.replaceState) return false;
    const hash = String(window.location.hash || '#/home');
    const hashText = hash.startsWith('#') ? hash.slice(1) : hash;
    const [pathRaw, queryRaw = ''] = hashText.split('?');
    const path = (pathRaw || '/home').startsWith('/') ? (pathRaw || '/home') : `/${pathRaw}`;
    const query = new URLSearchParams(queryRaw);

    // 补全非 search-only 的外层 query，避免覆盖已有视图参数
    const search = new URLSearchParams(String(window.location.search || '').replace(/^\?/, ''));
    search.forEach((value, key) => {
        if (!isSearchOnlyQueryKey(key) && !query.has(key)) query.set(key, value);
    });

    if (encoded) query.set(PANEL_UI_QUERY_KEY, encoded);
    else query.delete(PANEL_UI_QUERY_KEY);
    sanitizeUrlParams(query);

    const nextQuery = query.toString();
    const nextHash = nextQuery ? `#${path}?${nextQuery}` : `#${path}`;
    const nextUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
    return true;
}

export const usePanelUrlStore = defineStore('panelUrl', () => {
    const activeIds = ref<string[]>([]);
    const pendingIds = ref<string[]>([]);
    const isRestoring = ref(false);

    let fallbackTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    const scheduler = createQuerySyncScheduler<string>(writeUiParamToHash, { minIntervalMs: 200 });

    function clearFallbackTimer(): void {
        if (fallbackTimer !== null) {
            globalThis.clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
    }

    function scheduleSync(): void {
        scheduler.request(encodePanelState(activeIds.value));
    }

    function finishRestore(): void {
        clearFallbackTimer();
        isRestoring.value = false;
    }

    function beginRestore(rawUi?: string | null, engine: 'ol' | 'cesium' = 'ol'): string[] {
        clearFallbackTimer();
        const source = rawUi === undefined ? readUiParamFromLocation() : String(rawUi || '');
        const decoded = decodePanelState(source);
        const filtered: string[] = [];
        let droppedAny = false;

        for (const id of decoded) {
            if (engine === 'ol' && id.startsWith('cesium.')) {
                droppedAny = true;
                continue;
            }
            if (engine === 'cesium' && id.startsWith('float.ol')) {
                droppedAny = true;
                continue;
            }
            filtered.push(id);
        }

        activeIds.value = [...filtered];
        pendingIds.value = [...filtered];

        if (filtered.length === 0) {
            isRestoring.value = false;
            if (source && droppedAny) scheduleSync();
            return [];
        }

        isRestoring.value = true;
        if (droppedAny) scheduleSync();
        emitPanelUrlEvent({
            type: 'share-restore',
            ids: [...filtered],
            engine,
            isShareMode: isShareModeFromLocation(),
        });
        fallbackTimer = globalThis.setTimeout(() => {
            fallbackTimer = null;
            isRestoring.value = false;
        }, PANEL_RESTORE_FALLBACK_MS);
        return [...filtered];
    }

    function claimByPrefix(prefix: string): string[] {
        const matched: string[] = [];
        const rest: string[] = [];
        for (const id of pendingIds.value) {
            if (id.startsWith(prefix)) matched.push(id);
            else rest.push(id);
        }
        pendingIds.value = rest;
        if (matched.length > 0) {
            dispatchPanelPortClaim(prefix, matched);
        }
        if (pendingIds.value.length === 0 && isRestoring.value) {
            finishRestore();
        }
        return matched;
    }

    function peekPendingByPrefix(prefix: string): string[] {
        return pendingIds.value.filter((id) => id.startsWith(prefix));
    }

    function consumeAuthPending(ctx: { isAuthenticated: boolean; isAdmin: boolean }): string[] {
        const allowed: string[] = [];
        const denied: string[] = [];
        const rest: string[] = [];
        for (const id of pendingIds.value) {
            if (!id.startsWith('account.')) {
                rest.push(id);
                continue;
            }
            const authScope = getPanelNode(id)?.auth ?? 'none';
            const permitted =
                authScope === 'none' ||
                (authScope === 'user' && ctx.isAuthenticated) ||
                (authScope === 'admin' && ctx.isAuthenticated && ctx.isAdmin);
            if (permitted) allowed.push(id);
            else denied.push(id);
        }
        pendingIds.value = rest;
        if (denied.length > 0) {
            const deniedSet = new Set(denied);
            activeIds.value = activeIds.value.filter((id) => !deniedSet.has(id));
            scheduleSync();
        }
        if (allowed.length > 0) {
            dispatchPanelPortClaim('account.', allowed);
        }
        if (pendingIds.value.length === 0 && isRestoring.value) {
            finishRestore();
        }
        return allowed;
    }

    function setNodeActive(
        id: string,
        active: boolean,
        options: { force?: boolean } = {},
    ): boolean {
        if (!getPanelNode(id)) return false;
        if (isRestoring.value && !options.force) return false;

        const prevSet = new Set(activeIds.value);
        const wasActive = prevSet.has(id);
        const next = new Set(activeIds.value);
        if (active) {
            for (const conflictId of getConflictIds(id)) {
                next.delete(conflictId);
            }
            next.add(id);
        } else {
            next.delete(id);
        }
        const nextArr = Array.from(next);
        const changed = wasActive !== active || nextArr.length !== activeIds.value.length;
        activeIds.value = nextArr;
        scheduleSync();
        if (changed && !isRestoring.value) {
            emitPanelUrlEvent({
                type: 'panel-change',
                id,
                active,
                activeIds: [...nextArr],
            });
        }
        return true;
    }

    function clearGroup(group: string, options: { force?: boolean } = {}): boolean {
        if (isRestoring.value && !options.force) return false;
        const members = new Set(getGroupNodeIds(group));
        const filtered = activeIds.value.filter((id) => !members.has(id));
        if (filtered.length === activeIds.value.length) return false;
        activeIds.value = filtered;
        scheduleSync();
        return true;
    }

    function clearByPrefix(prefix: string, options: { force?: boolean } = {}): boolean {
        if (isRestoring.value && !options.force) return false;
        const filtered = activeIds.value.filter((id) => !id.startsWith(prefix));
        if (filtered.length === activeIds.value.length) return false;
        activeIds.value = filtered;
        scheduleSync();
        return true;
    }

    function flushSync(): void {
        scheduler.flush();
    }

    function reset(): void {
        clearFallbackTimer();
        scheduler.cancel();
        activeIds.value = [];
        pendingIds.value = [];
        isRestoring.value = false;
    }

    return {
        activeIds,
        pendingIds,
        isRestoring,
        beginRestore,
        claimByPrefix,
        peekPendingByPrefix,
        consumeAuthPending,
        setNodeActive,
        clearGroup,
        clearByPrefix,
        finishRestore,
        flushSync,
        reset,
    };
});
