import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { effectScope, nextTick } from 'vue';
import { loadGeoJSON } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';
import { useCesiumDataImport } from '../../src/domains/cesium/composables/dataImport/useCesiumDataImport';
import { createVectorGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy';
import { applyOnImport, reapplyAllOnTerrainChange } from '../../src/domains/cesium/composables/terrain/groundPlacementService';
import { clearPendingGroundFits, pendingGroundFitCount } from '../../src/domains/cesium/composables/terrain/terrainReadiness';
import { clampEntityToGround } from '../../src/domains/cesium/composables/terrain/terrainClampService';
import { VECTOR_SOURCE_LOAD_OPTIONS } from '../../src/domains/cesium/composables/terrain/groundPlacementCapabilities';
import { buildVerticalTranslation, fitTilesetToTerrain, getOriginalTilesetMatrix, refitTilesetToTerrain } from '../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetTerrainFit';
import { createTilesetGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/tilesetGroundStrategy';
import { createDataSourceOps } from '../../src/domains/cesium/composables/dataImport/dataSourceOps';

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
    it('does not replace ConstantProperty objects or emit geometry changes when fitting twice', async () => {
        const data = new C.CustomDataSource();
        const entity = data.entities.add({
            position: C.Cartesian3.fromDegrees(110, 30, 90), point: {}, model: {},
            polyline: { positions: ring(), clampToGround: false }, polygon: { hierarchy: ring(), height: 40 },
        });
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene: terrainScene().scene }, Cesium: C };
        await strategy.fit(ctx);
        const pointReference = entity.point!.heightReference;
        const clamp = entity.polyline!.clampToGround;
        const perPosition = entity.polygon!.perPositionHeight;
        const changed = vi.fn();
        const off = entity.definitionChanged.addEventListener(changed);
        try {
            expect((await strategy.fit(ctx)).detail.clamped).toBe(0);
            expect(changed).not.toHaveBeenCalled();
            expect(entity.point!.heightReference).toBe(pointReference);
            expect(entity.polyline!.clampToGround).toBe(clamp);
            expect(entity.polygon!.perPositionHeight).toBe(perPosition);
        } finally { off(); }
    });

    it('restores both height references on extruded corridor, rectangle and ellipse graphics', async () => {
        const data = new C.CustomDataSource();
        const original = new C.ConstantProperty(C.HeightReference.NONE);
        const entity = data.entities.add({ corridor: { height: 80, extrudedHeight: 120 },
            rectangle: { height: 30, extrudedHeight: 50, extrudedHeightReference: original },
            ellipse: { height: 70, extrudedHeight: 90 } });
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene: terrainScene().scene }, Cesium: C };
        await strategy.fit(ctx);
        expect(entity.corridor!.extrudedHeightReference!.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        await strategy.reset(ctx);
        expect(entity.corridor!.heightReference).toBeUndefined();
        expect(entity.corridor!.extrudedHeightReference).toBeUndefined();
        expect(entity.ellipse!.extrudedHeightReference).toBeUndefined();
        expect(entity.rectangle!.extrudedHeightReference).toBe(original);
    });

    it.each(['reset', 'manual-height'] as const)('does not let late tileset samples undo a newer %s action', async (action) => {
        let finishSample!: (value: C.Cartographic[]) => void;
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(() => new Promise<C.Cartographic[]>((resolve) => { finishSample = resolve; })) };
        const viewer = { terrainProvider: { availability: {} }, scene: { requestRender: vi.fn() } };
        const tileset = { modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110, 30, 16), 10) };
        const record = { id: 'pending-tiles', type: '3dtiles', entity: tileset,
            tilesetGeo: { bottomH: 16, initialBaseHeight: 16 }, currentBaseHeight: 16,
            terrainFitSamples: [{ lonRad: C.Math.toRadians(110), latRad: C.Math.toRadians(30), baseH: 16 }] };
        const pending = refitTilesetToTerrain({ record, tileset, viewer, Cesium: namespace });
        await vi.waitFor(() => expect(namespace.sampleTerrainMostDetailed).toHaveBeenCalled());
        if (action === 'reset') {
            createTilesetGroundStrategy().reset({ record, viewer, Cesium: namespace });
        } else {
            createDataSourceOps({ getCesium: () => namespace, getViewer: () => viewer,
                loadedDataSources: { value: [record] }, nextId: { current: 0 }, loaderCtx: () => ({}), message: {} })
                .setTilesetHeight(record.id, 46);
        }
        const expectedMatrix = C.Matrix4.clone(tileset.modelMatrix);
        const expectedHeight = record.currentBaseHeight;
        finishSample([C.Cartographic.fromDegrees(110, 30, 350)]);
        expect(await pending).toBe(false);
        expect(tileset.modelMatrix).toEqual(expectedMatrix);
        expect(record.currentBaseHeight).toBe(expectedHeight);
    });

    it('restores terrain-off tilesets without requiring cached base samples', async () => {
        const original = C.Matrix4.fromTranslation(new C.Cartesian3(1, 2, 3));
        const tileset = { modelMatrix: C.Matrix4.clone(original) };
        getOriginalTilesetMatrix(tileset, C);
        tileset.modelMatrix = C.Matrix4.fromTranslation(new C.Cartesian3(20, 30, 40));
        const record = { type: '3dtiles', entity: tileset };
        const result = await reapplyAllOnTerrainChange({ records: [record], Cesium: C,
            viewer: { terrainProvider: new C.EllipsoidTerrainProvider(), scene: { requestRender: vi.fn() } } });
        expect(result.fitted).toBe(1);
        expect(tileset.modelMatrix).toEqual(original);
    });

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
        await strategy.reset({ record: { entity: data }, viewer, Cesium: C });
        expect(building.polygon?.heightReference).toBeUndefined();
        expect(building.polygon?.extrudedHeightReference).toBeUndefined();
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

    it('restores source Property identity, missing fields and Cartesian height after repeated terrain fits', async () => {
        const data = new C.CustomDataSource();
        const height = new C.ConstantProperty(72);
        const perPositionHeight = new C.ConstantProperty(true);
        const heightReference = new C.ConstantProperty(C.HeightReference.NONE);
        const polygon = data.entities.add({ polygon: { hierarchy: ring(), height, perPositionHeight, heightReference } });
        const pointReference = new C.ConstantProperty(C.HeightReference.RELATIVE_TO_GROUND);
        const point = data.entities.add({ position: C.Cartesian3.fromDegrees(110, 30, 95), point: { heightReference: pointReference } });
        const originalPosition = point.position;
        const polylineClamp = new C.ConstantProperty(false);
        const polyline = data.entities.add({ polyline: { positions: ring(), clampToGround: polylineClamp } });
        const defaultPolygon = data.entities.add({ polygon: { hierarchy: ring() } });
        const viewer = { terrainProvider: {}, scene: terrainScene().scene };
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer, Cesium: C };
        await strategy.fit(ctx);
        expect(polygon.polygon?.height).toBeUndefined();
        expect(polygon.polygon?.perPositionHeight?.getValue(time)).toBe(false);
        await strategy.fit(ctx);
        await strategy.reset(ctx);
        expect(polygon.polygon?.height).toBe(height);
        expect(polygon.polygon?.perPositionHeight).toBe(perPositionHeight);
        expect(polygon.polygon?.heightReference).toBe(heightReference);
        expect(point.point?.heightReference).toBe(pointReference);
        expect(point.position).toBe(originalPosition);
        expect(polyline.polyline?.clampToGround).toBe(polylineClamp);
        expect(defaultPolygon.polygon?.height).toBeUndefined();
        expect(defaultPolygon.polygon?.perPositionHeight).toBeUndefined();
        expect(C.Cartographic.fromCartesian(point.position!.getValue(time)!).height).toBeCloseTo(95, 3);
    });

    it('parses GeoJSON without destructive clamp and restores original 3D coordinates after terrain fitting', async () => {
        const payload = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: {
            type: 'Polygon', coordinates: [[[110, 30, 80], [110.001, 30, 82], [110.001, 30.001, 84], [110, 30, 80]]],
        } }] };
        expect(VECTOR_SOURCE_LOAD_OPTIONS.clampToGround).toBe(false);
        const data = await C.GeoJsonDataSource.load(payload, VECTOR_SOURCE_LOAD_OPTIONS);
        const polygon = data.entities.values[0].polygon!;
        const sourcePerPosition = polygon.perPositionHeight;
        const sourceHierarchy = polygon.hierarchy;
        const before = polygon.hierarchy!.getValue(time).positions.map((position) => C.Cartographic.fromCartesian(position).height);
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene: terrainScene().scene }, Cesium: C };

        await strategy.fit(ctx);
        expect(polygon.perPositionHeight?.getValue(time)).toBe(false);
        await strategy.reset(ctx);
        expect(polygon.perPositionHeight).toBe(sourcePerPosition);
        expect(polygon.hierarchy).toBe(sourceHierarchy);
        const after = polygon.hierarchy!.getValue(time).positions.map((position) => C.Cartographic.fromCartesian(position).height);
        expect(after).toEqual(before);
    });

    it('preserves dynamic placement Property objects without evaluating them into static values', async () => {
        const data = new C.CustomDataSource();
        const height = new C.CallbackProperty(() => 140, false);
        const polygon = data.entities.add({ polygon: { hierarchy: ring(), height } });
        const position = new C.CallbackPositionProperty(() => C.Cartesian3.fromDegrees(110, 30, 120), false);
        const point = data.entities.add({ position, point: { heightReference: C.HeightReference.NONE } });
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene: terrainScene().scene }, Cesium: C };
        await strategy.fit(ctx);
        await strategy.reset(ctx);
        expect(polygon.polygon?.height).toBe(height);
        expect(point.position).toBe(position);
        expect(C.Cartographic.fromCartesian(point.position!.getValue(time)!).height).toBeCloseTo(120, 3);
    });

    it('fits tilesets to valid zero-height terrain samples', async () => {
        const tileset = { modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110, 30, 16), 10) };
        const viewer = { terrainProvider: { availability: {} }, scene: { requestRender: vi.fn() } };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map(() => C.Cartographic.fromDegrees(110, 30, 0))) };
        const fit = await fitTilesetToTerrain({ tileset, viewer, Cesium: namespace, rootJson: {
            root: { boundingVolume: { region: [C.Math.toRadians(110), C.Math.toRadians(30), C.Math.toRadians(110.001), C.Math.toRadians(30.001), 16, 24] } },
        } });
        expect(fit.terrainElevation?.min).toBe(0);
        expect(fit.currentBaseHeight).toBeCloseTo(0, 3);
        const translation = C.Matrix4.getTranslation(tileset.modelMatrix, new C.Cartesian3());
        expect(C.Cartesian3.magnitude(translation)).toBeCloseTo(16, 1);
    });

    it('yields between vector batches and stops old writes after a terrain switch', async () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        const data = new C.CustomDataSource();
        const entities = Array.from({ length: 2200 }, () => data.entities.add({ polygon: { hierarchy: ring(), height: 30 } }));
        const viewer: any = { terrainProvider: {}, scene: terrainScene().scene, dataSources: { contains: () => true } };
        try {
            const fitting = createVectorGroundStrategy().fit({ record: { entity: data }, viewer, Cesium: C });
            expect(entities[1999].polygon?.height).toBeUndefined();
            expect(entities[2000].polygon?.height?.getValue(time)).toBe(30);
            expect(frames).toHaveLength(1);
            viewer.terrainProvider = new C.EllipsoidTerrainProvider();
            frames.shift()!(performance.now());
            expect((await fitting).reason).toBe('stale-operation');
            expect(entities[2000].polygon?.height?.getValue(time)).toBe(30);
            expect(entities[2199].polygon?.height?.getValue(time)).toBe(30);
        } finally { vi.unstubAllGlobals(); }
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
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async (_provider: unknown, positions: C.Cartographic[]) =>
            positions.map((position) => new C.Cartographic(position.longitude, position.latitude, 350))) };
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
        await createTilesetGroundStrategy().reset({ record, viewer, Cesium: namespace });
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
        await createTilesetGroundStrategy().reset({ record, viewer, Cesium: namespace });
        expect(tileset.modelMatrix).toEqual(original);

        const untouched = { modelMatrix: C.Matrix4.clone(original) };
        await createTilesetGroundStrategy().reset({ record: { entity: untouched }, viewer, Cesium: namespace });
        expect(untouched.modelMatrix).toEqual(original);
    });

    it('keeps georeferenced 3D Tiles untouched by import fitting and terrain switches', async () => {
        const tileset = { modelMatrix: C.Matrix4.fromTranslation(new C.Cartesian3(20, 30, 40)),
            boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(110.05, 30.05, 16), 800) };
        const original = C.Matrix4.clone(tileset.modelMatrix);
        const record = { id: 'tileset_georef', type: '3dtiles', entity: tileset, georeferenced: true,
            terrainFitSamples: [], tilesetGeo: { bottomH: 16, initialBaseHeight: 16 }, currentBaseHeight: 16 };
        const viewer = { terrainProvider: { availability: {} }, scene: { requestRender: vi.fn() } };
        const namespace = { ...C, sampleTerrainMostDetailed: vi.fn(async () => [C.Cartographic.fromDegrees(110.05, 30.05, 480)]) };
        const onApplied = vi.fn();

        expect(await applyOnImport({ record, viewer, Cesium: namespace })).toMatchObject({ ok: false, reason: 'georeferenced' });
        expect(pendingGroundFitCount()).toBe(0);
        const summary = await reapplyAllOnTerrainChange({ records: [record], viewer, Cesium: namespace, onApplied });
        expect(summary).toMatchObject({ fitted: 0, failed: 0 });
        expect(onApplied).not.toHaveBeenCalled();
        expect(namespace.sampleTerrainMostDetailed).not.toHaveBeenCalled();
        expect(tileset.modelMatrix).toEqual(original);
        expect(record.currentBaseHeight).toBe(16);
    });

    it('keeps flat ground polygons free of redundant heightReference while reporting grounded count and disabling billboard depth test', async () => {
        const data = new C.CustomDataSource();
        const flatPoly = data.entities.add({ polygon: { hierarchy: ring(), height: 0, heightReference: C.HeightReference.CLAMP_TO_GROUND } });
        const billboard = data.entities.add({ position: C.Cartesian3.fromDegrees(110, 30, 10), billboard: { image: 'data:image/png;base64,AA==' } });
        const scene = terrainScene(200).scene;
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene }, Cesium: C };

        const first = await strategy.fit(ctx);
        expect(first.ok).toBe(true);
        expect(first.detail.grounded).toBe(2);
        expect(flatPoly.polygon?.height).toBeUndefined();
        expect(flatPoly.polygon?.heightReference).toBeUndefined();
        const updater = new C.PolygonGeometryUpdater(flatPoly, scene as unknown as C.Scene);
        try { expect(updater.onTerrain).toBe(true); } finally { updater.destroy(); }
        expect(billboard.billboard?.heightReference?.getValue(time)).toBe(C.HeightReference.CLAMP_TO_GROUND);
        expect(billboard.billboard?.disableDepthTestDistance?.getValue(time)).toBe(Number.POSITIVE_INFINITY);

        // 幂等二次贴地：clamped 为 0 但 grounded 仍为 2
        const second = await strategy.fit(ctx);
        expect(second.detail.clamped).toBe(0);
        expect(second.detail.grounded).toBe(2);

        // 复位可还原原始 heightReference 与 billboard 深度测试状态
        await strategy.reset(ctx);
        expect(flatPoly.polygon?.height?.getValue(time)).toBe(0);
        expect(flatPoly.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.CLAMP_TO_GROUND);
        expect(billboard.billboard?.disableDepthTestDistance).toBeUndefined();
    });

    it('keeps flat GeoJSON/SHP polygons at default zIndex while preserving multi-folder KML stacking ranks', async () => {
        const { applyGroundStackingZIndex } = await import('../../src/domains/cesium/composables/dataImport/loaders/utils');
        const flat = new C.CustomDataSource();
        const p1 = flat.entities.add({ polygon: { hierarchy: ring() } });
        const p2 = flat.entities.add({ polygon: { hierarchy: ring() } });
        applyGroundStackingZIndex(flat);
        expect(p1.polygon?.zIndex).toBeUndefined();
        expect(p2.polygon?.zIndex).toBeUndefined();

        const kml = new C.CustomDataSource();
        const k1 = kml.entities.add({ polygon: { hierarchy: ring() } });
        const k2 = kml.entities.add({ polygon: { hierarchy: ring() } });
        applyGroundStackingZIndex(kml, 64, [0, 1]);
        expect(k1.polygon?.zIndex?.getValue(time)).toBeGreaterThan(k2.polygon?.zIndex?.getValue(time));
    });
});
