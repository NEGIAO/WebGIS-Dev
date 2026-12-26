import { createRenderer, defineComponent } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureImportFeedback, startImport } from '../../src/domains/common/data-import/pipeline/service';
import type { ImportContext, ImportRequest, ImportTaskHandle, LayerRef } from '../../src/domains/common/data-import/pipeline/types';
import { formatImportProgress, importProgressPercent } from '../../src/domains/common/data-import/useImportActivity';
import { useFileUpload } from '../../src/domains/common/layer-tree/composables/useFileUpload';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';

vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
import { Instance } from '../../src/domains/common/shell/GlobalLoading';

let sequence = 0;
const tasks: ImportTaskHandle[] = [];
const disposers: Array<() => void> = [];

/** Mount lifecycle-dependent loading state without requiring a browser DOM. */
function mount<T>(setup: () => T): T {
    let value!: T;
    const renderer = createRenderer<any, any>({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
        setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
    const app = renderer.createApp(defineComponent({ setup() { value = setup(); return () => null; } }));
    app.mount({}); disposers.push(() => app.unmount()); return value;
}

/** Create independent test task identity and its valid registry receipt. */
function dataset(activity?: ImportRequest['activity']) {
    const sceneId = `activity-${++sequence}`;
    const request: ImportRequest = { sceneId, engine: 'cesium', source: { kind: 'test' }, displayName: sceneId, activity };
    const layer: LayerRef = { sceneId, engine: 'cesium', layerId: sceneId, tocNodeId: `cesium:${sceneId}` };
    return { request, layer };
}

/** Expose an explicit completion gate for concurrent imports. */
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((res) => { resolve = res; }); return { promise, resolve }; }

afterEach(async () => {
    tasks.forEach((task) => task.cancel()); await Promise.all(tasks.splice(0).map((task) => task.result));
    disposers.splice(0).reverse().forEach((dispose) => dispose());
    setActivePinia(undefined);
});

describe('pipeline loading feedback', () => {
    it('keeps concurrent imports and startup loading independently visible until each owner ends', async () => {
        setActivePinia(createPinia()); disposers.push(configureImportFeedback(() => undefined));
        const hud = mount(() => new Instance()); const app = useAppStore();
        app.showLoading('startup', { timeoutMs: 0 });
        const first = dataset(); const second = dataset(); const entered = deferred<void>(); const gate = deferred<void>();
        const a = startImport(first.request, async () => { await gate.promise; return first.layer; }); tasks.push(a);
        const b = startImport(second.request, async (ctx) => { ctx.setStage('fetching'); entered.resolve(); await gate.promise; return second.layer; }); tasks.push(b);
        await entered.promise;
        expect(hud.importActivity.activeImportTasks.value).toHaveLength(2);
        app.hideLoading(); expect(hud.loading.value).toBe(true); expect(hud.legacyLoading.value).toBe(false);
        hud.importActivity.cancelImportTask(a.taskId); await a.result;
        expect(hud.loading.value).toBe(true); expect(hud.importActivity.activeImportTasks.value).toHaveLength(1);
        app.showLoading('startup again', { timeoutMs: 0 }); gate.resolve(); await b.result;
        expect(hud.importActivity.activeImportTasks.value).toHaveLength(0); expect(hud.loading.value).toBe(true);
        app.hideLoading(); expect(hud.loading.value).toBe(false);
    });

    it('keeps older active imports in TOC and clears download percentages before parsing', async () => {
        setActivePinia(createPinia()); disposers.push(configureImportFeedback(() => undefined));
        const hud = mount(() => new Instance()); const data = dataset(); const entered = deferred<ImportContext>(); const gate = deferred<void>();
        const task = startImport(data.request, async (ctx) => { ctx.setStage('fetching'); ctx.reportProgress({ loaded: 8 * 1024 ** 2, total: 32 * 1024 ** 2, unit: 'bytes' }); entered.resolve(ctx); await gate.promise; return data.layer; }); tasks.push(task);
        const ctx = await entered.promise;
        for (let index = 0; index < 10; index++) { const newer = dataset(); await startImport(newer.request, () => newer.layer).result; }
        expect(hud.importActivity.importTasks.value[0]?.taskId).toBe(task.taskId);
        const summary = hud.importActivity.activeImportTasks.value[0]!;
        expect(importProgressPercent(summary.progress)).toBe(25);
        expect(formatImportProgress(summary.progress)).toBe('8.0 MB / 32.0 MB (25%)');
        ctx.setStage('parsing');
        expect(importProgressPercent(hud.importActivity.activeImportTasks.value[0]?.progress)).toBeUndefined();
        expect(hud.loading.value).toBe(true); gate.resolve(); await task.result;
        expect(hud.loading.value).toBe(false);
    });

    it('formats byte-based progress with file units', () => {
        expect(formatImportProgress({ loaded: 3_703_002, total: 4_192_256, unit: 'bytes' })).toBe(
            '3.5 MB / 4.0 MB (88%)',
        );
        expect(formatImportProgress({ loaded: 512, total: 4096, unit: 'bytes' })).toBe('512 B / 4.0 KB (12%)');
    });

    it('shows background and input-waiting work in TOC without obscuring input dialogs', async () => {
        setActivePinia(createPinia()); disposers.push(configureImportFeedback(() => undefined));
        const hud = mount(() => new Instance()); const background = dataset('background'); const input = dataset(); const entered = deferred<void>(); const gate = deferred<void>();
        const a = startImport(background.request, async () => { await gate.promise; return background.layer; }); tasks.push(a);
        const b = startImport(input.request, async (ctx) => { const answer = ctx.waitForInput({ requestId: 'position' }); entered.resolve(); await answer; return input.layer; }); tasks.push(b);
        await entered.promise;
        expect(hud.importActivity.activeImportTasks.value).toHaveLength(0); expect(hud.loading.value).toBe(false);
        expect(hud.importActivity.importTasks.value.filter((task) => task.status === 'running')).toHaveLength(2);
        hud.importActivity.cancelImportTask(b.taskId); expect((await b.result).status).toBe('cancelled');
        gate.resolve(); await a.result;
    });

    it('uses an unknown progress bar when a local upload has no total, including failures', () => {
        const context = { t: (key: string) => key, message: {}, emit: () => undefined, getGisLoader: () => ({}), getFileInputRef: () => null, getFolderInputRef: () => null };
        expect(useFileUpload({ ...context, props: { uploadProgress: { phase: 'importing', total: 0 } } }).uploadProgressPercent.value).toBeUndefined();
        expect(useFileUpload({ ...context, props: { uploadProgress: { phase: 'error', total: 0 } } }).uploadProgressPercent.value).toBeUndefined();
        expect(importProgressPercent({ itemId: 'data', stage: 'fetching', loaded: 8, unit: 'bytes' })).toBeUndefined();
    });

    it('exposes unified generic cancel state and aborts withImportMask tasks cleanly', async () => {
        const { withImportMask } = await import('../../src/domains/common/data-import/yieldUi');
        setActivePinia(createPinia());
        const hud = mount(() => new Instance());
        const app = useAppStore();

        // Non-cancelable startup mask does not show cancel button
        app.showLoading('startup', { timeoutMs: 0 });
        expect(hud.canCancelGenericLoading.value).toBe(false);
        app.hideLoading();

        // withImportMask automatically enables unified cancel when callback accepts AbortSignal
        let observedSignal: AbortSignal | undefined;
        let rejectTask!: (err: unknown) => void;
        const promise = withImportMask(
            'exporting',
            (signal) => new Promise<void>((_resolve, reject) => {
                observedSignal = signal;
                rejectTask = reject;
            }),
            { owner: 'test-cancel' },
        );

        expect(hud.canCancelGenericLoading.value).toBe(true);
        await vi.waitFor(() => expect(observedSignal).toBeDefined());
        expect(observedSignal?.aborted).toBe(false);

        hud.cancelLoading();
        expect(observedSignal?.aborted).toBe(true);
        expect(hud.canCancelGenericLoading.value).toBe(false);
        expect(hud.loading.value).toBe(false);

        const abortErr = new Error('canceled');
        abortErr.name = 'AbortError';
        rejectTask(abortErr);
        await expect(promise).rejects.toMatchObject({ name: 'AbortError' });

        // Explicit cancelable: false keeps button hidden even when callback accepts signal
        const nonCancelable = withImportMask(
            'locked',
            async (_signal) => {
                expect(hud.canCancelGenericLoading.value).toBe(false);
            },
            { owner: 'test-locked', cancelable: false },
        );
        await nonCancelable;
        expect(hud.loading.value).toBe(false);
    });
});
