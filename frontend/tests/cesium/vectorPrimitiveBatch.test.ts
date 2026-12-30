import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';
import {
    PRIMITIVE_VECTOR_BATCH_MIN_FEATURES,
    PRIMITIVE_VECTOR_BATCH_MIN_VERTICES,
    TILESET_RECOMMEND_MIN_BUILDINGS,
    TILESET_RECOMMEND_MIN_FEATURES,
    partitionNonOverlappingRectBatches,
    resolveCesiumVectorRenderStrategy,
} from '../../src/domains/cesium/composables/dataImport/vectorBatchGeometry';
import { createVectorPrimitiveBatch } from '../../src/domains/cesium/composables/dataImport/vectorPrimitiveBatch';
import { loadGeoJSON } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';
import { loadSHP } from '../../src/domains/cesium/composables/dataImport/loaders/shpLoader';
import { detachEntityFromScene } from '../../src/domains/cesium/composables/dataImport/loaders/utils';
import { setRecordOpacity, setRecordVisible } from '../../src/domains/cesium/composables/dataImport/dataSourceDisplay';
import { createVectorGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { useCesiumLayerAdapter } from '../../src/domains/cesium/composables/layers/useCesiumLayerAdapter';
import { createImportPresentation, mergePresentation, resolvePresentation } from '../../src/domains/common/portrayal';

vi.mock('../../src/domains/common/data-import/parsers/shpParser', () => ({
    parseShpPartsToGeoJSON: vi.fn(async () => makePointsFC(210)),
}));

function makePointsFC(count: number) {
    return {
        type: 'FeatureCollection',
        features: Array.from({ length: count }, (_, i) => ({
            type: 'Feature',
            id: `p_${i + 1}`,
            properties: { name: `pt_${i + 1}`, group: i % 2 === 0 ? 'A' : 'B' },
            geometry: { type: 'Point', coordinates: [113.38 + (i % 20) * 0.001, 22.97 + Math.floor(i / 20) * 0.001, 10] },
        })),
    };
}

function makeLinesFC(count: number) {
    return {
        type: 'FeatureCollection',
        features: Array.from({ length: count }, (_, i) => ({
            type: 'Feature',
            id: `l_${i + 1}`,
            properties: { name: `line_${i + 1}`, kind: i % 2 === 0 ? 'main' : 'branch' },
            geometry: {
                type: 'LineString',
                coordinates: [
                    [113.38 + i * 0.0005, 22.97],
                    [113.38 + i * 0.0005, 22.98],
                ],
            },
        })),
    };
}

function makePolygonsFC(count: number, extraProps: Record<string, unknown> = {}) {
    return {
        type: 'FeatureCollection',
        features: Array.from({ length: count }, (_, i) => {
            const x = 113.38 + (i % 20) * 0.0005;
            const y = 22.97 + Math.floor(i / 20) * 0.0005;
            return {
                type: 'Feature',
                id: `g_${i + 1}`,
                properties: { name: `poly_${i + 1}`, ...extraProps },
                geometry: {
                    type: 'Polygon',
                    coordinates: [[[x, y], [x + 0.0002, y], [x + 0.0002, y + 0.0002], [x, y + 0.0002], [x, y]]],
                },
            };
        }),
    };
}

function makeMixedFC() {
    return {
        type: 'FeatureCollection',
        features: [
            ...makePointsFC(100).features,
            ...makeLinesFC(60).features,
            ...makePolygonsFC(50).features,
        ],
    };
}

function makeCollectionStub() {
    const items: any[] = [];
    const col: any = {
        items,
        show: true,
        name: undefined as string | undefined,
        destroyed: false,
        get length() { return items.length; },
        get: (i: number) => items[i],
        add: vi.fn((item: any) => { items.push(item); return item; }),
        contains: vi.fn((item: any) => items.includes(item)),
        remove: vi.fn((item: any) => {
            const idx = items.indexOf(item);
            if (idx >= 0) { items.splice(idx, 1); item?.destroy?.(); return true; }
            return false;
        }),
        removeAll: vi.fn(() => { items.splice(0, items.length); }),
        isDestroyed: () => col.destroyed,
        destroy: vi.fn(() => { col.destroyed = true; items.splice(0, items.length); }),
    };
    return col;
}

function makeMockCesium(opts: { asyncReady?: boolean; noGroundLines?: boolean } = {}) {
    class MockPrimitiveCollection {
        items: any[] = [];
        show = true;
        name?: string;
        destroyed = false;
        get length() { return this.items.length; }
        add(item: any) { this.items.push(item); return item; }
        contains(item: any) { return this.items.includes(item); }
        remove(item: any) {
            const idx = this.items.indexOf(item);
            if (idx >= 0) { this.items.splice(idx, 1); item?.destroy?.(); return true; }
            return false;
        }
        removeAll() { this.items.splice(0, this.items.length); }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; this.items.splice(0, this.items.length); }
    }
    class MockPointPrimitiveCollection extends MockPrimitiveCollection {}
    class MockBillboardCollection extends MockPrimitiveCollection {
        scene: any;
        constructor(options?: any) { super(); this.scene = options?.scene; }
    }
    class MockPolylineCollection extends MockPrimitiveCollection {}
    class MockAppearance {
        translucent: boolean;
        closed: boolean;
        uniforms: Record<string, any> = {};
        material: any;
        constructor(options: any = {}) {
            this.translucent = options.translucent ?? false;
            this.closed = options.closed ?? false;
            this.material = options.material;
        }
    }
    class MockGeometry {
        constructor(public options: any) {}
        get boundingSphere() { return this.options.boundingSphere; }
    }
    class MockGeometryAttribute {
        constructor(public options: any) {}
    }
    class MockGeometryInstance {
        geometry: any;
        id: any;
        attributes: any;
        constructor(options: any) {
            this.geometry = options.geometry;
            this.id = options.id;
            this.attributes = options.attributes;
        }
    }
    class MockPrimitive {
        geometryInstances: any;
        appearance: any;
        show = true;
        name?: string;
        ready = opts.asyncReady !== false;
        destroyed = false;
        constructor(options: any) {
            this.geometryInstances = options.geometryInstances;
            this.appearance = options.appearance;
        }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; }
    }
    class MockGroundPrimitive extends MockPrimitive {
        static supportsMaterials() { return true; }
    }
    class MockGroundPolylinePrimitive extends MockPrimitive {}
    class MockGroundPolylineGeometry { constructor(public options: any) {} }
    class MockPolygonGeometry { constructor(public options: any) {} }
    class MockMaterialAppearance extends MockAppearance {}
    class MockPerInstanceColorAppearance extends MockAppearance {}
    class MockPolylineMaterialAppearance extends MockAppearance {}
    class MockPolylineColorAppearance extends MockAppearance {}
    const MockMaterial = {
        fromType: vi.fn((type: string, uniforms: any) => ({ type, uniforms: { ...uniforms } })),
    };

    const geoJsonLoadSpy = vi.fn(async () => ({
        name: '',
        entities: { values: [], suspendEvents: vi.fn(), resumeEvents: vi.fn() },
    }));

    return {
        ...Cesium,
        PrimitiveCollection: MockPrimitiveCollection,
        PointPrimitiveCollection: MockPointPrimitiveCollection,
        BillboardCollection: MockBillboardCollection,
        PolylineCollection: MockPolylineCollection,
        Primitive: MockPrimitive,
        Appearance: MockAppearance,
        Geometry: MockGeometry,
        GeometryAttribute: MockGeometryAttribute,
        GeometryInstance: MockGeometryInstance,
        GroundPrimitive: MockGroundPrimitive,
        GroundPolylinePrimitive: opts.noGroundLines ? undefined : MockGroundPolylinePrimitive,
        GroundPolylineGeometry: opts.noGroundLines ? undefined : MockGroundPolylineGeometry,
        PolygonGeometry: MockPolygonGeometry,
        MaterialAppearance: MockMaterialAppearance,
        PerInstanceColorAppearance: MockPerInstanceColorAppearance,
        PolylineMaterialAppearance: MockPolylineMaterialAppearance,
        PolylineColorAppearance: MockPolylineColorAppearance,
        Material: MockMaterial,
        GeoJsonDataSource: { ...Cesium.GeoJsonDataSource, load: geoJsonLoadSpy },
        __geoJsonLoadSpy: geoJsonLoadSpy,
    };
}

function makeMockViewer() {
    const primitives = makeCollectionStub();
    const groundPrimitives = makeCollectionStub();
    const postRenderListeners = new Set<() => void>();
    return {
        isDestroyed: () => false,
        clock: { currentTime: Cesium.JulianDate.now() },
        terrainProvider: { constructor: { name: 'EllipsoidTerrainProvider' } },
        camera: {
            heading: 0,
            pitch: Cesium.Math.toRadians(-38),
            frustum: { fov: Cesium.Math.toRadians(60), aspectRatio: 1.6 },
            flyToBoundingSphere: vi.fn(),
            changed: { addEventListener: vi.fn(() => vi.fn()) },
            moveEnd: { addEventListener: vi.fn(() => vi.fn()) },
        },
        scene: {
            requestRenderMode: true,
            requestRender: vi.fn(),
            canvas: { clientWidth: 1280, clientHeight: 720 },
            globe: { getHeight: vi.fn(() => undefined) },
            primitives,
            groundPrimitives,
            postRender: {
                addEventListener: vi.fn((fn: () => void) => {
                    postRenderListeners.add(fn);
                    return () => postRenderListeners.delete(fn);
                }),
                removeEventListener: vi.fn((fn: () => void) => { postRenderListeners.delete(fn); }),
            },
            __firePostRender: () => { for (const fn of [...postRenderListeners]) fn(); },
            __listenerCount: () => postRenderListeners.size,
        },
        dataSources: {
            add: vi.fn(async () => {}),
            contains: vi.fn(() => false),
            remove: vi.fn(() => true),
        },
    };
}

describe('vectorPrimitiveBatch & unified vectorRenderPipeline', () => {
    it('四层渲染策略判定与 3D Tiles 推荐阈值正确', () => {
        const C = makeMockCesium();
        expect(resolveCesiumVectorRenderStrategy(makePointsFC(PRIMITIVE_VECTOR_BATCH_MIN_FEATURES - 1), C))
            .toEqual({ strategy: 'entity', recommendTileset: false });
        expect(resolveCesiumVectorRenderStrategy(makePointsFC(PRIMITIVE_VECTOR_BATCH_MIN_FEATURES), C))
            .toEqual({ strategy: 'vector-batch', recommendTileset: false });
        expect(resolveCesiumVectorRenderStrategy(makePolygonsFC(10), C, {
            pointCount: 0, lineCount: 0, polygonCount: 10, vertexCount: PRIMITIVE_VECTOR_BATCH_MIN_VERTICES,
        })).toEqual({ strategy: 'vector-batch', recommendTileset: false });
        expect(resolveCesiumVectorRenderStrategy(makePolygonsFC(250, { height_m: 18 }), C))
            .toEqual({ strategy: 'building-batch', recommendTileset: false });
        expect(resolveCesiumVectorRenderStrategy(makePolygonsFC(10, { height_m: 18 }), C, {
            pointCount: 0, lineCount: 0, polygonCount: TILESET_RECOMMEND_MIN_BUILDINGS, vertexCount: 100_000,
        })).toEqual({ strategy: 'building-batch', recommendTileset: true });
        expect(resolveCesiumVectorRenderStrategy(makePointsFC(10), C, {
            pointCount: TILESET_RECOMMEND_MIN_FEATURES, lineCount: 0, polygonCount: 0, vertexCount: TILESET_RECOMMEND_MIN_FEATURES,
        })).toEqual({ strategy: 'vector-batch', recommendTileset: true });
    });

    it('大批量纯点走 PointPrimitiveCollection，切换非圆原型时切换至共享图集 BillboardCollection', async () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        viewer.scene.globe.getHeight.mockImplementation(() => 25);

        const baseDoc = mergePresentation(
            createImportPresentation('geojson', 'points.geojson'),
            { pointArchetype: 'dot', iconUrl: '' },
        );
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_p',
            fileName: 'points.geojson',
            geojsonData: makePointsFC(220),
            Cesium: C,
            viewer,
            presentation: baseDoc,
        });
        expect(batch.renderSummary).toEqual({ points: 'point-collection', lines: 'none', polygons: 'none' });
        expect(viewer.scene.primitives.items).toHaveLength(1);
        expect(viewer.scene.groundPrimitives.items).toHaveLength(0);

        const pointCol = batch.primitivesCollection.items[0];
        expect(pointCol.items).toHaveLength(220);

        // 透明度与地形贴合/复位
        const baseFillAlpha = resolvePresentation(baseDoc).symbol.fillOpacity;
        setRecordOpacity(C, { vectorBatch: batch, entity: batch.primitive }, 0.5);
        expect(pointCol.items[0].color.alpha).toBeCloseTo(baseFillAlpha * 0.5, 4);

        expect(await batch.fitToTerrain(viewer, C)).toBe(220);
        const fittedCarto = Cesium.Cartographic.fromCartesian(pointCol.items[0].position);
        expect(fittedCarto.height).toBeCloseTo(25.5, 2);

        expect(batch.resetTerrain(viewer, C)).toBe(220);
        const resetCarto = Cesium.Cartographic.fromCartesian(pointCol.items[0].position);
        expect(resetCarto.height).toBeCloseTo(10, 2);

        // 切到 pin 符号 → 原地切换 BillboardCollection 且全部点共享同一 image 引用
        const iconDoc = mergePresentation(baseDoc, { iconUrl: 'data:image/png;base64,AAA=' });
        batch.applyPresentation(iconDoc, 0.7);
        expect(batch.renderSummary.points).toBe('billboard-collection');
        const bbCol = batch.primitivesCollection.items[0];
        expect(bbCol.items).toHaveLength(220);
        expect(bbCol.items[0].image).toBe('data:image/png;base64,AAA=');
        expect(bbCol.items[0].image).toBe(bbCol.items[219].image);
        const iconFillAlpha = resolvePresentation(iconDoc).symbol.fillOpacity;
        expect(bbCol.items[0].color.alpha).toBeCloseTo(iconFillAlpha * 0.7, 4);

        batch.dispose();
        expect(viewer.scene.primitives.items).toHaveLength(0);
    });

    it('大批量线优先 GroundPolylinePrimitive，缺失 API 时降级 PolylineCollection', () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const doc = createImportPresentation('geojson', 'roads.geojson');
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_l',
            geojsonData: makeLinesFC(220),
            Cesium: C,
            viewer,
            presentation: doc,
        });
        expect(batch.renderSummary.lines).toBe('ground-polyline');
        expect(viewer.scene.groundPrimitives.items).toHaveLength(1);
        const linePrim = batch.groundCollection.items[0];
        expect(linePrim.appearance.material.uniforms.color).toBeDefined();

        // 单一符号改色/透明度直接更新 material uniform，不重建 primitive
        const expectedStrokeAlpha = resolvePresentation(doc).symbol.strokeOpacity * 0.4;
        batch.setOpacity(0.4);
        expect(batch.groundCollection.items[0]).toBe(linePrim);
        expect(linePrim.appearance.material.uniforms.color.alpha).toBeCloseTo(expectedStrokeAlpha, 4);
        batch.dispose();

        const CNoGround = makeMockCesium({ noGroundLines: true });
        const viewer2 = makeMockViewer();
        const fallbackBatch = createVectorPrimitiveBatch({
            id: 'geojson_l2',
            geojsonData: makeLinesFC(220),
            Cesium: CNoGround,
            viewer: viewer2,
            presentation: doc,
        });
        expect(fallbackBatch.renderSummary.lines).toBe('polyline-collection');
        expect(viewer2.scene.primitives.items).toHaveLength(1);
        expect(viewer2.scene.groundPrimitives.items).toHaveLength(0);
        fallbackBatch.dispose();
    });

    it('大批量面走 GroundPrimitive，支持异步租约自动释放、分类着色与双容器卸载', () => {
        const C = makeMockCesium({ asyncReady: false });
        const viewer = makeMockViewer();
        const baseDoc = createImportPresentation('geojson', 'parcels.geojson');
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_poly',
            geojsonData: makePolygonsFC(220),
            Cesium: C,
            viewer,
            presentation: baseDoc,
        });
        expect(batch.renderSummary.polygons).toBe('ground-primitive');
        expect(viewer.scene.groundPrimitives.items).toHaveLength(1);
        expect(viewer.scene.__listenerCount()).toBe(1);
        expect(viewer.scene.requestRenderMode).toBe(false);

        // 模拟异步 GroundPrimitive 就绪，postRender 后租约释放恢复按需渲染
        for (const item of batch.groundCollection.items) item.ready = true;
        viewer.scene.__firePostRender();
        expect(viewer.scene.__listenerCount()).toBe(0);
        expect(viewer.scene.requestRenderMode).toBe(true);

        // 分类渲染器切换为 PerInstanceColorAppearance
        const classified = {
            ...baseDoc,
            renderer: { type: 'unique' as const, field: 'name', values: [] },
        };
        batch.applyPresentation(classified, 0.8);
        const polyPrim = batch.groundCollection.items.find((p: any) => p instanceof C.GroundPrimitive);
        expect(polyPrim.appearance).toBeInstanceOf(C.PerInstanceColorAppearance);

        // detachEntityFromScene 可从 scene.groundPrimitives 移除句柄
        expect(detachEntityFromScene({ viewer, Cesium: C, entity: batch.primitive, type: 'geojson' })).toBe(true);
        expect(viewer.scene.groundPrimitives.items).toHaveLength(0);
        batch.dispose();
    });

    it('混合图层双容器同步显隐/透明度/销毁，且 loadGeoJSON 与 loadSHP 直走合批零 Entity', async () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const mixedBatch = createVectorPrimitiveBatch({
            id: 'geojson_mix',
            geojsonData: makeMixedFC(),
            Cesium: C,
            viewer,
            presentation: createImportPresentation('geojson', 'mix.geojson'),
        });
        expect(mixedBatch.primitivesCollection).not.toBeNull();
        expect(mixedBatch.groundCollection).not.toBeNull();
        setRecordVisible(C, { vectorBatch: mixedBatch, entity: mixedBatch.primitive }, false);
        expect(mixedBatch.primitivesCollection.show).toBe(false);
        expect(mixedBatch.groundCollection.show).toBe(false);
        mixedBatch.dispose();
        expect(viewer.scene.primitives.items).toHaveLength(0);
        expect(viewer.scene.groundPrimitives.items).toHaveLength(0);

        const loadedDataSources = { value: [] as any[] };
        const nextId = { current: 0 };
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
        const recGeo = await loadGeoJSON({
            file: new File(['{}'], 'points_210.geojson', { type: 'application/geo+json' }),
            geojsonData: makePointsFC(210),
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            loadedDataSources,
            nextId,
            rememberSnapshot: false,
        });
        expect((recGeo as any)?.vectorBatch?.isVectorBatch).toBe(true);
        const recShp = await loadSHP({
            file: new File([''], 'points_210.shp'),
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            loadedDataSources,
            nextId,
        });
        expect((recShp as any)?.vectorBatch?.isVectorBatch).toBe(true);
        expect(C.__geoJsonLoadSpy).not.toHaveBeenCalled();

        // vectorGroundStrategy 委托 vectorBatch（零有效高程返回 sample-failed，有高程时成功贴合与复位）
        const strategy = createVectorGroundStrategy();
        const emptyFitRes = await strategy.fit({ record: recGeo, viewer, Cesium: C } as any);
        expect(emptyFitRes.ok).toBe(false);
        expect(emptyFitRes.reason).toBe('sample-failed');
        viewer.scene.globe.getHeight.mockImplementation(() => 25);
        const fitRes = await strategy.fit({ record: recGeo, viewer, Cesium: C } as any);
        expect(fitRes.ok).toBe(true);
        const resetRes = await strategy.reset({ record: recGeo, viewer, Cesium: C } as any);
        expect(resetRes.ok).toBe(true);
    });

    it('cesiumPresentationBridge 与 useCesiumLayerAdapter 支持 vectorBatch 并允许纯面手动升格拉伸', async () => {
        setActivePinia(createPinia());
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const fc = makePolygonsFC(210, { custom_h: 22 });
        const doc = createImportPresentation('geojson', 'custom_polys.geojson');
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_up',
            geojsonData: fc,
            Cesium: C,
            viewer,
            presentation: doc,
        });
        const record: any = {
            id: 'geojson_up',
            name: 'custom_polys.geojson',
            type: 'geojson',
            entity: batch.primitive,
            vectorBatch: batch,
            presentation: doc,
            extrusionField: '',
            extrusionFields: batch.extrusionFields,
        };
        const cesiumLayersStore = useCesiumLayersStore();
        const loadedDataSources = { value: [record] };
        const message = { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() };
        const adapter = useCesiumLayerAdapter({
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            dataImport: {
                loadedDataSources,
                nextId: { current: 2 },
                loadDataFile: vi.fn(),
                removeDataSource: vi.fn(),
                flyToDataSource: vi.fn(),
            },
            cesiumLayersStore,
            drawMeasureFeature: { isManaged: () => false },
            routeFeature: { isManaged: () => false },
            zoomToRemoteService: vi.fn(),
            getRsvcHandlers: () => ({}),
            getDetachCallbacks: () => ({}),
        });

        // Bridge 驱动样式与字段读取
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C as any,
            getViewer: () => viewer as any,
            listRecords: () => [cesiumLayersStore.getRecord('geojson_up')].filter(Boolean) as any,
            findImport: () => record,
            commit: (_id, d) => { record.presentation = d; },
            draw: { isManaged: () => false, updateStyleById: () => false },
            route: { isManaged: () => false },
        });
        bridge.sync();
        expect(bridge.apply('geojson_up', mergePresentation(doc, { fillColor: '#22cc88' }))).toBe(true);
        bridge.dispose();

        expect(cesiumLayersStore.getRecord('geojson_up')).toMatchObject({
            featureCount: 210,
            extrusionFields: ['custom_h'],
        });
        expect(cesiumLayersStore.exportTo2D('geojson_up')).toEqual({
            ok: true,
            kind: 'geojson',
            data: fc,
            name: 'custom_polys.geojson',
        });

        // 纯面手动选择非默认高度字段 → 原地升格为 buildingBatch
        expect(await cesiumLayersStore.setExtrusionField('geojson_up', 'custom_h')).toBe(true);
        expect(record.vectorBatch).toBeUndefined();
        expect(record.buildingBatch?.isBuildingBatch).toBe(true);
        expect(record.buildingBatch?.activeField).toBe('custom_h');

        adapter.cleanupAdapter();
    });

    it('partitionNonOverlappingRectBatches 分离重叠/贴边/跨日期变更线矩形并保留互不重叠批次', () => {
        // 互不重叠的矩形应保持在同一批次
        const disjoint = partitionNonOverlappingRectBatches([
            { item: 'a', rect: { west: 0, south: 0, east: 0.01, north: 0.01 } },
            { item: 'b', rect: { west: 0.02, south: 0, east: 0.03, north: 0.01 } },
            { item: 'c', rect: { west: 0, south: 0.02, east: 0.01, north: 0.03 } },
        ], 1e-6);
        expect(disjoint).toHaveLength(1);
        expect([...disjoint[0]].sort()).toEqual(['a', 'b', 'c']);

        // 重叠、共边与跨日期变更线矩形必须拆入不同批次
        const overlapping = partitionNonOverlappingRectBatches([
            { item: 'l-shape', rect: { west: 1.9, south: 0.5, east: 2.0, north: 0.6 } },
            { item: 'neighbor', rect: { west: 1.95, south: 0.55, east: 2.05, north: 0.65 } },
            { item: 'touching', rect: { west: 2.05, south: 0.55, east: 2.1, north: 0.65 } },
            { item: 'wrap', rect: { west: 3.1, south: 0.58, east: -3.1, north: 0.62 } },
        ], 1e-6);
        expect(overlapping.length).toBeGreaterThanOrEqual(2);
        const flat = overlapping.flat().sort();
        expect(flat).toEqual(['l-shape', 'neighbor', 'touching', 'wrap']);

        // 任意同一批次内不允许存在两矩形 X/Y 同时重叠
        const rectMap = new Map([
            ['l-shape', { west: 1.9, south: 0.5, east: 2.0, north: 0.6 }],
            ['neighbor', { west: 1.95, south: 0.55, east: 2.05, north: 0.65 }],
            ['touching', { west: 2.05, south: 0.55, east: 2.1, north: 0.65 }],
            ['wrap', { west: -Math.PI, south: 0.58, east: Math.PI, north: 0.62 }],
        ]);
        for (const group of overlapping) {
            for (let i = 0; i < group.length; i += 1) {
                for (let j = i + 1; j < group.length; j += 1) {
                    const a = rectMap.get(group[i])!;
                    const b = rectMap.get(group[j])!;
                    const xOverlap = !(a.east + 1e-6 < b.west - 1e-6 || a.west - 1e-6 > b.east + 1e-6);
                    const yOverlap = !(a.north + 1e-6 < b.south - 1e-6 || a.south - 1e-6 > b.north + 1e-6);
                    expect(xOverlap && yOverlap).toBe(false);
                }
            }
        }
    });

    it('相邻/凹形重叠多边形分类渲染时拆分多个 GroundPrimitive 且支持透明度、样式切换与完整销毁', () => {
        const C = makeMockCesium({ asyncReady: false });
        const viewer = makeMockViewer();
        // 构造 L 形相邻面 + 嵌套包围盒面，模拟真实县界互锁外接矩形
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'poly_l',
                    properties: { kind: 'A' },
                    geometry: {
                        type: 'Polygon',
                        coordinates: [[[113.0, 34.0], [113.2, 34.0], [113.2, 34.05], [113.05, 34.05], [113.05, 34.2], [113.0, 34.2], [113.0, 34.0]]],
                    },
                },
                {
                    type: 'Feature',
                    id: 'poly_nested',
                    properties: { kind: 'B' },
                    geometry: {
                        type: 'Polygon',
                        coordinates: [[[113.06, 34.06], [113.19, 34.06], [113.19, 34.19], [113.06, 34.19], [113.06, 34.06]]],
                    },
                },
                {
                    type: 'Feature',
                    id: 'poly_touch',
                    properties: { kind: 'C' },
                    geometry: {
                        type: 'Polygon',
                        coordinates: [[[113.2, 34.0], [113.3, 34.0], [113.3, 34.15], [113.2, 34.15], [113.2, 34.0]]],
                    },
                },
            ],
        };
        const baseDoc = createImportPresentation('geojson', 'counties.geojson');
        const classifiedDoc = {
            ...baseDoc,
            renderer: {
                type: 'unique' as const,
                field: 'kind',
                values: [
                    { value: 'A', symbol: { fillColor: '#f28e2b', strokeColor: '#f28e2b' } },
                    { value: 'B', symbol: { fillColor: '#4e79a7', strokeColor: '#4e79a7' } },
                    { value: 'C', symbol: { fillColor: '#b07aa1', strokeColor: '#b07aa1' } },
                ],
            },
        };
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_counties',
            geojsonData: fc,
            Cesium: C,
            viewer,
            presentation: classifiedDoc,
        });

        const groundPolys = batch.groundCollection.items.filter((p: any) => p instanceof C.GroundPrimitive);
        expect(groundPolys.length).toBeGreaterThanOrEqual(2);
        // 每批必须持有独立 appearance 实例，避免单个 GroundPrimitive 销毁污染兄弟批次
        const appearances = new Set(groundPolys.map((p: any) => p.appearance));
        expect(appearances.size).toBe(groundPolys.length);
        // 同一 GroundPrimitive 内不应同时包含 poly_l 和与其包围盒重叠的 poly_nested
        for (const prim of groundPolys) {
            const ids = prim.geometryInstances.map((inst: any) => inst.id.featureId);
            expect(ids.includes('poly_l') && ids.includes('poly_nested')).toBe(false);
            expect(ids.includes('poly_l') && ids.includes('poly_touch')).toBe(false);
        }

        // 透明度更新与样式切回单符号再切回分类均不报错且保持外观独立
        batch.setOpacity(0.5);
        batch.applyPresentation(baseDoc, 0.7);
        const singlePolys = batch.groundCollection.items.filter((p: any) => p instanceof C.GroundPrimitive);
        expect(singlePolys.length).toBeGreaterThanOrEqual(2);
        for (const p of singlePolys) {
            expect(p.appearance.material.uniforms.color.alpha).toBeCloseTo(baseDoc.symbolOverrides.fillOpacity !== undefined ? baseDoc.symbolOverrides.fillOpacity * 0.7 : resolvePresentation(baseDoc).symbol.fillOpacity * 0.7, 4);
        }

        batch.dispose();
        expect(batch.groundCollection.items).toHaveLength(0);
        expect(viewer.scene.groundPrimitives.items).toHaveLength(0);
    });

    it('分类广告牌点按类别着色并在 setOpacity 后保留色相，且 single + featureOverrides 正确走逐要素着色', () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const baseDoc = createImportPresentation('geojson', 'pts_classified.geojson');
        const classifiedPtsDoc = mergePresentation(baseDoc, {
            iconUrl: 'data:image/png;base64,AAA=',
            renderer: {
                type: 'unique',
                field: 'group',
                values: [
                    { value: 'A', symbol: { fillColor: '#e15759', strokeColor: '#e15759' } },
                    { value: 'B', symbol: { fillColor: '#4e79a7', strokeColor: '#4e79a7' } },
                ],
            },
        });
        const ptBatch = createVectorPrimitiveBatch({
            id: 'geojson_pts_cls',
            geojsonData: makePointsFC(20),
            Cesium: C,
            viewer,
            presentation: classifiedPtsDoc,
        });
        expect(ptBatch.renderSummary.points).toBe('billboard-collection');
        const bbCol = ptBatch.primitivesCollection.items[0];
        expect(bbCol.items).toHaveLength(20);
        // A/B 两类应分别着为不同色相（不再被 base 白色覆盖）
        expect(bbCol.items[0].color.red).toBeGreaterThan(bbCol.items[1].color.red);
        expect(bbCol.items[1].color.blue).toBeGreaterThan(bbCol.items[0].color.blue);
        // 透明度调整后仍保留类别色相
        ptBatch.setOpacity(0.5);
        expect(bbCol.items[0].color.red).toBeGreaterThan(bbCol.items[1].color.red);
        expect(bbCol.items[1].color.blue).toBeGreaterThan(bbCol.items[0].color.blue);
        expect(bbCol.items[0].color.alpha).toBeCloseTo(resolvePresentation(classifiedPtsDoc).symbol.fillOpacity * 0.5, 4);
        ptBatch.dispose();

        // single 模式带 featureOverrides 也应分批并切换为 PerInstanceColorAppearance
        const overrideDoc = mergePresentation(baseDoc, {
            renderer: { type: 'single' },
            featureOverrides: { g_1: { symbol: { fillColor: '#ff0000' } } },
        });
        const polyBatch = createVectorPrimitiveBatch({
            id: 'geojson_poly_ovr',
            geojsonData: makePolygonsFC(10),
            Cesium: C,
            viewer,
            presentation: overrideDoc,
        });
        const polyPrim = polyBatch.groundCollection.items.find((p: any) => p instanceof C.GroundPrimitive);
        expect(polyPrim.appearance).toBeInstanceOf(C.PerInstanceColorAppearance);
        polyBatch.dispose();
    });

    it('fitToTerrain 30% 覆盖阈值回退、零有效高程保留原 Z、切模式保留 NONE 与 setOpacity 高亮一致性', async () => {
        const sampleSpy = vi.fn(async (_provider: any, cartos: any[]) =>
            cartos.map((c, idx) => ({ longitude: c.longitude, latitude: c.latitude, height: idx === 0 ? 99 : undefined })),
        );
        const C = { ...makeMockCesium(), sampleTerrainMostDetailed: sampleSpy };
        const viewer = makeMockViewer();
        (viewer.terrainProvider as any).availability = {};
        const doc = mergePresentation(createImportPresentation('geojson', 'pts_fit.geojson'), { pointArchetype: 'dot', iconUrl: '' });
        const batch = createVectorPrimitiveBatch({
            id: 'geojson_fit_guard',
            geojsonData: makePointsFC(10),
            Cesium: C,
            viewer,
            presentation: doc,
        });

        // sampleTerrainBatch 仅 1/10 (<30%) 有效且 globe.getHeight 无值 → 返回 0 且保留原 Z (10)
        expect(await batch.fitToTerrain(viewer, C)).toBe(0);
        const ptCol0 = batch.primitivesCollection.items[0];
        expect(Cesium.Cartographic.fromCartesian(ptCol0.items[0].position).height).toBeCloseTo(10, 2);

        // 切至 globe.getHeight 有值 → 提交 baked height 且切 billboard 模式后 heightReference 保持 NONE
        viewer.scene.globe.getHeight.mockImplementation(() => 42);
        expect(await batch.fitToTerrain(viewer, C)).toBe(10);
        expect(Cesium.Cartographic.fromCartesian(ptCol0.items[0].position).height).toBeCloseTo(42.5, 2);
        batch.applyPresentation(mergePresentation(doc, { iconUrl: 'data:image/png;base64,BBB=' }));
        const bbCol = batch.primitivesCollection.items[0];
        expect(bbCol.items[0].heightReference).toBe(C.HeightReference.NONE);

        // resetTerrain 后允许恢复地形贴合策略
        expect(batch.resetTerrain(viewer, C)).toBe(10);
        expect(Cesium.Cartographic.fromCartesian(bbCol.items[0].position).height).toBeCloseTo(10, 2);

        // 切回 point-collection 并验证选中态 setOpacity 后取消选中不恢复旧透明度/不重复放大
        batch.applyPresentation(doc, 1);
        const ptCol = batch.primitivesCollection.items[0];
        const baseSize = ptCol.items[0].pixelSize;
        batch.setSelectedFeature('p_1');
        expect(ptCol.items[0].pixelSize).toBe(baseSize + 4);
        batch.setOpacity(0.3);
        expect(ptCol.items[0].pixelSize).toBe(baseSize + 4);
        batch.setSelectedFeature(null);
        expect(ptCol.items[0].pixelSize).toBe(baseSize);
        expect(ptCol.items[0].outlineColor.alpha).toBeCloseTo(resolvePresentation(doc).symbol.strokeOpacity * 0.3, 4);

        // dispose 后公共方法安全无副作用
        batch.dispose();
        expect(await batch.fitToTerrain(viewer, C)).toBe(0);
        expect(batch.resetTerrain(viewer, C)).toBe(0);
        expect(() => {
            batch.setVisible(false);
            batch.setOpacity(0.5);
            batch.applyPresentation(doc, 0.5);
            batch.setSelectedFeature('p_1');
        }).not.toThrow();
    });
});
