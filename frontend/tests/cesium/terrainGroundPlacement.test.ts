import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { effectScope, nextTick } from 'vue';
import { loadGeoJSON } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';
import { useCesiumDataImport } from '../../src/domains/cesium/composables/dataImport/useCesiumDataImport';
import { createVectorGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy';
import { reapplyAllOnTerrainChange } from '../../src/domains/cesium/composables/terrain/groundPlacementService';
import { clearPendingGroundFits, pendingGroundFitCount } from '../../src/domains/cesium/composables/terrain/terrainReadiness';
import { clampEntityToGround } from '../../src/domains/cesium/composables/terrain/terrainClampService';
import { buildVerticalTranslation, fitTilesetToTerrain, getOriginalTilesetMatrix, refitTilesetToTerrain } from '../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit';
import { createTilesetGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/tilesetGroundStrategy';

const time = C.JulianDate.fromIso8601('2026-12-14T00:00:00Z');
const ring = () => C.Cartesian3.fromDegreesArray([110, 30, 110.001, 30, 110.001, 30.001]);
afterEach(() => { clearPendingGroundFits(); vi.restoreAllMocks(); });

/** 实际 SDK updater 消费的最小场景：地形高度通过原生事件更新。 */
function terrainScene(initialHeight = 0) {
    let height = initialHeight;
    const terrainProviderChanged = new C.Event();
    return {
        scene: {
            globe: {}, ellipsoid: C.Ellipsoid.WGS84,
            frameState: { context: { depthTexture: true } }, context: { stencilBuffer: true },
            terrainProviderChanged, morphComplete: new C.Event(),
            getHeight: () => height, updateHeight: () => () => {}, requestRender: vi.fn(),
        },
        setHeight(value: number) { height = value; terrainProviderChanged.raiseEvent(); },
    };
}

describe('terrain ground placement', () => {
    it('GeoJSON building height follows the terrain as one volume across terrain changes', async () => {
        const data = new C.CustomDataSource();
        const building = data.entities.add({ polygon: { hierarchy: ring() }, properties: { height_m: 36 } });
        const state = terrainScene();
        const viewer = { scene: state.scene, terrainProvider: new C.EllipsoidTerrainProvider(),
            dataSources: { add: vi.fn(async (source) => source) } };
        const namespace = { ...C, GeoJsonDataSource: { load: vi.fn(async () => data) } };
        const file = { name: 'building.geojson', text: async () => JSON.stringify({ type: 'FeatureCollection', features: [
            { type: 'Feature', properties: { height_m: 36 }, geometry: { type: 'Polygon', coordinates: [[[110, 30], [110.001, 30], [110.001, 30.001], [110, 30]]] } },
        ] }) } as File;
        await loadGeoJSON({ file, silent: true, getCesium: () => namespace, getViewer: () => viewer,
            loadedDataSources: { value: [] }, nextId: { current: 0 } });

        const updater = new C.PolygonGeometryUpdater(building, state.scene as unknown as C.Scene);
        try {
            for (const terrainHeight of [0, 250, 580, 0]) {
                state.setHeight(terrainHeight);
                const instance = updater.createFillGeometryInstance(time);
                // ALL 将两端一起抬升；仅给基面 CLAMP 会退化成 TOP 并把楼高倒置。
                expect((instance.geometry as unknown as { _offsetAttribute: number })._offsetAttribute).toBe(C.GeometryOffsetAttribute.ALL);
                const offset = instance.attributes.offset.value as Float32Array;
                expect(Math.hypot(...offset)).toBeCloseTo(terrainHeight, 3);
                expect(building.polygon?.height?.getValue(time)).toBe(0);
                expect(building.polygon?.extrudedHeight?.getValue(time)).toBe(36);
            }
        } finally { updater.destroy(); }
    });

    it('fitting a layer retains building heights while roads and lakes use native ground primitives', async () => {
        const data = new C.CustomDataSource();
        const building = data.entities.add({ polygon: { hierarchy: ring(), height: 0, extrudedHeight: 42 } });
        const road = data.entities.add({ polyline: { positions: ring(), clampToGround: false } });
        const lake = data.entities.add({ polygon: { hierarchy: ring(), height: 100, perPositionHeight: true } });
        const scene = terrainScene(330).scene;
        const viewer = { terrainProvider: {}, scene };
        const strategy = createVectorGroundStrategy();
        for (let round = 0; round < 2; round++) {
            expect((await strategy.fit({ record: { entity: data }, viewer, Cesium: C })).ok).toBe(true);
            expect(building.polygon?.height?.getValue(time)).toBe(0);
            expect(building.polygon?.extrudedHeight?.getValue(time)).toBe(42);
            expect(building.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
            expect(building.polygon?.extrudedHeightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
            expect(road.polyline?.clampToGround?.getValue(time)).toBe(true);
            const lakeUpdater = new C.PolygonGeometryUpdater(lake, scene as unknown as C.Scene);
            expect(lakeUpdater.onTerrain).toBe(true);
            lakeUpdater.destroy();
        }
        strategy.reset({ record: { entity: data }, viewer, Cesium: C });
        expect(building.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.NONE);
        expect(building.polygon?.extrudedHeightReference?.getValue(time)).toBe(C.HeightReference.NONE);
    });

    it('corridors and rectangles use height references and dynamic extrusion is preserved', () => {
        const entity = new C.Entity({ corridor: { height: 50 }, rectangle: { height: 75 } });
        clampEntityToGround(C, entity);
        for (const area of [entity.corridor!, entity.rectangle!]) {
            expect(area.height).toBeUndefined();
            expect(area.heightReference?.getValue(time)).toBe(C.HeightReference.CLAMP_TO_GROUND);
            expect((area as unknown as { clampToGround?: unknown }).clampToGround).toBeUndefined();
        }
        const dynamicHeight = new C.CallbackProperty(() => undefined, false);
        const animated = new C.Entity({ polygon: { height: 18, perPositionHeight: true, extrudedHeight: dynamicHeight } });
        clampEntityToGround(C, animated);
        expect(animated.polygon?.perPositionHeight?.getValue(time)).toBe(true);
        expect(animated.polygon?.extrudedHeight).toBe(dynamicHeight);
        expect(animated.polygon?.height?.getValue(time)).toBe(18);
    });

    it('external records install a terrain listener and are fitted when terrain is enabled', async () => {
        const scope = effectScope();
        const scene = terrainScene().scene;
        const viewer = { terrainProvider: new C.EllipsoidTerrainProvider() as unknown, scene };
        const message = { info: vi.fn(), warning: vi.fn() };
        const dataImport = scope.run(() => useCesiumDataImport({ getCesium: () => C, getViewer: () => viewer, message }))!;
        const data = new C.CustomDataSource();
        const building = data.entities.add({ polygon: { hierarchy: ring(), height: 0, extrudedHeight: 32 } });
        try {
            dataImport.registerExternalDataSource({ type: 'geojson', name: 'external', entity: data });
            await nextTick();
            expect(scene.terrainProviderChanged.numberOfListeners).toBe(1);
            expect(pendingGroundFitCount()).toBe(1);
            viewer.terrainProvider = {};
            scene.terrainProviderChanged.raiseEvent();
            await vi.waitFor(() => expect(building.polygon?.extrudedHeightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND));
            await vi.waitFor(() => expect(pendingGroundFitCount()).toBe(0));
        } finally { scope.stop(); }
        expect(scene.terrainProviderChanged.numberOfListeners).toBe(0);
    });

    it('turning terrain off removes the previous tileset translation and clears stale height state', async () => {
        const tileset = { modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY) };
        getOriginalTilesetMatrix(tileset, C);
        tileset.modelMatrix = C.Matrix4.fromTranslation(new C.Cartesian3(20, 30, 40));
        const record = { id: 'tiles', type: '3dtiles', entity: { name: 'composite-provider' }, tileset,
            tilesetGeo: { bottomH: 16, initialBaseHeight: 216 }, currentBaseHeight: 216,
            terrainFitSamples: [{ lonRad: 0, latRad: 0, baseH: 16 }], terrainElevation: { min: 200 }, fitResidual: {} };
        const summary = await reapplyAllOnTerrainChange({ records: [record], Cesium: C,
            viewer: { terrainProvider: new C.EllipsoidTerrainProvider(), scene: { requestRender: vi.fn() } } });
        expect(summary.fitted).toBe(1);
        expect(tileset.modelMatrix).toEqual(C.Matrix4.IDENTITY);
        expect(record.currentBaseHeight).toBe(16);
        expect(record.terrainElevation).toBeUndefined();
    });

    it('terrain samples from a previous provider cannot overwrite a later terrain-off reset', async () => {
        let finishSample!: (value: C.Cartographic[]) => void;
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(() => new Promise<C.Cartographic[]>((resolve) => { finishSample = resolve; })) };
        const viewer = { terrainProvider: { availability: {} } as unknown, scene: { requestRender: vi.fn() } };
        const tileset = { modelMatrix: C.Matrix4.IDENTITY,
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110, 30, 16), 10) };
        const record = { tilesetGeo: { bottomH: 16, initialBaseHeight: 16 }, currentBaseHeight: 16,
            terrainFitSamples: [{ lonRad: C.Math.toRadians(110), latRad: C.Math.toRadians(30), baseH: 16 }] };
        const stale = refitTilesetToTerrain({ tileset, record, viewer, Cesium: namespace });
        await vi.waitFor(() => expect(namespace.sampleTerrainMostDetailed).toHaveBeenCalled());
        viewer.terrainProvider = new C.EllipsoidTerrainProvider();
        expect(await refitTilesetToTerrain({ tileset, record, viewer, Cesium: namespace })).toBe(true);
        finishSample([C.Cartographic.fromDegrees(110, 30, 350)]);
        expect(await stale).toBe(false);
        expect(tileset.modelMatrix).toEqual(C.Matrix4.IDENTITY);
        expect(record.currentBaseHeight).toBe(16);
    });

    it('terrain fitting composes with a nonidentity source transform and terrain-off/reset restore it', async () => {
        const original = C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationZ(.2), new C.Cartesian3(20, 30, 40));
        const tileset = { modelMatrix: C.Matrix4.clone(original),
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110, 30, 16), 10) };
        const viewer = { terrainProvider: new C.EllipsoidTerrainProvider() as unknown, scene: { requestRender: vi.fn() } };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async () => [C.Cartographic.fromDegrees(110, 30, 350)]) };
        const fit = await fitTilesetToTerrain({ tileset, viewer, Cesium: namespace, rootJson: {
            root: { boundingVolume: { region: [C.Math.toRadians(110), C.Math.toRadians(30), C.Math.toRadians(110.001), C.Math.toRadians(30.001), 16, 42] } },
        } });
        const record = { entity: { name: 'I3S' }, tileset, tilesetGeo: fit.tilesetGeo,
            terrainFitSamples: fit.baseSamples, currentBaseHeight: fit.currentBaseHeight };
        viewer.terrainProvider = { availability: {} };
        expect(await refitTilesetToTerrain({ record, tileset, viewer, Cesium: namespace })).toBe(true);
        const expected = C.Matrix4.multiply(buildVerticalTranslation(C, tileset.boundingSphere.center, 334), original, new C.Matrix4());
        expect(C.Matrix4.equalsEpsilon(tileset.modelMatrix, expected, 1e-9)).toBe(true);

        viewer.terrainProvider = new C.EllipsoidTerrainProvider();
        expect(await refitTilesetToTerrain({ record, tileset, viewer, Cesium: namespace })).toBe(true);
        expect(tileset.modelMatrix).toEqual(original);
        tileset.modelMatrix = expected;
        createTilesetGroundStrategy().reset({ record, viewer, Cesium: namespace });
        expect(tileset.modelMatrix).toEqual(original);
    });

    it('externally registered tilesets preserve their source matrix without an initial import fit', async () => {
        const original = C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationZ(.3), new C.Cartesian3(50, 60, 70));
        const tileset = { modelMatrix: C.Matrix4.clone(original),
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110, 30, 16), 10) };
        const record = { entity: tileset, tilesetGeo: { bottomH: 16, initialBaseHeight: 16 },
            terrainFitSamples: [{ lonRad: C.Math.toRadians(110), latRad: C.Math.toRadians(30), baseH: 16 }], currentBaseHeight: 16 };
        const viewer = { terrainProvider: { availability: {} }, scene: { requestRender: vi.fn() } };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async () => [C.Cartographic.fromDegrees(110, 30, 216)]) };
        expect(await refitTilesetToTerrain({ record, tileset, viewer, Cesium: namespace })).toBe(true);
        const expected = C.Matrix4.multiply(buildVerticalTranslation(C, tileset.boundingSphere.center, 200), original, new C.Matrix4());
        expect(C.Matrix4.equalsEpsilon(tileset.modelMatrix, expected, 1e-9)).toBe(true);
        createTilesetGroundStrategy().reset({ record, viewer, Cesium: namespace });
        expect(tileset.modelMatrix).toEqual(original);

        const untouched = { modelMatrix: C.Matrix4.clone(original) };
        createTilesetGroundStrategy().reset({ record: { entity: untouched }, viewer, Cesium: namespace });
        expect(untouched.modelMatrix).toEqual(original);
    });
});
