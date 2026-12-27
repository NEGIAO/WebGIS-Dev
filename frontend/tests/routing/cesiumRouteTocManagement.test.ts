import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import * as C from '../../node_modules/cesium/Source/Cesium.js';

import {
    getEngineTreePort,
    resetEngineTreePorts,
} from '../../src/domains/common/layer-tree/engineTreePort';
import { useLayerStore } from '../../src/domains/common/layer-tree/stores/useLayerStore';
import { useAttrStore } from '../../src/domains/common/attribute/stores/useAttrStore';
import { registerCesiumTreePort } from '../../src/domains/cesium/layers/toc-adapters/registerCesiumTreePort';
import { handleCesiumLayerTreeAction } from '../../src/domains/cesium/layers/toc-adapters/cesiumTocActions';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { createCesiumRouteFeature } from '../../src/domains/cesium/composables/draw/useCesiumRouteRendering';
import { useCesiumLayerAdapter } from '../../src/domains/cesium/composables/layers/useCesiumLayerAdapter';
import type { RoutePlan } from '../../src/domains/ol/routing/model/routePlan';

function makeDrivePlan(): RoutePlan {
    return {
        id: 'route-toc-1',
        mode: 'drive',
        provider: 'amap',
        distance: 3200,
        duration: 420,
        summary: '测试驾车方案',
        cost: null,
        tolls: null,
        trafficLights: 3,
        taxiCost: null,
        legs: [
            {
                index: 0,
                kind: 'drive',
                name: '主干道',
                lineName: '',
                distance: 3200,
                duration: 420,
                coords: [
                    [116.39, 39.9],
                    [116.41, 39.91],
                    [116.43, 39.92],
                ],
                from: null,
                to: null,
                stops: [],
                approximate: false,
            },
        ],
        steps: [
            {
                index: 0,
                legIndex: 0,
                kind: 'drive',
                instruction: '沿主干道向东行驶',
                road: '主干道',
                action: '直行',
                distance: 3200,
                duration: 420,
                coords: [
                    [116.39, 39.9],
                    [116.41, 39.91],
                    [116.43, 39.92],
                ],
                lineName: '',
                fromName: '',
                toName: '',
                stopCount: 0,
                approximate: false,
            },
        ],
        traffic: [],
        coords: [
            [116.39, 39.9],
            [116.41, 39.91],
            [116.43, 39.92],
        ],
        start: { name: '起点A', coord: [116.39, 39.9], badge: '起' },
        end: { name: '终点B', coord: [116.43, 39.92], badge: '终' },
        displayName: '驾车 · 高德',
    };
}

function setupHarness() {
    const dataSource = new C.CustomDataSource('cesium-route-toc');
    const postRenderListeners = new Set<() => void>();
    const viewer = {
        isDestroyed: () => false,
        clock: {
            currentTime: C.JulianDate.now(),
            onTick: {
                addEventListener: () => () => {},
            },
        },
        scene: {
            requestRender: vi.fn(),
            requestRenderMode: false,
            postRender: {
                addEventListener: (fn: () => void) => {
                    postRenderListeners.add(fn);
                    return () => postRenderListeners.delete(fn);
                },
            },
            camera: {
                changed: { addEventListener: () => () => {} },
                moveEnd: { addEventListener: () => () => {} },
            },
            globe: { ellipsoid: C.Ellipsoid.WGS84 },
        },
        camera: {
            heading: 0,
            pitch: -Math.PI / 2,
            roll: 0,
            changed: { addEventListener: () => () => {} },
            moveEnd: { addEventListener: () => () => {} },
            flyToBoundingSphere: vi.fn(),
            flyTo: vi.fn(),
        },
        entities: dataSource.entities,
    };
    const message = {
        info: vi.fn(),
        warning: vi.fn(),
        success: vi.fn(),
        error: vi.fn(),
    };
    const dataImport = {
        loadedDataSources: ref([]),
        nextId: ref(1),
        setRegistrationValidator: vi.fn(),
        removeDataSource: vi.fn(),
        flyToDataSource: vi.fn(),
        loadDataFile: vi.fn(),
    };
    const drawMeasureFeature = {
        isManaged: () => false,
        getEntitiesById: () => null,
        getShapesById: () => [],
    };

    const cesiumLayersStore = useCesiumLayersStore();
    const layerStore = useLayerStore();
    const attrStore = useAttrStore();
    const routeFeature = createCesiumRouteFeature({
        getCesium: () => C,
        getViewer: () => viewer,
        cesiumLayersStore,
    });
    const adapterHandle = useCesiumLayerAdapter({
        getCesium: () => C,
        getViewer: () => viewer,
        message,
        dataImport,
        cesiumLayersStore,
        drawMeasureFeature,
        routeFeature,
        zoomToRemoteService: vi.fn(),
        getRsvcHandlers: () => ({}),
        getDetachCallbacks: () => ({}),
    });

    return {
        dataSource,
        viewer,
        postRenderListeners,
        message,
        cesiumLayersStore,
        layerStore,
        attrStore,
        routeFeature,
        adapterHandle,
    };
}

let activeCleanup: (() => void) | null = null;

beforeEach(() => {
    setActivePinia(createPinia());
    resetEngineTreePorts();
});

afterEach(() => {
    activeCleanup?.();
    activeCleanup = null;
    resetEngineTreePorts();
});

describe('Cesium 路线结果图层 TOC 注册、管理与清除闭环', () => {
    it('端口复位后 registerCesiumTreePort 会重新注册，不因一次性标志失联', () => {
        expect(getEngineTreePort('cesium:')).toBeNull();
        registerCesiumTreePort();
        expect(getEngineTreePort('cesium:')).not.toBeNull();

        resetEngineTreePorts();
        expect(getEngineTreePort('cesium:')).toBeNull();
        registerCesiumTreePort();
        expect(getEngineTreePort('cesium:')).not.toBeNull();
    });

    it('规划成图后入店入树（带 featureCount），支持显隐联动、属性表、GeoJSON 导出、导入 2D 与彻底清除', async () => {
        registerCesiumTreePort();
        const harness = setupHarness();
        activeCleanup = () => {
            harness.routeFeature.reset();
            harness.adapterHandle.cleanupAdapter();
        };

        // 同步一些输入叠加层，验证清除路线时会一并清理
        harness.routeFeature.syncRouteOverlays({
            start: { coord: [116.39, 39.9], name: '起点A', badge: '起' },
            end: { coord: [116.43, 39.92], name: '终点B', badge: '终' },
            waypoints: [],
            avoidPolygons: [],
            avoidDraft: [],
        });
        expect(harness.dataSource.entities.values.length).toBeGreaterThan(0);

        await harness.routeFeature.drawRoutePlan(makeDrivePlan());
        await nextTick();

        // 1. 建档与 TOC 树节点可见
        expect(harness.cesiumLayersStore.records).toHaveLength(1);
        const record = harness.cesiumLayersStore.records[0];
        expect(record.category).toBe('route');
        expect(record.type).toBe('route');
        expect(record.featureCount).toBeGreaterThan(0);

        const group = harness.layerStore.layerTree.find((n: any) => n.id === 'cesium-data-group');
        expect(group).toBeTruthy();
        expect(group.name).toBe('三维数据 (1)');
        const nodeId = `cesium:${record.id}`;
        expect(group.children).toHaveLength(1);
        expect(group.children[0].id).toBe(nodeId);
        expect(group.children[0].featureCount).toBe(record.featureCount);

        // 2. 开启步骤演示后通过 TOC 隐藏/显示：主实体、高亮线、演示光标同步切换且隐藏时停动画
        harness.routeFeature.zoomToRouteStep(0, { tour: true, legKind: 'drive', duration: 600, dwellMs: 1800 });
        expect(harness.postRenderListeners.size).toBe(1);
        const cursor = harness.dataSource.entities.getById('route-step-tour-cursor');
        expect(cursor).toBeTruthy();

        expect(
            handleCesiumLayerTreeAction(
                { type: 'toggle-layer-visibility', layerId: nodeId, visible: false },
                harness.cesiumLayersStore,
            ),
        ).toBe(true);
        expect(harness.postRenderListeners.size).toBe(0);
        expect(cursor!.show).toBe(false);
        expect(harness.routeFeature.getEntitiesById(record.id).every((e: any) => e.show === false)).toBe(true);

        expect(
            handleCesiumLayerTreeAction(
                { type: 'toggle-layer-visibility', layerId: nodeId, visible: true },
                harness.cesiumLayersStore,
            ),
        ).toBe(true);
        expect(cursor!.show).toBe(true);
        expect(harness.routeFeature.getEntitiesById(record.id).every((e: any) => e.show === true)).toBe(true);

        // 3. TOC 打开属性表应载入真实路线实体属性
        expect(
            handleCesiumLayerTreeAction(
                { type: 'open-attribute-table', layerId: nodeId },
                harness.cesiumLayersStore,
            ),
        ).toBe(true);
        expect(harness.attrStore.datasets[`cesium-attr:${record.id}`]).toBeDefined();
        expect(harness.attrStore.activeDataset?.rows?.length).toBeGreaterThan(0);

        // 4. getShapesById / exportGeoJsonText / exportTo2D 返回有效几何
        const shapes = harness.routeFeature.getShapesById(record.id);
        expect(shapes.length).toBeGreaterThan(0);
        const geoJsonRes = harness.cesiumLayersStore.exportGeoJsonText(record.id);
        expect(geoJsonRes.ok).toBe(true);
        if (geoJsonRes.ok) {
            const parsed = JSON.parse(geoJsonRes.text);
            expect(parsed.type).toBe('FeatureCollection');
            expect(parsed.features.length).toBeGreaterThan(0);
        }
        const to2d = harness.cesiumLayersStore.exportTo2D(record.id);
        expect(to2d.ok).toBe(true);

        // 5. TOC remove-layer 彻底清除主实体、高亮、光标、叠加层、属性数据集与 TOC 节点
        expect(
            handleCesiumLayerTreeAction(
                { type: 'remove-layer', layerId: nodeId },
                harness.cesiumLayersStore,
            ),
        ).toBe(true);
        await nextTick();
        expect(harness.cesiumLayersStore.records).toHaveLength(0);
        expect(harness.dataSource.entities.values).toHaveLength(0);
        expect(harness.attrStore.datasets[`cesium-attr:${record.id}`]).toBeUndefined();
        expect(harness.layerStore.layerTree.find((n: any) => n.id === 'cesium-data-group')).toBeUndefined();

        // 6. 重新规划后通过「三维数据」组头 folder-clear-layers 同样彻底清空
        await harness.routeFeature.drawRoutePlan(makeDrivePlan());
        await nextTick();
        expect(harness.cesiumLayersStore.records).toHaveLength(1);
        expect(
            handleCesiumLayerTreeAction(
                { type: 'folder-clear-layers', nodeId: 'cesium-data-group' },
                harness.cesiumLayersStore,
            ),
        ).toBe(true);
        await nextTick();
        expect(harness.cesiumLayersStore.records).toHaveLength(0);
        expect(harness.dataSource.entities.values).toHaveLength(0);
        expect(harness.layerStore.layerTree.find((n: any) => n.id === 'cesium-data-group')).toBeUndefined();
    });

    it('guards heading-reactive arrow CallbackProperty when viewer is destroyed', async () => {
        const harness = setupHarness();
        activeCleanup = () => {
            harness.routeFeature.reset();
            harness.adapterHandle.cleanupAdapter();
        };
        const { createRouteStyleDocument } = await import('../../src/domains/common/portrayal/routeDocument');
        const doc = createRouteStyleDocument({
            arrowRotations: { 'route-arrow-0-0': 45 },
        });
        const record = { id: 'route-1', name: '测试路线', type: 'route', visible: true, opacity: 1 };
        const arrowEntity = harness.dataSource.entities.add({
            id: 'route-arrow-0-0',
            position: C.Cartesian3.fromDegrees(114.3, 30.5),
            point: { pixelSize: 8 },
            properties: new C.PropertyBag({ routeRole: 'arrow', legKind: 'drive' }),
        });
        let destroyed = false;
        const noopEvent = { addEventListener: () => () => {} };
        const fakeViewer: any = {
            isDestroyed: () => destroyed,
            clock: { currentTime: C.JulianDate.now() },
            camera: { heading: 0.4, changed: noopEvent, moveEnd: noopEvent, positionWC: C.Cartesian3.fromDegrees(114.3, 30.5, 5000) },
            scene: {
                requestRender: vi.fn(),
                globe: { ellipsoid: C.Ellipsoid.WGS84 },
                canvas: { clientWidth: 1000, clientHeight: 800 },
                cartesianToCanvasCoordinates: () => new C.Cartesian2(500, 400),
            },
            entities: harness.dataSource.entities,
        };
        const { createCesiumPresentationBridge } = await import(
            '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge'
        );
        const bridge = createCesiumPresentationBridge({
            getCesium: () => C,
            getViewer: () => fakeViewer,
            listRecords: () => [record],
            findImport: () => undefined,
            draw: { isManaged: () => false, getEntitiesById: () => undefined },
            route: { getEntitiesById: (id: string) => (id === 'route-1' ? [arrowEntity] : []) },
            commit: vi.fn(),
        });
        expect(bridge.apply('route-1', doc, true)).toBe(true);
        const baseRad = -C.Math.toRadians(45);
        expect(arrowEntity.billboard.rotation.getValue(fakeViewer.clock.currentTime)).toBeCloseTo(baseRad + 0.4, 5);
        fakeViewer.camera.heading = 1.1;
        expect(arrowEntity.billboard.rotation.getValue(fakeViewer.clock.currentTime)).toBeCloseTo(baseRad + 1.1, 5);
        destroyed = true;
        expect(arrowEntity.billboard.rotation.getValue(fakeViewer.clock.currentTime)).toBeCloseTo(baseRad, 5);
        bridge.dispose();
    });
});
