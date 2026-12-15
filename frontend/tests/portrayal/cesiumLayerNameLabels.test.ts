import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { createStyleDocument, getPresentation, updatePresentation } from '../../src/domains/common/portrayal';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { applyCesiumEntityPresentation } from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';
import { createDrawEntityFactory } from '../../src/domains/cesium/composables/draw/drawEntityFactory';
import { createDrawHandleRegistry } from '../../src/domains/cesium/composables/draw/drawHandleRegistry';
import { buildCesiumDataGroup } from '../../src/domains/cesium/stores/cesiumLayerNodeBuilder';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { nextTick } from 'vue';
import { createCesiumRemoteServiceAdapter } from '../../src/domains/cesium/services/cesiumRemoteServiceAdapter';
import { registerRemoteService, renameRemoteService, setRemoteServiceLabelVisible, unregisterRemoteService, setRemoteServiceSublayer } from '../../src/domains/common/basemap/remoteServices';

const time = C.JulianDate.fromIso8601('2026-12-14T00:00:00Z');
const releases: Array<() => void> = [];
afterEach(() => releases.splice(0).forEach((release) => release()));
function viewer() {
    return { entities: new C.EntityCollection(), isDestroyed: () => false,
        scene: { requestRender: vi.fn() }, clock: { currentTime: time, onTick: new C.Event() },
        camera: { changed: new C.Event(), moveEnd: new C.Event() } };
}
function bridgeFor(records: any[], imports: Map<string, any>, draw: any = { isManaged: () => false, updateStyleById: () => false }) {
    const v = viewer();
    const bridge = createCesiumPresentationBridge({ getCesium: () => C, getViewer: () => v as unknown as C.Viewer,
        listRecords: () => records, findImport: (id) => imports.get(id),
        commit: (id, document) => { records.find((record) => record.id === id).presentation = document; },
        draw, route: { isManaged: () => false } });
    releases.push(() => bridge.dispose());
    return { bridge, v };
}

describe('Cesium layer-name labels', () => {
    it('uses feature attributes first and only falls back to the layer name when the whole layer has no label attributes', () => {
        const mixed = new C.CustomDataSource();
        const named = mixed.entities.add({ id: 'named', position: C.Cartesian3.fromDegrees(110, 30), point: { pixelSize: 5 }, properties: { name: '数据名称' } });
        const unnamed = mixed.entities.add({ id: 'unnamed', position: C.Cartesian3.fromDegrees(111, 30), point: { pixelSize: 5 } });
        const plain = new C.CustomDataSource();
        const plainFeature = plain.entities.add({ id: 'plain', position: C.Cartesian3.fromDegrees(112, 30), point: { pixelSize: 5 }, properties: { drawType: 'Point' } });
        const mixedRecord = { id: 'vector', name: '初始图层', type: 'geojson', presentation: createStyleDocument({ label: { enabled: true } }) };
        const plainRecord = { id: 'plain-vector', name: '无属性图层', type: 'geojson', presentation: createStyleDocument({ label: { enabled: true } }) };
        const { bridge } = bridgeFor([mixedRecord, plainRecord], new Map([
            [mixedRecord.id, { entity: mixed }],
            [plainRecord.id, { entity: plain }],
        ]));
        bridge.sync();
        expect(named.label?.text?.getValue(time)).toBe('数据名称');
        // 混合数据中缺失标注属性的要素保持无标注，不兜底图层名。
        expect(unnamed.label).toBeUndefined();
        expect(plainFeature.label?.text?.getValue(time)).toBe('无属性图层');
        mixedRecord.name = '重命名图层'; plainRecord.name = '重命名无属性图层'; bridge.sync();
        expect(named.label?.text?.getValue(time)).toBe('数据名称');
        expect(unnamed.label).toBeUndefined();
        expect(plainFeature.label?.text?.getValue(time)).toBe('重命名无属性图层');
        expect(mixedRecord.presentation.label.text).toBeUndefined();
        bridge.setLabelVisible(plainRecord.id, false);
        plainRecord.name = '隐藏时改名'; bridge.sync();
        // 关闭态不再保留标签实体/布局候选（大图层关闭时零标签开销），重新开启时按当前名称重建。
        expect(plainFeature.label).toBeUndefined();
        bridge.setLabelVisible(plainRecord.id, true);
        expect(plainFeature.label?.text?.getValue(time)).toBe('隐藏时改名');
    });

    it.each(['gltf', '3dtiles', 'tif', 'imagery', 'terrain'])('%s supports a single owner label and rename without changing its native object', (type) => {
        const native = { position: new C.ConstantPositionProperty(C.Cartesian3.fromDegrees(110, 30)), properties: new C.PropertyBag({}) };
        const record = { id: `owner-${type}`, name: '原名称', type, visible: true, presentation: createStyleDocument({ label: { enabled: false } }) };
        const { bridge, v } = bridgeFor([record], new Map([[record.id, { entity: native }]]));
        bridge.sync();
        expect(v.entities.values).toHaveLength(0);
        expect(bridge.setLabelVisible(record.id, true)).toBe(true);
        const label = v.entities.getById(`${record.id}:layer-label`)!;
        expect(label.label?.text?.getValue(time)).toBe('原名称');
        expect(label.position?.getValue(time)).toEqual(native.position.getValue(time));
        record.name = '改后名称'; bridge.sync();
        expect(label.label?.text?.getValue(time)).toBe('改后名称');
        native.properties.addProperty('title', '模型属性名称'); bridge.setLabelVisible(record.id, true);
        expect(label.label?.text?.getValue(time)).toBe('模型属性名称');
        record.visible = false; bridge.sync(); expect(label.show).toBe(false);
        expect(native.properties.title.getValue(time)).toBe('模型属性名称');
    });

    it('drawings without attributes use current TOC names while measurements keep numeric annotations', () => {
        const v = viewer(); const records = new Map<string, any>();
        const style = { fillColor: '#27ae60', fillOpacity: .3, outlineColor: '#fff', outlineWidth: 2, showVertices: false, vertexSize: 5 };
        const registry = createDrawHandleRegistry({ getCesium: () => C, getViewer: () => v, viewerAlive: () => true,
            factory: createDrawEntityFactory({ getCesium: () => C, getViewer: () => v }), styleParams: style,
            measureOptions: { measure: true, showArea: true, showPerimeter: true },
            cesiumLayersStore: { registerDrawing: (record: any) => records.set(record.id, record), getRecord: (id: string) => records.get(id), purgeRecord: (id: string) => records.delete(id) },
            toLonLat: (position: C.Cartesian3) => { const p = C.Cartographic.fromCartesian(position); return [C.Math.toDegrees(p.longitude), C.Math.toDegrees(p.latitude)]; },
            surfacePolylineLength: () => 1000, isFiniteCartesian: () => true, toPlainResult: (handle: any) => ({ id: handle.id }), cancelActive() {} });
        releases.push(() => registry.reset());
        const drawing = registry.createHandle({ type: 'Point', positions: [C.Cartesian3.fromDegrees(110, 30)], lonLats: [[110, 30]] })!;
        registry.updateStyleById(drawing.id, { label: { enabled: true } });
        expect(drawing.entities[0].label.text.getValue(time)).toBe(drawing.name);
        records.get(drawing.id).name = '修改的绘制图层';
        registry.previewPresentation(drawing.id, registry.getPresentation(drawing.id)!);
        expect(drawing.entities[0].label.text.getValue(time)).toBe('修改的绘制图层');
        drawing.entities[0].properties = new C.PropertyBag({ customTitle: '后加业务属性' });
        registry.previewPresentation(drawing.id, registry.getPresentation(drawing.id)!);
        expect(drawing.entities[0].label.text.getValue(time)).toBe('后加业务属性');
        const measurement = registry.createHandle({ type: 'MeasureDistance', positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 30]), lonLats: [[110, 30], [111, 30]], length: 1000 })!;
        expect(measurement.labels[0].label.text.getValue(time)).toContain('1.00 km');
    });

    it('bridge omits disabled label geometry entirely for closed large layers', () => {
        const data = new C.CustomDataSource();
        const first = data.entities.add({ id: 'a', position: C.Cartesian3.fromDegrees(110, 30), point: { pixelSize: 5 }, properties: { name: '名称 A' } });
        const second = data.entities.add({ id: 'b', position: C.Cartesian3.fromDegrees(111, 30), point: { pixelSize: 5 }, properties: { name: '名称 B' } });
        const closed = createStyleDocument({ sourcePolicy: 'preserve', label: { enabled: false, field: 'name' } });
        const result = applyCesiumEntityPresentation(C, data.entities, closed, { time, omitDisabledLabels: true });
        expect(result.labels).toEqual([]);
        expect(first.label).toBeUndefined();
        expect(second.label).toBeUndefined();
    });

    it('the real store and TOC expose the label switch for non-vector layers', () => {
        setActivePinia(createPinia());
        const store = useCesiumLayersStore();
        store.syncFromImport([{ id: 'tiles', type: '3dtiles', name: '瓦片模型' }]);
        store.registerAdapter({ setVisible() {}, setOpacity() {}, flyTo() {}, remove() {}, setLabelVisible: vi.fn(() => true) });
        expect(store.setLabelVisible('tiles', true)).toBe(true);
        expect(buildCesiumDataGroup(store.records)[0].children[0].actions.label).toBe(true);
    });

    it('real store rename updates a real drawing through bridge reconciliation', () => {
        setActivePinia(createPinia());
        const store = useCesiumLayersStore(); const v = viewer();
        const style = { fillColor: '#27ae60', fillOpacity: .3, outlineColor: '#fff', outlineWidth: 2, showVertices: false, vertexSize: 5 };
        const registry = createDrawHandleRegistry({ getCesium: () => C, getViewer: () => v, viewerAlive: () => true,
            factory: createDrawEntityFactory({ getCesium: () => C, getViewer: () => v }), styleParams: style,
            measureOptions: { measure: false, showArea: false, showPerimeter: false }, cesiumLayersStore: store,
            toLonLat: () => [110, 30], surfacePolylineLength: () => 1000, isFiniteCartesian: () => true,
            toPlainResult: (handle: any) => ({ id: handle.id }), cancelActive() {} });
        const draw = registry.createHandle({ type: 'Point', positions: [C.Cartesian3.fromDegrees(110, 30)], lonLats: [[110, 30]] })!;
        const bridge = createCesiumPresentationBridge({ getCesium: () => C, getViewer: () => v as unknown as C.Viewer,
            listRecords: () => store.records, findImport: () => null, commit: (id, document) => store.setPresentation(id, document),
            draw: registry, route: { isManaged: () => false } });
        releases.push(() => { bridge.dispose(); registry.reset(); });
        bridge.sync();
        expect(draw.entities[0].label.text.getValue(time)).toBe(store.getRecord(draw.id)?.name);
        store.rename(draw.id, 'TOC真实重命名'); bridge.sync();
        expect(draw.entities[0].label.text.getValue(time)).toBe('TOC真实重命名');
        expect(registry.exportSnapshot(draw.id)).toMatchObject({ name: 'TOC真实重命名' });
    });

    it('online service and sublayer name labels follow renames and selection', async () => {
        const v = viewer();
        const imagery: any[] = [];
        const collection = { addImageryProvider: (provider: any) => { const layer = { provider }; imagery.push(layer); return layer; },
            remove: (layer: any) => { const i = imagery.indexOf(layer); if (i >= 0) imagery.splice(i, 1); }, raiseToTop: vi.fn() };
        class Provider { constructor(public options: any) {} }
        const id = registerRemoteService({ kind: 'wms', url: 'https://example.com/wms', endpoint: 'https://example.com/wms', title: '服务名称',
            selectedLayerId: 'a', layersParam: 'a', layerLabel: '', selectedIds: ['a'], geographicBbox: [110, 30, 111, 31],
            sublayers: [{ name: 'a', title: '子层名称', label: '子层名称' }], queryable: true });
        const runtimeViewer = { ...v, imageryLayers: collection };
        const adapter = createCesiumRemoteServiceAdapter({ getViewer: () => runtimeViewer,
            getCesium: () => ({ ...C, WebMapServiceImageryProvider: Provider }) });
        releases.push(() => { adapter.dispose(); unregisterRemoteService(id); });
        setRemoteServiceLabelVisible(id, true); setRemoteServiceLabelVisible(id, true, 'a');
        await nextTick();
        const owner = v.entities.getById(`rsvc:${id}:annotation::layer-label`)!;
        const sub = v.entities.getById(`rsvc:${id}:annotation:a:layer-label`)!;
        expect(owner.label?.text?.getValue(time)).toBe('服务名称');
        expect(sub.label?.text?.getValue(time)).toBe('子层名称');
        renameRemoteService(id, '服务新名'); renameRemoteService(id, '子层新名', 'a'); await nextTick();
        expect(owner.label?.text?.getValue(time)).toBe('服务新名');
        expect(sub.label?.text?.getValue(time)).toBe('子层新名');
        const anchor = C.Cartographic.fromCartesian(sub.position!.getValue(time)!);
        expect(C.Math.toDegrees(anchor.longitude)).toBeCloseTo(110.5);
        setRemoteServiceSublayer(id, 'a', false); await nextTick(); expect(sub.show).toBe(false);
        const target = { sceneId: 'cesium-main', engine: 'cesium' as const, layerId: `rsvc:${id}` };
        expect(getPresentation(target)).not.toBeNull();
        expect((await updatePresentation({ target, patch: { label: { enabled: true, text: '自定义标注' } } })).success).toBe(true);
        await nextTick();
        expect(owner.label?.text?.getValue(time)).toBe('自定义标注');
        const closed = await updatePresentation({ target, patch: { label: { enabled: false } } });
        expect(closed.success).toBe(true);
        await nextTick();
        expect(v.entities.getById(`rsvc:${id}:annotation::layer-label`)).toBeUndefined();
        expect((await updatePresentation({ target, patch: { label: { enabled: true, text: '' } } })).success).toBe(true);
        await nextTick();
        const reopened = v.entities.getById(`rsvc:${id}:annotation::layer-label`)!;
        expect(reopened.label?.text?.getValue(time)).toBe('服务新名');
        renameRemoteService(id, '再次改名'); await nextTick();
        expect(reopened.label?.text?.getValue(time)).toBe('再次改名');
    });
});
