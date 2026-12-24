import { loadJsZip } from './loadJsZip';
import { normalizePath, getExtension } from '@common/utils/pathUtils';
import { yieldSlice } from './yieldUi';
import { MAX_ARCHIVE_DEPTH, MAX_TOTAL_UNCOMPRESSED_BYTES } from './decompressFile';
import type { ImportProgressUpdate } from './pipeline';

export type FlattenedResource = {
    path: string;
    ext: string;
    content: ArrayBuffer;
    /** 来自压缩包内部解包（非用户直接选择的文件）；不支持时静默跳过，不计入告警 */
    nested?: boolean;
};

/** Reading failures belong to their input item; cancellation still stops the whole read. */
export interface FlattenOptions {
    signal?: AbortSignal;
    onError?: (name: string, error: unknown) => void;
    onProgress?: (progress: ImportProgressUpdate) => void;
}

function isArrayBufferLike(input: unknown): input is ArrayBuffer {
    return !!input && typeof input === 'object' && (input as ArrayBuffer).byteLength !== undefined;
}

function isArchive(ext: string): boolean {
    const normalized = String(ext || '').toLowerCase();
    return normalized === 'zip' || normalized === 'kmz';
}

async function readAsArrayBuffer(file: any): Promise<ArrayBuffer> {
    if (typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer();
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve((e.target?.result || new ArrayBuffer(0)) as ArrayBuffer);
        reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
        reader.readAsArrayBuffer(file);
    });
}

interface FileSystemLikeEntry {
    isFile?: boolean;
    isDirectory?: boolean;
    name?: string;
    file?: (resolve: (file: File) => void, reject: (err: unknown) => void) => void;
    createReader?: () => unknown;
}

function isEntryLike(input: unknown): input is FileSystemLikeEntry {
    return (
        !!input &&
        typeof input === 'object' &&
        ('isFile' in (input as Record<string, unknown>) ||
            'isDirectory' in (input as Record<string, unknown>))
    );
}

function isBlobLike(input: unknown): input is Blob {
    return !!input && typeof input === 'object' && typeof (input as Blob).arrayBuffer === 'function';
}

async function readEntryFile(entry: any): Promise<File> {
    return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function readDirectoryChildren(entry: any): Promise<any[]> {
    const reader = entry.createReader();
    const all: any[] = [];

    const readBatch = (): Promise<void> =>
        new Promise((resolve, reject) => {
            reader.readEntries((entries: any[]) => {
                if (!entries || !entries.length) {
                    resolve();
                    return;
                }
                all.push(...entries);
                readBatch().then(resolve).catch(reject);
            }, reject);
        });

    await readBatch();
    return all;
}

async function flattenArchive(
    buffer: ArrayBuffer,
    basePath: string,
    archiveExt = 'zip',
    options: FlattenOptions = {},
    depth = 0,
    budget: { totalBytes: number } = { totalBytes: 0 },
): Promise<FlattenedResource[]> {
    if (depth > MAX_ARCHIVE_DEPTH) {
        throw new Error(`压缩包嵌套层级超过上限（最多 ${MAX_ARCHIVE_DEPTH} 层）`);
    }
    options.signal?.throwIfAborted();
    const JSZip = await loadJsZip();
    const zip = await JSZip.loadAsync(buffer);
    options.signal?.throwIfAborted();
    const output: FlattenedResource[] = [];
    const usedPaths = new Set<string>();

    function ensureUniquePath(path: string): string {
        const normalized = normalizePath(path);
        if (!usedPaths.has(normalized)) {
            usedPaths.add(normalized);
            return normalized;
        }

        const ext = getExtension(normalized);
        const stem = ext ? normalized.slice(0, -(ext.length + 1)) : normalized;
        let suffix = 2;
        let candidate = `${stem}__${suffix}${ext ? `.${ext}` : ''}`;
        while (usedPaths.has(candidate)) {
            suffix += 1;
            candidate = `${stem}__${suffix}${ext ? `.${ext}` : ''}`;
        }
        usedPaths.add(candidate);
        return candidate;
    }

    // JSZip 条目接口（避免 as any）
    interface JsZipEntry {
        name: string;
        dir: boolean;
        _data?: { uncompressedSize?: number };
        async(type: 'arraybuffer'): Promise<ArrayBuffer>;
    }

    const entries = Object.values(zip.files).filter((item: JsZipEntry) => !item.dir);
    for (const entry of entries) {
        await yieldSlice();
        options.signal?.throwIfAborted();
        const entryPath = normalizePath(entry.name);
        const entryExt = getExtension(entryPath);
        const declaredSize = Number((entry as unknown as JsZipEntry)._data?.uncompressedSize);
        if (
            Number.isFinite(declaredSize) &&
            declaredSize > 0 &&
            declaredSize > MAX_TOTAL_UNCOMPRESSED_BYTES - budget.totalBytes
        ) {
            throw new Error(`压缩包解压总大小超过安全上限（${MAX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`);
        }
        const entryBuffer = await entry.async('arraybuffer');
        budget.totalBytes += entryBuffer.byteLength;
        if (budget.totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
            throw new Error(`压缩包解压总大小超过安全上限（${MAX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024)} MB）`);
        }
        options.signal?.throwIfAborted();
        options.onProgress?.({ stage: 'parsing', message: `正在解压：${entryPath}` });

        // KMZ 的主 KML 常见文件名为 doc.kml。这里将其映射为“容器基名.kml”，
        // 确保后续 TOC 图层名保持为原始 KMZ 文件名，而不是 doc/乱码名。
        const preferredPath =
            String(archiveExt).toLowerCase() === 'kmz' && entryExt === 'kml'
                ? normalizePath(`${basePath}.kml`)
                : normalizePath(basePath ? `${basePath}/${entryPath}` : entryPath);
        const innerPath = ensureUniquePath(preferredPath);
        const ext = getExtension(innerPath);

        if (isArchive(ext)) {
            const nestedBase = innerPath.replace(/\.[^/.]+$/, '');
            const nested = await flattenArchive(entryBuffer, nestedBase, ext, options, depth + 1, budget);
            output.push(...nested);
            continue;
        }

        output.push({ path: innerPath, ext, content: entryBuffer, nested: true });
    }

    return output;
}

async function flattenFile(file: Blob & { webkitRelativePath?: string; name?: string }, preferredPath = '', options: FlattenOptions = {}): Promise<FlattenedResource[]> {
    options.signal?.throwIfAborted();
    const path = normalizePath(
        preferredPath || file.webkitRelativePath || file.name || 'unknown',
    );
    const ext = getExtension(path);
    const buffer = await readAsArrayBuffer(file);
    options.signal?.throwIfAborted();

    if (isArchive(ext)) {
        const basePath = path.replace(/\.[^/.]+$/, '');
        return flattenArchive(buffer, basePath, ext, options);
    }

    return [{ path, ext, content: buffer }];
}

async function flattenEntry(entry: any, basePath = '', options: FlattenOptions = {}): Promise<FlattenedResource[]> {
    options.signal?.throwIfAborted();
    if (!entry) return [];

    if (entry.isFile) {
        const file = await readEntryFile(entry);
        const path = normalizePath(
            basePath
                ? `${basePath}/${file.name}`
                : entry.fullPath || file.webkitRelativePath || file.name,
        );
        return flattenFile(file, path, options);
    }

    if (entry.isDirectory) {
        const nextBase = normalizePath(basePath ? `${basePath}/${entry.name}` : entry.name);
        const children = await readDirectoryChildren(entry);
        const output: FlattenedResource[] = [];

        for (const child of children) {
            try {
                const nested = await flattenEntry(child, nextBase, options);
                options.signal?.throwIfAborted();
                output.push(...nested);
            } catch (error) {
                options.signal?.throwIfAborted();
                if (!options.onError) throw error;
                options.onError(`${nextBase}/${child?.name || 'unknown'}`, error);
            }
        }

        return output;
    }

    return [];
}

export async function flattenResources(resources: Array<Blob | FileSystemEntry | null | undefined>, options: FlattenOptions = {}): Promise<FlattenedResource[]> {
    const output: FlattenedResource[] = [];

    for (const resource of resources || []) {
        if (!resource) continue;
        options.signal?.throwIfAborted();
        try {
            if (isEntryLike(resource)) {
                output.push(...await flattenEntry(resource, '', options));
            } else if (isBlobLike(resource)) {
                const blob = resource as Blob & { webkitRelativePath?: string; name?: string };
                output.push(...await flattenFile(blob, blob.webkitRelativePath || blob.name || 'unknown', options));
            } else {
                throw new Error('无法读取所选数据');
            }
            options.signal?.throwIfAborted();
        } catch (error) {
            options.signal?.throwIfAborted();
            if (!options.onError) throw error;
            options.onError(String((resource as { name?: string }).name || 'unknown'), error);
        }
    }

    return output;
}

/** 仅含元数据的体积测量项（不携带文件内容） */
export interface UploadSizeItem {
    name: string;
    size: number;
}

/** 递归枚举拖拽条目：只调用 entry.file() 取 File 元数据（size），不读取任何内容 */
async function measureEntrySize(
    entry: any,
    basePath: string,
    out: UploadSizeItem[],
    options: FlattenOptions,
): Promise<void> {
    options.signal?.throwIfAborted();
    if (!entry) return;
    if (entry.isFile) {
        try {
            const file = await readEntryFile(entry);
            const path = normalizePath(
                basePath ? `${basePath}/${file.name}` : entry.fullPath || file.webkitRelativePath || file.name,
            );
            out.push({ name: path, size: Number(file.size) || 0 });
        } catch (error) {
            options.signal?.throwIfAborted();
            const fallbackName = basePath ? `${basePath}/${entry.name || 'unknown'}` : entry.fullPath || entry.name || 'unknown';
            options.onError?.(fallbackName, error);
        }
        return;
    }
    if (entry.isDirectory) {
        const nextBase = normalizePath(basePath ? `${basePath}/${entry.name}` : entry.name);
        const children = await readDirectoryChildren(entry);
        for (const child of children) {
            try {
                await measureEntrySize(child, nextBase, out, options);
            } catch (error) {
                options.signal?.throwIfAborted();
                options.onError?.(`${nextBase}/${child?.name || 'unknown'}`, error);
            }
        }
    }
}

/**
 * 轻量测量上传载荷体积（只读元数据，不读取文件内容）。
 *
 * 拖拽上传在 Chromium 上走 FileSystemEntry（webkitGetAsEntry）：这类对象没有 size 字段，
 * 旧实现只能等 flattenUploadInput 读完 / 解压完才量到体积，大文件确认形同虚设。
 * 本函数在读取前通过 entry.file() 取得 File 元数据并汇总体积，供大文件确认前置执行。
 */
export async function measureUploadPayload(
    input: { resources?: any[]; content?: unknown; name?: string },
    options: FlattenOptions = {},
): Promise<UploadSizeItem[]> {
    options.signal?.throwIfAborted();
    const out: UploadSizeItem[] = [];

    const visit = async (item: any, index: number): Promise<void> => {
        if (!item) return;
        if (isEntryLike(item)) {
            await measureEntrySize(item, '', out, options);
            return;
        }
        if (isBlobLike(item)) {
            const blob = item as Blob & { name?: string; webkitRelativePath?: string };
            out.push({ name: blob.webkitRelativePath || blob.name || `file-${index}`, size: Number(blob.size) || 0 });
            return;
        }
        if (isArrayBufferLike(item)) {
            out.push({ name: `buffer-${index}`, size: Number(item.byteLength) || 0 });
            return;
        }
        if (typeof item === 'string') {
            out.push({ name: `text-${index}`, size: item.length * 2 });
            return;
        }
        if (typeof item === 'object') {
            const obj = item as Record<string, any>;
            const inner = obj.file ?? obj.content;
            const hasInner = inner !== undefined && inner !== null && inner !== item;
            const declaredSize = Number(obj.size);
            const hasDeclaredSize = Number.isFinite(declaredSize) && obj.size !== undefined && obj.size !== null;
            if (hasDeclaredSize && (declaredSize > 0 || !hasInner)) {
                out.push({ name: String(obj.name || obj.path || `item-${index}`), size: Math.max(0, declaredSize) });
                return;
            }
            // 包装对象（{ name, content } / { name, file }）：递归测量内部载荷，避免 size 缺省或为 0 时漏算体积
            if (hasInner) {
                const before = out.length;
                await visit(inner, index);
                if (out.length > before && obj.name) {
                    const measured = out[before];
                    if (
                        !measured.name ||
                        measured.name === `file-${index}` ||
                        measured.name === `buffer-${index}` ||
                        measured.name === `text-${index}`
                    ) {
                        measured.name = String(obj.name);
                    }
                }
                return;
            }
            out.push({ name: String(obj.name || obj.path || `item-${index}`), size: 0 });
        }
    };

    if (Array.isArray(input?.resources) && input.resources.length) {
        for (let i = 0; i < input.resources.length; i += 1) {
            await visit(input.resources[i], i);
        }
        return out;
    }
    if (input?.content !== undefined && input?.content !== null) {
        await visit(input.content, 0);
    }
    return out;
}

export async function flattenUploadInput(input: {
    resources?: any[];
    content?: unknown;
    name?: string;
}, options: FlattenOptions = {}): Promise<FlattenedResource[]> {
    options.signal?.throwIfAborted();
    if (Array.isArray(input?.resources) && input.resources.length) {
        return flattenResources(input.resources, options);
    }

    if (isEntryLike(input?.content)) {
        return flattenResources([input.content as FileSystemEntry], options);
    }

    if (isBlobLike(input?.content)) {
        return flattenResources([input.content], options);
    }

    if (isArrayBufferLike(input?.content)) {
        const path = normalizePath(input?.name || 'upload.bin');
        return [{ path, ext: getExtension(path), content: input.content }];
    }

    if (typeof input?.content === 'string') {
        const encoded = new TextEncoder().encode(input.content);
        const path = normalizePath(input?.name || 'upload.txt');
        return [{ path, ext: getExtension(path), content: encoded.buffer }];
    }

    return [];
}
