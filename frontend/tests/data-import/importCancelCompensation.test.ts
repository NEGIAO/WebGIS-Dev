import { describe, expect, it, vi } from 'vitest';
import {
    cancelImportTask,
    listImportTaskSummaries,
    registerImportPort,
    startImport,
} from '@common/data-import/pipeline/service';
import { useImportActivity } from '@common/data-import/useImportActivity';

describe('import pipeline cancellation and resource compensation', () => {
    it('executes rollback cleanup and removes task summary when canceled mid-flight', async () => {
        const cleanup = vi.fn();
        const removeLayer = vi.fn();
        const unregisterPort = registerImportPort({
            engine: 'ol',
            sceneId: 'test-cancel-scene',
            isActive: () => true,
            commit: vi.fn(async () => ({ layerIds: ['orphan-1'] })),
            rollback: removeLayer,
        } as any);

        try {
            const activity = useImportActivity();
            let triggerStarted!: () => void;
            const started = new Promise<void>((resolve) => {
                triggerStarted = resolve;
            });

            const handle = startImport(
                {
                    name: 'cancel-me.geojson',
                    origin: 'upload',
                    engine: 'ol',
                    sceneId: 'test-cancel-scene',
                } as any,
                async (ctx) => {
                    ctx.defer(cleanup);
                    triggerStarted();
                    await new Promise<void>((resolve, reject) => {
                        ctx.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                        setTimeout(resolve, 5000);
                    });
                    return { layerIds: ['orphan-1'] } as any;
                },
            );

            await started;
            expect(activity.activeImportTasks.value.some((t) => t.id === handle.taskId || (t as any).taskId === handle.taskId)).toBe(true);
            cancelImportTask(handle.taskId);

            const result = await handle.result;
            expect(result.success).toBe(false);
            expect(result.status).toBe('cancelled');
            expect(result.layers).toEqual([]);
            expect(result.counts.committed).toBe(0);
            expect(result.counts.cancelled).toBe(1);
            expect(cleanup).toHaveBeenCalledTimes(1);
            expect(listImportTaskSummaries().some((t) => ((t as any).id === handle.taskId || (t as any).taskId === handle.taskId) && t.status === 'running')).toBe(false);
        } finally {
            unregisterPort();
        }
    });
});
