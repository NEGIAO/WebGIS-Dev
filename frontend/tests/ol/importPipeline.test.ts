import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { configureImportFeedback, type ImportResult } from '../../src/domains/common/data-import/pipeline';
import { useLayerDataImport } from '../../src/domains/ol/data-import/composables/useLayerDataImport';
import { createOlImportResourceLease, rollbackOlImportLayer } from '../../src/domains/ol/data-import/importTransaction';
import { dispatchGisData } from '../../src/domains/common/data-import/dataDispatcher';
vi.mock('@common/data-import/dataDispatcher', () => ({ dispatchGisData: vi.fn() }));
vi.mock('@common/data-import/yieldUi', async (importOriginal) => ({ ...await importOriginal<typeof import('../../src/domains/common/data-import/yieldUi')>(), withImportMask: (_label: string, run: () => unknown) => run() }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() }) }));
let restore: () => void;
beforeEach(() => { restore = configureImportFeedback(() => undefined); });
afterEach(() => { restore(); vi.clearAllMocks(); });
function setup(map: any = {}) {
    const records: any[] = [];
    const create = vi.fn(async (options: any) => { const id = `layer_${records.length}`; records.push({ id, name: options.name }); return id; });
    const api = useLayerDataImport({ mapInstance: shallowRef(map), initialView: {}, userDataLayers: records,
        addManagedLayerRecord: vi.fn(), createManagedVectorLayer: create, styleTemplates: {} });
    return { api, create, records };
}
const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} }] };
describe('OL import terminal contract', () => {
    it('returns a visible failure result when the map is unavailable', async () => {
        const { api } = setup(null); const result = await api.addUserDataLayer({ name: '点', type: 'geojson', content: geo }) as ImportResult;
        expect(result.status).toBe('failed'); expect(result.diagnostics[0].code).toBe('ENGINE_NOT_READY');
    });
    it('never counts a null layer id as a success', async () => {
        const { api, create } = setup(); create.mockResolvedValueOnce(null as any);
        const result = await api.addUserDataLayer({ name: '点', type: 'geojson', content: geo }) as ImportResult;
        expect(result.status).toBe('failed'); expect(result.counts.committed).toBe(0); expect(result.diagnostics.some((item) => item.code === 'REGISTRATION_FAILED')).toBe(true);
    });
    it('keeps a committed dataset and reports packet and preparation failures as partial', async () => {
        vi.mocked(dispatchGisData).mockResolvedValueOnce({ packets: [
            { kind: 'geojson', entryName: 'ok.geojson', geojsonData: geo, dataProjection: 'EPSG:4326' },
            { kind: 'geojson', entryName: 'empty.geojson', geojsonData: { type: 'FeatureCollection', features: [] } },
        ], errors: [{ entryName: 'bad.geojson', message: 'JSON invalid' }], warnings: [], blobUrls: [] } as any);
        const { api, records } = setup();
        const result = await api.addUserDataLayer({ name: 'batch.zip', type: 'zip', content: new ArrayBuffer(0) }) as ImportResult;
        expect(result.status).toBe('partial'); expect(result.counts.committed).toBe(1); expect(result.counts.failed).toBe(2);
        expect(records).toHaveLength(1); expect(result.layers[0]?.layerId).toBe(records[0].id);
    });
    it('releases shared archive resources only after all committed owners are removed', () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const lease = createOlImportResourceLease(['blob:shared']); const first = lease.retain(); const second = lease.retain();
        lease.release(); first(); expect(revoke).not.toHaveBeenCalled(); second(); second();
        expect(revoke).toHaveBeenCalledTimes(1); revoke.mockRestore();
    });
    it('compensates registry and native handles without deleting an older committed layer', () => {
        const old = { id: 'old' }; const dispose = vi.fn(); const layer = { dispose };
        const records = [old, { id: 'new', layer }]; const removeLayer = vi.fn();
        rollbackOlImportLayer({ removeLayer }, records, 'new');
        expect(records).toEqual([old]); expect(removeLayer).toHaveBeenCalledWith(layer); expect(dispose).toHaveBeenCalledOnce();
    });

    it('revokes archive URLs after a successful commit and the committed layer is deleted', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const packet = { kind: 'geojson', entryName: 'point.geojson', geojsonData: geo, dataProjection: 'EPSG:4326' };
        vi.mocked(dispatchGisData).mockResolvedValueOnce({ packets: [packet], errors: [], warnings: [], blobUrls: ['blob:committed-archive'] } as any);
        const { api, records } = setup();
        const result = await api.addUserDataLayer({ name: 'archive.zip', type: 'zip', content: new ArrayBuffer(0) }) as ImportResult;
        expect(result.status).toBe('succeeded'); expect(records).toHaveLength(1);
        expect(revoke).not.toHaveBeenCalled();
        rollbackOlImportLayer({}, records, result.layers[0].layerId);
        expect(revoke.mock.calls).toEqual([['blob:committed-archive']]);
        revoke.mockRestore();
    });

    it('keeps the first imported archive URLs alive through a second import until its layer is removed', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const packet = { kind: 'geojson', entryName: 'point.geojson', geojsonData: geo, dataProjection: 'EPSG:4326' };
        vi.mocked(dispatchGisData)
            .mockResolvedValueOnce({ packets: [packet], errors: [], warnings: [], blobUrls: ['blob:first-archive'] } as any)
            .mockResolvedValueOnce({ packets: [packet], errors: [], warnings: [], blobUrls: ['blob:second-archive'] } as any);
        const { api, records } = setup();
        const first = await api.addUserDataLayer({ name: 'first.zip', type: 'zip', content: new ArrayBuffer(0) }) as ImportResult;
        const second = await api.addUserDataLayer({ name: 'second.zip', type: 'zip', content: new ArrayBuffer(0) }) as ImportResult;
        expect(first.status).toBe('succeeded'); expect(second.status).toBe('succeeded');
        expect(records).toHaveLength(2); expect(revoke).not.toHaveBeenCalled();
        rollbackOlImportLayer({}, records, first.layers[0].layerId);
        expect(revoke.mock.calls).toEqual([['blob:first-archive']]);
        rollbackOlImportLayer({}, records, second.layers[0].layerId);
        expect(revoke.mock.calls).toEqual([['blob:first-archive'], ['blob:second-archive']]);
        revoke.mockRestore();
    });

});
