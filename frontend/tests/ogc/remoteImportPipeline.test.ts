import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, shallowRef, ref } from 'vue';
import { configureImportFeedback, listLayerHealth } from '../../src/domains/common/data-import/pipeline';
import { registerRemoteService, unregisterRemoteService, getRemoteService, useRemoteServices } from '../../src/domains/common/basemap/remoteServices';
import { createLayerControlHandlers } from '../../src/domains/ol/layer/composables/useLayerControlHandlers';
import { importRemoteService, registerRemoteServiceImportPort } from '../../src/domains/common/basemap/remoteServiceImport';
import { createOlRemoteServiceAdapter } from '../../src/domains/ol/services/olRemoteServiceAdapter';
import { createCesiumRemoteServiceAdapter } from '../../src/domains/cesium/services/cesiumRemoteServiceAdapter';
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));
const disposers: Array<() => void> = [];
const payload = { kind: 'xyz' as const, url: 'https://example.test/{z}/{x}/{y}.png', endpoint: 'https://example.test/{z}/{x}/{y}.png',
    title: '原服务', selectedLayerId: '', layerLabel: '', layersParam: '', queryable: false };
beforeEach(() => { disposers.push(configureImportFeedback(() => undefined)); });
afterEach(() => { disposers.splice(0).reverse().forEach((dispose) => dispose()); [...useRemoteServices().records.value].forEach((record) => unregisterRemoteService(record.id)); vi.unstubAllGlobals(); });
function setupOl(failAttach = false) {
    const layers: any[] = [];
    const map = { getView: () => ({ getProjection: () => 'EPSG:3857' }),
        addLayer: (layer: any) => { if (failAttach && layers.length) throw new Error('attachment failed'); layers.push(layer); },
        removeLayer: (layer: any) => { const index = layers.indexOf(layer); if (index >= 0) layers.splice(index, 1); } };
    const adapter = createOlRemoteServiceAdapter({ mapInstanceRef: shallowRef(map) }); disposers.push(() => adapter.dispose());
    return { map, layers };
}
describe('remote import preparation and replacement', () => {
    it('retains old metadata and handles when MVT style preparation returns 404', async () => {
        const id = registerRemoteService(payload); const { layers } = setupOl(); const old = layers[0];
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
        const result = await importRemoteService({ ...payload, kind: 'vector-tile', endpoint: 'https://example.test/mvt/{z}/{x}/{y}.pbf', styleUrl: 'https://example.test/style.json', title: '失败更新' }, { engine: 'ol' });
        expect(result?.status).toBe('failed'); expect(result?.diagnostics.some((item) => item.httpStatus === 404)).toBe(true);
        expect(getRemoteService(id)?.title).toBe('原服务'); expect(layers).toEqual([old]);
    });
    it('rolls back new handles and metadata when publishing a replacement throws', async () => {
        const id = registerRemoteService(payload); const { layers } = setupOl(true); const old = layers[0];
        const result = await importRemoteService({ ...payload, endpoint: 'https://updated.test/{z}/{x}/{y}.png', title: '更新' }, { engine: 'ol' });
        expect(result?.status).toBe('failed'); expect(layers).toEqual([old]); expect(getRemoteService(id)?.title).toBe('原服务');
    });
    it('replaces a source only after initialization and removes listeners with its owner', async () => {
        const id = registerRemoteService(payload); const { layers } = setupOl(); const old = layers[0];
        const result = await importRemoteService({ ...payload, endpoint: 'https://updated.test/{z}/{x}/{y}.png', title: '更新成功' }, { engine: 'ol' });
        await nextTick(); expect(result?.status).toBe('succeeded'); expect(layers).toHaveLength(1); expect(layers[0]).not.toBe(old);
        const source = layers[0].getSource(); source.dispatchEvent('tileloaderror'); source.dispatchEvent('tileloaderror');
        expect(listLayerHealth().find((entry) => entry.ownerId === `ol:rsvc:${id}`)?.count).toBe(2);
        unregisterRemoteService(id); await nextTick();
        expect(listLayerHealth().find((entry) => entry.ownerId === `ol:rsvc:${id}`)).toBeUndefined();
    });
    it('keeps the existing Cesium service when a replacement provider constructor fails', async () => {
        const id = registerRemoteService(payload); const imagery: any[] = [];
        const collection = { addImageryProvider: (provider: any) => { const layer = { provider }; imagery.push(layer); return layer; },
            remove: (layer: any) => { const index = imagery.indexOf(layer); if (index >= 0) imagery.splice(index, 1); }, raiseToTop: vi.fn() };
        class Provider { constructor(public options: any) { if (options.url.includes('broken')) throw new Error('provider failure'); } }
        const viewer = { imageryLayers: collection };
        const adapter = createCesiumRemoteServiceAdapter({ getViewer: () => viewer,
            getCesium: () => ({ UrlTemplateImageryProvider: Provider, WebMercatorTilingScheme: class {} }) });
        disposers.push(() => adapter.dispose()); const old = imagery[0];
        const result = await importRemoteService({ ...payload, url: payload.url, endpoint: 'https://broken.test/{z}/{x}/{y}.png', kind: 'arcgis', tileMode: 'tiles', title: '失败' }, { engine: 'cesium' });
        expect(result?.status).toBe('failed'); expect(imagery).toEqual([old]); expect(getRemoteService(id)?.title).toBe('原服务');
    });
    it('does not replace custom URL, visibility or persistent source when detection fails', async () => {
        const customUrl = ref('https://old.test/{z}/{x}/{y}.png'); const styleUrl = ref('old-style');
        const layers = [{ id: 'custom', visible: true }];
        const customLayer = { getSource: () => null, setVisible: vi.fn() };
        const handlers = createLayerControlHandlers({ customMapUrlRef: customUrl, customMapStyleUrlRef: styleUrl,
            mapInstanceRef: shallowRef(null), layerListRef: ref(layers), layerInstances: { custom: customLayer },
            createAutoTileSourceFromUrl: vi.fn().mockRejectedValue(new Error('HTTP 404')) });
        const result = await handlers.handleLayerChange({ source: 'custom-url', customUrl: 'https://failed.test/map', customMapStyleUrl: 'new-style' });
        expect(result.success).toBe(false); expect(customUrl.value).toContain('old.test'); expect(styleUrl.value).toBe('old-style');
        expect(layers[0].visible).toBe(true); expect(customLayer.setVisible).not.toHaveBeenCalled();
    });

    it('prevents a slower engine update from overwriting a newer shared service revision', async () => {
        const id = registerRemoteService(payload);
        let completeFirst!: () => void;
        const firstReady = new Promise<void>((resolve) => { completeFirst = resolve; });
        const rollback = vi.fn();
        disposers.push(registerRemoteServiceImportPort({ engine: 'ol', stage: async () => {
            await firstReady; return { publish: vi.fn(), rollback, finalize: vi.fn() };
        } }));
        disposers.push(registerRemoteServiceImportPort({ engine: 'cesium', stage: async () => ({ publish: vi.fn(), rollback: vi.fn(), finalize: vi.fn() }) }));
        const first = importRemoteService({ ...payload, title: '旧任务' }, { engine: 'ol' });
        await Promise.resolve(); await Promise.resolve();
        const second = await importRemoteService({ ...payload, title: '新任务' }, { engine: 'cesium' });
        completeFirst(); const obsolete = await first;
        expect(second?.status).toBe('succeeded'); expect(obsolete?.status).toBe('cancelled');
        expect(getRemoteService(id)?.title).toBe('新任务'); expect(rollback).toHaveBeenCalled();
    });

    it('aborts WMTS capabilities fetch and does not reuse the cancelled request on retry', async () => {
        const { layers } = setupOl();
        const controller = new AbortController();
        let calls = 0;
        const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
            calls += 1;
            if (calls > 1) return Promise.resolve({ ok: false, status: 503 } as Response);
            return new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                if (!signal) return;
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        });
        vi.stubGlobal('fetch', fetchMock);
        const wmts = { ...payload, kind: 'wmts' as const, url: 'https://wmts.example.test/service', endpoint: 'https://wmts.example.test/service',
            title: 'WMTS', selectedLayerId: 'roads', layersParam: 'roads', matrixSet: 'GoogleMapsCompatible',
            sublayers: [{ name: 'roads', title: '道路', label: '道路', matrixSet: 'GoogleMapsCompatible' }], selectedIds: ['roads'] };
        const first = importRemoteService(wmts, { engine: 'ol', signal: controller.signal });
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        controller.abort();
        expect((await first)?.status).toBe('cancelled');

        const retry = await importRemoteService(wmts, { engine: 'ol' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(retry?.status).toBe('failed');
        expect(layers).toEqual([]);
    });

    it('reports WMS metadata failures instead of claiming an unregistered layer succeeded', async () => {
        const customUrl = ref('https://old.example.test/{z}/{x}/{y}.png');
        const layers = [{ id: 'custom', visible: true }];
        const customLayer = { getSource: () => null, setVisible: vi.fn() };
        const handlers = createLayerControlHandlers({ customMapUrlRef: customUrl,
            mapInstanceRef: shallowRef(null), layerListRef: ref(layers), layerInstances: { custom: customLayer },
            createAutoTileSourceFromUrl: vi.fn().mockResolvedValue({ kind: 'wms', detail: 'WMS', source: { dispose: vi.fn() } }) });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        const result = await handlers.handleLayerChange({ source: 'custom-url', customUrl: 'https://unreachable.example.test/wms?SERVICE=WMS&REQUEST=GetCapabilities' });
        warn.mockRestore();

        expect(result.success).toBe(false);
        expect(result.message).toContain('无法读取 WMS 服务信息');
        expect(customUrl.value).toContain('old.example.test');
        expect(layers[0].visible).toBe(true);
        expect(customLayer.setVisible).not.toHaveBeenCalled();
    });

});
