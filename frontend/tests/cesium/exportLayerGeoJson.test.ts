import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { createCesiumMapCommandAdapter } from '../../src/domains/common/chat/agent/mapCommand/cesiumAdapter';
import { createMapCommandBus } from '../../src/domains/common/chat/agent/MapCommandBus';
import { collectEntityShapes, serializeShapes } from '../../src/domains/cesium/utils/cesiumLayerSerialization';

// 用经纬度直通的命名空间隔离 CDN 加载；实体仍使用 Cesium Property/Hierarchy 的真实结构。
const coordinateNamespace = {
    JulianDate: { now: () => undefined },
    Cartographic: { fromCartesian: (position: unknown) => position },
    Math: { toDegrees: (value: number) => value },
};

/** 构造可求值的 Cesium Property，供点位置和多边形层级共用。 */
function property(value: unknown) {
    return { getValue: () => value };
}

/** 测试坐标直接承载弧度转换后的经纬度，避免引入 WebGL/CDN。 */
function position(longitude: number, latitude: number) {
    return { longitude, latitude };
}

/** 创建四边形层级，可嵌入洞与洞中的岛。 */
function square(min: number, max: number, holes: unknown[] = []) {
    return {
        positions: [position(min, min), position(max, min), position(max, max), position(min, max)],
        holes,
    };
}

describe('3D exportLayerGeoJson（L3-D 无头 GeoJSON 导出闭环）', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it('cesiumLayersStore.exportGeoJsonText 按图层是否存在与类型返回结构化结果', () => {
        const store = useCesiumLayersStore();
        store.syncFromImport([
            { id: 'vec_1', name: '地块矢量', type: 'geojson', visible: true, opacity: 1 },
            { id: 'tiles_1', name: '白膜', type: '3dtiles', visible: true, opacity: 1 },
        ]);

        expect(store.exportGeoJsonText('missing_id')).toEqual({ ok: false, reason: 'not-found' });
        expect(store.exportGeoJsonText('tiles_1')).toEqual({
            ok: false,
            reason: 'unsupported-type',
            type: '3dtiles',
        });
        expect(store.exportGeoJsonText('vec_1')).toEqual({ ok: false, reason: 'no-adapter' });

        store.registerAdapter({
            setVisible: () => {},
            setOpacity: () => {},
            flyTo: () => {},
            remove: () => {},
            serializeGeoJson: (id: string) => ({
                name: '地块矢量',
                text: JSON.stringify({
                    type: 'FeatureCollection',
                    features: [
                        { type: 'Feature', geometry: { type: 'Point', coordinates: [114.3, 34.8] }, properties: { id } },
                    ],
                }),
            }),
        });

        const res = store.exportGeoJsonText('vec_1');
        expect(res.ok).toBe(true);
        if (res.ok) {
            expect(res.name).toBe('地块矢量');
            expect(res.text).toContain('"FeatureCollection"');
        }
    });

    it('createCesiumMapCommandAdapter.exportLayerGeoJson 支持 mode=inline 截断且对非矢量返回 UNSUPPORTED_LAYER_TYPE', async () => {
        const fc = JSON.stringify({
            type: 'FeatureCollection',
            features: [
                { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: {} },
                { type: 'Feature', geometry: { type: 'Point', coordinates: [3, 4] }, properties: {} },
            ],
        });
        const adapter = createCesiumMapCommandAdapter({
            exportLayerGeoJson: (id: string) => {
                if (id === 'tiles_1') return { ok: false, reason: 'unsupported-type', type: '3dtiles' };
                if (id === 'vec_1') return { ok: true, text: fc, name: '三维点' };
                return { ok: false, reason: 'not-found' };
            },
        });

        const unsupported = await adapter.exportLayerGeoJson({ layerId: 'cesium:tiles_1', mode: 'inline' });
        expect(unsupported.success).toBe(false);
        expect(unsupported.code).toBe('UNSUPPORTED_LAYER_TYPE');

        const truncated = await adapter.exportLayerGeoJson({ layerId: 'cesium:vec_1', mode: 'inline', limit: 1 });
        expect(truncated.success).toBe(true);
        expect(truncated.code).toBe('OK_TRUNCATED');
        expect(truncated.featureCount).toBe(2);
        expect(truncated.returnedFeatures).toBe(1);
        expect(truncated.truncated).toBe(true);
    });

    it('MapCommandBus 允许在 cesium 视图直接分派 exportLayerGeoJson', async () => {
        const adapter = createCesiumMapCommandAdapter({
            exportLayerGeoJson: () => ({
                ok: true,
                name: '三维航线',
                text: JSON.stringify({ type: 'FeatureCollection', features: [] }),
            }),
        });
        const bus = createMapCommandBus({
            getActiveView: () => 'cesium',
            adapters: { cesium: adapter },
        });
        const res = await bus.execute('exportLayerGeoJson', { layerId: 'cesium:route_1', mode: 'inline' });
        expect(res.success).toBe(true);
        expect(res.layerName).toBe('三维航线');
    });

    it('从实体采集到命令导出保留 GeoJSON/KML 的 billboard 点和混合线要素', async () => {
        const entities = [
            { billboard: {}, position: property(position(114.3, 34.8)), properties: property({ name: '导入点' }) },
            { polyline: { positions: property([position(1, 2), position(3, 4)]) } },
            { model: {}, position: property(position(8, 9)) },
            { billboard: {}, position: property(position(Number.NaN, 10)) },
        ];
        const store = useCesiumLayersStore();
        store.syncFromImport([{ id: 'mixed', name: '混合矢量', type: 'geojson' }]);
        store.registerAdapter({
            setVisible: () => {}, setOpacity: () => {}, flyTo: () => {}, remove: () => {},
            serializeGeoJson: (id) => serializeShapes(collectEntityShapes(coordinateNamespace, entities), 'geojson', { id }),
        });
        const adapter = createCesiumMapCommandAdapter({ exportLayerGeoJson: (id) => store.exportGeoJsonText(id) });
        const result = await adapter.exportLayerGeoJson({ layerId: 'cesium:mixed', mode: 'inline' });
        expect(result.success).toBe(true);
        expect(result.featureCount).toBe(2);
        const geojson = JSON.parse(result.geojson as string) as { features: Array<{ geometry: unknown; properties: Record<string, string> }> };
        expect(geojson.features[0].geometry).toEqual({ type: 'Point', coordinates: [114.3, 34.8] });
        expect(geojson.features[0].properties.name).toBe('导入点');
        expect(geojson.features[1].geometry).toEqual({ type: 'LineString', coordinates: [[1, 2], [3, 4]] });
    });

    it('保留多边形内洞，并将洞中的岛及其内洞导出为独立 Polygon', () => {
        const island = square(4, 6, [square(4.5, 5.5)]);
        const hierarchy = square(0, 10, [square(2, 8, [island]), { positions: [position(1, 1)] }]);
        const shapes = collectEntityShapes(coordinateNamespace, [{ polygon: { hierarchy: property(hierarchy) } }]);
        const serialized = serializeShapes(shapes, 'geojson');
        const features = JSON.parse(serialized!.text).features;
        expect(features).toHaveLength(2);
        expect(features[0].geometry).toEqual({
            type: 'Polygon',
            coordinates: [
                [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                [[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]],
            ],
        });
        expect(features[1].geometry).toEqual({
            type: 'Polygon',
            coordinates: [
                [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]],
                [[4.5, 4.5], [5.5, 4.5], [5.5, 5.5], [4.5, 5.5], [4.5, 4.5]],
            ],
        });
    });

    it('跳过缺少位置、非有限坐标和不足三个不同顶点的多边形', () => {
        const entities = [
            { billboard: {} },
            { point: {}, position: property(position(Number.POSITIVE_INFINITY, 0)) },
            { polygon: { hierarchy: property({ positions: [position(1, 1), position(2, 2), position(1, 1)] }) } },
            { polyline: { positions: property([position(0, 0), position(Number.NaN, 1)]) } },
        ];
        expect(collectEntityShapes(coordinateNamespace, entities)).toEqual([]);
    });

    it('跨引擎投递可保留来源 Feature id 并剔除导出元信息属性', () => {
        const shapes = [{
            type: 'point' as const,
            lonLats: [[114.3, 34.8]] as Array<[number, number]>,
            properties: { name: '导入点', height_m: '30' },
            featureId: 'entity-1',
        }];
        const cross = JSON.parse(serializeShapes(shapes, 'geojson', { id: 'vec_1', name: '地块' }, {
            preserveFeatureIds: true,
            includeMetaProperties: false,
        })!.text);
        expect(cross.features[0].id).toBe('entity-1');
        expect(cross.features[0].properties).toEqual({ name: '导入点', height_m: '30' });

        const legacy = JSON.parse(serializeShapes(shapes, 'geojson', { id: 'vec_1', name: '地块' })!.text);
        expect(legacy.features[0].id).toBe('vec_1-1');
        expect(legacy.features[0].properties.layerId).toBe('vec_1');
        expect(legacy.features[0].properties.vertexCount).toBe(1);
    });
});
