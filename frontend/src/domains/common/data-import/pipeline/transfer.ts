import { ImportPipelineError } from './errors';
import type { ImportContext } from './types';

/** Download once with real byte progress. The caller keeps the original URL for dependent resources. */
export async function fetchImportArrayBuffer(url: string, context: ImportContext, init: RequestInit = {}): Promise<ArrayBuffer> {
    context.assertCurrent();
    context.reportProgress({ stage: 'fetching', unit: 'bytes', loaded: 0 });
    const response = await fetch(url, { ...init, signal: context.signal });
    if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new ImportPipelineError('HTTP_ERROR', '数据下载失败', response.status);
    }
    // Compressed wire length is not the decoded byte count exposed by ReadableStream.
    const encoding = response.headers.get('content-encoding');
    const rawLength = Number(response.headers.get('content-length'));
    let total = (!encoding || encoding === 'identity') && Number.isSafeInteger(rawLength) && rawLength > 0 ? rawLength : undefined;
    if (!response.body) {
        const buffer = await response.arrayBuffer(); context.assertCurrent();
        context.reportProgress({ unit: 'bytes', loaded: buffer.byteLength, total: buffer.byteLength });
        return buffer;
    }
    const reader = response.body.getReader();
    // A capped allocation avoids holding both all chunks and a second full-size buffer for typical GLBs.
    // Untrusted huge length headers cannot trigger an unbounded upfront allocation.
    let contiguous = total !== undefined && total <= 64 * 1024 * 1024 ? new Uint8Array(total) : undefined;
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    const abort = () => { void reader.cancel(context.signal.reason).catch(() => undefined); };
    context.signal.addEventListener('abort', abort, { once: true });
    try {
        context.assertCurrent();
        for (;;) {
            const { done, value } = await reader.read(); context.assertCurrent();
            if (done) break;
            if (!value?.byteLength) continue;
            const nextLoaded = loaded + value.byteLength;
            if (contiguous && nextLoaded <= contiguous.byteLength) contiguous.set(value, loaded);
            else {
                if (contiguous) { chunks.push(contiguous.subarray(0, loaded)); contiguous = undefined; }
                chunks.push(value);
            }
            loaded = nextLoaded;
            if (total !== undefined && loaded > total) total = undefined;
            context.reportProgress({ unit: 'bytes', loaded, total });
        }
        // A mismatch can be a decoded/CORS header. Report actual completed bytes, not a false percentage.
        context.reportProgress({ unit: 'bytes', loaded, total: loaded || undefined });
        await context.yieldToMain();
        if (contiguous) return loaded === contiguous.byteLength ? contiguous.buffer : contiguous.slice(0, loaded).buffer;
        const output = new Uint8Array(loaded);
        let offset = 0;
        for (let index = 0; index < chunks.length; index++) {
            const chunk = chunks[index]!; output.set(chunk, offset); offset += chunk.byteLength;
            if (index % 64 === 63) await context.yieldToMain();
        }
        context.assertCurrent(); return output.buffer;
    } catch (error) {
        await reader.cancel(error).catch(() => undefined); throw error;
    } finally {
        chunks.length = 0;
        context.signal.removeEventListener('abort', abort); reader.releaseLock();
    }
}
