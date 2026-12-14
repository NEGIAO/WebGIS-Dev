import { File } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGisLoader } from '../../src/domains/common/data-import/useGisLoader';
import { useSharedResourceLoader } from '../../src/domains/common/data-import/useSharedResourceLoader';
import { importIntoActiveScene } from '../../src/domains/common/data-import/importIntake';
import { configureImportFeedback, registerImportPort } from '../../src/domains/common/data-import/pipeline';

afterEach(() => vi.unstubAllGlobals());

describe('source intake failure boundaries', () => {
    it('a missing scene fails visibly rather than being mistaken for a cancellation', async () => {
        const notify = vi.fn(); const restore = configureImportFeedback(notify);
        try {
            const result = await importIntoActiveScene({ name: 'not ready' }, 'ol');
            expect(result.status).toBe('failed');
            expect(result.diagnostics.some((entry) => entry.code === 'PORT_MISSING')).toBe(true);
            expect(notify).toHaveBeenCalledOnce();
        } finally { restore(); }
    });
    it('retains valid siblings when a GeoJSON fails before dispatch', async () => {
        const inlet = useGisLoader();
        const result = await inlet.dispatch({ resources: [
            new File(['{bad json'], 'broken.geojson'),
            new File([JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [110, 30] }, properties: {} }] })], 'valid.geojson'),
        ] });
        expect(result.packets).toHaveLength(1);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].entryName).toBe('broken.geojson');
        expect(result.summary.preparedDatasets).toBe(1);
        expect(result.summary.importedDatasets).toBeUndefined();
    });

    it('a corrupt archive does not prevent reading an unrelated file', async () => {
        const result = await useGisLoader().dispatch({ resources: [
            new File(['not a zip'], 'broken.zip'),
            new File(['{"type":"FeatureCollection","features":[]}'], 'valid.geojson'),
        ] });
        expect(result.errors.some((entry: any) => entry.entryName === 'broken.zip')).toBe(true);
        expect(result.packets).toHaveLength(1);
    });

    it('does not disguise a manifest HTTP error as an empty shared directory', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"Not Found"}', { status: 404 })));
        const loader = useSharedResourceLoader();
        await expect(loader.scanResources()).rejects.toMatchObject({ httpStatus: 404 });
        expect(loader.scanError.value).toBeTruthy();
        expect(loader.hasResources.value).toBe(false);
    });

    it('a shared fetch error receives the same final feedback and never invokes the engine loader', async () => {
        const execute = vi.fn();
        const unregister = registerImportPort({ engine: 'ol', sceneId: 'intake-shared', execute });
        const notify = vi.fn(); const restore = configureImportFeedback(notify);
        try {
            const result = await importIntoActiveScene({ name: '共享建筑', origin: 'shared', load: async () => { throw { statusCode: 404 }; } }, 'ol');
            expect(result.status).toBe('failed'); expect(result.diagnostics.some((entry) => entry.httpStatus === 404)).toBe(true);
            expect(notify).toHaveBeenCalledOnce(); expect(execute).not.toHaveBeenCalled();
        } finally { restore(); unregister(); }
    });
});
