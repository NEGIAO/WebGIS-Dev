import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { effectScope, nextTick } from 'vue';
import {
    ABNORMAL_ZERO_HEIGHT_EPSILON,
    evaluateImportTerrainFallback,
    readImportHeightMeters,
} from '../../src/domains/cesium/composables/terrain/importTerrainFallback';
import { clearPendingGroundFits } from '../../src/domains/cesium/composables/terrain/terrainReadiness';
import { useCesiumDataImport } from '../../src/domains/cesium/composables/dataImport/useCesiumDataImport';

afterEach(() => { clearPendingGroundFits(); vi.restoreAllMocks(); });

const ring = () => C.Cartesian3.fromDegreesArray([110, 30, 110.001, 30, 110.001, 30.001]);

function terrainScene() {
    return {
        globe: {},
        ellipsoid: C.Ellipsoid.WGS84,
        terrainProviderChanged: new C.Event(),
        morphComplete: new C.Event(),
        getHeight: () => 350,
        updateHeight: () => () => {},
        requestRender: vi.fn(),
    };
}

function setupImport(disableTerrain: () => boolean, provider: any = {}) {
    const scope = effectScope();
    const viewer: any = { terrainProvider: provider, scene: terrainScene() };
    const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
    const dataImport = scope.run(() => useCesiumDataImport({
        getCesium: () => C,
        getViewer: () => viewer,
        message,
        disableTerrain,
    }))!;
    return { scope, viewer, message, dataImport };
}

const flushImport = async () => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('import terrain fallback verdict', () => {
    it('treats failed ground placement reasons as fallback', () => {
        for (const reason of [
            'sample-failed', 'no-handle', 'no-adapter', 'terrain-relief',
            'insufficient-region-samples', 'insufficient-terrain-samples', 'offset-out-of-range',
        ]) {
            expect(evaluateImportTerrainFallback({ id: 't', type: '3dtiles' }, { ok: false, reason }))
                .toMatchObject({ disableTerrain: true, reason: 'ground-failed' });
        }
    });

    it('ignores benign skip reasons, unsupported types and stale results', () => {
        for (const reason of ['unsupported', 'terrain-off', 'deferred', 'georeferenced']) {
            expect(evaluateImportTerrainFallback({ id: 'x', type: 'tif' }, { ok: false, reason }).disableTerrain)
                .toBe(false);
        }
        expect(evaluateImportTerrainFallback({ id: 't', type: '3dtiles', currentBaseHeight: 120 },
            { ok: false, reason: 'georeferenced' }).disableTerrain).toBe(false);
        expect(evaluateImportTerrainFallback({ id: 't', type: '3dtiles', currentBaseHeight: 0 },
            { ok: false, reason: 'stale-operation' }).disableTerrain).toBe(false);
        expect(evaluateImportTerrainFallback({ id: 'tif', type: 'tif' }, undefined).disableTerrain).toBe(false);
        expect(evaluateImportTerrainFallback({ id: 't', type: '3dtiles' }, undefined))
            .toMatchObject({ disableTerrain: true, reason: 'ground-failed' });
    });

    it('detects abnormal zero height for 3D Tiles including georeferenced output', () => {
        expect(readImportHeightMeters({ type: '3dtiles', currentBaseHeight: 0 })).toBe(0);
        expect(readImportHeightMeters({ type: '3dtiles', tilesetGeo: { bottomH: 12 } })).toBe(12);
        expect(readImportHeightMeters({ type: 'gltf', modelHeightOffset: 0 })).toBeNull();

        expect(evaluateImportTerrainFallback(
            { id: 'g', type: '3dtiles', georeferenced: true, currentBaseHeight: 0 },
            { ok: false, reason: 'georeferenced' },
        )).toMatchObject({ disableTerrain: true, reason: 'zero-height' });
        expect(evaluateImportTerrainFallback(
            { id: 'g', type: '3dtiles', currentBaseHeight: ABNORMAL_ZERO_HEIGHT_EPSILON / 2 },
            { ok: true, reason: 'ok' },
        )).toMatchObject({ disableTerrain: true, reason: 'zero-height' });
        expect(evaluateImportTerrainFallback(
            { id: 'g', type: '3dtiles', currentBaseHeight: 350 },
            { ok: true, reason: 'ok' },
        ).disableTerrain).toBe(false);
    });

    it('detects vector imports that clamped zero entities and keeps normal model offsets', () => {
        expect(evaluateImportTerrainFallback({ id: 'v', type: 'geojson' },
            { ok: true, reason: 'ok', detail: { clamped: 0, total: 12 } }))
            .toMatchObject({ disableTerrain: true, reason: 'ground-failed' });
        expect(evaluateImportTerrainFallback({ id: 'v', type: 'geojson' },
            { ok: true, reason: 'ok', detail: { clamped: 12, total: 12 } }).disableTerrain).toBe(false);
        // 全部是时间动态实体（CZML 轨迹等）时本来就不贴地，不触发降级
        expect(evaluateImportTerrainFallback({ id: 'v', type: 'czml' },
            { ok: true, reason: 'ok', detail: { clamped: 0, total: 2, dynamic: 2 } }).disableTerrain).toBe(false);
        // 逐顶点贴合成功时基座高度保持 0 属于合法结果
        expect(evaluateImportTerrainFallback(
            { id: 't', type: '3dtiles', currentBaseHeight: 0, fitResidual: { conform: { mode: 'conform' } } },
            { ok: true, reason: 'ok' },
        ).disableTerrain).toBe(false);
        // glTF 的 offset 0 是 CLAMP_TO_GROUND 正常语义，不触发降级
        expect(evaluateImportTerrainFallback({ id: 'm', type: 'gltf', modelHeightOffset: 0 },
            { ok: true, reason: 'ok', detail: { offset: 0 } }).disableTerrain).toBe(false);
        // 导入期已拉伸/已贴地时 clamped=0 但 grounded>0，不得误判贴地失败关闭地形
        expect(evaluateImportTerrainFallback({ id: 'b', type: 'geojson' },
            { ok: true, reason: 'ok', detail: { clamped: 0, grounded: 8, total: 8 } }).disableTerrain).toBe(false);
        // grounded 显式为 0 时仍判定为贴地失败
        expect(evaluateImportTerrainFallback({ id: 'b2', type: 'geojson' },
            { ok: true, reason: 'ok', detail: { clamped: 0, grounded: 0, total: 3 } }))
            .toMatchObject({ disableTerrain: true, reason: 'ground-failed' });
    });

    it('keeps terrain enabled when a building GeoJSON with height_m is already extruded before import watch runs', async () => {
        const { loadGeoJSON } = await import('../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader');
        const disableTerrain = vi.fn(() => true);
        const { scope, message, dataImport } = setupImport(disableTerrain);
        const data = new C.CustomDataSource();
        data.entities.add({
            polygon: { hierarchy: ring() },
            properties: { height_m: 36 },
        });
        const namespace = { ...C, GeoJsonDataSource: { load: vi.fn(async () => data) } };
        const viewer: any = {
            terrainProvider: {},
            scene: terrainScene(),
            dataSources: { add: vi.fn(async (source) => source), contains: () => true },
        };
        const file = {
            name: 'campus-buildings.geojson',
            size: 256,
            text: async () => JSON.stringify({
                type: 'FeatureCollection',
                features: [{
                    type: 'Feature',
                    properties: { height_m: 36 },
                    geometry: { type: 'Polygon', coordinates: [[[110, 30], [110.001, 30], [110.001, 30.001], [110, 30]]] },
                }],
            }),
        } as File;
        try {
            await loadGeoJSON({
                file,
                silent: true,
                getCesium: () => namespace,
                getViewer: () => viewer,
                loadedDataSources: dataImport.loadedDataSources,
                nextId: { current: 0 },
            });
            await flushImport();
            expect(disableTerrain).not.toHaveBeenCalled();
            expect(message.warning).not.toHaveBeenCalled();
        } finally {
            scope.stop();
        }
    });
});

describe('import terrain fallback integration', () => {
    it('disables terrain and shows a visible warning when a georeferenced tileset imports at height 0', async () => {
        const disableTerrain = vi.fn(() => true);
        const { scope, message, dataImport } = setupImport(disableTerrain);
        try {
            dataImport.loadedDataSources.value = [{
                id: 'tileset_zero',
                name: '零高程回注',
                type: '3dtiles',
                georeferenced: true,
                entity: { boundingSphere: { center: C.Cartesian3.fromDegrees(110, 30, 0) } },
                currentBaseHeight: 0,
                tilesetGeo: { bottomH: 0, initialBaseHeight: 0 },
                terrainFitSamples: [],
            }];
            await vi.waitFor(() => expect(disableTerrain).toHaveBeenCalledTimes(1));
            expect(message.warning).toHaveBeenCalledTimes(1);
            expect(message.warning.mock.calls[0][0]).toContain('高度异常为 0 m');
            expect(message.warning.mock.calls[0][1]).toMatchObject({ closable: true });
        } finally {
            scope.stop();
        }
    });

    it('disables terrain when a vector import clamps no entity', async () => {
        const disableTerrain = vi.fn(() => true);
        const { scope, message, dataImport } = setupImport(disableTerrain);
        const data = new C.CustomDataSource();
        // 静态 box 实体不在 clampEntityToGround 覆盖范围内：total=1 且 clamped=0（非动态实体）
        data.entities.add({
            position: C.Cartesian3.fromDegrees(110, 30, 20),
            box: { dimensions: new C.Cartesian3(10, 10, 10) },
        });
        try {
            dataImport.registerExternalDataSource({ name: '静态盒子', type: 'geojson', entity: data });
            await vi.waitFor(() => expect(disableTerrain).toHaveBeenCalledTimes(1));
            expect(message.warning).toHaveBeenCalledTimes(1);
            expect(message.warning.mock.calls[0][0]).toContain('贴地失败');
        } finally {
            scope.stop();
        }
    });

    it('keeps terrain when a vector import only contains dynamic entities', async () => {
        const disableTerrain = vi.fn(() => true);
        const { scope, message, dataImport } = setupImport(disableTerrain);
        const data = new C.CustomDataSource();
        data.entities.add({
            position: new C.CallbackPositionProperty(() => C.Cartesian3.fromDegrees(110, 30, 20), false),
            point: {},
        });
        try {
            dataImport.registerExternalDataSource({ name: '动态轨迹', type: 'czml', entity: data });
            await flushImport();
            expect(disableTerrain).not.toHaveBeenCalled();
            expect(message.warning).not.toHaveBeenCalled();
        } finally {
            scope.stop();
        }
    });

    it('keeps terrain for normal vector imports and when terrain is already ellipsoid', async () => {
        const disableTerrain = vi.fn(() => true);
        const normal = setupImport(disableTerrain);
        const data = new C.CustomDataSource();
        data.entities.add({ polygon: { hierarchy: ring(), height: 0, extrudedHeight: 30 } });
        try {
            normal.dataImport.registerExternalDataSource({ name: '正常建筑', type: 'geojson', entity: data });
            await flushImport();
            expect(disableTerrain).not.toHaveBeenCalled();
            expect(normal.message.warning).not.toHaveBeenCalled();
        } finally {
            normal.scope.stop();
        }

        const ellipsoid = setupImport(disableTerrain, new C.EllipsoidTerrainProvider());
        try {
            ellipsoid.dataImport.loadedDataSources.value = [{
                id: 'tileset_zero_ellipsoid',
                name: '椭球零高程',
                type: '3dtiles',
                georeferenced: true,
                entity: { boundingSphere: { center: C.Cartesian3.fromDegrees(110, 30, 0) } },
                currentBaseHeight: 0,
            }];
            await flushImport();
            expect(disableTerrain).not.toHaveBeenCalled();
            expect(ellipsoid.message.warning).not.toHaveBeenCalled();
        } finally {
            ellipsoid.scope.stop();
        }
    });
});
