import { ref } from 'vue';
import { importIntoActiveScene, type ImportIntake } from '@common/data-import/importIntake';
import type { ImportResult } from '@common/data-import/pipeline';

/** Track caller activity; the pipeline task owns its loading feedback throughout every stage. */
export function useDataImportCoordinator(options: { getEngine: () => 'ol' | 'cesium'; loadingText: () => string }) {
    const isImporting = ref(false);
    let active = 0;

    /** Await the complete import outcome; the shared pipeline owns failure feedback. */
    async function importData(data: ImportIntake): Promise<ImportResult> {
        active += 1;
        isImporting.value = true;
        try { return await importIntoActiveScene(data || {}, options.getEngine()); }
        finally {
            active -= 1;
            isImporting.value = active > 0;
        }
    }
    return { isImporting, importData };
}
