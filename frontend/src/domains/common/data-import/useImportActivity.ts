import { computed, onScopeDispose, shallowRef } from 'vue';
import { cancelImportTask, listImportTaskSummaries, listLayerHealth, subscribeImportTasks, subscribeLayerHealth } from './pipeline';

/** Project bounded task diagnostics into the existing upload section, without retaining source data. */
export function useImportActivity() {
    const tasks = shallowRef(listImportTaskSummaries());
    const health = shallowRef(listLayerHealth());
    const stopTasks = subscribeImportTasks(() => { tasks.value = listImportTaskSummaries(); });
    const stopHealth = subscribeLayerHealth(() => { health.value = listLayerHealth(); });
    onScopeDispose(() => { stopTasks(); stopHealth(); });
    return {
        importTasks: computed(() => tasks.value.slice(0, 8)),
        importHealthWarnings: computed(() => health.value.filter((entry) => entry.status === 'degraded')),
        cancelImportTask,
    };
}
