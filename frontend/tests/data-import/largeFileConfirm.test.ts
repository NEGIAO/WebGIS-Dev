import { describe, expect, it } from 'vitest';
import {
    CRITICAL_FILE_WARN_BYTES,
    LARGE_FILE_WARN_BYTES,
    confirmLargeFileImport,
    formatLargeByteSize,
    measureImportPayloadSize,
} from '../../src/domains/common/data-import/largeFileConfirm';
import { startImport, submitImportInput } from '../../src/domains/common/data-import/pipeline';

describe('largeFileConfirm', () => {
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
});
