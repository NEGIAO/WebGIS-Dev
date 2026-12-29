import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, nextTick, ref } from 'vue';

const mocks = vi.hoisted(() => ({
    apiLocationIpLocate: vi.fn(),
    apiAuthMe: vi.fn(),
    getAuthUser: vi.fn(() => null as any),
    getAuthToken: vi.fn(() => ''),
    apiStatisticsCenter: vi.fn(async () => ({})),
    apiStatisticsRealtime: vi.fn(async () => ({})),
    apiListUserMessages: vi.fn(async () => ({ data: [] })),
    apiAdminOverview: vi.fn(async () => ({})),
}));

vi.mock('@/api/backend/location', () => ({
    apiLocationIpLocate: mocks.apiLocationIpLocate,
}));
vi.mock('@/api/backend/auth', () => ({
    apiAuthMe: mocks.apiAuthMe,
    apiAuthChangeDisplayName: vi.fn(),
    apiAuthChangePassword: vi.fn(),
    apiAuthListOAuthAccounts: vi.fn(async () => ({ accounts: [] })),
    apiAuthLogout: vi.fn(),
    apiAuthUnlinkOAuthAccount: vi.fn(),
    redirectToOAuthBindProvider: vi.fn(),
}));
vi.mock('@/api/backend/admin', () => ({
    apiAdminOverview: mocks.apiAdminOverview,
}));
vi.mock('@/api/backend/statistics', () => ({
    apiCreateUserMessage: vi.fn(),
    apiListUserMessages: mocks.apiListUserMessages,
    apiStatisticsCenter: mocks.apiStatisticsCenter,
    apiStatisticsRealtime: mocks.apiStatisticsRealtime,
}));
vi.mock('@common/user/services/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@common/user/services/auth')>();
    return {
        ...actual,
        getAuthToken: mocks.getAuthToken,
        getAuthUser: mocks.getAuthUser,
        setGuestUserSnapshot: vi.fn(),
    };
});
vi.mock('@common/user/services/sessionCommit', () => ({
    commitLoginSession: vi.fn(),
    resetAuthSessionState: vi.fn(),
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    }),
}));
vi.mock('@common/user/composables/useRealtimeStats', () => ({
    useRealtimeStats: () => ({
        reconnect: vi.fn(),
        disconnect: vi.fn(),
    }),
}));
vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k }),
    normalizeLocaleLanguage: (v: unknown) => (String(v || '').toLowerCase() === 'en-us' ? 'en-US' : 'zh-CN'),
    setLocaleLanguage: vi.fn(),
    loadLocaleMessages: vi.fn(async () => {}),
    detectSystemLanguage: () => 'zh-CN',
}));
vi.mock('@common/user/composables/useAccountPreferences', () => ({
    useAccountPreferences: () => ({
        selectedAvatarIndex: ref(0),
        avatarSaving: ref(false),
        emailAvatarSyncing: ref(false),
        oauthAvatarFailed: ref(false),
        fallbackAvatarFailed: ref(false),
        preferenceDraft: ref({}),
        preferenceSaving: ref(false),
        preferenceModelOptions: ref([]),
        basemapPreferenceOptions: ref([]),
        syncPreferenceDraftFromStore: vi.fn(),
        loadUserPreferences: vi.fn(async () => {}),
        loadPreferenceModelOptions: vi.fn(async () => {}),
        handleSavePreferences: vi.fn(),
        handleSaveAvatar: vi.fn(),
        handleSyncEmailAvatar: vi.fn(),
    }),
}));
vi.mock('vue-router', () => ({
    useRouter: () => ({ replace: vi.fn() }),
}));

import {
    clearIpLocationCandidateCache,
    fetchIpLocationCandidate,
} from '@common/map-view/services/autoLocationMark';
import {
    clearSharedGeolocationCache,
    requestSharedBrowserPosition,
} from '@common/map-view/services/sharedGeolocation';
import { Instance as FloatingAccountPanelInstance } from '@common/user/components/FloatingAccountPanel';
import { useAuthStore } from '@common/user/stores/useAuthStore';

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

describe('P1.4 startup request deduplication', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        clearIpLocationCandidateCache();
        clearSharedGeolocationCache();
        setActivePinia(createPinia());
        vi.stubGlobal('document', {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
    });

    afterEach(() => {
        clearIpLocationCandidateCache();
        clearSharedGeolocationCache();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('fetchIpLocationCandidate shares in-flight request, caches success for 60s, and retries after error', async () => {
        mocks.apiLocationIpLocate.mockRejectedValueOnce(new Error('temporary error'));
        await expect(fetchIpLocationCandidate('')).rejects.toThrow('temporary error');
        expect(mocks.apiLocationIpLocate).toHaveBeenCalledTimes(1);

        let resolveLocate!: (val: any) => void;
        mocks.apiLocationIpLocate.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveLocate = resolve;
            }),
        );

        const p1 = fetchIpLocationCandidate('');
        const p2 = fetchIpLocationCandidate('');
        expect(mocks.apiLocationIpLocate).toHaveBeenCalledTimes(2);

        resolveLocate({
            ok: true,
            source: 'ip-api',
            coordSystem: 'wgs84',
            latitude: 34.8,
            longitude: 114.3,
            city: 'Kaifeng',
        });

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual(r2);
        expect(r1?.lon).toBe(114.3);

        // TTL 内命中缓存不再发请求
        const r3 = await fetchIpLocationCandidate('');
        expect(r3).toEqual(r1);
        expect(mocks.apiLocationIpLocate).toHaveBeenCalledTimes(2);

        // 超过 60s TTL 后重新发起请求
        vi.advanceTimersByTime(61_000);
        mocks.apiLocationIpLocate.mockResolvedValueOnce({ ok: false });
        const r4 = await fetchIpLocationCandidate('');
        expect(r4).toBeNull();
        expect(mocks.apiLocationIpLocate).toHaveBeenCalledTimes(3);

        // null 结果不缓存，下次仍重发
        mocks.apiLocationIpLocate.mockResolvedValueOnce({ ok: false });
        await fetchIpLocationCandidate('');
        expect(mocks.apiLocationIpLocate).toHaveBeenCalledTimes(4);
    });

    it('requestSharedBrowserPosition merges concurrent calls, keeps caller timeout isolation, and never caches failures', async () => {
        let capturedSuccess!: (pos: GeolocationPosition) => void;
        let capturedError!: (err: GeolocationPositionError) => void;
        const getCurrentPosition = vi.fn((ok, err) => {
            capturedSuccess = ok;
            capturedError = err;
        });
        vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });

        const fast = requestSharedBrowserPosition({ enableHighAccuracy: true, timeout: 3500, maximumAge: 60000 });
        const slow = requestSharedBrowserPosition({ enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 });
        expect(getCurrentPosition).toHaveBeenCalledTimes(1);

        // 短超时调用方在 3500ms 提前 reject(code: 3)，不得中止长超时调用方
        vi.advanceTimersByTime(3600);
        await expect(fast).rejects.toMatchObject({ code: 3 });

        const mockPos = {
            coords: { longitude: 114.3, latitude: 34.8, accuracy: 15 },
            timestamp: Date.now(),
        } as GeolocationPosition;
        capturedSuccess(mockPos);
        await expect(slow).resolves.toBe(mockPos);

        // 短窗口内复用成功结果
        await expect(
            requestSharedBrowserPosition({ enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 }),
        ).resolves.toBe(mockPos);
        expect(getCurrentPosition).toHaveBeenCalledTimes(1);

        // 新 geolocation 实例（或缓存过期）重新请求且失败不缓存
        const getCurrentPosition2 = vi.fn((ok, err) => {
            capturedSuccess = ok;
            capturedError = err;
        });
        vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: getCurrentPosition2 } });
        const failReq = requestSharedBrowserPosition({ enableHighAccuracy: true, timeout: 5000 });
        capturedError({ code: 2, message: 'unavailable' } as GeolocationPositionError);
        await expect(failReq).rejects.toMatchObject({ code: 2 });

        const retryReq = requestSharedBrowserPosition({ enableHighAccuracy: true, timeout: 5000 });
        expect(getCurrentPosition2).toHaveBeenCalledTimes(2);
        capturedSuccess(mockPos);
        await expect(retryReq).resolves.toBe(mockPos);
    });

    it('FloatingAccountPanel skips duplicate apiAuthMe when mounted closed with authStore.user, and refreshes on open', async () => {
        mocks.apiAuthMe.mockResolvedValue({ user: { username: 'alice', role: 'registered' } });
        const authStore = useAuthStore();
        authStore.user = { username: 'alice', role: 'registered' };
        const open = ref(false);

        const renderer = createTestRenderer();
        const root = { parent: null, children: [] };
        const app = renderer.createApp(
            defineComponent({
                setup() {
                    const props = {
                        get open() {
                            return open.value;
                        },
                        showFab: false,
                    };
                    new FloatingAccountPanelInstance(props, {
                        emit: vi.fn(),
                        attrs: {},
                        slots: {},
                        expose: vi.fn(),
                    } as any);
                    return () => null;
                },
            }),
        );
        app.mount(root);
        await nextTick();
        expect(mocks.apiAuthMe).not.toHaveBeenCalled();

        // 打开面板时主动刷新最新额度/邮箱绑定态
        open.value = true;
        await nextTick();
        expect(mocks.apiAuthMe).toHaveBeenCalledTimes(1);
        app.unmount();

        // 无用户信息时挂载仍会补拉一次 apiAuthMe
        mocks.apiAuthMe.mockClear();
        authStore.user = null;
        mocks.getAuthUser.mockReturnValue(null);
        const appNoUser = renderer.createApp(
            defineComponent({
                setup() {
                    new FloatingAccountPanelInstance(
                        { open: false, showFab: false },
                        { emit: vi.fn(), attrs: {}, slots: {}, expose: vi.fn() } as any,
                    );
                    return () => null;
                },
            }),
        );
        appNoUser.mount({ parent: null, children: [] });
        await nextTick();
        expect(mocks.apiAuthMe).toHaveBeenCalledTimes(1);
        appNoUser.unmount();
    });
});
