import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureImportFeedback, executeImport, getActiveImportScene, listImportTaskSummaries, registerImportPort, startImport } from '../../src/domains/common/data-import/pipeline/service';
import { normalizeImportError, redactImportResource } from '../../src/domains/common/data-import/pipeline/errors';
import type { ImportContext, ImportRequest, LayerRef } from '../../src/domains/common/data-import/pipeline/types';

let testSequence = 0;
const disposers: Array<() => void> = [];
afterEach(() => { disposers.splice(0).reverse().forEach((dispose) => dispose()); });
function setup() {
    const notify = vi.fn(); disposers.push(configureImportFeedback(notify));
    const sceneId = `pipeline-test-${++testSequence}`;
    const request: ImportRequest = { sceneId, engine: 'cesium', source: { kind: 'sample' }, displayName: '城市样例' };
    const layer: LayerRef = { sceneId, engine: 'cesium', layerId: 'city', tocNodeId: 'cesium:city' };
    return { request, layer, notify };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((res) => { resolve = res; }); return { promise, resolve }; }

describe('unified import transactions', () => {
    it('does not enter a driver when cancellation occurs before its scheduled start', async () => {
        const { request } = setup(); const driver = vi.fn();
        const handle = startImport(request, driver); handle.cancel();
        expect((await handle.result).status).toBe('cancelled');
        expect(driver).not.toHaveBeenCalled();
    });
    it('404 and arbitrary thrown values produce explicit failure and exactly one terminal notification', async () => {
        const { request, notify } = setup();
        const result = await executeImport(request, (ctx) => { ctx.message.error('旧 loader 错误'); throw { statusCode: 404, url: 'https://example.com/city?token=secret' }; });
        expect(result.status).toBe('failed'); expect(result.layers).toEqual([]); expect(result.diagnostics.some((entry) => entry.httpStatus === 404)).toBe(true);
        expect(notify).toHaveBeenCalledTimes(1);
        expect((await executeImport(request, () => { throw null; })).status).toBe('failed');
    });

    it('undefined and empty registry references cannot count as success', async () => {
        const { request, layer } = setup();
        expect((await executeImport(request, () => undefined)).status).toBe('failed');
        expect((await executeImport(request, () => ({ ...layer, layerId: '' }))).status).toBe('failed');
    });

    it('rollback runs in reverse order, once each, and retains cleanup failures', async () => {
        const { request } = setup(); const released: string[] = [];
        const result = await executeImport(request, (ctx) => {
            ctx.defer(() => { released.push('first'); });
            ctx.defer(() => { released.push('second'); throw new Error('destroy failed'); });
            throw new Error('registration failed');
        });
        expect(released).toEqual(['second', 'first']);
        expect(result.diagnostics.some((entry) => entry.code === 'CLEANUP_FAILED')).toBe(true);
    });

    it('cancel settles without waiting for an SDK and destroys objects allocated by late completion', async () => {
        const { request, layer } = setup(); const loading = deferred<void>(); const entered = deferred<void>(); const destroyed: string[] = [];
        const handle = startImport(request, async (ctx) => {
            entered.resolve(); await loading.promise;
            ctx.defer(() => { destroyed.push('late-model'); }); ctx.assertCurrent(); return layer;
        });
        await entered.promise; handle.cancel();
        expect((await handle.result).status).toBe('cancelled');
        loading.resolve(); await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        expect(destroyed).toEqual(['late-model']);
    });

    it('cancel after commit preserves ownership and settles even when an auxiliary step is pending', async () => {
        const { request, layer } = setup(); const afterCommit = deferred<void>(); const entered = deferred<void>(); const destroyed = vi.fn();
        const handle = startImport(request, async (ctx) => {
            ctx.defer(destroyed); ctx.commit(layer); entered.resolve(); await afterCommit.promise; throw new Error('flyTo failed');
        });
        await entered.promise; handle.cancel(); afterCommit.resolve(); const result = await handle.result;
        expect(result.status).toBe('succeeded'); expect(result.layers).toEqual([layer]); expect(destroyed).not.toHaveBeenCalled();
        expect(result.diagnostics.some((entry) => entry.code === 'CANCELLED')).toBe(false);
    });

    it('post-commit camera failure preserves successful layers and becomes a warning', async () => {
        const { request, layer } = setup(); const destroyed = vi.fn();
        const result = await executeImport(request, (ctx) => { ctx.defer(destroyed); ctx.commit(layer); throw new Error('flyTo failed'); });
        expect(result.status).toBe('succeeded'); expect(destroyed).not.toHaveBeenCalled();
        expect(result.diagnostics.find((entry) => entry.message.includes('flyTo'))?.severity).toBe('warning');
    });

    it('batch items commit independently, retain successful layers and aggregate genuine failures', async () => {
        const { request, layer, notify } = setup();
        const result = await executeImport(request, async (ctx) => {
            await ctx.runItem('one', () => layer);
            await ctx.runItem('two', () => { throw new SyntaxError('invalid JSON'); });
            await ctx.runItem('three', () => undefined);
        });
        expect(result.status).toBe('partial'); expect(result.layers).toEqual([layer]);
        expect(result.counts).toEqual({ prepared: 3, committed: 1, failed: 2, cancelled: 0 }); expect(notify).toHaveBeenCalledTimes(1);
    });

    it('input is routed by item and request ID; invalid/stale submissions cannot resolve a sibling', async () => {
        const { request, layer } = setup(); const ready = deferred<void>(); let values: unknown[] = [];
        const handle = startImport(request, async (ctx) => {
            const first = ctx.waitForInput({ itemId: 'a', requestId: 'input-a', validate: (value) => typeof value === 'number' ? undefined : 'need a number' });
            const second = ctx.waitForInput({ itemId: 'b', requestId: 'input-b' });
            ready.resolve(); values = await Promise.all([first, second]); return layer;
        });
        await ready.promise; expect(handle.pendingInputs()).toHaveLength(2);
        await expect(handle.submitInput({ itemId: 'b', requestId: 'input-a', value: 1 })).rejects.toThrow('失效');
        await expect(handle.submitInput({ itemId: 'a', requestId: 'input-a', value: 'wrong' })).rejects.toThrow('number');
        expect(handle.pendingInputs()).toHaveLength(2);
        await handle.submitInput({ itemId: 'b', requestId: 'input-b', value: 2 });
        await handle.submitInput({ itemId: 'a', requestId: 'input-a', value: 1 });
        expect((await handle.result).status).toBe('succeeded'); expect(values).toEqual([1, 2]);
        await expect(handle.submitInput({ itemId: 'a', requestId: 'input-a', value: 3 })).rejects.toThrow('失效');
    });

    it('port replacement cancels old work and old unregister cannot erase the new scene binding', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const loading = deferred<void>();
        const unregisterOld = registerImportPort({ engine: request.engine, sceneId: request.sceneId, execute: async () => { entered.resolve(); await loading.promise; return layer; } });
        const old = startImport(request); await entered.promise;
        const unregisterNew = registerImportPort({ engine: request.engine, sceneId: request.sceneId, execute: () => layer }); disposers.push(unregisterNew);
        unregisterOld(); expect((await old.result).status).toBe('cancelled');
        expect(getActiveImportScene('cesium')).toBe(request.sceneId); expect((await executeImport(request)).status).toBe('succeeded'); loading.resolve();
    });

    it('deferred upload fetch belongs to the task and its port receives the resolved payload', async () => {
        const { request, layer } = setup(); const payload = { data: 'geojson' }; let received: unknown;
        disposers.push(registerImportPort({ engine: request.engine, sceneId: request.sceneId, execute: (incoming) => { received = incoming.source.payload; return layer; } }));
        const result = await executeImport({ ...request, source: { kind: 'deferred-upload', load: async (signal: AbortSignal) => { expect(signal).toBeInstanceOf(AbortSignal); return payload; } } });
        expect(result.success).toBe(true); expect(received).toBe(payload);
        expect(JSON.stringify(listImportTaskSummaries())).not.toContain('geojson');
    });

    it('context exposes no successful completion until valid registry refs have been committed', async () => {
        const { request, layer } = setup(); let captured: ImportContext | undefined;
        const result = await executeImport(request, (ctx) => { captured = ctx; ctx.commit(layer); });
        expect(result.success).toBe(true); expect(captured).toBeDefined();
    });

    it('timeouts settle uninterruptible work and input pauses then resumes the deadline', async () => {
        const { request, layer } = setup(); const loading = deferred<void>();
        const timed = startImport({ ...request, timeoutMs: 5 }, async () => { await loading.promise; return layer; });
        const failed = await timed.result; expect(failed.status).toBe('failed'); expect(failed.diagnostics.some((entry) => entry.code === 'TIMEOUT')).toBe(true); loading.resolve();
        const ready = deferred<void>(); const pending = startImport({ ...request, timeoutMs: 15 }, async (ctx) => {
            const waiting = ctx.waitForInput({ requestId: 'deadline-input' }); ready.resolve(); await waiting;
            await new Promise<void>((resolve) => { setTimeout(resolve, 30); }); return layer;
        });
        await ready.promise; await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
        expect(pending.pendingInputs()).toHaveLength(1);
        const input = pending.pendingInputs()[0]!; await pending.submitInput({ ...input, value: {} });
        expect((await pending.result).diagnostics.some((entry) => entry.code === 'TIMEOUT')).toBe(true);
    });

    it('concurrent item diagnostics retain each local stage and a cancelled root does not duplicate the batch item count', async () => {
        const { request, layer } = setup(); const entered = deferred<void>(); const gate = deferred<void>();
        const handle = startImport(request, async (ctx) => {
            await ctx.runItem('committed', () => layer);
            await ctx.runItem('waiting', async (item) => { item.stage = 'fetching'; entered.resolve(); await gate.promise; item.assertCurrent(); return { ...layer, layerId: 'second' }; });
        });
        await entered.promise; handle.cancel(); const result = await handle.result;
        expect(result.status).toBe('partial'); expect(result.counts).toEqual({ prepared: 2, committed: 1, failed: 0, cancelled: 1 });
        expect(result.items.find((item) => item.itemId === 'waiting')?.diagnostics[0]?.stage).toBe('fetching'); gate.resolve();
    });

    it('duplicate item IDs cannot overwrite an already committed dataset or execute twice', async () => {
        const { request, layer } = setup(); const duplicate = vi.fn(() => layer);
        const result = await executeImport(request, async (ctx) => {
            await ctx.runItem('roads', () => layer); await ctx.runItem('roads', duplicate);
        });
        expect(duplicate).not.toHaveBeenCalled(); expect(result.layers).toEqual([layer]); expect(result.status).toBe('partial');
        expect(result.diagnostics.some((entry) => entry.code === 'ITEM_CONFLICT')).toBe(true);
    });

    it('imported item outcomes and nested causes are sanitized before returning or retaining diagnostics', async () => {
        const { request } = setup();
        const result = await executeImport(request, () => ({ items: [{ itemId: 'upstream', status: 'failed', layers: [], diagnostics: [{
            code: 'PARSE', message: 'cannot read https://host/file?api_key=secret', severity: 'error', stage: 'parsing', resource: 'https://host/file?sig=abc',
            cause: { password: 'hidden' },
        } as never] }] }));
        expect(result.status).toBe('failed'); expect(JSON.stringify(result)).not.toMatch(/secret|=abc|password|hidden/);
        const nested = normalizeImportError(new Error('outer', { cause: { statusCode: 404 } })); expect(nested.httpStatus).toBe(404);
        const cyclic: Record<string, unknown> = { message: 'cycle' }; cyclic.cause = cyclic;
        expect(normalizeImportError(cyclic).message).toBe('cycle');
        expect(normalizeImportError({ code: 'SCENE_CHANGED', message: 'switched' }).code).toBe('SCENE_STALE');
        expect(redactImportResource('Authorization: Bearer abc.def.secret')).not.toContain('abc.def.secret');
    });

    it('completed task summaries remain bounded and contain no input payloads', async () => {
        const { request, layer } = setup();
        for (let i = 0; i < 65; i++) await executeImport({ ...request, source: { kind: 'file', payload: new Uint8Array([1, 2, 3]) } }, () => layer);
        const summaries = listImportTaskSummaries(); expect(summaries.length).toBeLessThanOrEqual(60);
        expect(summaries.every((entry) => !('source' in entry) && !('request' in entry))).toBe(true);
    });
});

describe('import diagnostic normalization', () => {
    it('keeps unknown HTTP status unknown and redacts source credentials', () => {
        const network = normalizeImportError(new TypeError('Failed to fetch'));
        expect(network.code).toBe('NETWORK'); expect(network.httpStatus).toBeUndefined();
        expect(normalizeImportError({ response: { status: 403 } }).code).toBe('HTTP_FORBIDDEN');
        expect(redactImportResource('https://user:pass@host/path?token=secret&X-Amz-Signature=abc')).not.toMatch(/pass|secret|=abc/);
    });
});
