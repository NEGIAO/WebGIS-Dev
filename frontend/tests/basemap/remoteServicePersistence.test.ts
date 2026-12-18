import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Provider ownership can be tested without mounting the browser message host.
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ info: vi.fn(), warning: vi.fn(), error: vi.fn() }),
}));

const storageKey = 'webgis_custom_remote_service_v1';
const customUrlKey = 'webgis_custom_basemap_url';

describe('custom remote-service persistence', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        delete (globalThis as any).__remoteServiceTestStorage;
    });
    beforeEach(() => {
        vi.resetModules();
        const values = new Map<string, string>([[customUrlKey, 'https://tiles.example/{z}/{x}/{y}.png']]);
        vi.stubGlobal('window', {
            localStorage: {
                getItem: (key: string) => values.get(key) ?? null,
                setItem: (key: string, value: string) => values.set(key, value),
                removeItem: (key: string) => values.delete(key),
            },
        });
        (globalThis as any).__remoteServiceTestStorage = values;
    });

    it('restores TOC metadata only when it matches the persisted custom URL', async () => {
        const first = await import('../../src/domains/common/basemap/remoteServices');
        const serviceId = first.registerRemoteService({
            kind: 'xyz',
            url: 'https://tiles.example/{z}/{x}/{y}.png',
            endpoint: 'https://tiles.example/{z}/{x}/{y}.png',
            title: 'Custom XYZ',
            selectedLayerId: '',
            layerLabel: '',
            layersParam: '',
            queryable: false,
            yScheme: 'tms',
        });
        first.setRemoteServiceOpacity(serviceId, 0.4);
        expect((globalThis as any).__remoteServiceTestStorage.has(storageKey)).toBe(true);

        vi.resetModules();
        const restoredModule = await import('../../src/domains/common/basemap/remoteServices');
        const restored = restoredModule.useRemoteServices().records.value;
        expect(restored).toHaveLength(1);
        expect(restored[0].url).toBe('https://tiles.example/{z}/{x}/{y}.png');
        expect(restored[0].opacity).toBe(0.4);
        expect(restored[0].yScheme).toBe('tms');
        expect(restored[0].visible).toBe(false);
        expect(restoredModule.hasRenderableRemoteServiceContent(restored[0])).toBe(false);

        restoredModule.setRemoteServiceVisible(restored[0].id, true);
        expect(restored[0].visible).toBe(true);
        expect(restoredModule.hasRenderableRemoteServiceContent(restored[0])).toBe(true);
    });

    it('preserves the hidden state when an existing service is re-registered without explicit visible', async () => {
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const payload = {
            kind: 'xyz',
            url: 'https://tiles.example/{z}/{x}/{y}.png',
            endpoint: 'https://tiles.example/{z}/{x}/{y}.png',
            title: 'Custom XYZ',
            selectedLayerId: '',
            layerLabel: '',
            layersParam: '',
            queryable: false,
        };
        const id = module.registerRemoteService(payload);
        module.setRemoteServiceVisible(id, false);
        expect(module.getRemoteService(id)?.visible).toBe(false);

        const reRegisteredId = module.registerRemoteService(payload);
        expect(reRegisteredId).toBe(id);
        expect(module.getRemoteService(id)?.visible).toBe(false);

        const shownId = module.registerRemoteService({ ...payload, visible: true });
        expect(module.getRemoteService(shownId)?.visible).toBe(true);
    });

    it('removes the persisted source when its TOC entry is removed', async () => {
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const id = module.registerRemoteService({
            kind: 'xyz', url: 'https://tiles.example/{z}/{x}/{y}.png',
            endpoint: 'https://tiles.example/{z}/{x}/{y}.png', title: 'Custom XYZ',
            selectedLayerId: '', layerLabel: '', layersParam: '', queryable: false,
        });
        module.unregisterRemoteService(id);
        const shared = await import('../../src/domains/common/basemap/useSharedCustomBasemapUrl');
        expect(shared.useSharedCustomBasemapUrl().customBasemapUrl.value).toBe('');
        expect((globalThis as any).__remoteServiceTestStorage.has(storageKey)).toBe(false);
    });

    it('keeps registration usable when browser storage is disabled', async () => {
        vi.stubGlobal('window', { localStorage: {
            getItem() { throw new Error('storage denied'); },
            setItem() { throw new Error('storage denied'); },
            removeItem() { throw new Error('storage denied'); },
        } });
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const id = module.registerRemoteService({
            kind: 'xyz', url: 'https://tiles.example/{z}/{x}/{y}.png',
            endpoint: 'https://tiles.example/{z}/{x}/{y}.png', title: 'Custom XYZ',
            selectedLayerId: '', layerLabel: '', layersParam: '', queryable: false,
        });
        expect(module.getRemoteService(id)?.title).toBe('Custom XYZ');
    });

    it('migrates a legacy URL without saved TOC metadata', async () => {
        const values = (globalThis as any).__remoteServiceTestStorage as Map<string, string>;
        values.delete(customUrlKey);
        values.set('cesium_custom_xyz_basemap_url', 'https://legacy.example/{z}/{x}/{-y}.png');
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const records = module.useRemoteServices().records.value;
        expect(records).toHaveLength(1);
        expect(records[0].yScheme).toBe('tms');
        expect(records[0].visible).toBe(false);
        expect(module.hasRenderableRemoteServiceContent(records[0])).toBe(false);
        module.unregisterRemoteService(records[0].id);
        await import('vue').then(({ nextTick }) => nextTick());
        vi.resetModules();
        const reloaded = await import('../../src/domains/common/basemap/remoteServices');
        expect(reloaded.useRemoteServices().records.value).toHaveLength(0);
    });

    it('preserves explicit empty MVT sublayer selections across a reload', async () => {
        const values = (globalThis as any).__remoteServiceTestStorage as Map<string, string>;
        const url = 'https://tiles.example/{z}/{x}/{y}.mvt';
        values.set(customUrlKey, url);
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const id = module.registerRemoteService({
            kind: 'vector-tile', url, endpoint: url, title: 'MVT',
            selectedLayerId: '', layerLabel: '', layersParam: '', queryable: false,
            sublayers: ['a', 'b'].map((name) => ({ name, title: name, label: name })),
        });
        module.setRemoteServiceSublayer(id, 'a', false);
        module.setRemoteServiceSublayer(id, 'b', false);
        vi.resetModules();
        const reloaded = await import('../../src/domains/common/basemap/remoteServices');
        const record = reloaded.useRemoteServices().records.value[0];
        expect(record.selectionTouched).toBe(true);
        expect(record.selectedIds).toEqual([]);
    });

    it('clears in-memory style even if browser storage becomes unavailable', async () => {
        const shared = (await import('../../src/domains/common/basemap/useSharedCustomBasemapUrl')).useSharedCustomBasemapUrl();
        shared.setCustomMapStyleUrl('https://tiles.example/style.json');
        await import('vue').then(({ nextTick }) => nextTick());
        vi.stubGlobal('window', { localStorage: {
            getItem() { throw new Error('storage denied'); },
            setItem() { throw new Error('storage denied'); },
            removeItem() { throw new Error('storage denied'); },
        } });
        shared.setCustomBasemapUrl('');
        await import('vue').then(({ nextTick }) => nextTick());
        expect(shared.customMapStyleUrl.value).toBe('');
    });

    it('does not build a second Cesium base provider for a managed custom URL', async () => {
        const services = await import('../../src/domains/common/basemap/remoteServices');
        expect(services.isCustomRemoteServiceUrl('https://tiles.example/{z}/{x}/{y}.png')).toBe(true);
        const { createImageryProviderBuilderSuite } = await import('../../src/domains/cesium/composables/layers/imageryProviderBuilders');
        const suite = createImageryProviderBuilderSuite({
            getCesium: () => ({}), getTiandituToken: () => '', getOvitalTdtkey: () => '',
            customXyzBasemapUrl: { value: 'https://tiles.example/{z}/{x}/{y}.png' },
            activeBasemap: { value: 'custom' }, applyBasemap: () => true, message: {},
            imageryProviderViewModelById: new Map(), imageryProviderIdByViewModel: new Map(),
            terrainProviderViewModelById: new Map(), terrainProviderIdByViewModel: new Map(),
            officialBasemapOptions: { value: [] }, createTerrainProviderById: () => null,
        });
        expect(suite.createImageryProvidersById('custom')).toEqual([]);
    });

    it('does not restore service metadata for a different custom URL', async () => {
        const values = (globalThis as any).__remoteServiceTestStorage as Map<string, string>;
        values.set(storageKey, JSON.stringify({ kind: 'xyz', url: 'https://old.example/{z}/{x}/{y}.png' }));
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const records = module.useRemoteServices().records.value;
        expect(records).toHaveLength(1);
        expect(records[0].url).toBe('https://tiles.example/{z}/{x}/{y}.png');
    });

    it('rebuilds the current source when saved metadata is malformed', async () => {
        const values = (globalThis as any).__remoteServiceTestStorage as Map<string, string>;
        values.set(storageKey, '{invalid-json');
        const module = await import('../../src/domains/common/basemap/remoteServices');
        const records = module.useRemoteServices().records.value;
        expect(records).toHaveLength(1);
        expect(records[0].url).toBe('https://tiles.example/{z}/{x}/{y}.png');
    });
});
