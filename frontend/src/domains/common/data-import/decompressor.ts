import { loadJsZip } from './loadJsZip';
import { normalizePath, getExtension } from '@common/utils/pathUtils';
import { yieldSlice } from './yieldUi';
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
): Promise<FlattenedResource[]> {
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
        async(type: 'arraybuffer'): Promise<ArrayBuffer>;
    }

    const entries = Object.values(zip.files).filter((item: JsZipEntry) => !item.dir);
    for (const entry of entries) {
        await yieldSlice();
        options.signal?.throwIfAborted();
        const entryPath = normalizePath(entry.name);
        const entryExt = getExtension(entryPath);
        const entryBuffer = await entry.async('arraybuffer');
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
            const nested = await flattenArchive(entryBuffer, nestedBase, ext, options);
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
