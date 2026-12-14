import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import Polygon from 'ol/geom/Polygon';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import ImageLayer from 'ol/layer/Image';
import ImageStatic from 'ol/source/ImageStatic';
import { Style, Text } from 'ol/style';
import { createStyleDocument, mergePresentation, getPresentation, updatePresentation } from '../../src/domains/common/portrayal';
import { createManagedLayerStyleFeature } from '../../src/domains/ol/layer/style/useManagedLayerStyle';
import { createMapContainerActions } from '../../src/domains/ol/composables/useMapContainerActions';
import { useManagedLayerRegistry } from '../../src/domains/ol/layer/composables/useManagedLayerRegistry';
import { createOlRemoteServiceAdapter } from '../../src/domains/ol/services/olRemoteServiceAdapter';
import { registerRemoteService, unregisterRemoteService, setRemoteServiceLabelVisible, renameRemoteService,
    setRemoteServiceOpacity, setRemoteServiceVisible } from '../../src/domains/common/basemap/remoteServices';

vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn(), info: vi.fn() }) }));

const disposers: Array<() => void> = [];
afterEach(() => { disposers.splice(0).forEach((dispose) => dispose()); });

function actions(items: any[]) {
    return createMapContainerActions({ userDataLayers: items, mapInstanceRef: ref(null), selectedLayerRef: ref(''), message: {},
        getLayerIndexById: () => null, handleLayerChange: vi.fn(), syncUrlFromActiveMap: vi.fn(),
        setBaseLayerActiveDeferred: vi.fn(), switchLayerById: vi.fn(), emitBaseLayersChangeBatched: vi.fn(), emitUserLayersChange: vi.fn() });
}
function text(item: any, feature?: Feature) {
    const point = feature || item.labelLayer.getSource().getFeatures()[0];
    return (item.labelLayer.getStyleFunction()(point, 1) as Style)?.getText()?.getText();
}
function mapHarness() {
    const layers: any[] = [];
    const map = { addLayer: (layer: any) => layers.push(layer), removeLayer: (layer: any) => {
        const index = layers.indexOf(layer); if (index >= 0) layers.splice(index, 1);
    }, getView: () => ({ getProjection: () => 'EPSG:3857', getCenter: () => [1000, 2000] }) };
    return { map, layers };
}

describe('OL layer-name label fallback', () => {
    it('labels drawings with current TOC names while data attributes and explicit text keep precedence', () => {
        const feature = new Feature({ geometry: new Polygon([[[0, 0], [10, 0], [10, 10], [0, 0]]]), drawType: 'Polygon', styleParams: {} });
        feature.setId('draw');
        const source = new VectorSource({ features: [feature] });
        const item = { id: 'draw', name: '绘制_面_1', autoLabel: false, visible: true,
            layer: new VectorLayer({ source }), labelLayer: new VectorLayer({ source }),
            presentation: createStyleDocument({ label: { enabled: true, field: 'name' } }) };
        const api = createManagedLayerStyleFeature(); api.applyManagedLayerStyle(item);
        expect(text(item, feature)).toBe('绘制_面_1');
        const revision = item.labelLayer.getRevision();
        expect(actions([item]).renameUserLayer(item.id, '新区域')).toBe(true);
        expect(item.labelLayer.getRevision()).toBeGreaterThan(revision);
        expect(text(item, feature)).toBe('新区域');
        feature.set('name', '业务面');
        expect(text(item, feature)).toBe('业务面');
        actions([item]).renameUserLayer(item.id, '再次重命名');
        expect(text(item, feature)).toBe('业务面');
        item.presentation = mergePresentation(item.presentation, { label: { text: '指定文本' } }); api.applyManagedLayerStyle(item);
        expect(text(item, feature)).toBe('指定文本');
        expect(feature.get('name')).toBe('业务面');
    });

    it('invalidates KML native-label caches when a fallback layer name changes', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), _kmlSource: true }); feature.setId('kml');
        const original = new WeakMap<object, Style>(); original.set(feature, new Style({ text: new Text({ font: 'bold 19px serif' }) }));
        const source = new VectorSource({ features: [feature] });
        const item = { id: 'kml', name: '原图层', layer: new VectorLayer({ source }), labelLayer: new VectorLayer({ source }), originalFeatureStyles: original,
            presentation: createStyleDocument({ sourcePolicy: 'preserve', label: { enabled: true } }) };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        expect(text(item, feature)).toBe('原图层');
        actions([item]).renameUserLayer(item.id, '更新图层');
        expect(text(item, feature)).toBe('更新图层');
    });

    it('gives image layers an independent name anchor without overwriting raster styling', () => {
        const { map, layers } = mapHarness();
        const layer = new ImageLayer({ source: new ImageStatic({ url: 'https://example.test/image.png', imageExtent: [0, 0, 10, 20] }) });
        const setStyle = vi.fn(); (layer as any).setStyle = setStyle;
        const items: any[] = [];
        const registry = useManagedLayerRegistry({ userDataLayers: items, drawSource: { getFeatures: () => [] }, styleTemplates: {},
            mapInstanceRef: shallowRef(map), emit: vi.fn() });
        const id = registry.addManagedLayerRecord({ name: '影像', type: 'tif', layer, metadata: { sourceExtent: [0, 0, 10, 20], sourceProjection: 'EPSG:3857' } });
        const item = items[0]; disposers.push(() => item._disposePresentation());
        expect(getPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: id })?.capabilities.label.support).toBe('native');
        item.presentation = mergePresentation(item.presentation, { label: { enabled: true } });
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        expect(text(item)).toBe('影像');
        expect(item.labelLayer.getSource().getFeatures()[0].getGeometry().getCoordinates()).toEqual([5, 10]);
        actions(items).renameUserLayer(id, '重命名影像');
        expect(text(item)).toBe('重命名影像');
        expect(setStyle).not.toHaveBeenCalled();
        expect(layers).toContain(item.labelLayer);
    });

    it('creates remote name anchors only when requested and updates names, opacity, visibility and removal', async () => {
        const { map, layers } = mapHarness();
        const id = registerRemoteService({ kind: 'wms', url: 'https://example.test/wms', endpoint: 'https://example.test/wms',
            title: '服务', layerLabel: '', layersParam: 'a', selectedLayerId: 'a', queryable: false,
            geographicBbox: [110, 30, 112, 32], sublayers: [{ name: 'a', title: '子层', label: '子层' }] });
        const adapter = createOlRemoteServiceAdapter({ mapInstanceRef: shallowRef(map) });
        disposers.push(() => { adapter.dispose(); unregisterRemoteService(id); });
        const overlays = () => layers.filter((layer) => layer.get('isLabelLayer'));
        expect(overlays()).toHaveLength(0);
        const target = { sceneId: 'ol-main', engine: 'openlayers' as const, layerId: `rsvc:${id}:L:a` };
        expect(getPresentation(target)?.capabilities.label.support).toBe('native');
        const result = await updatePresentation({ target, patch: { label: { enabled: true } } });
        expect(result.success).toBe(true);
        await nextTick();
        expect(overlays()).toHaveLength(1);
        const label = overlays()[0];
        expect(text({ labelLayer: label })).toBe('子层');
        renameRemoteService(id, '新子层', 'a'); setRemoteServiceOpacity(id, .35); await nextTick();
        expect(text({ labelLayer: label })).toBe('新子层');
        expect(label.getOpacity()).toBe(.35);
        setRemoteServiceVisible(id, false); await nextTick();
        expect(label.getVisible()).toBe(false);
        setRemoteServiceLabelVisible(id, false, 'a'); await nextTick();
        expect(overlays()).toHaveLength(0);
    });
});
