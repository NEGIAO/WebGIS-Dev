import { afterEach, describe, expect, it, vi } from 'vitest';
import { ref, shallowRef } from 'vue';
import { File as NodeFile } from 'node:buffer';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import Polygon from 'ol/geom/Polygon';
import LineString from 'ol/geom/LineString';
import { createStyleDocument } from '../../src/domains/common/portrayal';
import { applyCesiumEntityPresentation, disposeCesiumEntityPresentation } from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';
import { createVectorGroundStrategy } from '../../src/domains/cesium/composables/terrain/strategies/vectorGroundStrategy';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { useCesiumSceneFacade } from '../../src/domains/cesium/composables/interaction/useCesiumSceneFacade';
import { applyOnImport, reapplyAllOnTerrainChange } from '../../src/domains/cesium/composables/terrain/groundPlacementService';
import { clearPendingGroundFits, pendingGroundFitCount } from '../../src/domains/cesium/composables/terrain/terrainReadiness';

vi.mock('@common/layer-tree/stores/useTOCStore', () => ({ useTOCStore: () => ({}) }));
vi.mock('@common/composables/useTimerRegistry', () => ({ useTimerRegistry: () => ({ later: vi.fn() }) }));

const time = C.JulianDate.fromIso8601('2026-12-14T00:00:00Z');
const ring = () => C.Cartesian3.fromDegreesArrayHeights([110, 30, 0, 110.001, 30, 0, 110.001, 30.001, 0]);
const sources: C.CustomDataSource[] = [];
afterEach(() => {
    sources.splice(0).forEach((source) => disposeCesiumEntityPresentation(source.entities));
    clearPendingGroundFits();
});
function source() { const data = new C.CustomDataSource(); sources.push(data); return data; }

/** 原生 updater 的最小地形场景，不用模拟图形属性或 SDK 高度参考。 */
function terrainScene() {
    return { globe: {}, ellipsoid: C.Ellipsoid.WGS84, frameState: { context: { depthTexture: true } },
        context: { stencilBuffer: true }, terrainProviderChanged: new C.Event(), morphComplete: new C.Event(),
        getHeight: () => 350, updateHeight: () => () => {}, requestRender: vi.fn() };
}
function applyTransferredStyle(data: C.CustomDataSource, color = '#345678') {
    return applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace',
        fillColor: color, strokeColor: '#123456', strokeWidth: 3, casingWidth: 1,
        label: { enabled: true, text: '二维迁入' } }), { time });
}
function expectNativeGround(entity: C.Entity, scene: ReturnType<typeof terrainScene>) {
    const updater = new C.PolygonGeometryUpdater(entity, scene as unknown as C.Scene);
    try { expect(updater.onTerrain).toBe(true); } finally { updater.destroy(); }
}

describe('ground placement survives transferred 2D styles', () => {
    it('the real import facade reapplies a transferred style through its bridge without undoing post-import grounding', async () => {
        const feature = new Feature({ geometry: new Polygon([[[110, 30, 0], [110.001, 30, 0], [110.001, 30.001, 0], [110, 30, 0]]]) });
        feature.setId('toc-lake');
        const exported = new GeoJSON().writeFeaturesObject([feature], { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:4326' });
        const file = new NodeFile([JSON.stringify(exported)], 'toc-lake.geojson');
        const loadedDataSources = shallowRef<any[]>([]);
        const records: any[] = [];
        const scene = terrainScene();
        const viewer = { scene, entities: new C.EntityCollection(), isDestroyed: () => false,
            terrainProvider: {}, clock: { currentTime: time, onTick: new C.Event() },
            camera: { changed: new C.Event(), moveEnd: new C.Event() } };
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C, getViewer: () => viewer as unknown as C.Viewer,
            listRecords: () => records, findImport: (id) => loadedDataSources.value.find((record) => record.id === id),
            commit: (id, document) => { records.find((record) => record.id === id).presentation = document; },
            draw: { isManaged: () => false, updateStyleById: () => false }, route: { isManaged: () => false },
        });
        const message = { warning: vi.fn(), error: vi.fn(), success: vi.fn() };
        const facade = useCesiumSceneFacade({
            getCesium: () => C, getViewer: () => viewer, emit: vi.fn(), message,
            cesiumReady: ref(true), activeBasemap: ref(''), basemapOptions: ref([]), layers: {}, syncBasemapToUrl: vi.fn(),
            dataImport: { loadedDataSources }, handleDataImport: async ({ files }: { files: NodeFile[] }) => {
                const data = await C.GeoJsonDataSource.load(JSON.parse(await files[0].text()), { clampToGround: true });
                sources.push(data);
                const record = { id: 'toc-transferred-lake', type: 'geojson', entity: data };
                loadedDataSources.value = [record]; records.push(record);
                // 容器的默认 pre 表达 watcher 先注册，post 贴地 watcher 随后执行。
                bridge.sync();
                await createVectorGroundStrategy().fit({ record, viewer, Cesium: C });
                return [record];
            },
        });
        try {
            const result = await facade.importUserData({ resources: [file as unknown as File],
                presentation: createStyleDocument({ sourcePolicy: 'replace', fillColor: '#123456',
                    label: { enabled: true, text: '从二维右键导入' } }) });
            expect(result.presentationResult.success).toBe(true);
            const lake = loadedDataSources.value[0].entity.entities.getById('toc-lake');
            expect(lake.polygon.perPositionHeight.getValue(time)).toBe(false);
            expectNativeGround(lake, scene);
            expect(lake.label.text.getValue(time)).toBe('从二维右键导入');
            expect(message.warning).not.toHaveBeenCalled();
        } finally { bridge.dispose(); }
    });

    it('keeps OL-exported XYZ lakes, roads, points and building volumes grounded after style delivery', async () => {
        // OL 的 KML/SHP 图层可能自带 XYZ；真实 GeoJSON writer 保留其第三维。
        const lakeFeature = new Feature({ geometry: new Polygon([[[110, 30, 0], [110.001, 30, 0], [110.001, 30.001, 0], [110, 30, 0]]]) });
        lakeFeature.setId('lake');
        const roadFeature = new Feature({ geometry: new LineString([[110, 30, 0], [110.001, 30.001, 0]]) });
        roadFeature.setId('road');
        const exported = new GeoJSON().writeFeaturesObject([lakeFeature, roadFeature], {
            dataProjection: 'EPSG:4326', featureProjection: 'EPSG:4326',
        });
        const data = await C.GeoJsonDataSource.load(exported, { clampToGround: true });
        sources.push(data);
        const lake = data.entities.getById('lake')!;
        const road = data.entities.getById('road')!;
        const point = data.entities.add({ position: C.Cartesian3.fromDegrees(110, 30, 0), point: { color: C.Color.RED } });
        const building = data.entities.add({ polygon: { hierarchy: ring(), height: 0, extrudedHeight: 42 }, properties: { name: '建筑' } });
        const scene = terrainScene();
        // GeoJsonDataSource 对三维坐标优先 perPositionHeight，首次表达注册发生在 post 贴地前。
        expect(lake.polygon?.perPositionHeight?.getValue(time)).toBe(true);
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'preserve' }), { time });
        await createVectorGroundStrategy().fit({ record: { entity: data }, Cesium: C, viewer: { terrainProvider: {}, scene } });

        for (const color of ['#345678', '#876543']) {
            applyTransferredStyle(data, color);
            expect(lake.polygon?.perPositionHeight?.getValue(time)).toBe(false);
            expect(lake.polygon?.height).toBeUndefined();
            expectNativeGround(lake, scene);
            expect(road.polyline?.clampToGround?.getValue(time)).toBe(true);
            expect(point.point?.heightReference?.getValue(time)).toBe(C.HeightReference.CLAMP_TO_GROUND);
            expect(building.polygon?.height?.getValue(time)).toBe(0);
            expect(building.polygon?.extrudedHeight?.getValue(time)).toBe(42);
            expect(building.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
            expect(building.polygon?.extrudedHeightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        }
    });

    it('keeps terrain enabled after import from being undone by the next style edit', async () => {
        const data = source();
        const lake = data.entities.add({ polygon: { hierarchy: ring(), perPositionHeight: true } });
        const viewer = { terrainProvider: new C.EllipsoidTerrainProvider() as unknown, scene: terrainScene() };
        const record = { id: 'deferred-transfer', type: 'geojson', entity: data };
        applyTransferredStyle(data);
        expect((await applyOnImport({ record, viewer, Cesium: C })).reason).toBe('deferred');
        expect(pendingGroundFitCount()).toBe(1);
        viewer.terrainProvider = {};
        await reapplyAllOnTerrainChange({ records: [record], viewer, Cesium: C });
        expectNativeGround(lake, viewer.scene);
        applyTransferredStyle(data, '#abcdef');
        expect(lake.polygon?.perPositionHeight?.getValue(time)).toBe(false);
        expectNativeGround(lake, viewer.scene);
    });

    it('keeps a later reset when the cached appearance was captured while grounded', async () => {
        const data = source();
        const building = data.entities.add({ polygon: { hierarchy: ring(), height: 0, extrudedHeight: 30 } });
        const road = data.entities.add({ polyline: { positions: ring(), clampToGround: false } });
        const point = data.entities.add({ position: C.Cartesian3.fromDegrees(110, 30), point: {} });
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene: terrainScene() }, Cesium: C };
        await strategy.fit(ctx);
        applyTransferredStyle(data);
        await strategy.reset(ctx);
        applyTransferredStyle(data, '#abcdef');
        expect(building.polygon?.heightReference).toBeUndefined();
        expect(building.polygon?.extrudedHeightReference).toBeUndefined();
        expect(road.polyline?.clampToGround?.getValue(time)).toBe(false);
        expect(point.point?.heightReference).toBeUndefined();
    });

    it('preserves later dynamic geometry and position properties when changing appearance', () => {
        const data = source();
        const area = data.entities.add({ polygon: { hierarchy: ring(), height: 20 } });
        const road = data.entities.add({ polyline: { positions: ring() } });
        const point = data.entities.add({ position: C.Cartesian3.fromDegrees(110, 30), point: {} });
        applyTransferredStyle(data);
        const hierarchy = new C.CallbackProperty(() => new C.PolygonHierarchy(ring()), false);
        const height = new C.CallbackProperty(() => 80, false);
        const positions = new C.CallbackProperty(() => ring(), false);
        const position = new C.CallbackPositionProperty(() => C.Cartesian3.fromDegrees(111, 31, 120), false);
        area.polygon!.hierarchy = hierarchy;
        area.polygon!.height = height;
        road.polyline!.positions = positions;
        point.position = position;
        applyTransferredStyle(data, '#abcdef');
        expect(area.polygon!.hierarchy).toBe(hierarchy);
        expect(area.polygon!.height).toBe(height);
        expect(road.polyline!.positions).toBe(positions);
        expect(point.position).toBe(position);
        expect(C.Cartographic.fromCartesian(point.position!.getValue(time)!).height).toBeCloseTo(120, 3);
    });

    it('keeps derived polygon outline aligned with fill across clampToGround, reset, and extrusion transitions', async () => {
        const data = source();
        const parcel = data.entities.add({
            id: 'parcel-1',
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
            },
        });
        const scene = terrainScene();
        const strategy = createVectorGroundStrategy();
        const ctx = { record: { entity: data }, viewer: { terrainProvider: {}, scene }, Cesium: C };

        // 模拟实际加载顺序：先编译复杂符号（此时 height=0），再执行 post 贴地策略
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#D94848',
            fillOpacity: 0.25,
            fillPattern: 'hatch',
            strokeColor: '#992626',
            strokeWidth: 2.5,
        }), { time });

        const outline = () => data.entities.getById('parcel-1:portrayal:outline:0');
        expect(outline()?.polyline?.clampToGround?.getValue(time)).toBe(false);
        expect(outline()?.polyline?.zIndex).toBeUndefined();

        await strategy.fit(ctx);
        expectNativeGround(parcel, scene);
        expect(outline()?.polyline?.clampToGround?.getValue(time)).toBe(true);
        expect(outline()?.polyline?.zIndex?.getValue(time)).toBe(2);

        await strategy.reset(ctx);
        expect(outline()?.polyline?.clampToGround?.getValue(time)).toBe(false);
        expect(outline()?.polyline?.zIndex).toBeUndefined();

        // 切换为相对地形拉伸体：移除派生折线，回退原生面描边
        parcel.polygon!.height = new C.ConstantProperty(0);
        parcel.polygon!.extrudedHeight = new C.ConstantProperty(25);
        parcel.polygon!.heightReference = new C.ConstantProperty(C.HeightReference.RELATIVE_TO_GROUND);
        parcel.polygon!.extrudedHeightReference = new C.ConstantProperty(C.HeightReference.RELATIVE_TO_GROUND);
        expect(outline()).toBeUndefined();
        expect(parcel.polygon?.outline?.getValue(time)).toBe(true);
    });

    it('supports manual extrusion field activation after grounded import without recreating temp outlines', async () => {
        const { applyVectorExtrusionField } = await import('../../src/domains/cesium/composables/dataImport/vectorExtrusion');
        const data = source();
        const parcel = data.entities.add({
            id: 'manual-b1',
            properties: { height: 32 },
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
            },
        });
        const scene = terrainScene();
        const strategy = createVectorGroundStrategy();
        await strategy.fit({ record: { entity: data }, viewer: { terrainProvider: {}, scene }, Cesium: C });
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#D94848',
            fillOpacity: 0.3,
            fillPattern: 'hatch',
            strokeColor: '#992626',
            strokeWidth: 2,
        }), { time });

        expect(data.entities.getById('manual-b1:portrayal:outline:0')?.polyline?.clampToGround?.getValue(time)).toBe(true);

        // 记录集合新增事件：切换到 RELATIVE_TO_GROUND 拉伸不应再创建任何临时折线实体
        let addedCount = 0;
        const removeListener = data.entities.collectionChanged.addEventListener((_col, added) => {
            addedCount += added.length;
        });
        try {
            const extruded = applyVectorExtrusionField(data, C, 'height');
            expect(extruded).toBe(1);
            expect(addedCount).toBe(0);
        } finally {
            removeListener();
        }
        expect(parcel.polygon?.height?.getValue(time)).toBe(0);
        expect(parcel.polygon?.extrudedHeight?.getValue(time)).toBe(32);
        expect(parcel.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        expect(parcel.polygon?.extrudedHeightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        expect(data.entities.getById('manual-b1:portrayal:outline:0')).toBeUndefined();
        expect(parcel.polygon?.outline?.getValue(time)).toBe(true);

        // 再取消拉伸：恢复贴地并自动重建贴地派生描边
        applyVectorExtrusionField(data, C, '');
        expect(parcel.polygon?.extrudedHeight).toBeUndefined();
        expect(parcel.polygon?.height).toBeUndefined();
        expect(parcel.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.CLAMP_TO_GROUND);
        expect(data.entities.getById('manual-b1:portrayal:outline:0')?.polyline?.clampToGround?.getValue(time)).toBe(true);
    });

    it('suspends derived outline sync during batch extrusion and rebuilds once on resume', async () => {
        const { applyVectorExtrusionField } = await import('../../src/domains/cesium/composables/dataImport/vectorExtrusion');
        const { setPolygonOutlineSyncSuspended, isPolygonOutlineSyncSuspended } = await import(
            '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler'
        );
        const data = source();
        const parcel = data.entities.add({
            id: 'suspend-b1',
            properties: { height: 20 },
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
            },
        });
        const scene = terrainScene();
        const strategy = createVectorGroundStrategy();
        await strategy.fit({ record: { entity: data }, viewer: { terrainProvider: {}, scene }, Cesium: C });
        const styleDoc = () => createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#D94848',
            fillOpacity: 0.3,
            fillPattern: 'hatch',
            strokeColor: '#992626',
            strokeWidth: 2,
        });
        applyCesiumEntityPresentation(C, data.entities, styleDoc(), { time });
        expect(data.entities.getById('suspend-b1:portrayal:outline:0')).toBeDefined();

        let added = 0;
        let removed = 0;
        const listener = data.entities.collectionChanged.addEventListener((_col, addedList, removedList) => {
            added += addedList.length;
            removed += removedList.length;
        });
        try {
            setPolygonOutlineSyncSuspended(true);
            expect(isPolygonOutlineSyncSuspended()).toBe(true);
            const extruded = applyVectorExtrusionField(data, C, 'height');
            expect(extruded).toBe(1);
            // 挂起期间：既不新增也不移除派生实体，原贴地轮廓保持原样（逐属性写入本会触发重建）
            expect(added).toBe(0);
            expect(removed).toBe(0);
            expect(data.entities.getById('suspend-b1:portrayal:outline:0')?.polyline?.clampToGround?.getValue(time)).toBe(true);
            expect(parcel.polygon?.outline?.getValue(time)).toBe(false);
        } finally {
            setPolygonOutlineSyncSuspended(false);
            listener();
        }
        expect(isPolygonOutlineSyncSuspended()).toBe(false);

        // 恢复后统一重编译一次：派生折线移除，轮廓与填充落在同一表面
        applyCesiumEntityPresentation(C, data.entities, styleDoc(), { time });
        expect(data.entities.getById('suspend-b1:portrayal:outline:0')).toBeUndefined();
        expect(parcel.polygon?.outline?.getValue(time)).toBe(true);
        expect(parcel.polygon?.extrudedHeight?.getValue(time)).toBe(20);
        expect(parcel.polygon?.heightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
    });

    it('batches outline sync during vectorGroundStrategy.fit, aligns zIndex above polygon, deduplicates closing vertices, and skips opacity rewrite at 1', async () => {
        const { polygonOutlineRings } = await import('../../src/domains/cesium/services/portrayal/cesiumPortrayalGeometry');
        const data = source();
        const rawRing = ring();
        const dupRing = [rawRing[0], rawRing[0], rawRing[1], rawRing[2], rawRing[0]];
        const parcel = data.entities.add({
            id: 'batch-p1',
            polygon: {
                hierarchy: new C.PolygonHierarchy(dupRing),
                height: 0,
                zIndex: 10,
            },
        });
        const parcel2 = data.entities.add({
            id: 'batch-p2',
            polygon: {
                hierarchy: new C.PolygonHierarchy(rawRing),
                height: 0,
            },
        });
        const scene = terrainScene();
        const styleDoc = createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#D94848',
            fillOpacity: 0.4,
            fillPattern: 'hatch',
            strokeColor: '#992626',
            strokeWidth: 2,
        });
        applyCesiumEntityPresentation(C, data.entities, styleDoc, { time });
        // 共享图案纹理常量属性引用
        expect((parcel.polygon!.material as C.ImageMaterialProperty).image)
            .toBe((parcel2.polygon!.material as C.ImageMaterialProperty).image);

        // 连续重复顶点去重且保留正确闭合首尾点（4 个有效点 = 3 顶点 + 闭合点）
        const computedRings = polygonOutlineRings(C, parcel.polygon!, time);
        expect(computedRings.rings[0]).toHaveLength(4);

        const listener = vi.fn();
        const remove = data.entities.collectionChanged.addEventListener(listener);
        try {
            await createVectorGroundStrategy().fit({ record: { entity: data }, viewer: { terrainProvider: {}, scene }, Cesium: C });
        } finally {
            remove();
        }
        // 批处理挂起期间仅在 resumeEvents() 时发出一次集合变更，派生轮廓 zIndex 严格高于所在面
        expect(listener).toHaveBeenCalledTimes(1);
        expect(data.entities.getById('batch-p1:portrayal:outline:0')?.polyline?.zIndex?.getValue(time)).toBe(11);
        expect(data.entities.getById('batch-p2:portrayal:outline:0')?.polyline?.zIndex?.getValue(time)).toBe(2);

        // opacity === 1 时不触发 applyVectorDataSourceOpacity 颜色二次改写
        const viewer = { scene, entities: new C.EntityCollection(), isDestroyed: () => false,
            terrainProvider: {}, clock: { currentTime: time, onTick: new C.Event() },
            camera: { changed: new C.Event(), moveEnd: new C.Event() } };
        const records = [{ id: 'op-1', type: 'geojson', opacity: 1, visible: true, presentation: styleDoc }];
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C, getViewer: () => viewer as unknown as C.Viewer,
            listRecords: () => records, findImport: () => ({ entity: data, presentation: styleDoc }),
            commit: vi.fn(), draw: { isManaged: () => false, updateStyleById: () => false }, route: { isManaged: () => false },
        });
        try {
            const colorBefore = (parcel.polygon!.material as C.ImageMaterialProperty).color;
            expect(bridge.apply('op-1', styleDoc, true)).toBe(true);
            expect((parcel.polygon!.material as C.ImageMaterialProperty).color).toBe(colorBefore);
        } finally {
            bridge.dispose();
        }
    });

    it('renders extruded polygons with opaque solid primary fillColor without mutating 2D StyleDocument', () => {
        const data = source();
        const extruded = data.entities.add({
            id: 'ext-hatch',
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
                extrudedHeight: 36,
            },
        });
        const flat = data.entities.add({
            id: 'flat-hatch',
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
            },
        });
        const doc = createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#D94848',
            fillOpacity: 0.54,
            fillPattern: 'hatch',
            strokeColor: '#992626',
            strokeWidth: 2,
            lineDash: 'dash',
            casingWidth: 1,
        });

        applyCesiumEntityPresentation(C, data.entities, doc, { time });

        // 拉伸面：强制不透明纯色复用 2D 主色，无 ImageMaterialProperty，且派生描边不使用虚线材质
        expect(extruded.polygon!.material).toBeInstanceOf(C.ColorMaterialProperty);
        const extrudedColor = (extruded.polygon!.material as C.ColorMaterialProperty).color!.getValue(time) as C.Color;
        const expected = C.Color.fromCssColorString('#D94848');
        expect(extrudedColor.red).toBeCloseTo(expected.red, 5);
        expect(extrudedColor.green).toBeCloseTo(expected.green, 5);
        expect(extrudedColor.blue).toBeCloseTo(expected.blue, 5);
        expect(extrudedColor.alpha).toBeCloseTo(1, 5);
        expect(data.entities.getById('ext-hatch:portrayal:outline:0')?.polyline?.material).toBeInstanceOf(C.ColorMaterialProperty);

        // 混合图层中未拉伸面仍保留 2D 纹理符号；原始 StyleDocument 未被改写
        expect(flat.polygon!.material).toBeInstanceOf(C.ImageMaterialProperty);
        expect(doc.symbolOverrides.fillPattern).toBe('hatch');
        expect(doc.symbolOverrides.fillOpacity).toBe(0.54);
        expect(doc.symbolOverrides.lineDash).toBe('dash');

        // 取消拉伸后按原 StyleDocument 重编译，完整恢复 2D 纹理与虚线符号
        extruded.polygon!.extrudedHeight = undefined;
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(extruded.polygon!.material).toBeInstanceOf(C.ImageMaterialProperty);
        expect(data.entities.getById('ext-hatch:portrayal:outline:0')?.polyline?.material).toBeInstanceOf(C.PolylineDashMaterialProperty);
    });

    it('downgrades preserved ImageMaterialProperty to opaque solid fill on extruded polygons', () => {
        const data = source();
        const preserved = data.entities.add({
            id: 'ext-preserve',
            polygon: {
                hierarchy: new C.PolygonHierarchy(ring()),
                height: 0,
                extrudedHeight: 24,
                material: new C.ImageMaterialProperty({
                    image: 'data:image/svg+xml;charset=utf-8,<svg></svg>',
                    transparent: true,
                }),
            },
        });
        const doc = createStyleDocument({ sourcePolicy: 'preserve', fillColor: '#2E9E6E' });

        applyCesiumEntityPresentation(C, data.entities, doc, { time });

        expect(preserved.polygon!.material).toBeInstanceOf(C.ColorMaterialProperty);
        const col = (preserved.polygon!.material as C.ColorMaterialProperty).color!.getValue(time) as C.Color;
        const expected = C.Color.fromCssColorString('#2E9E6E');
        expect(col.red).toBeCloseTo(expected.red, 5);
        expect(col.green).toBeCloseTo(expected.green, 5);
        expect(col.blue).toBeCloseTo(expected.blue, 5);
        expect(col.alpha).toBeCloseTo(1, 5);
    });

    it('skips native outlines and batches clearParts inside suspendEvents for large extruded layers (>=300)', () => {
        const data = source();
        const doc = createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#2E9E6E',
            fillOpacity: 0.6,
            fillPattern: 'dots',
            strokeColor: '#1B6647',
            strokeWidth: 1.5,
        });
        const items = Array.from({ length: 320 }, (_, i) =>
            data.entities.add({
                id: `lg-${i}`,
                polygon: {
                    hierarchy: new C.PolygonHierarchy(ring()),
                    height: 0,
                },
            }),
        );
        // 先以平铺面编译产生 320 个派生描边实体
        applyCesiumEntityPresentation(C, data.entities, doc, { time, omitDisabledLabels: true });
        expect(data.entities.values.length).toBeGreaterThan(320);

        // 切换为拉伸态并重编译：clearParts 必须合并在 suspendEvents 内，仅发 1 次集合事件；且跳过原生 outline
        for (const entity of items) {
            entity.polygon!.extrudedHeight = new C.ConstantProperty(25);
            entity.polygon!.heightReference = new C.ConstantProperty(C.HeightReference.RELATIVE_TO_GROUND);
            entity.polygon!.extrudedHeightReference = new C.ConstantProperty(C.HeightReference.RELATIVE_TO_GROUND);
        }
        const changedSpy = vi.fn();
        const remove = data.entities.collectionChanged.addEventListener(changedSpy);
        try {
            applyCesiumEntityPresentation(C, data.entities, doc, { time, omitDisabledLabels: true });
        } finally {
            remove();
        }
        expect(changedSpy).toHaveBeenCalledTimes(1);
        expect(data.entities.values).toHaveLength(320);
        expect(items.every((e) => e.polygon?.outline?.getValue(time) === false)).toBe(true);
        expect(items.every((e) => e.polygon?.material instanceof C.ColorMaterialProperty)).toBe(true);
    });
});
