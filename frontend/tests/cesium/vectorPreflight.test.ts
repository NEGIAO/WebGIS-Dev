import { describe, expect, it, vi } from 'vitest';
import {
    CESIUM_BATCH_WARN_FEATURES,
    CESIUM_VECTOR_HARD_MAX_FEATURES,
    CESIUM_VECTOR_MAX_AUTO_EXTRUDE_POLYGONS,
    CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS,
    CESIUM_VECTOR_WARN_FEATURES,
    inspectGeoJsonStats,
    preflightCesiumVectorData,
} from '../../src/domains/cesium/composables/dataImport/vectorPreflight';
import { createDataSourceLifecycle } from '../../src/domains/cesium/composables/dataImport/dataSourceLifecycle';
import { checkInteractiveExtrusionScale } from '../../src/domains/cesium/composables/dataImport/vectorExtrusion';
import { startImport, submitImportInput, subscribeImportTasks, listImportTaskSummaries } from '../../src/domains/common/data-import/pipeline';

function makePolygonCollection(count: number) {
    const features = Array.from({ length: count }, (_, idx) => ({
        type: 'Feature',
        properties: { h: 12 + (idx % 20) },
        geometry: {
            type: 'Polygon',
            coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        },
    }));
    return { type: 'FeatureCollection', features };
}

describe('vectorPreflight', () => {
    it('统计要素数、几何分类与顶点数并兼容畸形坐标', () => {
        const stats = inspectGeoJsonStats({
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [113, 34] } },
                { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1], [2, 2]] } },
                { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
                {
                    type: 'Feature',
                    geometry: {
                        type: 'MultiPolygon',
                        coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[2, 2], [3, 2], [3, 3], [2, 2]]]],
                    },
                },
                { type: 'Feature', geometry: { type: 'Polygon', coordinates: null } },
            ],
        });
        expect(stats).toEqual({
            featureCount: 5,
            polygonCount: 3,
            lineCount: 1,
            pointCount: 1,
            vertexCount: 1 + 3 + 4 + 8,
        });
    });

    it('超出自动拉伸阈值但低于警告阈值时放行并禁止自动拉伸', async () => {
        const data = makePolygonCollection(CESIUM_VECTOR_MAX_AUTO_EXTRUDE_POLYGONS + 10);
        const result = await preflightCesiumVectorData(null, {
            name: 'mid-city.geojson',
            bytes: 1024 * 1024,
            geojsonData: data,
        });
        expect(result.allowAutoExtrude).toBe(false);
        expect(result.skipExtrudeReason).toContain('已跳过自动高度拉伸');
    });

    it('超过高危阈值时不写死拒绝，而是标为 critical 交由用户确认', async () => {
        const data = makePolygonCollection(CESIUM_VECTOR_HARD_MAX_FEATURES + 1);
        const handle = startImport(
            { sceneId: 'preflight-test', engine: 'cesium', source: { kind: 'upload' }, displayName: 'giant.geojson' },
            async (context) => {
                const checked = await preflightCesiumVectorData(context, {
                    name: 'giant.geojson',
                    bytes: 5 * 1024 * 1024,
                    geojsonData: data,
                });
                expect(checked.allowAutoExtrude).toBe(false);
                return context.commit({
                    sceneId: 'preflight-test',
                    engine: 'cesium',
                    layerId: 'g1',
                    tocNodeId: 'cesium:g1',
                });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect((pending[0].meta as any).severity).toBe('critical');
        expect((pending[0].meta as any).detail).toContain('极易导致标签页卡死或崩溃');
        expect((pending[0].meta as any).hint).toContain('抽稀');
        // 字节阈值字段沿用卡片语义，不再用文件自身大小反推
        expect((pending[0].meta as any).thresholdMB).toBe(200);

        await submitImportInput(handle.taskId, {
            itemId: pending[0].itemId,
            requestId: pending[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');
    });

    it('超过警告阈值时在遮罩卡片展示要素与顶点数并尊重继续/取消', async () => {
        const data = makePolygonCollection(CESIUM_VECTOR_WARN_FEATURES);
        const handle = startImport(
            { sceneId: 'preflight-test', engine: 'cesium', source: { kind: 'upload' }, displayName: 'dengzhou.geojson' },
            async (context) => {
                const checked = await preflightCesiumVectorData(context, {
                    name: 'dengzhou.geojson',
                    bytes: 4 * 1024 * 1024,
                    geojsonData: data,
                });
                expect(checked.allowAutoExtrude).toBe(false);
                return context.commit({
                    sceneId: 'preflight-test',
                    engine: 'cesium',
                    layerId: 'l1',
                    tocNodeId: 'cesium:l1',
                });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect(pending[0].kind).toBe('large-file-confirm');
        expect((pending[0].meta as any).detail).toContain('8,000');

        await submitImportInput(handle.taskId, {
            itemId: pending[0].itemId,
            requestId: pending[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');

        const cancelHandle = startImport(
            { sceneId: 'preflight-test', engine: 'cesium', source: { kind: 'upload' }, displayName: 'dengzhou2.geojson' },
            async (context) => {
                await preflightCesiumVectorData(context, {
                    name: 'dengzhou2.geojson',
                    bytes: 4 * 1024 * 1024,
                    geojsonData: data,
                });
                return context.commit({
                    sceneId: 'preflight-test',
                    engine: 'cesium',
                    layerId: 'l2',
                    tocNodeId: 'cesium:l2',
                });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const cancelPending = cancelHandle.pendingInputs();
        await submitImportInput(cancelHandle.taskId, {
            itemId: cancelPending[0].itemId,
            requestId: cancelPending[0].requestId,
            value: { action: 'cancel' },
        });
        expect((await cancelHandle.result).status).toBe('cancelled');
    });

    it('需要风险确认但缺少导入上下文时不静默放行：标记 unconfirmed 并强制不自动拉伸', async () => {
        const data = makePolygonCollection(CESIUM_VECTOR_WARN_FEATURES);
        const result = await preflightCesiumVectorData(null, {
            name: 'silent-reload.geojson',
            bytes: 4 * 1024 * 1024,
            geojsonData: data,
        });
        expect(result.unconfirmed).toBe(true);
        expect(result.unconfirmedReason).toContain('无法弹出风险确认');
        expect(result.allowAutoExtrude).toBe(false);
    });

    it('右键手动拉伸超过风险阈值时返回 needsConfirm 并提示风险，不写死拒绝', () => {
        const entities = Array.from({ length: CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS + 1 }, () => ({
            polygon: { hierarchy: { getValue: () => ({ positions: [{}, {}, {}] }) } },
        }));
        const scale = checkInteractiveExtrusionScale(
            { entities: { values: entities } },
            { JulianDate: { now: () => ({}) } },
        );
        expect(scale.needsConfirm).toBe(true);
        expect(scale.reason).toContain('是否仍要继续拉伸');
    });

    it('yieldToMain 在让帧前立即 flush 节流中的进度消息', async () => {
        const seenMessages: string[] = [];
        const unsubscribe = subscribeImportTasks(() => {
            const latest = listImportTaskSummaries().find((item) => item.displayName === 'flush-test');
            if (latest?.progress?.message) seenMessages.push(latest.progress.message);
        });
        try {
            const handle = startImport(
                { sceneId: 'flush-scene', engine: 'cesium', source: { kind: 'upload' }, displayName: 'flush-test' },
                async (context) => {
                    context.reportProgress({ stage: 'preparing', message: 'step-1', loaded: 20, total: 100, unit: 'items' });
                    context.reportProgress({ stage: 'preparing', message: 'step-2', loaded: 60, total: 100, unit: 'items' });
                    await context.yieldToMain();
                    expect(seenMessages).toContain('step-2');
                    return context.commit({
                        sceneId: 'flush-scene',
                        engine: 'cesium',
                        layerId: 'f1',
                        tocNodeId: 'cesium:f1',
                    });
                },
            );
            expect((await handle.result).status).toBe('succeeded');
        } finally {
            unsubscribe();
        }
    });

    it('GPU 合批路径对 19,952 栋建筑静默放行并允许自动拉伸，超过 25,000 才弹准确标题', async () => {
        const city19k = makePolygonCollection(19_952);
        const res19k = await preflightCesiumVectorData(null, {
            name: 'gaode_19k.geojson',
            bytes: 22 * 1024 * 1024,
            geojsonData: city19k,
            pipeline: 'building-batch',
        });
        expect(res19k.unconfirmed).toBeUndefined();
        expect(res19k.allowAutoExtrude).toBe(true);

        const city25k = makePolygonCollection(CESIUM_BATCH_WARN_FEATURES);
        const handle = startImport(
            { sceneId: 'preflight-batch', engine: 'cesium', source: { kind: 'upload' }, displayName: 'city25k.geojson' },
            async (context) => {
                await preflightCesiumVectorData(context, {
                    name: 'city25k.geojson',
                    bytes: 30 * 1024 * 1024,
                    geojsonData: city25k,
                    pipeline: 'building-batch',
                });
                return context.commit({
                    sceneId: 'preflight-batch',
                    engine: 'cesium',
                    layerId: 'b1',
                    tocNodeId: 'cesium:b1',
                });
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const pending = handle.pendingInputs();
        expect(pending).toHaveLength(1);
        expect((pending[0].meta as any).title).toBe('数据规模较大（GPU 合批）');
        expect((pending[0].meta as any).detail).not.toContain('较慢或导致卡顿');
        expect((pending[0].meta as any).hint).toContain('GPU 合批');

        await submitImportInput(handle.taskId, {
            itemId: pending[0].itemId,
            requestId: pending[0].requestId,
            value: { action: 'confirm' },
        });
        expect((await handle.result).status).toBe('succeeded');
    });

    it('removeDataSource 移除图层后立即调用 viewer.scene.requestRender()', () => {
        const requestRender = vi.fn();
        const dispose = vi.fn();
        const viewer = {
            isDestroyed: () => false,
            scene: { requestRender, primitives: { contains: () => false, remove: vi.fn() } },
            entities: { contains: () => false, remove: vi.fn() },
            dataSources: { contains: () => false, remove: vi.fn() },
            imageryLayers: { contains: () => false, remove: vi.fn() },
        };
        const loadedDataSources = {
            value: [{ id: 'geojson_1', name: '建筑层', type: 'geojson', entity: {}, buildingBatch: { dispose } }],
        };
        const { removeDataSource } = createDataSourceLifecycle({
            getCesium: () => ({}),
            getViewer: () => viewer,
            loadedDataSources,
            rasterCache: new Map(),
            cancelPendingGltf: vi.fn(),
            message: { info: vi.fn(), error: vi.fn() },
        });

        expect(removeDataSource('geojson_1')).toBe(true);
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(loadedDataSources.value).toHaveLength(0);
        expect(requestRender).toHaveBeenCalledTimes(1);
    });
});
