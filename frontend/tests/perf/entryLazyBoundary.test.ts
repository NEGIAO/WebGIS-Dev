import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import {
    ALL_BASEMAP_PRESETS,
    DEFAULT_BASEMAP_PRESET_ID,
} from '@common/basemap/definitions/basemapPresets';
import {
    DEFAULT_BASEMAP_URL_LAYER_NUMBER,
    MAX_URL_LAYER_NUMBER,
} from '@common/basemap/basemapUrlBounds';
import {
    bindImportActivityPipeline,
    cancelBridgeImportTask,
    resetImportActivityBridgeForTest,
    submitBridgeImportInput,
} from '@common/data-import/importActivityBridge';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { confirm, confirmState, settleConfirm } from '@common/ui/confirm';
import { Instance as AppInstance } from '@/App';
import { createPinia, setActivePinia } from 'pinia';
import type { ImportTaskSummary } from '@common/data-import/pipeline/types';

function makeSummary(id: string): ImportTaskSummary {
    return {
        taskId: id,
        displayName: 'sample.geojson',
        sceneId: 'ol-1',
        engine: 'ol',
        stage: 'parsing',
        status: 'running',
        counts: { prepared: 1, committed: 0, failed: 0, cancelled: 0 },
        diagnostics: [],
        updatedAt: Date.now(),
        startedAt: Date.now(),
        pendingInputs: [],
        activity: 'foreground',
    };
}

describe('W1-A entry lazy boundaries', () => {
    it('keeps basemapUrlBounds strictly synced with ALL_BASEMAP_PRESETS', () => {
        const defaultIdx = ALL_BASEMAP_PRESETS.findIndex((p) => p.id === DEFAULT_BASEMAP_PRESET_ID);
        expect(defaultIdx).toBeGreaterThanOrEqual(0);
        expect(DEFAULT_BASEMAP_URL_LAYER_NUMBER).toBe(defaultIdx + 1);
        expect(MAX_URL_LAYER_NUMBER).toBe(ALL_BASEMAP_PRESETS.length);
    });

    it('projects live import tasks through importActivityBridge without static pipeline coupling', async () => {
        resetImportActivityBridgeForTest();
        const scope = effectScope();
        try {
            const activity = scope.run(() => useImportActivity())!;
            expect(activity.activeImportTasks.value).toHaveLength(0);
            await expect(
                submitBridgeImportInput('missing', { itemId: 'i1', requestId: 'r1', value: {} }),
            ).rejects.toThrow('导入管线尚未就绪');

            let notifyTask: (() => void) | undefined;
            const current: ImportTaskSummary[] = [makeSummary('task-1')];
            const cancelSpy = vi.fn();
            const submitSpy = vi.fn().mockResolvedValue(undefined);
            bindImportActivityPipeline({
                listTaskSummaries: () => [...current],
                subscribeTasks: (fn) => {
                    notifyTask = fn;
                    return () => {
                        notifyTask = undefined;
                    };
                },
                cancelTask: cancelSpy,
                submitInput: submitSpy,
            });

            expect(activity.activeImportTasks.value.map((t) => t.taskId)).toEqual(['task-1']);
            current.push(makeSummary('task-2'));
            notifyTask?.();
            expect(activity.activeImportTasks.value.map((t) => t.taskId)).toEqual([
                'task-1',
                'task-2',
            ]);

            cancelBridgeImportTask('task-1');
            expect(cancelSpy).toHaveBeenCalledWith('task-1');
            await submitBridgeImportInput('task-1', { itemId: 'a', requestId: 'b', value: { action: 'confirm' } });
            expect(submitSpy).toHaveBeenCalledWith('task-1', {
                itemId: 'a',
                requestId: 'b',
                value: { action: 'confirm' },
            });
        } finally {
            scope.stop();
            resetImportActivityBridgeForTest();
        }
    });

    it('mounts UiConfirmHost lazily only after confirm() is invoked', async () => {
        setActivePinia(createPinia());
        settleConfirm(false);
        const scope = effectScope();
        try {
            const app = scope.run(() => new AppInstance())!;
            expect(confirmState.open).toBe(false);
            expect(app.confirmHostMounted.value).toBe(false);

            const pending = confirm({ message: '确认执行操作？' });
            await Promise.resolve();
            expect(confirmState.open).toBe(true);
            expect(app.confirmHostMounted.value).toBe(true);

            settleConfirm(true);
            expect(await pending).toBe(true);
            // 挂载后保持常驻，避免二次弹窗重复异步加载
            expect(app.confirmHostMounted.value).toBe(true);
        } finally {
            scope.stop();
            settleConfirm(false);
        }
    });
});
