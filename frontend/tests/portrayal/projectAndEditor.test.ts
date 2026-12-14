import { afterEach, describe, expect, it } from 'vitest';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import { createStyleDocument, exportPresentationProject, importPresentationProject, registerPresentationPort,
    registerPresentationProjectCodec, resolvePresentation, createPresentationAnnotation, getPresentation, getLabelText } from '../../src/domains/common/portrayal';
import { registerOlPresentationProjectCodec } from '../../src/domains/ol/services/portrayal/olPresentationProject';
import { useStyleEditor } from '../../src/domains/common/layer-tree/style/useStyleEditor';

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).reverse().forEach((dispose) => dispose()); });
const capabilities = { renderer: 'ol-canvas' as const, symbol: { support: 'native' as const }, label: { support: 'native' as const },
    rules: { support: 'native' as const }, declutter: { support: 'native' as const }, fillPattern: { support: 'native' as const }, linePlacement: { support: 'native' as const } };

/** 以实际OL source重建几何并注册端口，代替完整地图UI。 */
function registerItem(items: any[], options: any, id: string) {
    const layer = new VectorLayer({ source: new VectorSource({ features: options.features }) });
    const item = { ...options, id, layer, labelLayer: new VectorLayer({ source: layer.getSource()! }), presentation: createStyleDocument(options.styleConfig), visible: true, opacity: 1,
        _portrayalMap: { getView: () => ({ getProjection: () => 'EPSG:3857' }) } };
    items.push(item);
    cleanup.push(registerPresentationPort({ target: { sceneId: 'ol-main', engine: 'openlayers', layerId: id }, capabilities, exists: () => items.includes(item), read: () => item.presentation,
        apply: (document) => { item.presentation = document; } }));
    return item;
}

describe('presentation project and editor intent', () => {
    it('OL project round trip restores real geometry, stable IDs and source sidecar', async () => {
        const items: any[] = [];
        const feature = new Feature({ geometry: new Point([1200, 3400]), name: 'sample' }); feature.setId('stable');
        const item = registerItem(items, { name: 'sample', features: [feature], sourceType: 'upload', type: 'geojson', styleConfig: { sourceStyles: { stable: { symbol: { fillColor: '#ff0000' } } } } }, 'project-original');
        let created = 0;
        cleanup.push(registerOlPresentationProjectCodec(items, async (options) => { registerItem(items, options, `project-restored-${++created}`); return `project-restored-${created}`; }));
        const project = JSON.parse(JSON.stringify(exportPresentationProject()));
        items.splice(items.indexOf(item), 1);
        const [outcome] = await importPresentationProject(project);
        expect(outcome.result.success).toBe(true);
        const restored = items[0];
        expect(restored.layer.getSource().getFeatures()[0].getId()).toBe('stable');
        const coordinate = restored.layer.getSource().getFeatures()[0].getGeometry().getCoordinates();
        expect(coordinate[0]).toBeCloseTo(1200, 5); expect(coordinate[1]).toBeCloseTo(3400, 5);
        expect(getPresentation(outcome.target)?.document.sourceStyles?.stable.symbol?.fillColor).toBe('#ff0000');
    });

    it('one failed project layer does not prevent later layers from restoring', async () => {
        const target = { sceneId: 'error-test', engine: 'cesium' as const, layerId: 'failed' };
        cleanup.push(registerPresentationProjectCodec('cesium', { exportData: () => undefined, restore: () => { throw new Error('invalid data'); } }));
        const results = await importPresentationProject({ type: 'webgis-presentation-project', schemaVersion: 1, layers: [
            { target, document: createStyleDocument() }, { target: { ...target, layerId: 'later' }, document: createStyleDocument() },
        ] });
        expect(results.map((entry) => entry.result.code)).toEqual(['RESTORE_FAILED', 'RESTORE_FAILED']);
    });

    it('form reads defaults without pinning them and preserves 0/false sparse changes', () => {
        const editor = useStyleEditor();
        editor.hydrate(resolvePresentation(createStyleDocument({ strokeWidth: 4, label: { enabled: true } })));
        expect(editor.buildPatch()).toEqual({});
        editor.styleForm.value.strokeWidth = 0; editor.labelForm.value.enabled = false;
        expect(editor.buildPatch()).toMatchObject({ strokeWidth: 0, label: { enabled: false } });
        expect(editor.buildPatch()).not.toHaveProperty('fillColor');
    });

    it('independent annotations use the codec and enter the managed owner lifecycle', async () => {
        const items: any[] = [];
        cleanup.push(registerOlPresentationProjectCodec(items, async (options) => { registerItem(items, options, 'annotation-restored'); return 'annotation-restored'; }));
        const outcome = await createPresentationAnnotation({ engine: 'openlayers', position: [110, 30], text: '独立注记' });
        expect(outcome.result.success).toBe(true);
        expect(items[0].features[0].get('annotationText')).toBe('独立注记');
        expect(getPresentation(outcome.target)?.resolved.label.text).toBe('独立注记');
        expect(getPresentation(outcome.target)?.resolved.symbol.pointRadius).toBe(0);
        await expect(createPresentationAnnotation({ engine: 'openlayers', position: [999, 30], text: 'bad' })).rejects.toThrow('COORDINATE');
    });

    it('annotation text replaces an inherited label expression without changing its source document', async () => {
        const items: any[] = [];
        cleanup.push(registerOlPresentationProjectCodec(items, async (options) => { registerItem(items, options, 'expression-annotation'); return 'expression-annotation'; }));
        const document = createStyleDocument({ label: { expression: { op: 'literal', value: '旧图层表达式' } } });
        const outcome = await createPresentationAnnotation({ engine: 'openlayers', position: [110, 30], text: '新的独立文字', document });
        expect(outcome.result.success).toBe(true);
        const label = getPresentation(outcome.target)!.resolved.label;
        expect(getLabelText(label, {})).toBe('新的独立文字');
        expect(label.expression).toBeUndefined();
        expect(document.label.expression).toEqual({ op: 'literal', value: '旧图层表达式' });
    });
});
