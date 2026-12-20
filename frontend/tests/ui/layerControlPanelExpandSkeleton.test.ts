import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref, computed } from 'vue';

const mockState = vi.hoisted(() => ({
    deferredResolve: null as (() => void) | null,
    importCount: 0,
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (key: string) => key }),
    translate: (key: string) => key,
}));

vi.mock('@common/composables/ui/useDismissable', () => ({
    useDismissable: vi.fn(),
}));

vi.mock('@ol/basemap/basemapSystem', () => ({
    tileHDRendering: ref(false),
    toggleTileHDRendering: vi.fn(),
}));

vi.mock('@ol/layer/composables/useBasemapCatalog', () => ({
    useBasemapCatalog: () => ({
        basemapQuery: ref(''),
        catalogTree: computed(() => []),
        searchResults: computed(() => []),
        isSearchActive: computed(() => false),
        isCategoryOpen: () => false,
        toggleCategory: vi.fn(),
        isProviderOpen: () => false,
        toggleProvider: vi.fn(),
        categoryLabel: (c: string) => c,
        coordLabel: (c: string) => c,
        categoryOrdinal: () => '1',
        providerOrdinal: () => '1',
        providerEntryCount: () => 0,
        categoryEntryCount: () => 0,
        entryTitle: () => '',
        currentLayerLabel: computed(() => '29 China Blender2'),
    }),
}));

vi.mock('@ol/layer/composables/useLayerCustomWmsAndSearch', () => ({
    useLayerCustomWmsAndSearch: () => ({
        customUrlInput: ref(''),
        customStyleUrlInput: ref(''),
        ogcServiceType: ref('auto'),
        ogcStyles: ref(''),
        ogcVersion: ref(''),
        ogcCrs: ref(''),
        ogcInfoFormat: ref(''),
        ogcMatrixSet: ref(''),
        ogcFormat: ref(''),
        ogcStyle: ref(''),
        ogcYScheme: ref('auto'),
        detectedServiceInfo: ref(null),
        wmsLayerOptions: ref([]),
        selectedWmsLayer: ref(''),
        wmsLayersLoading: ref(false),
        resetWmsLayerSelection: vi.fn(),
        fetchWmsLayerOptions: vi.fn(),
        submitCustomUrl: vi.fn(),
        onWmsLayerChange: vi.fn(),
        getCurrentMapBound: vi.fn(),
        fetchLocationResults: vi.fn(),
        handleSearchJump: vi.fn(),
    }),
}));

const vueSourcePath = fileURLToPath(
    new URL('../../src/domains/ol/layer/components/LayerControlPanel.vue', import.meta.url),
);

function createRafController() {
    let nextId = 1;
    const callbacks = new Map<number, FrameRequestCallback>();
    const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
    });
    const cancelAnimationFrame = vi.fn((id: number) => {
        callbacks.delete(id);
    });
    const flushOneFrame = () => {
        const pending = [...callbacks.entries()];
        callbacks.clear();
        for (const [, cb] of pending) cb(performance.now());
    };
    return { requestAnimationFrame, cancelAnimationFrame, flushOneFrame, pendingCount: () => callbacks.size };
}

async function flushAllMicrotasks(turns = 12) {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
}

describe('LayerControlPanel 移动端展开骨架屏生命周期', () => {
    let raf: ReturnType<typeof createRafController>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetModules();
        mockState.deferredResolve = null;
        mockState.importCount = 0;
        raf = createRafController();
        vi.stubGlobal('window', {
            matchMedia: vi.fn().mockReturnValue({ matches: true }),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('requestAnimationFrame', raf.requestAnimationFrame);
        vi.stubGlobal('cancelAnimationFrame', raf.cancelAnimationFrame);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    async function createInstance() {
        vi.doMock('../../src/domains/ol/search/components/LocationSearch.vue', async () => {
            mockState.importCount += 1;
            await new Promise<void>((resolve) => {
                mockState.deferredResolve = resolve;
            });
            return { default: { name: 'MockLocationSearch' } };
        });
        const mod = await import('@ol/layer/components/LayerControlPanel');
        const props = {
            mapInstance: null,
            layerList: [],
            activeGraticule: false,
            activeTileGrid: false,
            basemapCircuitOpen: false,
            selectedLayer: 'google',
            customMapUrl: '',
            customMapStyleUrl: '',
            tiandituTk: '',
            isDomestic: true,
            services: [],
            engine: 'ol',
            cesiumOverlays: [],
        };
        const ctx = { emit: vi.fn() } as any;
        return new mod.Instance(props as any, ctx);
    }

    it('移动端默认折叠且展开时等待双帧与 LocationSearch 分片就绪后才退出骨架', async () => {
        const instance = await createInstance();
        expect(instance.isPanelCollapsed.value).toBe(true);
        expect(instance.isPanelExpanding.value).toBe(false);

        instance.togglePanelCollapse();
        expect(instance.isPanelCollapsed.value).toBe(false);
        expect(instance.isPanelExpanding.value).toBe(true);
        await vi.waitFor(() => {
            expect(mockState.importCount).toBe(1);
        });

        // 仅过 1 帧 rAF + 宏任务：不能提前拆掉骨架（修复旧实现 16ms 闪退）
        raf.flushOneFrame();
        await vi.advanceTimersByTimeAsync(0);
        expect(instance.isPanelExpanding.value).toBe(true);

        // 第 2 帧完成，但 LocationSearch 分片仍在加载：继续保留骨架遮挡
        raf.flushOneFrame();
        await flushAllMicrotasks();
        expect(instance.isPanelExpanding.value).toBe(true);

        // 分片加载完成：骨架退出，进入真实面板
        mockState.deferredResolve?.();
        await vi.waitFor(() => {
            expect(instance.isPanelExpanding.value).toBe(false);
        });
    });

    it('弱网下分片超时（1200ms）后自动退出骨架，不永久卡死面板', async () => {
        const instance = await createInstance();
        instance.togglePanelCollapse();

        raf.flushOneFrame();
        raf.flushOneFrame();
        expect(instance.isPanelExpanding.value).toBe(true);

        await vi.advanceTimersByTimeAsync(1199);
        expect(instance.isPanelExpanding.value).toBe(true);

        await vi.advanceTimersByTimeAsync(1);
        expect(instance.isPanelExpanding.value).toBe(false);
    });

    it('展开中途再次收起会取消待执行帧与定时器，旧分片完成不再修改状态', async () => {
        const instance = await createInstance();
        instance.togglePanelCollapse();
        expect(instance.isPanelExpanding.value).toBe(true);

        instance.togglePanelCollapse();
        expect(instance.isPanelCollapsed.value).toBe(true);
        expect(instance.isPanelExpanding.value).toBe(false);
        expect(raf.cancelAnimationFrame).toHaveBeenCalled();

        mockState.deferredResolve?.();
        await flushAllMicrotasks();
        await vi.advanceTimersByTimeAsync(2000);
        expect(instance.isPanelCollapsed.value).toBe(true);
        expect(instance.isPanelExpanding.value).toBe(false);
    });

    it('模板与样式具备移动端展开防绿块回归契约', () => {
        const sfc = readFileSync(vueSourcePath, 'utf-8');
        expect(sfc).toContain("'is-expanding': isPanelExpanding");
        expect(sfc).toContain('@pointerdown.passive="prefetchLocationSearch"');
        expect(sfc).toContain('v-if="isSelectDropdownOpen"');
        expect(sfc).toContain('.layer-switcher.is-expanding');
        expect(sfc).toContain('backdrop-filter: none;');
        expect(sfc).toContain('.sk-ls-card .sk-ls-row:first-child');
        expect(sfc).toContain('height: var(--ls-row-search);');
        expect(sfc).toContain('height: var(--ls-row-basemap);');
        expect(sfc).toContain('height: var(--ls-row-tools);');
        expect(sfc).toContain('.switcher-card-stack :deep(.async-skeleton)');
    });
});
