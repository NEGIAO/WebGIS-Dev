import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadLocaleMessages } from '../../src/domains/common/app/useLocale';
import {
    CRITICAL_FILE_WARN_BYTES,
    LARGE_FILE_WARN_BYTES,
    confirmLargeFileImport,
    formatLargeByteSize,
    measureImportPayloadSize,
} from '../../src/domains/common/data-import/largeFileConfirm';
import { measureUploadPayload } from '../../src/domains/common/data-import/decompressor';
import { startImport, submitImportInput } from '../../src/domains/common/data-import/pipeline';

describe('largeFileConfirm', () => {
    beforeAll(async () => {
        await loadLocaleMessages();
    });

    it('measures single and multi-file payload sizes accurately', () => {
        const single = measureImportPayloadSize({
            name: 'big.geojson',
            content: new ArrayBuffer(10 * 1024 * 1024),
        });
        expect(single.totalBytes).toBe(10 * 1024 * 1024);
        expect(single.fileCount).toBe(1);

        const batch = measureImportPayloadSize({
            name: 'batch',
            resources: [
                { name: 'a.shp', size: 30 * 1024 * 1024 },
                { name: 'b.tif', size: 80 * 1024 * 1024 },
            ],
        });
        expect(batch.totalBytes).toBe(110 * 1024 * 1024);
        expect(batch.maxFileBytes).toBe(80 * 1024 * 1024);
        expect(batch.largestFileName).toBe('b.tif');
        expect(batch.fileCount).toBe(2);
    });

    it('formats byte sizes cleanly', () => {
        expect(formatLargeByteSize(512 * 1024)).toBe('512.0 KB');
        expect(formatLargeByteSize(75 * 1024 * 1024)).toBe('75.0 MB');
        expect(formatLargeByteSize(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB');
    });

    it('passes small files through without interrupting import', async () => {
        const handle = startImport(
            { sceneId: 'test-large', engine: 'ol', source: { kind: 'upload' }, displayName: 'small.geojson' },
            async (context) => {
                await confirmLargeFileImport(context, {
                    name: 'small.geojson',
                    content: new ArrayBuffer(1024),
                });
                return context.commit({ sceneId: 'test-large', engine: 'ol', layerId: 's1', tocNodeId: 's1' });
            },
        );
        const result = await handle.result;
        expect(result.status).toBe('succeeded');
    });

    it('pauses in overlay warning/critical state and respects confirm or cancel', async () => {
        const warnHandle = startImport(
            { sceneId: 'test-large', engine: 'ol', source: { kind: 'upload' }, displayName: 'huge.geojson' },
            async (context) => {
                await confirmLargeFileImport(context, {
                    name: 'huge.geojson',
                    resources: [{ name: 'huge.geojson', size: CRITICAL_FILE_WARN_BYTES + 1024 }],
                });
                return context.commit({ sceneId: 'test-large', engine: 'ol', layerId: 'h1', tocNodeId: 'h1' });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pendingWarn = warnHandle.pendingInputs();
        expect(pendingWarn).toHaveLength(1);
        expect(pendingWarn[0].kind).toBe('large-file-confirm');
        expect(pendingWarn[0].display).toBe('overlay');
        expect((pendingWarn[0].meta as any).severity).toBe('critical');

        await submitImportInput(warnHandle.taskId, {
            itemId: pendingWarn[0].itemId,
            requestId: pendingWarn[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await warnHandle.result).status).toBe('succeeded');

        const cancelHandle = startImport(
            { sceneId: 'test-large', engine: 'ol', source: { kind: 'upload' }, displayName: 'mid.tif' },
            async (context) => {
                await confirmLargeFileImport(context, {
                    name: 'mid.tif',
                    resources: [{ name: 'mid.tif', size: LARGE_FILE_WARN_BYTES }],
                });
                return context.commit({ sceneId: 'test-large', engine: 'ol', layerId: 'm1', tocNodeId: 'm1' });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pendingCancel = cancelHandle.pendingInputs();
        expect(pendingCancel).toHaveLength(1);
        expect((pendingCancel[0].meta as any).severity).toBe('warning');

        await submitImportInput(cancelHandle.taskId, {
            itemId: pendingCancel[0].itemId,
            requestId: pendingCancel[0].requestId,
            value: { action: 'cancel' },
        });
        expect((await cancelHandle.result).status).toBe('cancelled');
    });

    it('marks a large batch of small files as warning, only a single huge file as critical', async () => {
        const handle = startImport(
            { sceneId: 'test-large', engine: 'ol', source: { kind: 'upload' }, displayName: 'tiles-dir' },
            async (context) => {
                // 30 个 10MB 小文件：总体积 300MB 但单文件均远低于高危阈值（3D Tiles 目录 / GeoTIFF 金字塔场景）
                const resources = Array.from({ length: 30 }, (_, index) => ({ name: `tile-${index}.b3dm`, size: 10 * 1024 * 1024 }));
                await confirmLargeFileImport(context, { name: 'tiles-dir', resources });
                return context.commit({ sceneId: 'test-large', engine: 'ol', layerId: 't1', tocNodeId: 't1' });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect((pending[0].meta as any).totalBytes).toBe(300 * 1024 * 1024);
        expect((pending[0].meta as any).maxFileBytes).toBe(10 * 1024 * 1024);
        expect((pending[0].meta as any).severity).toBe('warning');
        await submitImportInput(handle.taskId, {
            itemId: pending[0].itemId,
            requestId: pending[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');
    });

    it('measures dragged directory entries (FileSystemEntry) from metadata before any content is read', async () => {
        let contentReads = 0;
        const makeFile = (name: string, size: number) => ({
            name,
            size,
            arrayBuffer: async () => {
                contentReads += 1;
                return new ArrayBuffer(size);
            },
        });
        const makeFileEntry = (name: string, size: number) => ({
            isFile: true,
            isDirectory: false,
            name,
            fullPath: `/${name}`,
            file: (resolve: (file: any) => void) => resolve(makeFile(name, size)),
        });
        const dirEntry = {
            isFile: false,
            isDirectory: true,
            name: 'dataset',
            createReader: () => {
                let done = false;
                return {
                    readEntries: (cb: (entries: any[]) => void) => {
                        if (done) return cb([]);
                        done = true;
                        cb([makeFileEntry('big.tif', CRITICAL_FILE_WARN_BYTES + 1), makeFileEntry('small.json', 1024)]);
                    },
                };
            },
        };

        const measured = await measureUploadPayload({ name: 'dataset', resources: [dirEntry] });

        expect(measured).toEqual([
            { name: 'dataset/big.tif', size: CRITICAL_FILE_WARN_BYTES + 1 },
            { name: 'dataset/small.json', size: 1024 },
        ]);
        // 只读元数据，未读取任何文件内容
        expect(contentReads).toBe(0);
        // 可直接喂给 measureImportPayloadSize 触发高危确认
        const payload = measureImportPayloadSize({ name: 'dataset', resources: measured });
        expect(payload.totalBytes).toBe(CRITICAL_FILE_WARN_BYTES + 1 + 1024);
        expect(payload.maxFileBytes).toBe(CRITICAL_FILE_WARN_BYTES + 1);
    });

    it('measures wrapped { name, content/file } payloads and tolerates a failing entry', async () => {
        const onError = vi.fn();
        const failingEntry = {
            isFile: true,
            isDirectory: false,
            name: 'unreadable.bin',
            fullPath: '/unreadable.bin',
            file: (_resolve: (file: any) => void, reject: (error: unknown) => void) => reject(new Error('denied')),
        };
        const measured = await measureUploadPayload(
            {
                name: 'bundle',
                resources: [
                    { name: 'wrapped.tif', content: new ArrayBuffer(CRITICAL_FILE_WARN_BYTES + 1) },
                    { name: 'wrapped.json', file: { name: 'inner.json', size: 2048 } },
                    failingEntry,
                    { name: 'plain.txt', size: 512 },
                ],
            },
            { onError },
        );
        expect(measured).toEqual([
            { name: 'wrapped.tif', size: CRITICAL_FILE_WARN_BYTES + 1 },
            { name: 'inner.json', size: 2048 },
            { name: 'plain.txt', size: 512 },
        ]);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0]?.[0]).toBe('/unreadable.bin');
    });
});
