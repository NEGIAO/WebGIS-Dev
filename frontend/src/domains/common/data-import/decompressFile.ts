import { normalizePath, getExtension } from '@common/utils/pathUtils';
import { yieldSlice } from './yieldUi';
import type { ImportProgressUpdate } from './pipeline';

export const MAX_ARCHIVE_DEPTH = 3;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

export interface DecompressOptions {
    signal?: AbortSignal;
    onProgress?: (progress: ImportProgressUpdate) => void;
    /** 内部嵌套解压深度与累计未压缩字节预算（防 zip bomb OOM） */
    _archiveDepth?: number;
    _archiveBudget?: { totalBytes: number };
}

function detectMagicTypeFromBytes(bytes: any) {
    if (!bytes?.length) return 'unknown';

    if (bytes.length >= 4) {
        const b0 = bytes[0];
        const b1 = bytes[1];
        const b2 = bytes[2];
        const b3 = bytes[3];

        if (
            b0 === 0x50 &&
            b1 === 0x4b &&
            ((b2 === 0x03 && b3 === 0x04) ||
                (b2 === 0x05 && b3 === 0x06) ||
                (b2 === 0x07 && b3 === 0x08))
        ) {
            return 'zip';
        }

        if (
            (b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00) ||
            (b0 === 0x4d && b1 === 0x4d && b2 === 0x00 && b3 === 0x2a)
        ) {
            return 'tiff';
        }
    }

    const textHead = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const head = textHead.trimStart();
    if (head.startsWith('{') || head.startsWith('[')) return 'json';
    if (head.startsWith('<')) return 'xml';

    return 'unknown';
}

async function toArrayBuffer(input: any, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (input instanceof ArrayBuffer) return input;

    if (typeof input === 'string') {
        const response = await fetch(input, { signal });
        if (!response.ok) {
            throw new Error(`下载文件失败: ${response.status} ${response.statusText}`);
        }
        return response.arrayBuffer();
    }

    if (input instanceof Blob) {
        return input.arrayBuffer();
    }

    throw new Error('decompressBuffer 输入类型不支持，请传入 File/Blob/URL/ArrayBuffer');
}

export function detectMagicType(buffer: any) {
    if (!(buffer instanceof ArrayBuffer)) return 'unknown';
    const bytes = new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength));
    return detectMagicTypeFromBytes(bytes);
}

export async function decompressBuffer(input: any, options: DecompressOptions = {}) {
    const rawBuffer = await toArrayBuffer(input, options.signal);
    options.signal?.throwIfAborted();
    const topMagicType = detectMagicType(rawBuffer);

    if (topMagicType !== 'zip') {
        throw new Error('压缩包校验失败：文件头不是 ZIP/KMZ');
    }

    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(new Uint8Array(rawBuffer));
    options.signal?.throwIfAborted();

    const budget = options._archiveBudget ?? { totalBytes: 0 };
    const entries: any[] = [];
    for (const zipEntry of Object.values(zip.files)) {
        if (zipEntry.dir) continue;
        await yieldSlice();
        options.signal?.throwIfAborted();

        const path = normalizePath(zipEntry.name);
        const extension = getExtension(path);
        const declaredSize = Number((zipEntry as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize);
        if (
            Number.isFinite(declaredSize) &&
            declaredSize > 0 &&
            declaredSize > MAX_TOTAL_UNCOMPRESSED_BYTES - budget.totalBytes
        ) {
            throw new Error(`压缩包解压总大小超过安全上限（${MAX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`);
        }
        const buffer = await zipEntry.async('arraybuffer');
        budget.totalBytes += buffer.byteLength;
        if (budget.totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
            throw new Error(`压缩包解压总大小超过安全上限（${MAX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`);
        }
        options.signal?.throwIfAborted();
        options.onProgress?.({ stage: 'parsing', message: `正在解压：${path}` });
        const magicType = detectMagicType(buffer);

        entries.push({
            name: zipEntry.name,
            path,
            extension,
            magicType,
            buffer,
            size: buffer.byteLength,
        });
    }

    if (!entries.length) {
        throw new Error('空压缩包：未检测到任何文件');
    }

    const fileEntryMap = new Map(entries.map((item) => [item.path, item]));

    return {
        topMagicType,
        entries,
        fileEntryMap,
        hasNestedPath: entries.some((item) => item.path.includes('/')),
        findByExtension(ext: any) {
            const normalizedExt = String(ext || '')
                .toLowerCase()
                .replace(/^\./, '');
            return entries.filter((item) => item.extension === normalizedExt);
        },
    };
}

export const decompressFile = decompressBuffer;
