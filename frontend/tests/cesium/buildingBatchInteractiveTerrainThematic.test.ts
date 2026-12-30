import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';
import {
    createExtrudedBuildingBatch,
    buildAutoBuildingThematicPresentation,
} from '../../src/domains/cesium/composables/dataImport/extrudedBuildingBatch';
import { buildBatchPickInfoEntity } from '../../src/domains/cesium/composables/dataImport/buildingBatchPicking';
import { createVectorPrimitiveBatch } from '../../src/domains/cesium/composables/dataImport/vectorPrimitiveBatch';
import { mountCesiumVectorData } from '../../src/domains/cesium/composables/dataImport/vectorRenderPipeline';
import { useCesiumBatchPicking } from '../../src/domains/cesium/composables/interaction/useCesiumBatchPicking';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { createCesiumImportResources } from '../../src/domains/cesium/composables/dataImport/cesiumImportResources';
import { executeImport } from '../../src/domains/common/data-import/pipeline';
import { createImportPresentation, mergePresentation } from '../../src/domains/common/portrayal';

function makeRectPolygon(lng: number, lat: number, sizeLng = 0.0002, sizeLat = 0.0002) {
    return {
        type: 'Polygon',
        coordinates: [[
            [lng, lat],
            [lng + sizeLng, lat],
            [lng + sizeLng, lat + sizeLat],
            [lng, lat + sizeLat],
            [lng, lat],
        ]],
    };
}

function makeMockCesium(overrides: Record<string, any> = {}) {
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
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; this.items.splice(0, this.items.length); }
    }
    class MockPointPrimitiveCollection extends MockPrimitiveCollection {}
    class MockBillboardCollection extends MockPrimitiveCollection {}
    class MockPolylineCollection extends MockPrimitiveCollection {}
    class MockAppearance {
        translucent: boolean;
        closed: boolean;
        vertexShaderSource: string;
        fragmentShaderSource: string;
        renderState: any;
        material: any;
        uniforms: Record<string, any> = {};
        constructor(options: any = {}) {
            this.translucent = options.translucent ?? false;
            this.closed = options.closed ?? false;
            this.vertexShaderSource = options.vertexShaderSource ?? '';
            this.fragmentShaderSource = options.fragmentShaderSource ?? '';
            this.renderState = options.renderState;
            this.material = options.material;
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
        normalize?: boolean;
        values: any;
        constructor(options: any) {
            this.componentDatatype = options.componentDatatype;
            this.componentsPerAttribute = options.componentsPerAttribute;
            this.normalize = options.normalize;
            this.values = options.values;
        }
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
        modelMatrix: any;
        show = true;
        name?: string;
        ready = true;
        destroyed = false;
        constructor(options: any) {
            this.geometryInstances = options.geometryInstances;
            this.appearance = options.appearance;
            this.modelMatrix = options.modelMatrix;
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
        GroundPolylinePrimitive: MockGroundPolylinePrimitive,
        GroundPolylineGeometry: MockGroundPolylineGeometry,
        PolygonGeometry: MockPolygonGeometry,
        MaterialAppearance: MockMaterialAppearance,
        PerInstanceColorAppearance: MockPerInstanceColorAppearance,
        PolylineMaterialAppearance: MockPolylineMaterialAppearance,
        PolylineColorAppearance: MockPolylineColorAppearance,
        Material: { fromType: vi.fn((type: string, uniforms: any) => ({ type, uniforms: { ...uniforms } })) },
        ...overrides,
    };
}

function makeMockViewer() {
    const actions = new Map<number, (m: any) => void>();
    const selectedListeners = new Set<(entity: any) => void>();
    const primitivesList: any[] = [];
    const groundList: any[] = [];
    let selectedEntity: any = undefined;
    const makeCol = (list: any[]) => ({
        items: list,
        add: vi.fn((p: any) => { list.push(p); return p; }),
        contains: vi.fn((p: any) => list.includes(p)),
        remove: vi.fn((p: any) => {
            const idx = list.indexOf(p);
            if (idx >= 0) { list.splice(idx, 1); p?.destroy?.(); return true; }
            return false;
        }),
    });
    return {
        isDestroyed: () => false,
        clock: { currentTime: Cesium.JulianDate.now() },
        terrainProvider: { availability: {}, constructor: { name: 'CustomTerrain' } },
        screenSpaceEventHandler: {
            getInputAction: vi.fn((type: number) => actions.get(type)),
            setInputAction: vi.fn((fn: any, type: number) => actions.set(type, fn)),
            removeInputAction: vi.fn((type: number) => actions.delete(type)),
        },
        get selectedEntity() { return selectedEntity; },
        set selectedEntity(next: any) {
            selectedEntity = next;
            for (const fn of [...selectedListeners]) fn(next);
        },
        selectedEntityChanged: {
            addEventListener: vi.fn((fn: (entity: any) => void) => {
                selectedListeners.add(fn);
                return () => selectedListeners.delete(fn);
            }),
            removeEventListener: vi.fn((fn: (entity: any) => void) => selectedListeners.delete(fn)),
        },
        camera: {
            heading: 0,
            pitch: Cesium.Math.toRadians(-38),
            frustum: { fov: Cesium.Math.toRadians(60), aspectRatio: 1.6 },
            getPickRay: vi.fn(() => undefined),
            flyToBoundingSphere: vi.fn(),
            pickEllipsoid: vi.fn(() => undefined),
            changed: { addEventListener: vi.fn(() => vi.fn()) },
            moveEnd: { addEventListener: vi.fn(() => vi.fn()) },
        },
        scene: {
            requestRender: vi.fn(),
            pick: vi.fn(() => undefined),
            canvas: { clientWidth: 1280, clientHeight: 720 },
            globe: { getHeight: vi.fn(() => undefined), pick: vi.fn(() => undefined) },
            primitives: makeCol(primitivesList),
            groundPrimitives: makeCol(groundList),
            postRender: { addEventListener: vi.fn(() => vi.fn()), removeEventListener: vi.fn() },
        },
        __actions: actions,
    };
}

describe('buildingBatch 拾取高亮、真地形逐栋贴地与分类设色', () => {
    it('Shader 保留 in float batchId 并开启背面剔除', () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const fc = {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', id: 'b1', properties: { height_m: 30 }, geometry: makeRectPolygon(113.38, 22.97) }],
        };
        const batch = createExtrudedBuildingBatch({ geojsonData: fc, Cesium: C, viewer, fillColor: 'rgb(80, 140, 200)' });
        expect(batch.primitive.appearance.vertexShaderSource).toContain('in float batchId;');
        expect(batch.primitive.appearance.renderState.cull.enabled).toBe(true);
        expect(batch.primitive.appearance.renderState.cull.face).toBe(Cesium.CullFace.BACK);
        const attrs = batch.primitive.geometryInstances.geometry.attributes;
        expect(attrs.baseHeight).toBeDefined();
        expect(attrs.featureColor).toBeDefined();
        expect(attrs.featureColor.normalize).toBe(true);
        expect(attrs.featureIdx).toBeDefined();
    });

    it('3D 射线棱柱求交：斜视前楼遮挡、孔洞穿透、压平态命中与 GPU 高亮切换', () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const fc = {
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'tall_front',
                    properties: { height_m: 60, name: '前排高楼' },
                    geometry: makeRectPolygon(113.3800, 22.9700, 0.0003, 0.0003),
                },
                {
                    type: 'Feature',
                    id: 'short_back',
                    properties: { height_m: 15, name: '后排矮楼' },
                    geometry: makeRectPolygon(113.3805, 22.9700, 0.0003, 0.0003),
                },
                {
                    type: 'Feature',
                    id: 'courtyard',
                    properties: { height_m: 20, name: '庭院楼' },
                    geometry: {
                        type: 'Polygon',
                        coordinates: [
                            [[113.3820, 22.9700], [113.3830, 22.9700], [113.3830, 22.9710], [113.3820, 22.9710], [113.3820, 22.9700]],
                            [[113.3823, 22.9703], [113.3823, 22.9707], [113.3827, 22.9707], [113.3827, 22.9703], [113.3823, 22.9703]],
                        ],
                    },
                },
            ],
        };
        const batch = createExtrudedBuildingBatch({ geojsonData: fc, Cesium: C, viewer, fillColor: 'rgb(90, 130, 190)' });

        // 从西侧高处斜向射向前排高楼立面，延伸线同时穿过后排矮楼
        const origin = Cesium.Cartesian3.fromDegrees(113.3792, 22.97015, 55);
        const target = Cesium.Cartesian3.fromDegrees(113.38015, 22.97015, 25);
        const dir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, origin, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        viewer.camera.getPickRay.mockReturnValue({ origin, direction: dir });
        const hitFront = batch.pickAtScreenPosition({ x: 100, y: 100 }, viewer, C);
        expect(hitFront?.featureId).toBe('tall_front');

        // 垂直射线穿过庭院孔洞应返回 null
        const holeOrigin = Cesium.Cartesian3.fromDegrees(113.3825, 22.9705, 120);
        const holeTarget = Cesium.Cartesian3.fromDegrees(113.3825, 22.9705, 0);
        const holeDir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(holeTarget, holeOrigin, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        viewer.camera.getPickRay.mockReturnValue({ origin: holeOrigin, direction: holeDir });
        expect(batch.pickAtScreenPosition({ x: 100, y: 100 }, viewer, C)).toBeNull();

        // 压平态命中屋顶与 GPU 高亮 uniform
        batch.setExtrusionField('');
        const flatOrigin = Cesium.Cartesian3.fromDegrees(113.38065, 22.97015, 80);
        const flatTarget = Cesium.Cartesian3.fromDegrees(113.38065, 22.97015, 0);
        const flatDir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(flatTarget, flatOrigin, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        viewer.camera.getPickRay.mockReturnValue({ origin: flatOrigin, direction: flatDir });
        const hitFlat = batch.pickAtScreenPosition({ x: 100, y: 100 }, viewer, C);
        expect(hitFlat?.featureId).toBe('short_back');

        batch.setSelectedFeature(hitFlat!.featureIndex);
        expect(batch.getUniformState().selectedFeatureIndex).toBe(1);
        batch.setSelectedFeature(-1);
        expect(batch.getUniformState().selectedFeatureIndex).toBe(-1);
    });

    it('vectorBatch 挂载拾取令牌、高亮还原与 useCesiumBatchPicking 挂起/透传/XSS 转义', () => {
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const origLeft = vi.fn();
        viewer.screenSpaceEventHandler.setInputAction(origLeft, Cesium.ScreenSpaceEventType.LEFT_CLICK);

        const fc = {
            type: 'FeatureCollection',
            features: Array.from({ length: 205 }, (_, i) => ({
                type: 'Feature',
                id: `pt_${i + 1}`,
                properties: { name: i === 0 ? '<script>alert(1)</script>' : `点_${i + 1}` },
                geometry: { type: 'Point', coordinates: [113.38 + (i % 15) * 0.0005, 22.97 + Math.floor(i / 15) * 0.0005, 10] },
            })),
        };
        const vBatch = createVectorPrimitiveBatch({
            id: 'geojson_v1',
            fileName: 'points.geojson',
            geojsonData: fc,
            Cesium: C,
            viewer,
            presentation: mergePresentation(createImportPresentation('geojson', 'points.geojson'), { pointArchetype: 'dot', iconUrl: '' }),
        });
        const firstPt = vBatch.primitivesCollection.items[0].items[0];
        expect(firstPt.id.__cesiumVectorBatchPick).toBe(true);
        const origSize = firstPt.pixelSize;

        let suspended = false;
        const records = [{ id: 'geojson_v1', name: '测试点', vectorBatch: vBatch }];
        const picking = useCesiumBatchPicking({
            getViewer: () => viewer,
            getCesium: () => C,
            getImportRecords: () => records,
            isPickingSuspended: () => suspended,
        });
        picking.setupBatchPicking();
        const clickHandler = viewer.__actions.get(Cesium.ScreenSpaceEventType.LEFT_CLICK)!;

        // 命中合批点 → 高亮 + 弹安全转义的 InfoBox
        viewer.scene.pick.mockReturnValue({ id: firstPt.id });
        clickHandler({ position: { x: 10, y: 10 } });
        expect(firstPt.pixelSize).toBe(origSize + 4);
        expect(viewer.selectedEntity?.description?.getValue?.(viewer.clock.currentTime) ?? viewer.selectedEntity?.description).toContain('&lt;script&gt;');
        expect(origLeft).not.toHaveBeenCalled();

        // 关闭 InfoBox → 自动清除高亮
        viewer.selectedEntity = undefined;
        expect(firstPt.pixelSize).toBe(origSize);

        // 工具挂起时不拦截点击
        suspended = true;
        clickHandler({ position: { x: 10, y: 10 } });
        expect(firstPt.pixelSize).toBe(origSize);
        suspended = false;

        // 非合批点击透传默认处理器
        viewer.scene.pick.mockReturnValue(undefined);
        clickHandler({ position: { x: 20, y: 20 } });
        expect(origLeft).toHaveBeenCalledTimes(1);

        const safeEntity = buildBatchPickInfoEntity(C, {
            layerId: 'l1', layerName: 'L1', featureId: 'f1', featureIndex: 0,
            properties: { note: '<img src=x onerror=1>' }, position: Cesium.Cartesian3.fromDegrees(113.38, 22.97, 0),
        });
        const html = safeEntity.description?.getValue?.(viewer.clock.currentTime) ?? safeEntity.description;
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img');

        picking.cleanupBatchPicking();
        vBatch.dispose();
    });

    it('丘陵真地形：逐栋 sampleTerrainMostDetailed 烘焙 baseHeight 与裙边，切换字段/样式不丢，并发 stale 作废', async () => {
        const sampleSpy = vi.fn(async (_provider: any, cartos: any[]) =>
            cartos.map((c) => {
                const lng = Cesium.Math.toDegrees(c.longitude);
                const h = 10 + (lng - 113.38) * 10000;
                return { longitude: c.longitude, latitude: c.latitude, height: h };
            }),
        );
        const C = makeMockCesium({ sampleTerrainMostDetailed: sampleSpy });
        const viewer = makeMockViewer();
        const fc = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', id: 'hill_low', properties: { height_m: 18, alt_h: 24 }, geometry: makeRectPolygon(113.3800, 22.9700, 0.0002, 0.0002) },
                // 跨度 > 35m 的大坡地建筑（触发四角采样与裙边）
                { type: 'Feature', id: 'hill_wide', properties: { height_m: 22, alt_h: 30 }, geometry: makeRectPolygon(113.3850, 22.9700, 0.0012, 0.0005) },
            ],
        };
        const batch = createExtrudedBuildingBatch({ geojsonData: fc, Cesium: C, viewer, fillColor: 'rgb(100, 140, 180)' });
        const res = await batch.fitToTerrain(viewer, C);
        expect(res.mode).toBe('per-building');
        expect(res.maxHeight).toBeGreaterThan(res.minHeight + 40);
        expect(batch.getUniformState().terrainActive).toBe(1);

        // 大坡地建筑立面底边应低于质心高程（防悬空裙边）
        const attrs = batch.primitive.geometryInstances.geometry.attributes;
        const baseArr: Float32Array = attrs.baseHeight.values;
        const fidxArr: Float32Array = attrs.featureIndices?.values;
        void fidxArr;
        let wideMin = Infinity;
        let wideMax = -Infinity;
        const fiAttr: Float32Array = attrs.featureIdx.values;
        for (let i = 0; i < baseArr.length; i += 1) {
            if (fiAttr[i] === 1) {
                if (baseArr[i] < wideMin) wideMin = baseArr[i];
                if (baseArr[i] > wideMax) wideMax = baseArr[i];
            }
        }
        expect(wideMin).toBeLessThan(wideMax - 4);

        // 切换高度字段后仍保留已烘焙地形高程
        batch.setExtrusionField('alt_h');
        expect(batch.getUniformState().terrainActive).toBe(1);
        const afterRebuildBase: Float32Array = batch.primitive.geometryInstances.geometry.attributes.baseHeight.values;
        expect(afterRebuildBase.some((v) => v > 50)).toBe(true);

        // resetTerrain 瞬时归零 u_terrainActive 并作废在途异步请求
        let resolveSlow!: (v: any[]) => void;
        sampleSpy.mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }));
        const pending = batch.fitToTerrain(viewer, C);
        batch.resetTerrain();
        resolveSlow([]);
        const staleRes = await pending;
        expect(staleRes.stale).toBe(true);
        expect(batch.getUniformState().terrainActive).toBe(0);
    });

    it('vectorBatch 点要素异步走 sampleTerrainBatch，resetTerrain 作废在途采样', async () => {
        const sampleSpy = vi.fn(async (_provider: any, cartos: any[]) =>
            cartos.map((c, idx) => ({ longitude: c.longitude, latitude: c.latitude, height: 100 + idx })),
        );
        const C = makeMockCesium({ sampleTerrainMostDetailed: sampleSpy });
        const viewer = makeMockViewer();
        const fc = {
            type: 'FeatureCollection',
            features: Array.from({ length: 205 }, (_, i) => ({
                type: 'Feature', id: `p_${i + 1}`, properties: {},
                geometry: { type: 'Point', coordinates: [113.38 + (i % 15) * 0.001, 22.97 + Math.floor(i / 15) * 0.001, 5] },
            })),
        };
        const batch = createVectorPrimitiveBatch({
            id: 'gp_t', geojsonData: fc, Cesium: C, viewer,
            presentation: mergePresentation(createImportPresentation('geojson', 'pts.geojson'), { pointArchetype: 'dot', iconUrl: '' }),
        });
        expect(await batch.fitToTerrain(viewer, C)).toBe(205);
        const p0 = batch.primitivesCollection.items[0].items[0];
        expect(Cesium.Cartographic.fromCartesian(p0.position).height).toBeCloseTo(100.5, 2);

        batch.resetTerrain();
        expect(Cesium.Cartographic.fromCartesian(p0.position).height).toBeCloseTo(5, 2);
        batch.dispose();
    });

    it('按用途/高度自动分类设色、不覆盖 2D→3D sidecar，且 presentationBridge 暴露全属性字段', () => {
        setActivePinia(createPinia());
        const baseDoc = createImportPresentation('geojson', 'city.geojson');
        const usageFc = {
            type: 'FeatureCollection',
            features: Array.from({ length: 210 }, (_, i) => ({
                type: 'Feature', id: `u_${i + 1}`,
                properties: { height_m: 12 + (i % 6) * 8, usage: i % 3 === 0 ? '住宅' : i % 3 === 1 ? '商业' : '办公' },
                geometry: makeRectPolygon(113.38 + (i % 20) * 0.0004, 22.97 + Math.floor(i / 20) * 0.0004),
            })),
        };
        const autoUsage = buildAutoBuildingThematicPresentation(baseDoc, usageFc, 'height_m');
        expect(autoUsage.renderer.type).toBe('unique');
        if (autoUsage.renderer.type === 'unique') expect(autoUsage.renderer.field).toBe('usage');

        const heightOnlyFc = {
            type: 'FeatureCollection',
            features: Array.from({ length: 210 }, (_, i) => ({
                type: 'Feature', id: `h_${i + 1}`,
                properties: { height_m: 10 + (i % 10) * 7 },
                geometry: makeRectPolygon(113.38 + (i % 20) * 0.0004, 22.97 + Math.floor(i / 20) * 0.0004),
            })),
        };
        const autoHeight = buildAutoBuildingThematicPresentation(baseDoc, heightOnlyFc, 'height_m');
        expect(autoHeight.renderer.type).toBe('class-breaks');

        // 2D→3D sidecar（autoThematicBuilding: false）保留原样式
        const C = makeMockCesium();
        const viewer = makeMockViewer();
        const custom2d = mergePresentation(baseDoc, { fillColor: 'rgb(20, 180, 120)' });
        const kept = mountCesiumVectorData({
            id: 'b_keep', geojsonData: usageFc, presentation: custom2d, Cesium: C, viewer, autoThematicBuilding: false,
        });
        expect(kept?.presentation?.renderer.type).toBe('single');
        expect(kept?.buildingBatch?.getUniformState().classified).toBe(false);

        // 直导 3D 自动主题色 + bridge 全字段与 single ↔ unique 切换
        const themed = mountCesiumVectorData({
            id: 'b_theme', geojsonData: usageFc, presentation: baseDoc, Cesium: C, viewer, autoThematicBuilding: true,
        });
        expect(themed?.buildingBatch?.getUniformState().classified).toBe(true);
        const colors: Uint8Array = themed!.buildingBatch!.primitive.geometryInstances.geometry.attributes.featureColor.values;
        expect(colors.some((v, idx) => idx % 4 !== 3 && v < 255)).toBe(true);

        const rec: any = { id: 'b_theme', name: 'city.geojson', type: 'geojson', opacity: 1, visible: true, presentation: themed!.presentation };
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C as any,
            getViewer: () => viewer as any,
            listRecords: () => [rec],
            findImport: () => ({ entity: themed!.entity, buildingBatch: themed!.buildingBatch, presentation: themed!.presentation }),
            commit: (_id, d) => { rec.presentation = d; },
            draw: { isManaged: () => false, updateStyleById: () => false },
            route: { isManaged: () => false },
        });
        bridge.sync();
        // 切回单色 → classified=false 且顶点色重置全白
        const singleDoc = { ...baseDoc, renderer: { type: 'single' as const } };
        expect(bridge.apply('b_theme', singleDoc)).toBe(true);
        expect(themed!.buildingBatch!.getUniformState().classified).toBe(false);
        const whiteColors: Uint8Array = themed!.buildingBatch!.primitive.geometryInstances.geometry.attributes.featureColor.values;
        expect(whiteColors.every((v) => v === 255)).toBe(true);
        bridge.dispose();
        kept?.buildingBatch?.dispose();
        themed?.buildingBatch?.dispose();
    });

    it('真实 executeImport + createCesiumImportResources + commit：提交后重建/贴地/分类不误杀，提交前失败自动回滚', async () => {
        const sampleSpy = vi.fn(async (_provider: any, cartos: any[]) =>
            cartos.map((c) => ({ longitude: c.longitude, latitude: c.latitude, height: 35 })),
        );
        const C = makeMockCesium({ sampleTerrainMostDetailed: sampleSpy });
        const realViewer = makeMockViewer();
        const fc = {
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', id: 'c1', properties: { height_m: 16, alt_h: 28, usage: '住宅' }, geometry: makeRectPolygon(113.380, 22.970) },
                { type: 'Feature', id: 'c2', properties: { height_m: 32, alt_h: 44, usage: '商业' }, geometry: makeRectPolygon(113.381, 22.970) },
            ],
        };
        const baseDoc = createImportPresentation('geojson', 'commit_test.geojson');
        let createdBatch: any = null;

        const okRes = await executeImport(
            { sceneId: 'test-batch-commit', engine: 'cesium', source: { kind: 'test' }, displayName: 'commit_b' },
            async (context) => {
                const owned = createCesiumImportResources(context, realViewer, C);
                createdBatch = createExtrudedBuildingBatch({
                    geojsonData: fc, Cesium: C, viewer: owned.getViewer(), fillColor: 'rgb(100, 140, 180)', presentation: baseDoc,
                });
                context.commit({ sceneId: 'test-batch-commit', engine: 'cesium', layerId: 'b1', tocNodeId: 'cesium:b1' });
                await owned.afterCommit();
            },
        );
        expect(okRes.status).toBe('succeeded');
        expect(realViewer.scene.primitives.items).toHaveLength(1);
        expect(realViewer.scene.requestRender).toHaveBeenCalled();

        // 提交后再执行 fitToTerrain / applyPresentation / setExtrusionField，均不得被 ImportResourceScope 误杀
        await createdBatch.fitToTerrain(realViewer, C);
        expect(realViewer.scene.primitives.items).toHaveLength(1);
        expect(createdBatch.primitive.isDestroyed()).toBe(false);
        expect(realViewer.scene.primitives.items[0]).toBe(createdBatch.primitive);

        const classifiedDoc = buildAutoBuildingThematicPresentation(baseDoc, fc, 'height_m');
        createdBatch.applyPresentation(classifiedDoc, 0.9);
        expect(realViewer.scene.primitives.items).toHaveLength(1);
        expect(createdBatch.primitive.isDestroyed()).toBe(false);
        expect(realViewer.scene.primitives.items[0]).toBe(createdBatch.primitive);

        createdBatch.setExtrusionField('alt_h');
        expect(realViewer.scene.primitives.items).toHaveLength(1);
        expect(createdBatch.primitive.isDestroyed()).toBe(false);
        expect(realViewer.scene.primitives.items[0]).toBe(createdBatch.primitive);
        createdBatch.dispose();

        // 提交前抛错取消 → 自动回滚销毁无泄漏
        const failRes = await executeImport(
            { sceneId: 'test-batch-rollback', engine: 'cesium', source: { kind: 'test' }, displayName: 'rollback_b' },
            async (context) => {
                const owned = createCesiumImportResources(context, realViewer, C);
                createExtrudedBuildingBatch({
                    geojsonData: fc, Cesium: C, viewer: owned.getViewer(), fillColor: 'rgb(100, 140, 180)',
                });
                throw new Error('simulated cancel before commit');
            },
        );
        expect(failRes.status).toBe('failed');
        expect(realViewer.scene.primitives.items).toHaveLength(0);
    });

    it('真实 executeImport + commit 挂载 vectorBatch：提交后高亮与样式重建存活，异步租约绑定真 viewer', async () => {
        const C = makeMockCesium();
        const realViewer = makeMockViewer();
        (realViewer.scene as any).requestRenderMode = true;
        // 强制 GroundPrimitive 初始为未就绪异步态，验证租约绑定在 realViewer
        const OrigGround = C.GroundPrimitive;
        C.GroundPrimitive = class AsyncGround extends OrigGround {
            ready = false;
        };
        const polyFc = {
            type: 'FeatureCollection',
            features: Array.from({ length: 205 }, (_, i) => ({
                type: 'Feature', id: `vp_${i + 1}`, properties: { group: i % 2 === 0 ? 'A' : 'B' },
                geometry: makeRectPolygon(113.38 + (i % 15) * 0.0004, 22.97 + Math.floor(i / 15) * 0.0004),
            })),
        };
        const baseDoc = createImportPresentation('geojson', 'v_commit.geojson');
        let createdVectorBatch: any = null;

        const res = await executeImport(
            { sceneId: 'test-vbatch-commit', engine: 'cesium', source: { kind: 'test' }, displayName: 'commit_v' },
            async (context) => {
                const owned = createCesiumImportResources(context, realViewer, C);
                createdVectorBatch = createVectorPrimitiveBatch({
                    id: 'v_c1', fileName: 'v_commit.geojson', geojsonData: polyFc, Cesium: C, viewer: owned.getViewer(), presentation: baseDoc,
                });
                context.commit({ sceneId: 'test-vbatch-commit', engine: 'cesium', layerId: 'v_c1', tocNodeId: 'cesium:v_c1' });
                await owned.afterCommit();
            },
        );
        expect(res.status).toBe('succeeded');
        // 租约必须挂在真实 realViewer 上而非 wrappedViewer
        expect((realViewer.scene as any).requestRenderMode).toBe(false);
        expect(realViewer.scene.groundPrimitives.items).toHaveLength(1);

        // 提交后分类重绘与高亮图元均存活于 realViewer.scene.groundPrimitives
        createdVectorBatch.applyPresentation({ ...baseDoc, renderer: { type: 'unique', field: 'group', values: [] } }, 0.8);
        createdVectorBatch.setSelectedFeature('vp_1');
        expect(createdVectorBatch.groundCollection.items.some((p: any) => !p.isDestroyed())).toBe(true);
        expect(realViewer.scene.groundPrimitives.items).toHaveLength(1);
        createdVectorBatch.dispose();
        expect(realViewer.scene.groundPrimitives.items).toHaveLength(0);
    });
});
