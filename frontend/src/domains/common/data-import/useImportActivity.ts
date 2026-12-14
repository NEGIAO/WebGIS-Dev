import { computed, onScopeDispose, shallowRef } from 'vue';
import { cancelImportTask, listImportTaskSummaries, listLayerHealth, subscribeImportTasks, subscribeLayerHealth } from './pipeline';
import type { ImportTaskSummary } from './pipeline';

/** Only a known positive total can produce a percentage for the current stage. */
export function importProgressPercent(progress: ImportTaskSummary['progress']): number | undefined {
    if (!progress || !Number.isFinite(progress.loaded) || !Number.isFinite(progress.total) || (progress.total ?? 0) <= 0) return undefined;
    return Math.min(100, Math.max(0, Math.floor((progress.loaded! / progress.total!) * 100)));
}

/** Format bounded counters without suggesting that a downloaded file is already imported. */
export function formatImportProgress(progress: ImportTaskSummary['progress']): string {
    if (!progress || !Number.isFinite(progress.loaded)) return '';
    const loaded = Math.max(0, progress.loaded!);
    const total = Number.isFinite(progress.total) && (progress.total ?? 0) > 0 ? progress.total : undefined;
    const format = (value: number) => {
        if (progress.unit !== 'bytes') return Math.floor(value).toLocaleString();
        if (value < 1024) return `${Math.floor(value)} B`;
        const unit = value < 1024 ** 2 ? 'KiB' : value < 1024 ** 3 ? 'MiB' : 'GiB';
        const divisor = unit === 'KiB' ? 1024 : unit === 'MiB' ? 1024 ** 2 : 1024 ** 3;
        return `${(value / divisor).toFixed(1)} ${unit}`;
    };
    const percent = importProgressPercent(progress);
    return `${format(loaded)}${total === undefined ? '' : ` / ${format(total)} (${percent}%)`}`;
}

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
        activeImportTasks: computed(() => tasks.value.filter((task) => task.status === 'running' && task.activity !== 'background' && task.stage !== 'awaiting-input')),
        importHealthWarnings: computed(() => health.value.filter((entry) => entry.status === 'degraded')),
        formatImportProgress,
        importProgressPercent,
        cancelImportTask,
    };
}
