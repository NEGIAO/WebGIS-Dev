import { createRenderer, defineComponent, nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHomePanelUrlSync } from '@/app/composables/useHomePanelUrlSync';
import {
    decodePanelState,
    encodePanelState,
    computePanelChecksum4,
    PANEL_URL_VERSION_PREFIX,
} from '@common/url-state/panelCodec';
import {
    getAncestors,
    getConflictIds,
    getPanelNode,
    isLeafPanelId,
} from '@common/url-state/panelRegistry';
import {
    clearPanelPortsForTest,
    dispatchPanelPortClaim,
    registerPanelPort,
} from '@common/url-state/panelPort';
import {
    onPanelUrlEvent,
    PANEL_RESTORE_FALLBACK_MS,
    usePanelUrlStore,
} from '@common/url-state/stores/usePanelUrlStore';
import { useAuthStore } from '@common/user/stores/useAuthStore';
import { sanitizeUrlParams } from '@common/url-state/urlParamSanitizer';
import { encodeBase62 } from '@common/url-state/codec/positions';

function stubBrowserUrl(initialHref = 'https://example.test/WebGIS/?v=3.7.49#/home?view=ol&lng=114.3&lat=30.5&z=12') {
    const parsed = new URL(initialHref);
    const state = {
        pathname: parsed.pathname,
        search: parsed.search,
        hash: parsed.hash,
        state: null as unknown,
    };
    const replaceState = vi.fn((_s: unknown, _t: string, nextUrl: string) => {
        const next = new URL(nextUrl, 'https://example.test');
        state.pathname = next.pathname;
        state.search = next.search;
        state.hash = next.hash;
    });
    vi.stubGlobal('window', {
        location: state,
        history: {
            get state() {
                return state.state;
            },
            replaceState,
        },
    });
    return { state, replaceState };
}

beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
    clearPanelPortsForTest();
});

afterEach(() => {
    usePanelUrlStore().reset();
    clearPanelPortsForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('panelRegistry', () => {
    it('returns full ancestor chain for nested download and admin leaves', () => {
        expect(getAncestors('side.toolbox.download.tasks')).toEqual([
            'side',
            'side.toolbox',
            'side.toolbox.download',
        ]);
        expect(getAncestors('account.admin.database')).toEqual([
            'account',
            'account.admin',
        ]);
        expect(isLeafPanelId('side.toolbox.download.tasks')).toBe(true);
        expect(isLeafPanelId('side.toolbox')).toBe(false);
    });

    it('computes mutual exclusion conflicts for shared groups', () => {
        const chatConflicts = getConflictIds('side.chat');
        expect(chatConflicts).toContain('side.info');
        expect(chatConflicts).toContain('side.toolbox.download.tasks');
        expect(chatConflicts).not.toContain('side.chat');

        const downloadConflicts = getConflictIds('side.toolbox.download.config');
        expect(downloadConflicts).toContain('side.toolbox.download.tasks');
        expect(downloadConflicts).toContain('side.toolbox.layers');
        expect(getConflictIds('float.logMonitor')).toEqual([]);
    });

    it('defines stable unique bits for every registered node', () => {
        expect(getPanelNode('cesium.console.data')?.bit).toBe(43);
        expect(getPanelNode('side.toolbox.download.tasks')?.engine).toBe('ol');
        expect(getPanelNode('account.admin.system')?.auth).toBe('admin');
    });
});

describe('panelCodec', () => {
    it('returns empty string for empty set and ignores unknown ids', () => {
        expect(encodePanelState([])).toBe('');
        expect(encodePanelState(['nonexistent.panel', 'side.toolbox'])).toBe('');
    });

    it('round-trips single and multiple non-conflicting leaf nodes across bits 0..43', () => {
        const combo = [
            'side.toolbox.download.tasks',
            'account.admin.agent',
            'float.weatherBoard',
            'float.logMonitor',
            'cesium.console.data',
        ];
        const encoded = encodePanelState(combo);
        expect(encoded.startsWith(PANEL_URL_VERSION_PREFIX)).toBe(true);
        expect(decodePanelState(encoded)).toEqual(combo);
    });

    it('rejects tampered checksum, unknown version prefix, and malformed base62', () => {
        const valid = encodePanelState(['side.chat', 'float.logMonitor']);
        expect(decodePanelState(valid.replace(/^1\./, '2.'))).toEqual([]);
        expect(decodePanelState('1.!!!invalid!!!')).toEqual([]);
        expect(decodePanelState('0')).toEqual([]);
        expect(decodePanelState('')).toEqual([]);

        // 篡改最低位字符以破坏 4-bit 校验
        const lastChar = valid[valid.length - 1];
        const tampered = valid.slice(0, -1) + (lastChar === 'C' ? 'i' : 'C');
        expect(decodePanelState(tampered)).toEqual([]);
    });

    it('ignores unknown/reserved bits gracefully while keeping valid ones', () => {
        const mask = (1n << 1n) | (1n << 99n); // bit 1 = side.chat, bit 99 = unknown future node
        const packed = (mask << 4n) | computePanelChecksum4(mask);
        const raw = `${PANEL_URL_VERSION_PREFIX}${encodeBase62(packed)}`;
        expect(decodePanelState(raw)).toEqual(['side.chat']);
    });

    it('resolves manually crafted conflicting group bits deterministically', () => {
        const mask = (1n << 0n) | (1n << 1n); // side.info & side.chat
        const packed = (mask << 4n) | computePanelChecksum4(mask);
        const raw = `${PANEL_URL_VERSION_PREFIX}${encodeBase62(packed)}`;
        expect(decodePanelState(raw)).toEqual(['side.info']);
    });
});

describe('urlParamSanitizer & panelPort', () => {
    it('strips empty or zero ui param while preserving valid compressed code', () => {
        const params = new URLSearchParams('view=ol&ui=0&s=1');
        sanitizeUrlParams(params);
        expect(params.has('ui')).toBe(false);
        expect(params.get('s')).toBe('1');

        const encoded = encodePanelState(['side.compass']);
        const keep = new URLSearchParams(`view=ol&ui=${encoded}`);
        sanitizeUrlParams(keep);
        expect(keep.get('ui')).toBe(encoded);
    });

    it('ignores Object.prototype keys in sanitizeUrlParams without invoking inherited methods', () => {
        const params = new URLSearchParams('view=ol&__proto__=1&constructor=1&toString=1&valueOf=1&hasOwnProperty=&empty=');
        expect(() => sanitizeUrlParams(params)).not.toThrow();
        expect(params.get('view')).toBe('ol');
        expect(params.get('valueOf')).toBe('1');
        expect(params.has('hasOwnProperty')).toBe(false);
        expect(params.has('empty')).toBe(false);
    });

    it('buffers port claims dispatched before lazy mount and clears on unregister', () => {
        const received: string[][] = [];
        expect(dispatchPanelPortClaim('cesium.console.', ['cesium.console.layers'])).toBe(false);

        const unbind = registerPanelPort('cesium.console.', (ids) => received.push(ids));
        expect(received).toEqual([['cesium.console.layers']]);

        dispatchPanelPortClaim('cesium.console.', ['cesium.console.modules']);
        expect(received).toEqual([['cesium.console.layers'], ['cesium.console.modules']]);

        unbind();
        dispatchPanelPortClaim('cesium.console.', ['cesium.console.data']);
        expect(received).toHaveLength(2);
    });
});

describe('usePanelUrlStore 3-stage restore & sync', () => {
    it('skips cesium.* nodes when restoring on view=ol and rewrites sanitized ui param', () => {
        const { state } = stubBrowserUrl();
        const store = usePanelUrlStore();
        const raw = encodePanelState(['side.chat', 'cesium.console.layers']);
        const accepted = store.beginRestore(raw, 'ol');
        expect(accepted).toEqual(['side.chat']);
        store.flushSync();
        expect(state.hash).toContain(`ui=${encodePanelState(['side.chat'])}`);
        expect(state.search).toBe('?v=3.7.49');
        expect(state.hash).toContain('view=ol');
        expect(state.hash).toContain('lng=114.3');
    });

    it('keeps cesium.* nodes when restoring on view=cesium and dispatches Stage 2 claim', () => {
        stubBrowserUrl('https://example.test/WebGIS/?v=3.7.49#/home?view=cesium');
        const store = usePanelUrlStore();
        const portSpy = vi.fn();
        registerPanelPort('cesium.console.', portSpy);

        store.beginRestore(encodePanelState(['cesium.console.modules']), 'cesium');
        expect(store.isRestoring).toBe(true);
        expect(store.claimByPrefix('cesium.console.')).toEqual(['cesium.console.modules']);
        expect(portSpy).toHaveBeenCalledWith(['cesium.console.modules']);
        expect(store.isRestoring).toBe(false);
    });

    it('enforces Stage 3 auth downgrade for guest, regular user, and admin', () => {
        const { state } = stubBrowserUrl();
        const store = usePanelUrlStore();

        // 游客：剥离全部 account.*
        store.beginRestore(encodePanelState(['account.preferences']), 'ol');
        expect(store.consumeAuthPending({ isAuthenticated: false, isAdmin: false })).toEqual([]);
        store.flushSync();
        expect(state.hash).not.toContain('ui=');

        // 普通登录用户：保留 account.preferences，剥离 account.admin.system
        store.reset();
        store.beginRestore(encodePanelState(['account.preferences']), 'ol');
        expect(store.consumeAuthPending({ isAuthenticated: true, isAdmin: false })).toEqual(['account.preferences']);

        store.reset();
        store.beginRestore(encodePanelState(['account.admin.system']), 'ol');
        expect(store.consumeAuthPending({ isAuthenticated: true, isAdmin: false })).toEqual([]);
        store.flushSync();
        expect(state.hash).not.toContain('ui=');

        // 管理员：放行 account.admin.system
        store.reset();
        store.beginRestore(encodePanelState(['account.admin.system']), 'ol');
        expect(store.consumeAuthPending({ isAuthenticated: true, isAdmin: true })).toEqual(['account.admin.system']);
    });

    it('blocks mount default writes while isRestoring is locked and releases after 3s fallback', () => {
        const { state } = stubBrowserUrl();
        const store = usePanelUrlStore();
        const target = encodePanelState(['side.toolbox.download.tasks']);
        store.beginRestore(target, 'ol');

        expect(store.isRestoring).toBe(true);
        expect(store.setNodeActive('side.info', true)).toBe(false);
        expect(store.clearGroup('side-main')).toBe(false);
        expect(store.activeIds).toEqual(['side.toolbox.download.tasks']);

        vi.advanceTimersByTime(PANEL_RESTORE_FALLBACK_MS + 10);
        expect(store.isRestoring).toBe(false);
        expect(store.setNodeActive('side.info', true)).toBe(true);
        store.flushSync();
        expect(state.hash).toContain(`ui=${encodePanelState(['side.info'])}`);
    });

    it('removes ui param completely when all active groups are cleared', () => {
        const { state } = stubBrowserUrl();
        const store = usePanelUrlStore();
        store.setNodeActive('side.chat', true);
        store.flushSync();
        expect(state.hash).toContain('ui=');

        store.clearGroup('side-main');
        store.flushSync();
        expect(state.hash).not.toContain('ui=');
        expect(state.hash).toContain('lat=30.5');
    });

    it('supports buffered Stage 3 account claim consumed later by lazily mounted panel', () => {
        stubBrowserUrl();
        const store = usePanelUrlStore();
        store.beginRestore(encodePanelState(['account.security']), 'ol');
        store.consumeAuthPending({ isAuthenticated: true, isAdmin: false });

        const spy = vi.fn();
        registerPanelPort('account.', spy);
        expect(spy).toHaveBeenCalledWith(['account.security']);
    });

    it('registers side.toolbox.style at bit 17 and conflicts with sibling toolbox tabs', () => {
        expect(getPanelNode('side.toolbox.style')?.bit).toBe(17);
        const encoded = encodePanelState(['side.toolbox.style']);
        expect(decodePanelState(encoded)).toEqual(['side.toolbox.style']);

        const conflicts = getConflictIds('side.toolbox.style');
        expect(conflicts).toContain('side.toolbox.layers');
        expect(conflicts).toContain('side.toolbox.draw');
        expect(conflicts).toContain('side.toolbox.download.config');
        expect(conflicts).not.toContain('side.toolbox.style');
    });

    it('syncs all 4 toolbox tabs to ui param and restores side.toolbox.style in Stage 1', async () => {
        const initialUi = encodePanelState(['side.toolbox.style']);
        const { state } = stubBrowserUrl(
            `https://example.test/WebGIS/?v=3.7.49#/home?view=ol&ui=${initialUi}`,
        );
        const store = usePanelUrlStore();
        const deps = {
            is3DMode: ref(false),
            isSidePanelCollapsed: ref(true),
            shouldLoadSidePanel: ref(false),
            activeSidePanelTab: ref('info'),
            toolboxTab: ref('layers'),
            isWeatherBoardMode: ref(false),
            shouldLoadWeatherChartPanel: ref(false),
            logMonitorVisible: ref(false),
            isAccountPanelOpen: ref(false),
            openCompassPanel: vi.fn(async () => {}),
            openGeorefPanel: vi.fn(async () => {}),
        };

        const renderer = createRenderer<any, any>({
            createElement: () => ({}),
            createText: () => ({}),
            createComment: () => ({}),
            setText() {},
            setElementText() {},
            patchProp() {},
            insert() {},
            remove() {},
            parentNode: () => null,
            nextSibling: () => null,
        });
        const app = renderer.createApp(
            defineComponent({
                setup() {
                    useHomePanelUrlSync(deps);
                    return () => null;
                },
            }),
        );
        app.mount({});
        try {
            // Stage 1 应直接还原到工具箱 -> style
            expect(deps.isSidePanelCollapsed.value).toBe(false);
            expect(deps.shouldLoadSidePanel.value).toBe(true);
            expect(deps.activeSidePanelTab.value).toBe('toolbox');
            expect(deps.toolboxTab.value).toBe('style');
            expect(store.isRestoring).toBe(false);

            const cases: Array<[string, string]> = [
                ['layers', 'side.toolbox.layers'],
                ['draw', 'side.toolbox.draw'],
                ['style', 'side.toolbox.style'],
                ['download', 'side.toolbox.download.config'],
                ['layers', 'side.toolbox.layers'],
            ];
            for (const [tab, expectedId] of cases) {
                deps.toolboxTab.value = tab;
                await nextTick();
                store.flushSync();
                expect(state.hash).toContain(`ui=${encodePanelState([expectedId])}`);
            }
        } finally {
            app.unmount();
        }
    });

    it('registers cesium.mod.* at bits 44..53 without breaking cesium.console.modules leaf status', () => {
        expect(isLeafPanelId('cesium.console.modules')).toBe(true);
        expect(getPanelNode('cesium.mod.scene')?.bit).toBe(44);
        expect(getPanelNode('cesium.mod.routeFly')?.bit).toBe(53);

        const combo = ['cesium.console.modules', 'cesium.mod.cloud', 'cesium.mod.player', 'cesium.mod.routeFly'];
        const encoded = encodePanelState(combo);
        expect(decodePanelState(encoded)).toEqual(combo);
    });

    it('drops float.ol* on view=cesium, leaves float.ol* pending in Stage 1, and emits panel events', () => {
        const events: any[] = [];
        const off = onPanelUrlEvent((evt) => events.push(evt));
        try {
            const { state } = stubBrowserUrl(
                'https://example.test/WebGIS/?v=3.7.49#/home?view=cesium&s=1',
            );
            const store = usePanelUrlStore();
            const acceptedCesium = store.beginRestore(
                encodePanelState(['float.olDraw', 'float.logMonitor', 'cesium.mod.cloud']),
                'cesium',
            );
            expect(acceptedCesium).toEqual(['float.logMonitor', 'cesium.mod.cloud']);
            expect(events[0]).toEqual({
                type: 'share-restore',
                ids: ['float.logMonitor', 'cesium.mod.cloud'],
                engine: 'cesium',
                isShareMode: true,
            });
            store.flushSync();
            expect(state.hash).toContain(`ui=${encodePanelState(['float.logMonitor', 'cesium.mod.cloud'])}`);

            // OL Stage 1 应保留 float.olDraw 待 ControlsPanel 认领，只消费 float.weatherBoard/float.logMonitor
            store.reset();
            stubBrowserUrl('https://example.test/WebGIS/?v=3.7.49#/home?view=ol');
            store.beginRestore(encodePanelState(['float.logMonitor', 'float.olDraw']), 'ol');
            expect(store.claimByPrefix('float.weatherBoard')).toEqual([]);
            expect(store.claimByPrefix('float.logMonitor')).toEqual(['float.logMonitor']);
            expect(store.peekPendingByPrefix('float.ol')).toEqual(['float.olDraw']);
            const olPort = vi.fn();
            registerPanelPort('float.ol', olPort);
            expect(store.claimByPrefix('float.ol')).toEqual(['float.olDraw']);
            expect(olPort).toHaveBeenCalledWith(['float.olDraw']);
            expect(store.isRestoring).toBe(false);

            // Deduplicated panel-change events
            events.length = 0;
            store.setNodeActive('float.olDraw', true);
            expect(events).toHaveLength(0);
            store.setNodeActive('float.olMeasure', true);
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({
                type: 'panel-change',
                id: 'float.olMeasure',
                active: true,
            });
            store.setNodeActive('float.olMeasure', true);
            expect(events).toHaveLength(1);
            store.setNodeActive('float.olMeasure', false);
            expect(events).toHaveLength(2);
            expect(events[1]).toMatchObject({
                type: 'panel-change',
                id: 'float.olMeasure',
                active: false,
            });
        } finally {
            off();
        }
    });

    it('clearByPrefix atomically clears cesium console and module bits without touching side.*', () => {
        const { state } = stubBrowserUrl();
        const store = usePanelUrlStore();
        store.setNodeActive('side.chat', true);
        store.setNodeActive('cesium.console.modules', true);
        store.setNodeActive('cesium.mod.cloud', true);
        store.setNodeActive('cesium.mod.wind', true);
        store.flushSync();
        expect(store.activeIds).toEqual(
            expect.arrayContaining([
                'side.chat',
                'cesium.console.modules',
                'cesium.mod.cloud',
                'cesium.mod.wind',
            ]),
        );

        expect(store.clearByPrefix('cesium.')).toBe(true);
        store.flushSync();
        expect(store.activeIds).toEqual(['side.chat']);
        expect(state.hash).toContain(`ui=${encodePanelState(['side.chat'])}`);
        expect(store.clearByPrefix('cesium.')).toBe(false);
    });

    it('defers Stage 3 while auth checking, allows guest user-level account tabs while stripping admin nodes, and clears cross-engine nodes on 2D/3D switch', async () => {
        const initialUi = encodePanelState(['account.preferences', 'float.olDraw']);
        const { state } = stubBrowserUrl(
            `https://example.test/WebGIS/?v=3.7.50#/home?view=ol&ui=${initialUi}`,
        );
        const store = usePanelUrlStore();
        const authStore = useAuthStore();
        authStore.beginAuthCheck();
        authStore.user = null;

        const deps = {
            is3DMode: ref(false),
            isSidePanelCollapsed: ref(true),
            shouldLoadSidePanel: ref(false),
            activeSidePanelTab: ref('info'),
            toolboxTab: ref('layers'),
            isWeatherBoardMode: ref(false),
            shouldLoadWeatherChartPanel: ref(false),
            logMonitorVisible: ref(false),
            isAccountPanelOpen: ref(false),
            openCompassPanel: vi.fn(async () => {}),
            openGeorefPanel: vi.fn(async () => {}),
        };

        const renderer = createRenderer<any, any>({
            createElement: () => ({}),
            createText: () => ({}),
            createComment: () => ({}),
            setText() {},
            setElementText() {},
            patchProp() {},
            insert() {},
            remove() {},
            parentNode: () => null,
            nextSibling: () => null,
        });
        const app = renderer.createApp(
            defineComponent({
                setup() {
                    useHomePanelUrlSync(deps);
                    return () => null;
                },
            }),
        );
        app.mount({});
        try {
            // isAuthChecking 期间不应提前消费 account.*
            expect(store.peekPendingByPrefix('account.')).toEqual(['account.preferences']);
            expect(deps.isAccountPanelOpen.value).toBe(false);

            // 鉴权结束且为游客角色：放行 account.preferences 并打开面板
            authStore.user = { username: 'guest_1', role: 'guest' };
            authStore.endAuthCheck();
            await nextTick();
            expect(store.peekPendingByPrefix('account.')).toEqual([]);
            expect(store.activeIds).toContain('account.preferences');
            expect(deps.isAccountPanelOpen.value).toBe(true);

            // 游客仍被禁止恢复管理端节点 account.admin.system
            store.beginRestore(encodePanelState(['account.admin.system']), 'ol');
            expect(store.consumeAuthPending({ isAuthenticated: true, isAdmin: false })).toEqual([]);
            expect(store.activeIds).not.toContain('account.admin.system');

            // 恢复本段后续测试状态：重新挂回 float.olDraw 并关闭账号面板
            deps.isAccountPanelOpen.value = false;
            await nextTick();
            store.beginRestore(encodePanelState(['float.olDraw']), 'ol');

            // 模拟 float.olDraw 被 ControlsPanel 认领结束恢复锁，切到 3D 时应清理 float.ol*
            store.claimByPrefix('float.ol');
            expect(store.isRestoring).toBe(false);
            expect(store.activeIds).toContain('float.olDraw');
            deps.is3DMode.value = true;
            await nextTick();
            store.flushSync();
            expect(store.activeIds).not.toContain('float.olDraw');
            expect(state.hash).not.toContain('ui=');

            // 3D 中激活 cesium.* 后切回 2D，应清理全部 cesium.* 节点
            store.setNodeActive('cesium.console.modules', true);
            store.setNodeActive('cesium.mod.cloud', true);
            deps.is3DMode.value = false;
            await nextTick();
            store.flushSync();
            expect(store.activeIds).toEqual([]);
            expect(state.hash).not.toContain('ui=');
        } finally {
            app.unmount();
        }
    });
});
