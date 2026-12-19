import { File } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { configureImportFeedback, executeImport, getActiveImportScene, listLayerHealth } from '../../src/domains/common/data-import/pipeline';
import { startImport } from '../../src/domains/common/data-import/pipeline';
import { createCesiumImportResources } from '../../src/domains/cesium/composables/dataImport/cesiumImportResources';
import { observeCesiumImportHealth } from '../../src/domains/cesium/composables/dataImport/cesiumImportHealth';
import { useCesiumDataImport } from '../../src/domains/cesium/composables/dataImport/useCesiumDataImport';
import { createCesiumDataOpsHandlers } from '../../src/domains/cesium/composables/dataImport/useCesiumDataOpsHandlers';
import { waitForModelReady } from '../../src/domains/cesium/composables/dataImport/loaders/gltfLoader';
import { setModelHeightOffset } from '../../src/domains/cesium/composables/dataImport/loaders/gltfLoader';
import { setRecordOpacity, setRecordVisible } from '../../src/domains/cesium/composables/dataImport/dataSourceDisplay';
import { CESIUM_TERRAIN_SCENE_PROFILES, CESIUM_TILESET_CACHE_PROFILES,
    resolveCesiumTilesetCacheBudget, withCesiumTilesetResourceBudget } from '../../src/domains/cesium/composables/resourceBudget';

function collection() {
    const values: any[] = [];
    return { values, contains: (value: any) => values.includes(value),
        add: vi.fn((value: any) => { values.push(value); return value; }),
        remove: vi.fn((value: any) => { const index = values.indexOf(value); if (index < 0) return false; values.splice(index, 1); value.destroy?.(); return true; }),
    };
}
function setup(namespace: any = {}) {
    const scope = effectScope();
    const active = ref(true);
    const primitives = collection(); const dataSources = collection();
    const viewer: any = { scene: { primitives, requestRender: vi.fn(), terrainProviderChanged: new C.Event(), postRender: new C.Event() },
        camera: { flyTo: vi.fn(), flyToBoundingSphere: vi.fn(), pickEllipsoid: vi.fn() }, dataSources, entities: collection(), imageryLayers: collection(), terrainProvider: new C.EllipsoidTerrainProvider(),
        flyTo: vi.fn(async () => true) };
    const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
    const runtime = { ...C, ...namespace };
    const api = scope.run(() => useCesiumDataImport({ getCesium: () => runtime, getViewer: () => viewer, message, isActive: () => active.value }))!;
    api.setRegistrationValidator(() => {});
    return { api, viewer, scope, message, active };
}

describe('Cesium shared resource budget', () => {
    it('uses the Cesium 1.146 standard cache defaults without changing the terrain profile baseline', () => {
        expect(withCesiumTilesetResourceBudget({ maximumScreenSpaceError: 4 })).toEqual({
            maximumScreenSpaceError: 4, ...CESIUM_TILESET_CACHE_PROFILES.standard,
        });
        expect(CESIUM_TERRAIN_SCENE_PROFILES).toMatchObject({
            standard: { maximumScreenSpaceError: 2, tileCacheSize: 100 },
            arcgisWorld: { settledMaximumScreenSpaceError: 3, movingMaximumScreenSpaceError: 6, tileCacheSize: 1000 },
        });
    });

    it('preserves the previous Google Photorealistic cache budget as an explicit profile', () => {
        expect(withCesiumTilesetResourceBudget({}, 'photorealistic')).toEqual({
            cacheBytes: 1536 * 1024 * 1024,
            maximumCacheOverflowBytes: 512 * 1024 * 1024,
        });
    });

    it('preserves legal caller overrides and additional Cesium provider options', () => {
        expect(withCesiumTilesetResourceBudget({
            maximumScreenSpaceError: 8, cacheBytes: 768 * 1024 * 1024,
            maximumCacheOverflowBytes: 128 * 1024 * 1024, enableCollision: true,
            onlyUsingWithGoogleGeocoder: true,
        }, 'photorealistic')).toEqual({
            maximumScreenSpaceError: 8, cacheBytes: 768 * 1024 * 1024,
            maximumCacheOverflowBytes: 128 * 1024 * 1024, enableCollision: true,
            onlyUsingWithGoogleGeocoder: true,
        });
    });

    it('drops the obsolete maximumMemoryUsage option and rejects invalid byte overrides', () => {
        expect(withCesiumTilesetResourceBudget({ maximumMemoryUsage: 5120, cacheBytes: -1 } as any)).toEqual({
            ...CESIUM_TILESET_CACHE_PROFILES.standard,
        });
        expect(resolveCesiumTilesetCacheBudget({ cacheBytes: Number.POSITIVE_INFINITY }, 'photorealistic'))
            .toEqual(CESIUM_TILESET_CACHE_PROFILES.photorealistic);
    });
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Cesium shared import pipeline', () => {
    it('bundled drone and player samples use the model pipeline and await readiness before TOC commit', async () => {
        vi.stubGlobal('document', { baseURI: 'https://app.test/WebGIS/' });
        const models: any[] = [];
        const fromGltfAsync = vi.fn(async () => {
            const model = { ready: false, readyEvent: new C.Event(), errorEvent: new C.Event(), destroy: vi.fn(), isDestroyed: () => false };
            models.push(model); return model;
        });
        const state = setup({ Model: { fromGltfAsync } });
        state.viewer.canvas = { clientWidth: 100, clientHeight: 100 };
        state.viewer.scene.globe = { ellipsoid: C.Ellipsoid.WGS84 };
        state.viewer.camera.pickEllipsoid.mockReturnValue(C.Cartesian3.fromDegrees(108, 22));
        const restore = configureImportFeedback(vi.fn());
        try {
            for (const [index, start, suffix] of [[0, state.api.loadSampleDroneModel, '/glb/drone.glb'], [1, state.api.loadSamplePlayerModel, '/glb/player/UAL1_Standard.glb']] as const) {
                const importing = start();
                await vi.waitFor(() => expect(models[index]?.readyEvent.numberOfListeners).toBe(1));
                expect(state.api.loadedDataSources.value).toHaveLength(index);
                expect(fromGltfAsync.mock.calls[index]![0].url.url.endsWith(suffix)).toBe(true);
                models[index].ready = true; models[index].readyEvent.raiseEvent();
                expect((await importing).status).toBe('succeeded');
                expect(state.api.loadedDataSources.value[index].type).toBe('gltf');
                expect(state.api.loadedDataSources.value[index].sourceUrl.endsWith(suffix)).toBe(true);
                expect(models[index].errorEvent.numberOfListeners).toBe(1); // committed owner health listener
            }
        } finally { restore(); state.scope.stop(); }
    });

    it('prepares files within one batch sequentially to avoid simultaneous large SDK allocations', async () => {
        const resolvers: Array<(value: any) => void> = [];
        const load = vi.fn(() => new Promise((resolve) => { resolvers.push(resolve); }));
        const state = setup({ GeoJsonDataSource: { load } });
        const restore = configureImportFeedback(vi.fn());
        const files = ['first', 'second'].map((name) => new File([JSON.stringify({ type: 'FeatureCollection', features: [] })], `${name}.geojson`) as unknown as globalThis.File);
        try {
            const importing = state.api.loadDataFiles(files, { silent: true });
            await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(load).toHaveBeenCalledTimes(1);
            resolvers[0]!(new C.CustomDataSource());
            await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
            resolvers[1]!(new C.CustomDataSource());
            expect((await importing).counts.committed).toBe(2);
        } finally { restore(); state.scope.stop(); }
    });

    it('sample city 404 produces one terminal failure through the real UI handler', async () => {
        const error = { statusCode: 404, toString: () => 'Request has failed. Status Code: 404' };
        const state = setup({ Cesium3DTileset: { fromUrl: vi.fn().mockRejectedValue(error) } });
        const feedback = vi.fn(); const restore = configureImportFeedback(feedback);
        try {
            const handlers = createCesiumDataOpsHandlers({ dataImport: state.api, getCesium: () => C, isComponentUnmounted: () => false });
            const result = await handlers.handleImportTilesetSample({ type: 'city' });
            expect(result?.status).toBe('failed');
            expect(result?.diagnostics.some((entry: any) => entry.httpStatus === 404)).toBe(true);
            expect(feedback).toHaveBeenCalledTimes(1);
            expect(state.message.error).not.toHaveBeenCalled();
            expect(state.api.loadedDataSources.value).toEqual([]);
        } finally { restore(); state.scope.stop(); }
    });

    it('a malformed ZIP rolls back every Blob allocated before root validation', async () => {
        const state = setup(); const feedback = vi.fn(); const restore = configureImportFeedback(feedback);
        const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned');
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip(); zip.file('texture.png', new Uint8Array([1]));
        const file = new File([await zip.generateAsync({ type: 'uint8array' })], 'broken.zip') as unknown as globalThis.File;
        try {
            const result = await state.api.loadDataFiles([file], { silent: true });
            expect(result.status).toBe('failed');
            expect(create).toHaveBeenCalledTimes(1);
            expect(revoke).toHaveBeenCalledWith('blob:owned');
            expect(state.api.loadedDataSources.value).toEqual([]);
        } finally { restore(); state.scope.stop(); }
    });

    it('SHP companion grouping returns a failure receipt for file reading errors', async () => {
        const state = setup(); const restore = configureImportFeedback(vi.fn());
        const file = { name: 'missing.shp', arrayBuffer: vi.fn().mockRejectedValue(new Error('disk read failed')) } as unknown as globalThis.File;
        try {
            const result = await state.api.loadDataFiles([file], { silent: true });
            expect(result.status).toBe('failed');
            expect(result.diagnostics.some((entry) => entry.message.includes('disk read failed'))).toBe(true);
            expect(result.items).toHaveLength(1);
        } finally { restore(); state.scope.stop(); }
    });

    it('unmount cancels immediately and destroys a late SDK result before it is attached', async () => {
        let resolve!: (value: any) => void;
        const state = setup({ Cesium3DTileset: { fromUrl: () => new Promise((done) => { resolve = done; }) } });
        const restore = configureImportFeedback(vi.fn());
        const operation = state.api.loadSampleTileset();
        await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
        state.scope.stop();
        expect((await operation).status).toBe('cancelled');
        const tileset = { destroy: vi.fn(), isDestroyed: () => false };
        resolve(tileset);
        await vi.waitFor(() => expect(tileset.destroy).toHaveBeenCalledOnce());
        expect(state.viewer.scene.primitives.add).not.toHaveBeenCalled();
        expect(state.api.loadedDataSources.value).toEqual([]);
        restore();
    });

    it('switching away from Cesium cancels pending imports and cleans late SDK results', async () => {
        let resolve!: (value: any) => void;
        const state = setup({ Cesium3DTileset: { fromUrl: () => new Promise((done) => { resolve = done; }) } });
        const restore = configureImportFeedback(vi.fn());
        const operation = state.api.loadSampleTileset();
        await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
        state.active.value = false;
        expect(getActiveImportScene('cesium')).toBeNull();
        expect((await operation).status).toBe('cancelled');
        const tileset = { destroy: vi.fn(), isDestroyed: () => false };
        resolve(tileset);
        await vi.waitFor(() => expect(tileset.destroy).toHaveBeenCalledOnce());
        expect(state.viewer.scene.primitives.values).toEqual([]);
        expect(state.api.loadedDataSources.value).toEqual([]);
        state.scope.stop(); restore();
    });

    it('remote GLB 404 is observed by Model.fromGltfAsync before success or TOC publication', async () => {
        const state = setup({ Model: { fromGltfAsync: vi.fn().mockRejectedValue({ statusCode: 404 }) } });
        state.viewer.canvas = { clientWidth: 100, clientHeight: 100 };
        state.viewer.scene.globe = { ellipsoid: C.Ellipsoid.WGS84 };
        state.viewer.camera.pickEllipsoid.mockReturnValue(C.Cartesian3.fromDegrees(110, 30));
        const feedback = vi.fn(); const restore = configureImportFeedback(feedback);
        try {
            const result = await state.api.loadRemoteGlb('https://example.test/missing.glb');
            expect(result.status).toBe('failed');
            expect(result.diagnostics.some((entry) => entry.httpStatus === 404)).toBe(true);
            expect(state.api.loadedDataSources.value).toEqual([]);
            expect(state.viewer.scene.primitives.values).toEqual([]);
            expect(feedback).toHaveBeenCalledTimes(1);
        } finally { restore(); state.scope.stop(); }
    });

    it('Ion alternatives are diagnosed once when all supported asset kinds fail', async () => {
        const state = setup({ Cesium3DTileset: { fromIonAssetId: vi.fn().mockRejectedValue({ statusCode: 403 }) },
            CesiumTerrainProvider: { fromIonAssetId: vi.fn().mockRejectedValue({ statusCode: 404 }) },
            IonImageryProvider: { fromIonAssetId: vi.fn().mockRejectedValue({ statusCode: 404 }) } });
        const feedback = vi.fn(); const restore = configureImportFeedback(feedback);
        try {
            const result = await state.api.loadIonAsset('123');
            expect(result.status).toBe('failed');
            expect(result.diagnostics.some((entry) => entry.httpStatus === 403)).toBe(true);
            expect(state.api.loadedDataSources.value).toEqual([]);
            expect(feedback).toHaveBeenCalledTimes(1);
        } finally { restore(); state.scope.stop(); }
    });

    it('coordinate model failure keeps the dialog open and retries the same item with a new request', async () => {
        const model = { ready: true, destroy: vi.fn(), isDestroyed: () => false };
        const fromGltfAsync = vi.fn().mockRejectedValueOnce(new Error('temporary model failure')).mockResolvedValueOnce(model);
        const state = setup({ Model: { fromGltfAsync } });
        state.viewer.canvas = { clientWidth: 100, clientHeight: 100 };
        state.viewer.scene.globe = { ellipsoid: C.Ellipsoid.WGS84 };
        const restore = configureImportFeedback(vi.fn());
        const file = new File(['{}'], 'no-coordinates.gltf') as unknown as globalThis.File;
        try {
            const importing = state.api.loadDataFiles([file], { silent: true });
            await vi.waitFor(() => expect(state.api.pendingGltfFile.value?.requestId).toBeTruthy());
            const first = state.api.pendingGltfFile.value.requestId;
            await state.api.loadGltfWithUserCoords({ lng: 110, lat: 30, height: 20 });
            await vi.waitFor(() => expect(state.api.gltfLoadError.value).toContain('temporary model failure'));
            expect(state.api.pendingGltfFile.value).toBeTruthy();
            expect(state.api.pendingGltfFile.value.requestId).not.toBe(first);
            expect(state.api.loadedDataSources.value).toEqual([]);
            await state.api.loadGltfWithUserCoords({ lng: 110, lat: 30, height: 20 });
            const result = await importing;
            expect(result.status).toBe('succeeded');
            expect(result.items).toHaveLength(1);
            expect(state.api.pendingGltfFile.value).toBeNull();
            expect(state.api.loadedDataSources.value[0].entity).toBe(model);
        } finally { restore(); state.scope.stop(); }
    });

    it('primitive models retain visibility, opacity and terrain height control', () => {
        const model = { modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY), color: C.Color.WHITE, show: true };
        const record = { type: 'gltf', entity: model, position: { lng: 110, lat: 30, height: 20 }, modelBaseHeight: 20, modelHeightOffset: 20 };
        setRecordVisible(C, record, false);
        setRecordOpacity(C, record, 0.3);
        expect(model.show).toBe(false); expect(model.color.alpha).toBeCloseTo(0.3);
        expect(setModelHeightOffset(C, record, 80)).toBe(true);
        expect(record.modelHeightOffset).toBe(80);
        expect(C.Cartographic.fromCartesian(C.Matrix4.getTranslation(model.modelMatrix, new C.Cartesian3())).height).toBeCloseTo(80);
        expect(setModelHeightOffset(C, record, null)).toBe(true);
        expect(record.modelHeightOffset).toBe(20);
    });

    it('failure to acknowledge TOC registration rolls back an otherwise loaded source', async () => {
        const data = new C.CustomDataSource();
        const state = setup({ GeoJsonDataSource: { load: vi.fn(async () => data) } });
        state.api.setRegistrationValidator(() => { throw new Error('TOC unavailable'); });
        const restore = configureImportFeedback(vi.fn());
        const file = new File([JSON.stringify({ type: 'FeatureCollection', features: [] })], 'empty.geojson') as unknown as globalThis.File;
        try {
            const result = await state.api.loadDataFiles([file], { silent: true });
            expect(result.status).toBe('failed');
            expect(state.api.loadedDataSources.value).toEqual([]);
            expect(state.viewer.dataSources.values).toEqual([]);
            expect(listLayerHealth().some((entry) => entry.sceneId === state.api.sceneId)).toBe(false);
        } finally { restore(); state.scope.stop(); }
    });

    it('one failed file does not hide a successfully committed sibling', async () => {
        const source = new C.CustomDataSource();
        const state = setup({ GeoJsonDataSource: { load: vi.fn(async () => source) } });
        const restore = configureImportFeedback(vi.fn());
        const good = new File([JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [110, 30] }, properties: {} }] })], 'good.geojson') as unknown as globalThis.File;
        const bad = new File(['{'], 'bad.geojson') as unknown as globalThis.File;
        try {
            const result = await state.api.loadDataFiles([bad, good], { silent: true });
            expect(result.status).toBe('partial');
            expect(result.counts).toMatchObject({ failed: 1, committed: 1 });
            expect(state.api.loadedDataSources.value).toHaveLength(1);
            expect(result.layers[0].layerId).toBe(state.api.loadedDataSources.value[0].id);
            expect(listLayerHealth().some((entry) => entry.sceneId === state.api.sceneId)).toBe(true);
            state.api.removeDataSource(result.layers[0].layerId);
            expect(listLayerHealth().some((entry) => entry.sceneId === state.api.sceneId)).toBe(false);
        } finally { restore(); state.scope.stop(); }
    });

    it('a public model rendering error rejects readiness and releases all event listeners', async () => {
        const model = { ready: false, readyEvent: new C.Event(), errorEvent: new C.Event() };
        const scene = { postRender: new C.Event(), requestRender: vi.fn() };
        const waiting = waitForModelReady(model, { scene });
        const assertion = expect(waiting).rejects.toThrow('GPU upload failed');
        model.errorEvent.raiseEvent(new Error('GPU upload failed'));
        await assertion;
        expect(model.readyEvent.numberOfListeners).toBe(0);
        expect(model.errorEvent.numberOfListeners).toBe(0);
        expect(scene.postRender.numberOfListeners).toBe(0);
    });

    it('tile content failures aggregate under the committed owner and stop after removal', () => {
        const tileFailed = new C.Event();
        const dispose = observeCesiumImportHealth({ id: 'tiles', name: 'city', entity: { tileFailed } }, 'health-test');
        tileFailed.raiseEvent({ url: 'https://example.test/tile.b3dm?token=secret', message: 'Network unavailable' });
        tileFailed.raiseEvent({ url: 'https://example.test/tile2.b3dm', message: 'Network unavailable' });
        const state = listLayerHealth().find((entry) => entry.sceneId === 'health-test')!;
        expect(state.status).toBe('degraded'); expect(state.count).toBe(2);
        expect(state.lastEvent?.httpStatus).toBeUndefined();
        dispose();
        expect(tileFailed.numberOfListeners).toBe(0);
        expect(listLayerHealth().some((entry) => entry.sceneId === 'health-test')).toBe(false);
    });

    it('camera positioning failure after commit never rolls back the managed layer', async () => {
        const state = setup(); state.viewer.flyTo.mockRejectedValue(new Error('camera interrupted'));
        const restore = configureImportFeedback(vi.fn());
        try {
            const result = await executeImport({ sceneId: state.api.sceneId, engine: 'cesium', source: { kind: 'test' }, displayName: 'camera' }, async (context) => {
                const owned = createCesiumImportResources(context, state.viewer, C);
                const primitive = { destroy: vi.fn() };
                owned.getViewer().scene.primitives.add(primitive);
                await owned.getViewer().flyTo(primitive);
                context.commit({ sceneId: state.api.sceneId, engine: 'cesium', layerId: 'committed', tocNodeId: 'cesium:committed' });
                await owned.afterCommit();
            });
            expect(result.status).toBe('succeeded');
            expect(result.diagnostics.some((entry) => entry.severity === 'warning' && entry.message.includes('camera interrupted'))).toBe(true);
            expect(state.viewer.scene.primitives.values).toHaveLength(1);
        } finally { restore(); state.scope.stop(); }
    });

    it('defers Blender-style flyToBoundingSphere framing until after commit (camera never moves before commit)', async () => {
        const state = setup(); const restore = configureImportFeedback(vi.fn());
        try {
            const result = await executeImport({ sceneId: state.api.sceneId, engine: 'cesium', source: { kind: 'test' }, displayName: 'framing' }, async (context) => {
                const owned = createCesiumImportResources(context, state.viewer, C);
                const sphere = { center: { x: 1, y: 1, z: 1 }, radius: 50 };
                await owned.getViewer().camera.flyToBoundingSphere(sphere, { duration: 1.2 });
                // 提交前不得触发任何相机动作
                expect(state.viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
                context.commit({ sceneId: state.api.sceneId, engine: 'cesium', layerId: 'framed', tocNodeId: 'cesium:framed' });
                expect(state.viewer.camera.flyToBoundingSphere).not.toHaveBeenCalled();
                await owned.afterCommit();
                expect(state.viewer.camera.flyToBoundingSphere).toHaveBeenCalledWith(sphere, { duration: 1.2 });
            });
            expect(result.status).toBe('succeeded');
        } finally { restore(); state.scope.stop(); }
    });

    it('coordinate input uses the originating request and retains the wait after invalid submission', async () => {
        const state = setup(); const restore = configureImportFeedback(vi.fn());
        try {
            const task = startImport({ sceneId: state.api.sceneId, engine: 'cesium', source: { kind: 'test' }, displayName: 'coordinates' }, async (context) => {
                const coords = await context.waitForInput<{ lng: number }>({ itemId: 'model-a', requestId: 'coordinates-a', validate: (value: any) => Number.isFinite(value?.lng) ? undefined : 'invalid longitude' });
                expect(coords.lng).toBe(110);
                context.commit({ sceneId: state.api.sceneId, engine: 'cesium', layerId: 'model-a', tocNodeId: 'cesium:model-a' });
            });
            await vi.waitFor(() => expect(task.pendingInputs()).toHaveLength(1));
            await expect(task.submitInput({ itemId: 'model-b', requestId: 'coordinates-a', value: { lng: 110 } })).rejects.toThrow();
            await expect(task.submitInput({ itemId: 'model-a', requestId: 'coordinates-a', value: {} })).rejects.toThrow();
            expect(task.pendingInputs()).toHaveLength(1);
            await task.submitInput({ itemId: 'model-a', requestId: 'coordinates-a', value: { lng: 110 } });
            expect((await task.result).status).toBe('succeeded');
        } finally { restore(); state.scope.stop(); }
    });

    it('direct shared upload source uses the mounted Cesium port without nested tasks', async () => {
        const state = setup(); const feedback = vi.fn(); const restore = configureImportFeedback(feedback);
        try {
            const result = await executeImport({ engine: 'cesium', sceneId: state.api.sceneId, displayName: 'bad file',
                source: { kind: 'upload', payload: { resources: [new File(['bad'], 'bad.unknown')] } } });
            expect(result.status).toBe('failed');
            expect(feedback).toHaveBeenCalledTimes(1);
        } finally { restore(); state.scope.stop(); }
    });
});
