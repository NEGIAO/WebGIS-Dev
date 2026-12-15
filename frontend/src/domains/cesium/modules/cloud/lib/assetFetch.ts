/**
 * 体积云 / 大气预计算资源的带进度、可取消加载封装。
 *
 * 设计目标：
 * - 逐 chunk 读取响应体，按字节上报进度（Content-Length 缺失时按已读字节兜底）；
 * - 支持 AbortSignal：取消后立即中止网络读取并抛出 AbortError；
 * - 统一供 LUT（*.bin）、3D 噪声（*.bin）与 2D 贴图（*.png）三条加载链路复用。
 */

export interface AssetLoadOptions {
    /** 单文件字节进度回调。file 为文件名，total 为 0 表示服务端未给出 Content-Length。 */
    onFileProgress?: (file: string, loaded: number, total: number) => void;
    /** 取消信号。abort 后 fetch 与读取循环立即抛出 AbortError。 */
    signal?: AbortSignal;
}

/** 进度聚合器的回调入参 */
export interface AssetProgressDetail {
    /** 总体进度 0..1 */
    fraction: number;
    /** 已加载字节（按权重折算） */
    loadedBytes: number;
    /** 参与统计的总字节（网络资源 + 固定阶段权重） */
    totalBytes: number;
    /** 触发本次刷新的文件名 */
    file: string;
}

export function isAbortError(error: unknown): boolean {
    return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError';
}

export function throwIfAborted(signal?: AbortSignal): void {
    if (!signal || !signal.aborted) return;
    const reason = (signal as { reason?: unknown }).reason;
    if (reason instanceof Error) throw reason;
    const error = new Error('Aborted');
    error.name = 'AbortError';
    throw error;
}

interface ReadResult {
    chunks: Uint8Array[];
    total: number;
    type: string;
}

async function readChunks(url: string, options: AssetLoadOptions): Promise<ReadResult> {
    const { onFileProgress, signal } = options;
    throwIfAborted(signal);

    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) {
        throw new Error(`Failed to load ${url}: ${response.status} ${response.statusText}`);
    }

    const file = url.split('?')[0].split('/').pop() || url;
    // 测试桩 / 精简 Response 可能没有 headers，容错读取
    const headers = (response as { headers?: Headers }).headers;
    const headerTotal = Number(headers?.get?.('content-length')) || 0;
    const type = headers?.get?.('content-type') || '';
    const body = (response as { body?: ReadableStream<Uint8Array> | null }).body;

    // 无流式读取能力（极旧内核 / 测试桩）时退化为一次性读取
    if (!body || typeof body.getReader !== 'function') {
        const buffer = new Uint8Array(await response.arrayBuffer());
        onFileProgress?.(file, buffer.byteLength, buffer.byteLength);
        return { chunks: [buffer], total: buffer.byteLength, type };
    }

    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    try {
        for (;;) {
            throwIfAborted(signal);
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            chunks.push(value);
            loaded += value.byteLength;
            onFileProgress?.(file, loaded, headerTotal);
        }
    } catch (error) {
        // 取消或读流异常时显式释放底层流，避免连接保持占用
        try { await reader.cancel(); } catch { /* ignore */ }
        throw error;
    }
    if (!signal || !signal.aborted) {
        onFileProgress?.(file, loaded, headerTotal || loaded);
    }
    return { chunks, total: headerTotal || loaded, type };
}

function concatChunks(chunks: Uint8Array[]): ArrayBuffer {
    if (chunks.length === 1) {
        const only = chunks[0];
        return only.buffer.slice(only.byteOffset, only.byteOffset + only.byteLength) as ArrayBuffer;
    }
    // 以实际接收字节为准：Content-Length 缺失或被压缩层改写时不能按声明值分配/截断
    let length = 0;
    for (const chunk of chunks) length += chunk.byteLength;
    const out = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out.buffer as ArrayBuffer;
}

/** 带进度与取消的 ArrayBuffer 加载（替代裸 fetch / FileLoader）。 */
export async function fetchArrayBufferWithProgress(
    url: string,
    options: AssetLoadOptions = {},
): Promise<ArrayBuffer> {
    const { chunks } = await readChunks(url, options);
    return concatChunks(chunks);
}

/** 带进度与取消的 Blob 加载（供图片解码链路使用）。 */
export async function fetchBlobWithProgress(url: string, options: AssetLoadOptions = {}): Promise<Blob> {
    const { chunks, type } = await readChunks(url, options);
    return new Blob(chunks as BlobPart[], { type: type || 'application/octet-stream' });
}

/**
 * 多文件进度聚合器。
 *
 * - 首次见到某文件时登记权重（优先用 Content-Length，缺失时用估算权重）；
 * - 非网络阶段（着色器编译、stage 注册）用 extraWeight + setStage() 折算成固定字节权重，
 *   使进度条在整个 init 期间单调推进而不是卡在网络阶段。
 */
export function createAssetProgressTracker(
    onProgress?: (detail: AssetProgressDetail) => void,
    extraWeight = 0,
) {
    interface Entry {
        weight: number;
        loaded: number;
        total: number;
    }
    const entries = new Map<string, Entry>();
    let stageFraction = 0;
    let emitted = -1;

    const emit = (file: string) => {
        if (!onProgress) return;
        let weightSum = Math.max(0, extraWeight);
        let loadedSum = Math.max(0, extraWeight) * stageFraction;
        for (const entry of entries.values()) {
            const weight = entry.total > 0 ? entry.total : entry.weight;
            weightSum += weight;
            const ratio =
                entry.total > 0
                    ? Math.min(1, entry.loaded / entry.total)
                    : Math.min(0.95, entry.loaded / Math.max(1, entry.weight));
            loadedSum += weight * ratio;
        }
        const fraction = weightSum > 0 ? Math.min(1, loadedSum / weightSum) : 0;
        // 只向前推进，避免流式分片乱序导致进度条回退
        if (fraction <= emitted) return;
        emitted = fraction;
        onProgress({ fraction, loadedBytes: loadedSum, totalBytes: weightSum, file });
    };

    return {
        /** AssetLoadOptions.onFileProgress 的直接引用 */
        report: (file: string, loaded: number, total: number) => {
            let entry = entries.get(file);
            if (!entry) {
                entry = { weight: total > 0 ? total : 300 * 1024, loaded: 0, total: 0 };
                entries.set(file, entry);
            }
            if (total > 0) entry.total = total;
            entry.loaded = loaded;
            emit(file);
        },
        /** 设置非网络阶段（着色器编译 / stage 构建）的完成比例 0..1 */
        setStage: (fraction: number) => {
            stageFraction = Math.min(1, Math.max(0, Number(fraction) || 0));
            emit('');
        },
        /** 兜底：确保收尾时至少到达 100% */
        finish: () => {
            for (const entry of entries.values()) {
                entry.loaded = entry.total > 0 ? entry.total : entry.weight;
            }
            stageFraction = 1;
            emitted = -1;
            emit('');
        },
    };
}
