import { computed, onScopeDispose, shallowRef } from 'vue';
import {
    cancelImportTask,
    listImportTaskSummaries,
    listLayerHealth,
    submitImportInput,
    subscribeImportTasks,
    subscribeLayerHealth,
} from './pipeline';
import { formatImportProgress, importProgressPercent } from './progressFormat';

/** Re-export for existing consumers/tests; canonical implementation lives in progressFormat. */
export { formatImportProgress, importProgressPercent };

/** Project bounded task diagnostics into the existing upload section, without retaining source data. */
export function useImportActivity() {
    const tasks = shallowRef(listImportTaskSummaries());
    const health = shallowRef(listLayerHealth());
    const stopTasks = subscribeImportTasks(() => { tasks.value = listImportTaskSummaries(); });
    const stopHealth = subscribeLayerHealth(() => { health.value = listLayerHealth(); });
    onScopeDispose(() => { stopTasks(); stopHealth(); });
    return {
        // Active work stays accessible even when many newer tasks have completed.
        importTasks: computed(() => {
            const running = tasks.value.filter((task) => task.status === 'running');
            return [...running, ...tasks.value.filter((task) => task.status !== 'running').slice(0, Math.max(0, 8 - running.length))];
        }),
        // Keep overlay-display input requests (e.g. non-native CRS confirmation) visible inside the import mask.
        activeImportTasks: computed(() => tasks.value.filter((task) =>
            task.status === 'running' &&
            task.activity !== 'background' &&
            (task.stage !== 'awaiting-input' || task.pendingInputs.some((entry) => entry.display === 'overlay')),
        )),
        importHealthWarnings: computed(() => health.value.filter((entry) => entry.status === 'degraded')),
        formatImportProgress,
        importProgressPercent,
        cancelImportTask,
        submitImportInput,
    };
}
