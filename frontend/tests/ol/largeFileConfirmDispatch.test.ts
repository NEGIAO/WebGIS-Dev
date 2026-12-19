import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { configureImportFeedback, ImportPipelineError, type ImportResult } from '../../src/domains/common/data-import/pipeline';
import { useLayerDataImport } from '../../src/domains/ol/data-import/composables/useLayerDataImport';

vi.mock('@common/data-import/largeFileConfirm', () => ({
    confirmLargeFileImport: vi.fn(async () => true),
}));
vi.mock('@common/data-import/useGisLoader', () => ({
    useGisLoader: () => ({
        dispatch: vi.fn(async () => ({
            packets: [{
                kind: 'geojson',
                entryName: 'point.geojson',
                geojsonData: {
                    type: 'FeatureCollection',
                    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [114, 34] }, properties: {} }],
                },
                dataProjection: 'EPSG:4326',
            }],
            errors: [],
            warnings: [],
            blobUrls: [],
        })),
        takeBlobUrls: () => [],
        clearPackets: vi.fn(),
        warnings: { value: [] },
    }),
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() }),
}));

import { confirmLargeFileImport } from '@common/data-import/largeFileConfirm';

let restoreFeedback: () => void;

beforeEach(() => {
    restoreFeedback = configureImportFeedback(() => undefined);
    vi.mocked(confirmLargeFileImport).mockResolvedValue(true);
});

afterEach(() => {
    restoreFeedback();
    vi.clearAllMocks();
});

function setup(progress?: (state: any) => void) {
    const records: any[] = [];
    const create = vi.fn(async (options: any) => {
        const id = `layer_${records.length}`;
        records.push({ id, name: options.name });
        return id;
    });
    const api = useLayerDataImport({
        mapInstance: shallowRef({}),
        initialView: {},
        userDataLayers: records,
        addManagedLayerRecord: vi.fn(),
        createManagedVectorLayer: create,
        styleTemplates: {},
        onImportProgress: progress || null,
    });
    return { api, records };
}

const geo = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [114, 34] }, properties: {} }],
};

describe('OL large-file confirmation boundaries', () => {
    it('does not confirm twice for archive/folder dispatch (gisInlet.dispatch owns that confirmation)', async () => {
        const { api, records } = setup();
        const result = await api.addUserDataLayer({ name: 'big.zip', type: 'zip', content: new ArrayBuffer(0) }) as ImportResult;
        expect(result.status).toBe('succeeded');
        expect(records).toHaveLength(1);
        expect(confirmLargeFileImport).not.toHaveBeenCalled();
    });

    it('still confirms direct uploads before parsing', async () => {
        const { api } = setup();
        const result = await api.addUserDataLayer({ name: 'big.geojson', type: 'geojson', content: geo }) as ImportResult;
        expect(result.status).toBe('succeeded');
        expect(confirmLargeFileImport).toHaveBeenCalledTimes(1);
    });

    it('returns progress to idle instead of error when the user cancels confirmation', async () => {
        const progress: any[] = [];
        const { api } = setup((state) => progress.push(state));
        vi.mocked(confirmLargeFileImport).mockRejectedValueOnce(new ImportPipelineError('CANCELLED', '导入已取消'));
        const result = await api.addUserDataLayer({ name: 'big.geojson', type: 'geojson', content: geo }) as ImportResult;
        expect(result.status).toBe('cancelled');
        expect(progress.some((entry) => entry.phase === 'error')).toBe(false);
        expect(progress.at(-1)?.phase).toBe('idle');
    });
});
