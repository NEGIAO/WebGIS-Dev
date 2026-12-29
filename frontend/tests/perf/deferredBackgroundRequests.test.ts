import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, nextTick, ref } from 'vue';

const mocks = vi.hoisted(() => ({
    apiGetCurrentAnnouncement: vi.fn(async () => ({ data: null })),
    apiDismissAnnouncement: vi.fn(async () => ({})),
    apiAuthGetPreferences: vi.fn(async () => ({ preferences: {} })),
    apiAuthUpdatePreferences: vi.fn(async () => ({})),
    getAuthToken: vi.fn(() => 'token-1'),
    getAuthUser: vi.fn(() => ({ role: 'registered', guest_uid: '' })),
    getGuestToken: vi.fn(() => ''),
}));

vi.mock('@/api/backend/statistics', () => ({
    apiGetCurrentAnnouncement: mocks.apiGetCurrentAnnouncement,
    apiDismissAnnouncement: mocks.apiDismissAnnouncement,
}));
vi.mock('@/api/backend/auth', () => ({
    apiAuthGetPreferences: mocks.apiAuthGetPreferences,
    apiAuthUpdatePreferences: mocks.apiAuthUpdatePreferences,
}));
vi.mock('@common/user/services/auth', () => ({
    getAuthToken: mocks.getAuthToken,
    getAuthUser: mocks.getAuthUser,
}));
vi.mock('@common/user/services/guestTokenStore', () => ({
    getGuestToken: mocks.getGuestToken,
}));
vi.mock('@/config/publicRuntime', () => ({
    EMERGENCY_GUEST_MODE: false,
}));
vi.mock('@common/app/useLocale', () => ({
    normalizeLocaleLanguage: (value: unknown) =>
        String(value || '').toLowerCase() === 'en-us' ? 'en-US' : 'zh-CN',
    setLocaleLanguage: vi.fn(),
    loadLocaleMessages: vi.fn(async () => {}),
    detectSystemLanguage: () => 'zh-CN',
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        info: vi.fn(() => 'msg-1'),
        warning: vi.fn(),
        error: vi.fn(),
        remove: vi.fn(),
    }),
}));

import { Instance as AnnouncementBarInstance } from '@common/shell/PersistentAnnouncementBar';
import {
    USER_PREFERENCE_LANGUAGE_KEY,
    useUserPreferencesStore,
} from '@common/user/stores/useUserPreferencesStore';

function createTestRenderer() {
    type Node = { parent: Node | null; children: Node[] };
    const node = (): Node => ({ parent: null, children: [] });
    return createRenderer<Node, Node>({
        createElement: node,
        createText: node,
        createComment: node,
        setText() {},
        setElementText() {},
        patchProp() {},
        parentNode: (item) => item.parent,
        nextSibling: () => null,
        insert(item, parent) {
            item.parent = parent;
            parent.children.push(item);
        },
        remove(item) {
            if (item.parent) {
                item.parent.children = item.parent.children.filter((e) => e !== item);
            }
        },
    });
}

describe('P1.6 deferred background requests', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        setActivePinia(createPinia());
        const store = new Map<string, string>();
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
                setItem: (k: string, v: string) => {
                    store.set(k, String(v));
                },
                removeItem: (k: string) => {
                    store.delete(k);
                },
            },
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            hidden: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('PersistentAnnouncementBar waits until ready=true before fetching, and respects fallback timeout', async () => {
        const ready = ref(false);
        const renderer = createTestRenderer();
        const app1 = renderer.createApp(
            defineComponent({
                setup() {
                    const props = {
                        get ready() {
                            return ready.value;
                        },
                        readyFallbackMs: 3000,
                    };
                    new AnnouncementBarInstance(props, {
                        emit: vi.fn(),
                        attrs: {},
                        slots: {},
                        expose: vi.fn(),
                    } as any);
                    return () => null;
                },
            }),
        );
        app1.mount({ parent: null, children: [] });

        await vi.advanceTimersByTimeAsync(1500);
        expect(mocks.apiGetCurrentAnnouncement).not.toHaveBeenCalled();

        ready.value = true;
        await nextTick();
        expect(mocks.apiGetCurrentAnnouncement).toHaveBeenCalledTimes(1);
        app1.unmount();

        // ready 持续 false 时，3000ms 兜底定时器触发；若提前卸载则不触发
        mocks.apiGetCurrentAnnouncement.mockClear();
        const app2 = renderer.createApp(
            defineComponent({
                setup() {
                    new AnnouncementBarInstance(
                        { ready: false, readyFallbackMs: 3000 },
                        { emit: vi.fn(), attrs: {}, slots: {}, expose: vi.fn() } as any,
                    );
                    return () => null;
                },
            }),
        );
        app2.mount({ parent: null, children: [] });
        await vi.advanceTimersByTimeAsync(2900);
        expect(mocks.apiGetCurrentAnnouncement).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(150);
        expect(mocks.apiGetCurrentAnnouncement).toHaveBeenCalledTimes(1);
        app2.unmount();

        mocks.apiGetCurrentAnnouncement.mockClear();
        const app3 = renderer.createApp(
            defineComponent({
                setup() {
                    new AnnouncementBarInstance(
                        { ready: false, readyFallbackMs: 3000 },
                        { emit: vi.fn(), attrs: {}, slots: {}, expose: vi.fn() } as any,
                    );
                    return () => null;
                },
            }),
        );
        app3.mount({ parent: null, children: [] });
        app3.unmount();
        await vi.advanceTimersByTimeAsync(3500);
        expect(mocks.apiGetCurrentAnnouncement).not.toHaveBeenCalled();
    });

    it('useUserPreferencesStore.bootstrap({ deferRemote: true }) hydrates localStorage without hitting backend', async () => {
        window.localStorage.setItem(USER_PREFERENCE_LANGUAGE_KEY, 'en-US');
        const store = useUserPreferencesStore();

        await store.bootstrap({ deferRemote: true });

        expect(store.preferences.language).toBe('en-US');
        expect(mocks.apiAuthGetPreferences).not.toHaveBeenCalled();
    });
});
