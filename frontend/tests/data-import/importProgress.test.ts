import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureImportFeedback, executeImport, listImportTaskSummaries, startImport, subscribeImportTasks } from '../../src/domains/common/data-import/pipeline/service';
import { fetchImportArrayBuffer } from '../../src/domains/common/data-import/pipeline/transfer';
import type { ImportContext, ImportRequest, LayerRef } from '../../src/domains/common/data-import/pipeline/types';

let sequence = 0;
const disposers: Array<() => void> = [];
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
function setup() {
    disposers.push(configureImportFeedback(() => undefined));
    const sceneId = `progress-${++sequence}`;
    const request: ImportRequest = { sceneId, engine: 'cesium', source: { kind: 'file' }, displayName: '大文件' };
    const layer: LayerRef = { sceneId, engine: 'cesium', layerId: 'data', tocNodeId: 'cesium:data' };
    return { request, layer };
}
afterEach(() => { disposers.splice(0).reverse().forEach((dispose) => dispose()); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('large import progress and scheduling', () => {
    it('throttles high-frequency byte updates, clears old percentages at a stage change and ignores late callbacks', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const gate = deferred<void>();
        let captured!: ImportContext;
        const notify = vi.fn(); disposers.push(subscribeImportTasks(notify));
        const handle = startImport(request, async (context) => {
            captured = context; context.setStage('fetching');
            for (let index = 0; index <= 1000; index++) context.reportProgress({ loaded: index, total: 1000, unit: 'bytes', message: 'https://host/data?token=secret' });
            entered.resolve(); await gate.promise; context.setStage('parsing'); return layer;
        });
        await entered.promise;
        const snapshot = listImportTaskSummaries().find((entry) => entry.taskId === handle.taskId)!;
        expect(snapshot.progress?.loaded).toBe(1000); expect(snapshot.progress?.message).not.toContain('secret'); expect(notify.mock.calls.length).toBeLessThan(10);
        snapshot.progress!.loaded = -1;
        expect(listImportTaskSummaries().find((entry) => entry.taskId === handle.taskId)?.progress?.loaded).toBe(1000);
        gate.resolve(); expect((await handle.result).status).toBe('succeeded');
        expect(listImportTaskSummaries().find((entry) => entry.taskId === handle.taskId)?.progress).toBeUndefined();
        captured.reportProgress({ loaded: 9999 });
        expect(listImportTaskSummaries().find((entry) => entry.taskId === handle.taskId)?.progress).toBeUndefined();
    });

    it('serializes a scene and lets a queued task cancel without entering its driver', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const gate = deferred<void>();
        const first = startImport(request, async () => { entered.resolve(); await gate.promise; return layer; });
        await entered.promise;
        const driver = vi.fn(() => layer); const second = startImport(request, driver);
        await delay(5); expect(listImportTaskSummaries().find((entry) => entry.taskId === second.taskId)?.stage).toBe('queued');
        second.cancel(); expect((await second.result).status).toBe('cancelled'); expect(driver).not.toHaveBeenCalled();
        gate.resolve(); expect((await first.result).success).toBe(true);
    });

    it('does not overlap a cancelled but uninterruptible parser with the next task in that scene', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const oldParser = deferred<void>();
        const first = startImport(request, async (context) => { entered.resolve(); await oldParser.promise; context.assertCurrent(); return layer; });
        await entered.promise; first.cancel(); expect((await first.result).status).toBe('cancelled');
        const driver = vi.fn(() => layer); const second = startImport(request, driver);
        await delay(25); expect(driver).not.toHaveBeenCalled();
        oldParser.resolve(); expect((await second.result).status).toBe('succeeded'); expect(driver).toHaveBeenCalledTimes(1);
    });

    it('retains the scene slot for a child SDK operation even after its cancelled receipt settles', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const native = deferred<void>();
        const first = startImport(request, async (context) => {
            await context.runItem('model', async (item) => { entered.resolve(); await native.promise; item.assertCurrent(); return layer; });
        });
        await entered.promise; first.cancel(); expect((await first.result).status).toBe('cancelled');
        const driver = vi.fn(() => layer); const second = startImport(request, driver);
        await delay(25); expect(driver).not.toHaveBeenCalled();
        native.resolve(); expect((await second.result).success).toBe(true);
    });

    it('pauses deadlines while queued and refreshes idle time only for actual progress', async () => {
        vi.useFakeTimers();
        const { request, layer } = setup(); const entered = deferred<void>(); const gate = deferred<void>();
        const first = startImport(request, async () => { entered.resolve(); await gate.promise; return layer; });
        await vi.advanceTimersByTimeAsync(16); await entered.promise;
        const second = startImport({ ...request, idleTimeoutMs: 25, timeoutMs: 100 }, async (context) => {
            for (let loaded = 0; loaded < 5; loaded++) { context.reportProgress({ loaded, total: 5, unit: 'bytes' }); await delay(12); }
            return layer;
        });
        await vi.advanceTimersByTimeAsync(500); gate.resolve(); await first.result;
        await vi.advanceTimersByTimeAsync(100); expect((await second.result).status).toBe('succeeded');
        const stalledResult = executeImport({ ...request, idleTimeoutMs: 20 }, async (context) => {
            for (let index = 0; index < 5; index++) { context.reportProgress({ loaded: 1, total: 5, unit: 'bytes' }); await delay(10); }
            return layer;
        });
        await vi.advanceTimersByTimeAsync(100); const stalled = await stalledResult;
        expect(stalled.status).toBe('failed'); expect(stalled.diagnostics.some((entry) => entry.code === 'TIMEOUT')).toBe(true);
    });

    it('still enforces the absolute deadline when bytes keep arriving', async () => {
        const { request, layer } = setup();
        const result = await executeImport({ ...request, idleTimeoutMs: 40, timeoutMs: 30 }, async (context) => {
            for (let loaded = 0; loaded < 8; loaded++) { context.assertCurrent(); context.reportProgress({ loaded, unit: 'bytes' }); await delay(10); }
            return layer;
        });
        expect(result.status).toBe('failed'); expect(result.diagnostics.some((entry) => entry.code === 'TIMEOUT')).toBe(true);
        await delay(20);
    });

    it('a batch timeout counts actual datasets without adding a fictitious root failure', async () => {
        const { request, layer } = setup(); const native = deferred<void>();
        const result = await executeImport({ ...request, timeoutMs: 25 }, async (context) => {
            await context.runItem('ready', () => layer);
            await context.runItem('slow', async (item) => { await native.promise; item.assertCurrent(); return { ...layer, layerId: 'slow' }; });
        });
        expect(result.status).toBe('partial'); expect(result.counts).toEqual({ prepared: 2, committed: 1, failed: 1, cancelled: 0 });
        expect(result.items.map((item) => item.itemId)).toEqual(['ready', 'slow']);
        native.resolve(); await delay(5);
    });

    it('input dialogs retain scene exclusivity while giving other scenes a heavy-work permit', async () => {
        const one = setup(); const two = setup(); const three = setup();
        const firstEntered = deferred<void>(); const secondEntered = deferred<void>();
        const first = startImport(one.request, async (context) => { const input = context.waitForInput({ requestId: 'first' }); firstEntered.resolve(); await input; return one.layer; });
        const second = startImport(two.request, async (context) => { const input = context.waitForInput({ requestId: 'second' }); secondEntered.resolve(); await input; return two.layer; });
        await Promise.all([firstEntered.promise, secondEntered.promise]);
        const sameScene = vi.fn(() => one.layer); const sibling = startImport(one.request, sameScene);
        expect((await executeImport(three.request, () => three.layer)).success).toBe(true);
        expect(sameScene).not.toHaveBeenCalled();
        await first.submitInput({ ...first.pendingInputs()[0]!, value: {} });
        expect((await first.result).success).toBe(true); expect((await sibling.result).success).toBe(true);
        second.cancel(); expect((await second.result).status).toBe('cancelled');
    });
});

describe('streaming import downloads', () => {
    it('downloads once and reports actual bytes, treating compressed length as unknown', async () => {
        const { request, layer } = setup(); const next = deferred<void>(); let step = 0; const totals: Array<number | undefined> = [];
        const fetchMock = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
            async pull(stream) { if (step++ === 0) stream.enqueue(new Uint8Array([1, 2])); else { await next.promise; stream.enqueue(new Uint8Array([3, 4, 5])); stream.close(); } },
        }), { headers: { 'content-length': '2', 'content-encoding': 'gzip' } }));
        vi.stubGlobal('fetch', fetchMock);
        const handle = startImport(request, async (context) => {
            const original = context.reportProgress;
            context.reportProgress = (value) => { if (value.loaded === 2) { totals.push(value.total); next.resolve(); } original(value); };
            const buffer = await fetchImportArrayBuffer('https://host/model.glb', context);
            expect([...new Uint8Array(buffer)]).toEqual([1, 2, 3, 4, 5]); return layer;
        });
        expect((await handle.result).success).toBe(true); expect(fetchMock).toHaveBeenCalledTimes(1); expect(totals).toEqual([undefined]);
    });

    it('cancels a pending stream reader and prevents publication after cancellation', async () => {
        const { request, layer } = setup(); const reading = deferred<void>(); const cancel = vi.fn(); let signal: AbortSignal | undefined;
        vi.stubGlobal('fetch', vi.fn(async (_url, init) => { signal = init.signal; return new Response(new ReadableStream({ start() { reading.resolve(); }, cancel })); }));
        const handle = startImport(request, async (context) => { await fetchImportArrayBuffer('https://host/model.glb', context); return layer; });
        await reading.promise; handle.cancel();
        expect((await handle.result).status).toBe('cancelled'); expect(signal?.aborted).toBe(true);
        await delay(5); expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('normalizes HTTP failure without reading its error body as model bytes', async () => {
        const { request } = setup(); const cancel = vi.fn();
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 404 })));
        const result = await executeImport(request, async (context) => { await fetchImportArrayBuffer('https://host/missing.glb', context); });
        expect(result.status).toBe('failed'); expect(result.diagnostics[0]?.httpStatus).toBe(404); expect(cancel).toHaveBeenCalledTimes(1);
    });
});
