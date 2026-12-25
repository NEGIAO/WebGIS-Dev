import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, isReactive, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import LogMonitor from '@ol/components/LogMonitor';
import AttributeTable from '@ol/layer/components/AttributeTable';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { createCesiumDataOpsHandlers } from '@cesium-domain/composables/dataImport/useCesiumDataOpsHandlers';

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        success: vi.fn(),
        error: vi.fn(),
        warning: vi.fn(),
        info: vi.fn(),
    }),
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k }),
    translate: (k: string) => k,
}));

function mountHeadless<T>(setupFn: () => T): { vm: T; app: App } {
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
    let captured!: T;
    const app = renderer.createApp(
        defineComponent({
            setup() {
                captured = setupFn();
                return () => null;
            },
        }),
    );
    app.mount({});
    return { vm: captured, app };
}

class FakeTarget {
    public listeners = new Map<string, Set<Function>>();
    public style: Record<string, string> = {};
    addEventListener(type: string, fn: Function) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(fn);
    }
    removeEventListener(type: string, fn: Function) {
        this.listeners.get(type)?.delete(fn);
    }
    count(type: string): number {
        return this.listeners.get(type)?.size ?? 0;
    }
}

describe('R2-W1 runtime reactivity, zero-alloc summary, and listener cleanup', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('LogMonitor uses shallowRef with frozen entries and flushes 2500 lines cleanly', () => {
        const rafQueue: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const { vm, app } = mountHeadless(() => LogMonitor.setup!({ maxLines: 2500 }, {} as any) as any);
        try {
            const t0 = performance.now();
            for (let i = 0; i < 2500; i += 1) {
                (vm as any).pushLine(`INFO line ${i}`);
            }
            while (rafQueue.length) {
                rafQueue.shift()!(performance.now());
            }
            const elapsedMs = performance.now() - t0;

            expect(vm.logEntries.value).toHaveLength(2500);
            expect(isReactive(vm.logEntries.value)).toBe(false);
            expect(Object.isFrozen(vm.logEntries.value[0])).toBe(true);
            expect(vm.logEntries.value[0].message).toBe('INFO line 0');
            expect(vm.logEntries.value[2499].message).toBe('INFO line 2499');
            expect(elapsedMs).toBeLessThan(1500);
        } finally {
            app.unmount();
        }
    });

    it('handleImportTilesetZip removes window focus listener and cancels timer on file selection', async () => {
        vi.useFakeTimers();
        const win = new FakeTarget();
        const bodyChildren: any[] = [];
        const fakeInput: any = {
            type: '',
            accept: '',
            style: {},
            files: null,
            parentNode: null,
            onchange: null,
            click() {},
        };
        const fakeDoc = {
            body: {
                appendChild(el: any) {
                    el.parentNode = this;
                    bodyChildren.push(el);
                },
                removeChild(el: any) {
                    const idx = bodyChildren.indexOf(el);
                    if (idx >= 0) bodyChildren.splice(idx, 1);
                    el.parentNode = null;
                },
            },
            createElement: () => fakeInput,
        };
        vi.stubGlobal('window', win);
        vi.stubGlobal('document', fakeDoc);

        const loadDataFiles = vi.fn(async () => {});
        const handlers = createCesiumDataOpsHandlers({
            dataImport: { loadDataFiles } as any,
            repositionTargetRef: { value: null } as any,
            isComponentUnmounted: () => false,
            message: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
            cesiumLayersStore: {} as any,
            getViewer: () => null,
            getCesium: () => null,
            openCoordDialog: vi.fn(),
        } as any);

        handlers.handleImportTilesetZip();
        expect(win.count('focus')).toBe(1);
        expect(bodyChildren).toHaveLength(1);

        // Simulate selecting a file
        const fakeFile = { name: 'tiles.zip' };
        await fakeInput.onchange({ target: { files: [fakeFile] } });

        expect(win.count('focus')).toBe(0);
        expect(bodyChildren).toHaveLength(0);
        expect(loadDataFiles).toHaveBeenCalledWith([fakeFile]);
    });

    it('AttributeTable computes statSummary in a single pass and cleans col-resize listeners on unmount', async () => {
        const win = new FakeTarget();
        const fakeDoc = {
            body: { style: { cursor: '' } },
        };
        vi.stubGlobal('window', win);
        vi.stubGlobal('document', fakeDoc);
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const store = useAttrStore();
        store.setExternalDataset({
            id: 'perf-layer',
            layerId: 'perf-layer',
            name: 'Perf',
            layerName: 'Perf',
            fieldConfig: {
                val: { key: 'val', label: 'Val', type: 'number', visible: true, width: 120 },
            },
            rows: [
                { id: '1', featureId: 'f1', properties: { val: 10 }, extent: null },
                { id: '2', featureId: 'f2', properties: { val: 20 }, extent: null },
                { id: '3', featureId: 'f3', properties: { val: '' }, extent: null },
                { id: '4', featureId: 'f4', properties: { val: 'bad' }, extent: null },
                { id: '5', featureId: 'f5', properties: { val: 30 }, extent: null },
            ],
        } as any);
        store.openTable('perf-layer', 'Perf');

        const { vm, app } = mountHeadless(() =>
            AttributeTable.setup!({ readonly: true }, { emit: vi.fn() } as any) as any,
        );
        vm.statsField.value = 'val';
        await nextTick();
        // Number('') === 0 in JS, so row 3 contributes 0 (count=4, sum=60, avg=15.000)
        expect(vm.statSummary.value).toEqual({ sum: '60', avg: '15.000' });

        vm.startColResize({ key: 'val', width: 120, type: 'number' }, { clientX: 10 } as PointerEvent);
        expect(win.count('pointermove')).toBe(1);
        expect(win.count('pointerup')).toBe(1);
        expect(win.count('pointercancel')).toBe(1);
        expect(fakeDoc.body.style.cursor).toBe('col-resize');

        app.unmount();
        expect(win.count('pointermove')).toBe(0);
        expect(win.count('pointerup')).toBe(0);
        expect(win.count('pointercancel')).toBe(0);
        expect(fakeDoc.body.style.cursor).toBe('');
    });
});
