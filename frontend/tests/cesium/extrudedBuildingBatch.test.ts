import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';
import {
    PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS,
    buildExtrudedBuildingGeometryData,
    createExtrudedBuildingBatch,
    detectGeoJsonExtrusionFields,
    shouldUseBuildingBatchPrimitive,
} from '../../src/domains/cesium/composables/dataImport/extrudedBuildingBatch';
import { loadGeoJSON } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';
import { createVectorGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy';
import { setRecordOpacity } from '../../src/domains/cesium/composables/dataImport/dataSourceDisplay';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { useCesiumLayerAdapter } from '../../src/domains/cesium/composables/layers/useCesiumLayerAdapter';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';
import { createImportPresentation, resolvePresentation } from '../../src/domains/common/portrayal';

function makeBuildingFeature(id: string, lng: number, lat: number, size = 0.0002, height_m = 24, extraProps: Record<string, unknown> = {}) {
    return {
        type: 'Feature',
        id,
        properties: { height_m, ...extraProps },
        geometry: {
            type: 'Polygon',
            coordinates: [[
                [lng, lat],
                [lng + size, lat],
                [lng + size, lat + size],
                [lng, lat + size],
                [lng, lat],
            ]],
        },
    };
}

function makeBuildingFC(count: number, extraProps: Record<string, unknown> = {}) {
    const features = [];
    for (let i = 0; i < count; i += 1) {
        const col = i % 20;
        const row = Math.floor(i / 20);
        features.push(makeBuildingFeature(`b_${i + 1}`, 113.38 + col * 0.0005, 22.97 + row * 0.0005, 0.0002, 10 + (i % 5) * 6, extraProps));
    }
    return { type: 'FeatureCollection', features };
}

function makeMockPrimitiveCesium() {
    class MockPrimitive {
        geometryInstances: any;
        appearance: any;
        modelMatrix: any;
        show = true;
        name?: string;
        destroyed = false;
        constructor(options: any) {
            this.geometryInstances = options.geometryInstances;
            this.appearance = options.appearance;
            this.modelMatrix = options.modelMatrix;
        }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; }
    }
    class MockAppearance {
        translucent: boolean;
        closed: boolean;
        vertexShaderSource: string;
        fragmentShaderSource: string;
        renderState: any;
        uniforms: Record<string, any> = {};
        constructor(options: any) {
            this.translucent = options.translucent;
            this.closed = options.closed;
            this.vertexShaderSource = options.vertexShaderSource;
            this.fragmentShaderSource = options.fragmentShaderSource;
            this.renderState = options.renderState;
        }
    }
    class MockGeometry {
        attributes: any;
        indices: any;
        primitiveType: any;
        boundingSphere: any;
        constructor(options: any) {
            this.attributes = options.attributes;
            this.indices = options.indices;
            this.primitiveType = options.primitiveType;
            this.boundingSphere = options.boundingSphere;
        }
    }
    class MockGeometryAttribute {
        componentDatatype: any;
        componentsPerAttribute: number;
        values: any;
        constructor(options: any) {
            this.componentDatatype = options.componentDatatype;
            this.componentsPerAttribute = options.componentsPerAttribute;
            this.values = options.values;
        }
    }
    class MockGeometryInstance {
        geometry: any;
        constructor(options: any) { this.geometry = options.geometry; }
    }
    return {
        ...Cesium,
        Primitive: MockPrimitive,
        Appearance: MockAppearance,
        Geometry: MockGeometry,
        GeometryAttribute: MockGeometryAttribute,
        GeometryInstance: MockGeometryInstance,
    };
}

function makeMockViewer() {
    const list: any[] = [];
    return {
        isDestroyed: () => false,
        clock: { currentTime: Cesium.JulianDate.now() },
        camera: {
            heading: 0,
            pitch: Cesium.Math.toRadians(-38),
            frustum: { fov: Cesium.Math.toRadians(60), aspectRatio: 1.6 },
            flyToBoundingSphere: vi.fn(),
            changed: { addEventListener: vi.fn(() => vi.fn()) },
            moveEnd: { addEventListener: vi.fn(() => vi.fn()) },
        },
        scene: {
            requestRender: vi.fn(),
            canvas: { clientWidth: 1280, clientHeight: 720 },
            globe: { getHeight: vi.fn(() => undefined) },
            primitives: {
                list,
                add: vi.fn((p: any) => { list.push(p); return p; }),
                contains: vi.fn((p: any) => list.includes(p)),
                remove: vi.fn((p: any) => {
                    const idx = list.indexOf(p);
                    if (idx >= 0) { list.splice(idx, 1); p?.destroy?.(); return true; }
                    return false;
                }),
            },
        },
        dataSources: {
            add: vi.fn(async () => {}),
            contains: vi.fn(() => false),
            remove: vi.fn(() => true),
        },
    };
}

describe('extrudedBuildingBatch', () => {
    it('按纯面阈值、默认高度键与 Cesium API 能力判定是否启用 GPU 合批', () => {
        const C = makeMockPrimitiveCesium();
        const small = makeBuildingFC(PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS - 1);
        const large = makeBuildingFC(PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS);
        expect(shouldUseBuildingBatchPrimitive(small, C)).toBe(false);
        expect(shouldUseBuildingBatchPrimitive(large, C)).toBe(true);

        const mixed = makeBuildingFC(PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS);
        mixed.features.push({
            type: 'Feature',
            id: 'line_1',
            properties: {},
            geometry: { type: 'LineString', coordinates: [[113.38, 22.97], [113.39, 22.98]] },
        } as any);
        expect(shouldUseBuildingBatchPrimitive(mixed, C)).toBe(false);

        const nonDefaultField = {
            type: 'FeatureCollection',
            features: Array.from({ length: PRIMITIVE_BUILDING_BATCH_MIN_POLYGONS }, (_, i) => ({
                type: 'Feature',
                id: `n_${i}`,
                properties: { custom_floors: 5 },
                geometry: makeBuildingFeature(`x_${i}`, 113.38, 22.97).geometry,
            })),
        };
        expect(shouldUseBuildingBatchPrimitive(nonDefaultField, C)).toBe(false);
        expect(shouldUseBuildingBatchPrimitive(large, { ...C, Primitive: undefined })).toBe(false);
        expect(detectGeoJsonExtrusionFields(makeBuildingFC(2, { floors_h: 36 }))).toEqual(['height_m', 'floors_h']);
    });

    it('构建合并 TypedArray：支持孔洞、MultiPolygon、外法向与索引位宽切换', () => {
        const fcWithHole = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'courtyard',
                    properties: { height_m: 30 },
                    geometry: {
                        type: 'Polygon',
                        coordinates: [
                            [[113.3800, 22.9700], [113.3810, 22.9700], [113.3810, 22.9710], [113.3800, 22.9710], [113.3800, 22.9700]],
                            [[113.3803, 22.9703], [113.3803, 22.9707], [113.3807, 22.9707], [113.3807, 22.9703], [113.3803, 22.9703]],
                        ],
                    },
                },
                {
                    type: 'Feature',
                    id: 'multi',
                    properties: { height_m: 15 },
                    geometry: {
                        type: 'MultiPolygon',
                        coordinates: [
                            [makeBuildingFeature('m1', 113.3820, 22.9700).geometry.coordinates[0]],
                            [makeBuildingFeature('m2', 113.3830, 22.9700).geometry.coordinates[0]],
                        ],
                    },
                },
            ],
        };

        const data = buildExtrudedBuildingGeometryData(fcWithHole, Cesium, 'height_m');
        expect(data.polygonCount).toBe(3);
        expect(data.extrudedCount).toBe(3);
        expect(data.vertexCount).toBeGreaterThan(0);
        expect(data.triangleCount).toBeGreaterThan(0);
        expect(data.indices).toBeInstanceOf(Uint16Array);
        expect(data.bounds).toEqual({
            minLng: 113.38,
            minLat: 22.97,
            maxLng: 113.3832,
            maxLat: 22.971,
        });
        for (const v of data.positions) expect(Number.isFinite(v)).toBe(true);
        for (const v of data.normals) expect(Number.isFinite(v)).toBe(true);
        for (const v of data.upDirs) expect(Number.isFinite(v)).toBe(true);

        // 屋顶顶点（前 8 个）extrudeHeight = 30，立面底边存在 0 高度顶点
        expect(data.extrudeHeights[0]).toBe(30);
        expect(Array.from(data.extrudeHeights).some((h) => h === 0)).toBe(true);

        // 校验外环立面法向朝向建筑外侧：对于 (0,0)-(1,0) 底边，法向应指向南（lat 减小方向）
        const center = Cesium.Cartesian3.fromDegrees(113.3805, 22.9705, 0);
        const wallStart = 8; // 4 outer + 4 hole roof vertices
        const wx = data.positions[wallStart * 3] - center.x;
        const wy = data.positions[wallStart * 3 + 1] - center.y;
        const wz = data.positions[wallStart * 3 + 2] - center.z;
        const dotOut = wx * data.normals[wallStart * 3] + wy * data.normals[wallStart * 3 + 1] + wz * data.normals[wallStart * 3 + 2];
        expect(dotOut).toBeGreaterThan(0);

        // 超过 65535 顶点时自动切换 Uint32Array（每栋正方形建筑 = 4 屋顶 + 16 立面 = 20 顶点）
        const bigFc = makeBuildingFC(3300);
        const bigData = buildExtrudedBuildingGeometryData(bigFc, Cesium, 'height_m');
        expect(bigData.vertexCount).toBeGreaterThan(65535);
        expect(bigData.indices).toBeInstanceOf(Uint32Array);
    });

    it('uniform 瞬时切换压平↔拉伸、透明度/颜色、地形偏移与新字段重建', () => {
        const C = makeMockPrimitiveCesium();
        const viewer = makeMockViewer();
        const fc = makeBuildingFC(12, { floors_h: 45 });
        const batch = createExtrudedBuildingBatch({
            geojsonData: fc,
            Cesium: C,
            viewer,
            fillColor: '#336699',
            opacity: 1,
            primitiveName: 'geojson_1',
        });

        const firstPrimitive = batch.primitive;
        expect(firstPrimitive.name).toBe('geojson_1');
        expect(viewer.scene.primitives.list).toHaveLength(1);
        expect(batch.getUniformState().extrudeScale).toBe(1);
        expect(batch.getUniformState().translucent).toBe(false);

        // 关闭拉伸 → 开启同一字段：零重建，primitive 引用不变
        expect(batch.setExtrusionField('')).toEqual({ extrudedCount: 0, rebuilt: false });
        expect(batch.primitive).toBe(firstPrimitive);
        expect(batch.getUniformState().extrudeScale).toBe(0);
        expect(batch.builtField).toBe('height_m');

        expect(batch.setExtrusionField('height_m')).toEqual({ extrudedCount: 12, rebuilt: false });
        expect(batch.primitive).toBe(firstPrimitive);
        expect(batch.getUniformState().extrudeScale).toBe(1);

        // 颜色与透明度
        setRecordOpacity(C, { buildingBatch: batch, entity: batch.primitive }, 0.45);
        expect(batch.getUniformState().translucent).toBe(true);
        expect(batch.getUniformState().color.alpha).toBeCloseTo(0.45, 5);

        batch.setFillColor('#ff0000', 1);
        expect(batch.getUniformState().translucent).toBe(false);
        expect(batch.getUniformState().color.red).toBeCloseTo(1, 5);

        // 地形偏移
        batch.setTerrainOffset(42.5);
        expect(batch.getUniformState().terrainOffset).toBeCloseTo(42.5, 5);

        // 切换到另一字段 → 重建缓冲并替换旧 primitive
        batch.primitive.show = false;
        const rebuiltRes = batch.setExtrusionField('floors_h');
        expect(rebuiltRes).toEqual({ extrudedCount: 12, rebuilt: true });
        expect(batch.primitive).not.toBe(firstPrimitive);
        expect(firstPrimitive.destroyed).toBe(true);
        expect(batch.primitive.show).toBe(false);
        expect(batch.primitive.name).toBe('geojson_1');
        expect(batch.getUniformState().terrainOffset).toBeCloseTo(42.5, 5);
        expect(viewer.scene.primitives.list).toHaveLength(1);

        // 属性表数据集 schema 与懒计算属性
        const attr = batch.buildAttrDataset('geojson_1', '测试建筑');
        expect(attr.rowCount).toBe(12);
        expect(attr.truncated).toBe(false);
        expect(attr.dataset.sourceType).toBe('cesium');
        expect(attr.dataset.geometryType).toBe('Polygon');
        expect(attr.dataset.fieldConfig.map((f: any) => f.key)).toEqual(['floors_h', 'height_m']);
        expect(attr.dataset.rows[0].featureId).toBe('b_1');
        expect(attr.dataset.rows[0].rawAttributes.height_m).toBe('10');
        expect(attr.dataset.rows[0].extent).toHaveLength(4);
        expect(attr.dataset.rows[0].searchText).toContain('45');
        expect(batch.getFeatureBoundingSphere('b_1')).not.toBeNull();
        expect(batch.getGeoJson()).toBe(fc);

        // 幂等销毁
        batch.dispose();
        expect(batch.primitive.destroyed).toBe(true);
        expect(() => batch.dispose()).not.toThrow();
    });

    it('loadGeoJSON 将 ≥200 栋纯建筑面路由至 GPU 合批，小图层保留 GeoJsonDataSource', async () => {
        const C = makeMockPrimitiveCesium();
        const geoJsonLoadSpy = vi.fn(async () => ({
            name: '',
            entities: { values: [], suspendEvents: vi.fn(), resumeEvents: vi.fn() },
        }));
        C.GeoJsonDataSource = { ...Cesium.GeoJsonDataSource, load: geoJsonLoadSpy } as any;

        const viewer = makeMockViewer();
        const loadedDataSources = { value: [] as any[] };
        const nextId = { current: 0 };
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };

        const largeFc = makeBuildingFC(220);
        const largeRec = await loadGeoJSON({
            file: new File(['{}'], 'buildings_220.geojson', { type: 'application/geo+json' }),
            geojsonData: largeFc,
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            loadedDataSources,
            nextId,
            rememberSnapshot: false,
        });

        expect(geoJsonLoadSpy).not.toHaveBeenCalled();
        expect(largeRec?.buildingBatch?.isBuildingBatch).toBe(true);
        expect(largeRec?.entity).toBe(largeRec?.buildingBatch?.primitive);
        expect(largeRec?.extrusionField).toBe('height_m');
        expect(viewer.camera.flyToBoundingSphere).toHaveBeenCalledTimes(1);

        const smallFc = makeBuildingFC(2);
        const smallRec = await loadGeoJSON({
            file: new File(['{}'], 'buildings_2.geojson', { type: 'application/geo+json' }),
            geojsonData: smallFc,
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            loadedDataSources,
            nextId,
            rememberSnapshot: false,
        });

        expect(geoJsonLoadSpy).toHaveBeenCalledTimes(1);
        expect((smallRec as any)?.buildingBatch).toBeUndefined();
    });

    it('vectorGroundStrategy 与 cesiumPresentationBridge 协同驱动 buildingBatch', async () => {
        setActivePinia(createPinia());
        const C = makeMockPrimitiveCesium();
        const viewer = makeMockViewer();
        const heights = [10, 50, 20, 40, 30];
        let sampleIdx = 0;
        viewer.scene.globe.getHeight.mockImplementation(() => heights[sampleIdx++ % heights.length]);

        const fc = makeBuildingFC(5);
        const batch = createExtrudedBuildingBatch({
            geojsonData: fc,
            Cesium: C,
            viewer,
            fillColor: '#336699',
        });

        const strategy = createVectorGroundStrategy();
        const fitRes = await strategy.fit({ record: { id: 'g1', type: 'geojson', entity: batch.primitive, buildingBatch: batch }, viewer, Cesium: C } as any);
        expect(fitRes.ok).toBe(true);
        expect(batch.getUniformState().terrainActive).toBe(1);
        expect(batch.getUniformState().terrainOffset).toBe(0);

        const resetRes = await strategy.reset({ record: { id: 'g1', type: 'geojson', entity: batch.primitive, buildingBatch: batch }, viewer, Cesium: C } as any);
        expect(resetRes.ok).toBe(true);
        expect(batch.getUniformState().terrainActive).toBe(0);
        expect(batch.getUniformState().terrainOffset).toBe(0);

        const baseDoc = createImportPresentation('geojson', '测试建筑.geojson');
        const record: any = { id: 'g1', name: '测试建筑.geojson', type: 'geojson', opacity: 0.8, visible: true, presentation: baseDoc };
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C as any,
            getViewer: () => viewer as any,
            listRecords: () => [record],
            findImport: () => ({ entity: batch.primitive, buildingBatch: batch, presentation: baseDoc }),
            commit: (_id, doc) => { record.presentation = doc; },
            draw: { isManaged: () => false, updateStyleById: () => false },
            route: { isManaged: () => false },
        });
        bridge.sync();
        const nextDoc = { ...baseDoc, symbol: { ...baseDoc.symbol, fillColor: '#11aa55' } };
        expect(bridge.apply('g1', nextDoc)).toBe(true);
        const expected = resolvePresentation(nextDoc).symbol.fillColor;
        const color = batch.getUniformState().color;
        expect(Cesium.Color.fromCssColorString(expected).equalsEpsilon(new Cesium.Color(color.red, color.green, color.blue, 1), 1e-4)).toBe(true);
        expect(color.alpha).toBeCloseTo(0.8, 5);
        bridge.dispose();
    });

    it('useCesiumLayerAdapter：压平↔拉伸免遮罩秒切，exportTo2D 直传原始 GeoJSON', async () => {
        setActivePinia(createPinia());
        const appStore = useAppStore();
        const cesiumLayersStore = useCesiumLayersStore();
        const C = makeMockPrimitiveCesium();
        const viewer = makeMockViewer();
        const fc = makeBuildingFC(5);
        const batch = createExtrudedBuildingBatch({
            geojsonData: fc,
            Cesium: C,
            viewer,
            fillColor: '#336699',
        });
        const record: any = {
            id: 'geojson_9',
            name: '合批建筑.geojson',
            type: 'geojson',
            entity: batch.primitive,
            buildingBatch: batch,
            extrusionField: 'height_m',
            extrusionFields: batch.extrusionFields,
        };
        const loadedDataSources = { value: [record] };
        const message = { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() };
        const adapter = useCesiumLayerAdapter({
            getCesium: () => C,
            getViewer: () => viewer,
            message,
            dataImport: {
                loadedDataSources,
                nextId: { current: 10 },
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

        expect(cesiumLayersStore.getRecord('geojson_9')).toMatchObject({
            featureCount: 5,
            extrusionField: 'height_m',
            extrusionFields: ['height_m'],
        });

        // 压平与恢复均走 uniform（零 loading 遮罩）
        expect(await cesiumLayersStore.setExtrusionField('geojson_9', '')).toBe(true);
        expect(appStore.loading).toBe(false);
        expect(batch.getUniformState().extrudeScale).toBe(0);
        expect(record.extrusionField).toBe('');

        expect(await cesiumLayersStore.setExtrusionField('geojson_9', 'height_m')).toBe(true);
        expect(appStore.loading).toBe(false);
        expect(batch.getUniformState().extrudeScale).toBe(1);
        expect(record.extrusionField).toBe('height_m');

        // exportTo2D 无损直传原始 GeoJSON 引用
        const exported = cesiumLayersStore.exportTo2D('geojson_9');
        expect(exported).toEqual({ ok: true, kind: 'geojson', data: fc, name: '合批建筑.geojson' });

        adapter.cleanupAdapter();
    });
});
