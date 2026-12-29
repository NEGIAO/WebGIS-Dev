import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, nextTick, ref } from 'vue';

const mocks = vi.hoisted(() => ({
    loadSidePanelModule: vi.fn(async () => ({ default: {} })),
    loadRuntimeMapTokens: vi.fn(async () => ({ tiandituTk: '' })),
    getRuntimeMapTokensSync: vi.fn(() => ({ tiandituTk: '' })),
    tocPanelLoaded: vi.fn(),
    sseReconnect: vi.fn(),
    sseDisconnect: vi.fn(),
    executeVisitLogAsync: vi.fn(async () => {}),
    scheduleCesiumWarmup: vi.fn(),
}));

vi.mock('@/app/composables/useLazyModules', () => ({
    loadSidePanelModule: mocks.loadSidePanelModule,
}));
vi.mock('@common/services/runtimeMapTokens', () => ({
    loadRuntimeMapTokens: mocks.loadRuntimeMapTokens,
    getRuntimeMapTokensSync: mocks.getRuntimeMapTokensSync,
}));
vi.mock('@common/layer-tree/components/TOCPanel.vue', () => {
    mocks.tocPanelLoaded();
    return { default: {} };
});
vi.mock('@common/shell/domainPanelRegistry', () => ({
    createRegisteredDomainPanel: () => ({ name: 'MockDomainPanel' }),
}));
vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k }),
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    }),
}));
vi.mock('@common/ui/loading', () => ({
    hideLoading: vi.fn(),
    showLoading: vi.fn(),
}));
vi.mock('@common/data-import/cesiumWarmup', () => ({
    scheduleCesiumWarmup: mocks.scheduleCesiumWarmup,
}));
vi.mock('@common/user/composables/useRealtimeStats', () => ({
    useRealtimeStats: () => ({
        reconnect: mocks.sseReconnect,
        disconnect: mocks.sseDisconnect,
    }),
}));
vi.mock('@/app/composables/useHomeTocAndAttributeActions', () => ({
    useHomeTocAndAttributeActions: () => ({
        executeVisitLogAsync: mocks.executeVisitLogAsync,
    }),
}));

import { Instance as SidePanelInstance } from '@common/shell/SidePanel';
import { useHomeLayerAndMapRouting } from '@/app/composables/useHomeLayerAndMapRouting';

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

describe('P1.5 collapsed SidePanel lazy mount & news/TOCPanel deferral', () => {
    const fetchMock = vi.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ status: '200', data: [{ title: 'item' }] }),
    }));

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        setActivePinia(createPinia());
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('localStorage', {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
        });
        vi.stubGlobal('document', {
            hidden: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('window', {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('SidePanel mounted with isCollapsed=true performs zero news fetches and zero TOCPanel preload after 15s, then activates on expand', async () => {
        const isCollapsed = ref(true);
        const renderer = createTestRenderer();
        const app = renderer.createApp(
            defineComponent({
                setup() {
                    const props = {
                        locationInfo: { isInDihuan: false, lonLat: [0, 0] },
                        activeTab: 'info',
                        toolboxTab: 'layers',
                        get isCollapsed() {
                            return isCollapsed.value;
                        },
                        revealing: false,
                        userLayers: [],
                        baseLayers: [],
                        toolboxOverview: { drawCount: 0, uploadCount: 0, layers: [] },
                        uploadProgress: { phase: 'idle' },
                        latestSearchPoi: {},
                        activeEngine: 'ol',
                        activeFeature: { key: 'info', label: '' },
                        routeInitialMode: 'drive',
                        shouldLoadWeather: false,
                    } as any;
                    new SidePanelInstance(props, {
                        emit: vi.fn(),
                        attrs: {},
                        slots: {},
                        expose: vi.fn(),
                    } as any);
                    return () => null;
                },
            }),
        );
        app.mount({ parent: null, children: [] });

        await vi.advanceTimersByTimeAsync(15_000);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.tocPanelLoaded).not.toHaveBeenCalled();
        expect(mocks.loadRuntimeMapTokens).not.toHaveBeenCalled();

        // 展开后应立即触发新闻请求并在 10s 后预加载 TOCPanel
        isCollapsed.value = false;
        await nextTick();
        await vi.waitFor(() => {
            expect(fetchMock).toHaveBeenCalled();
        });
        expect(mocks.loadRuntimeMapTokens).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(10_500);
        expect(mocks.tocPanelLoaded).toHaveBeenCalledTimes(1);

        app.unmount();
    });

    it('handleMapCoreReady prefetches SidePanel module only while collapsed, and mounts when expanded', async () => {
        const shouldLoadSidePanel = ref(false);
        const isSidePanelCollapsed = ref(true);
        let routing!: ReturnType<typeof useHomeLayerAndMapRouting>;

        const renderer = createTestRenderer();
        const app = renderer.createApp(
            defineComponent({
                setup() {
                    routing = useHomeLayerAndMapRouting({
                        mapContainerRef: ref(null),
                        cesiumContainerRef: ref(null),
                        is3DMode: ref(false),
                        isCesiumLoading: ref(false),
                        shouldLoadSidePanel,
                        isSidePanelCollapsed,
                        userLayers: ref([]),
                        baseLayers: ref([]),
                        toolboxOverview: ref({ drawCount: 0, uploadCount: 0, layers: [] }),
                        getCurrentMapView: () => 'ol',
                        setMapView: vi.fn(async () => true),
                        waitForAgentMapViewReady: vi.fn(async () => true),
                        clearWatchdogOnUnmount: vi.fn(),
                    });
                    return () => null;
                },
            }),
        );
        app.mount({ parent: null, children: [] });

        // 折叠态：不置 shouldLoadSidePanel=true，而是在空闲期预取模块
        routing.handleMapCoreReady();
        expect(shouldLoadSidePanel.value).toBe(false);
        expect(mocks.sseReconnect).toHaveBeenCalledTimes(1);
        expect(mocks.loadSidePanelModule).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1600);
        expect(mocks.loadSidePanelModule).toHaveBeenCalledTimes(1);
        expect(shouldLoadSidePanel.value).toBe(false);

        // 展开态（如 URL ui 恢复）调用时应立即置 shouldLoadSidePanel=true
        isSidePanelCollapsed.value = false;
        routing.handleMapCoreReady();
        expect(shouldLoadSidePanel.value).toBe(true);

        app.unmount();
    });
});
