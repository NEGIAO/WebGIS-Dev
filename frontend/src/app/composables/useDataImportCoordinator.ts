import { ref } from 'vue';
import { importIntoActiveScene, type ImportIntake } from '@common/data-import/importIntake';
import type { ImportResult } from '@common/data-import/pipeline';
import { showLoading, hideLoading } from '@common/ui/loading';

/** Keep UI loading state separate from the shared import task and final result. */
export function useDataImportCoordinator(options: { getEngine: () => 'ol' | 'cesium'; loadingText: () => string }) {
    const isImporting = ref(false);
    let active = 0;

    /** Await the complete import outcome; the shared pipeline owns failure feedback. */
    async function importData(data: ImportIntake): Promise<ImportResult> {
        active += 1;
        isImporting.value = true;
        showLoading(options.loadingText(), { timeoutMs: 0 });
        try { return await importIntoActiveScene(data || {}, options.getEngine()); }
        finally {
            active -= 1;
            isImporting.value = active > 0;
            if (!active) hideLoading();
        }
    }
    return { isImporting, importData };
}
