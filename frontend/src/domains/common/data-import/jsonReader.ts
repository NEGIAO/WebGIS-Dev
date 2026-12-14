/** JSON larger than this threshold is parsed off the UI thread when workers are available. */
const WORKER_THRESHOLD = 1024 * 1024;

/** Read JSON without cloning an already parsed object; large files are read and parsed inside a disposable worker. */
export async function readImportJson(input: Blob | string | object, options: { signal?: AbortSignal } = {}): Promise<any> {
    const { signal } = options;
    signal?.throwIfAborted();
    const blob = typeof Blob !== 'undefined' && input instanceof Blob;
    if (!blob && typeof input !== 'string') return input;
    const size = blob ? input.size : (input as string).length;
    if (size < WORKER_THRESHOLD || typeof Worker === 'undefined') {
        const text = blob ? await input.text() : input as string;
        signal?.throwIfAborted();
        const result: unknown = JSON.parse(text);
        signal?.throwIfAborted(); return result;
    }
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('../../../workers/jsonWorker.ts', import.meta.url), { type: 'module' });
        let settled = false;
        /** Always terminate so decoded strings and parser intermediates leave worker memory promptly. */
        const finish = (error?: unknown, value?: unknown) => {
            if (settled) return;
            settled = true; worker.terminate(); signal?.removeEventListener('abort', abort);
            worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
            if (error) reject(error); else resolve(value);
        };
        const abort = () => finish(signal?.reason ?? new DOMException('导入已取消', 'AbortError'));
        worker.onmessage = (event: MessageEvent<{ ok: boolean; value?: unknown; message?: string }>) => {
            if (signal?.aborted) { abort(); return; }
            if (event.data.ok) finish(undefined, event.data.value);
            else finish(new SyntaxError(event.data.message || 'JSON 数据无法解析'));
        };
        worker.onerror = () => finish(new Error('JSON 解析线程启动或执行失败'));
        worker.onmessageerror = () => finish(new Error('JSON 解析结果无法传递'));
        signal?.addEventListener('abort', abort, { once: true });
        try { signal?.throwIfAborted(); worker.postMessage(input); }
        catch (error) { finish(error); }
    });
}
