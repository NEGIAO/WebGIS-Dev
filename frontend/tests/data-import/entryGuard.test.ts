import { describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import { importPipelineEntryRule } from '../../scripts/importPipelineRule';

describe('import entry architectural guard', () => {
    it('rejects native loading and registry writes in entry code while accepting the public intake', () => {
        const linter = new Linter();
        const config: any = { plugins: { pipeline: { rules: { entry: importPipelineEntryRule } } }, rules: { 'pipeline/entry': 'error' } };
        for (const code of [
            'Cesium.Cesium3DTileset.fromUrl(url);',
            'Cesium.Model.fromGltfAsync(options);',
            'dataImport.loadedDataSources.value = records;',
            'dataImport.loadedDataSources.value.push(record);',
            'import("../../dataImport/loaders/tilesetLoader");',
            'import { load } from "../../dataImport/loaders/gltfLoader";',
        ]) expect(linter.verify(code, config).some((entry) => entry.ruleId === 'pipeline/entry'), code).toBe(true);
        expect(linter.verify('importIntoActiveScene({ resources: files });', config)).toEqual([]);
    });
});
