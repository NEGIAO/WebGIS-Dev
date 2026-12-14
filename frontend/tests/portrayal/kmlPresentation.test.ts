import { describe, expect, it } from 'vitest';
import Feature from 'ol/Feature';
import Polygon from 'ol/geom/Polygon';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import { Fill, Style, Text } from 'ol/style';
import { createStyleDocument, mergePresentation, resolvePresentation } from '../../src/domains/common/portrayal';
import { kmlStyleToPresentation, parseKmlColor, parseKmlStyleElement } from '../../src/domains/common/data-import/parsers/kmlStyleParser';
import { applyKmlStyleToFeature, convertKmlStyleToOlStyle } from '../../src/domains/ol/data-import/vector/kmlStyleAdapter';
import { createManagedLayerStyleFeature } from '../../src/domains/ol/layer/style/useManagedLayerStyle';

/** 使用 DOM 查询契约构造已解析节点，Node 环境无需引入浏览器运行时。 */
function styleElement(labelScale: string) {
    const fields: Record<string, string> = { color: 'ff00ff00', scale: labelScale };
    return { nodeType: 1, querySelector: (name: string) => name === 'LabelStyle' ? { querySelector: (field: string) => fields[field] === undefined ? null : { textContent: fields[field] } } : null };
}

describe('KML neutral source presentation', () => {
    it('parses LabelStyle color/scale and preserves source label off against selection', () => {
        const parsed = parseKmlStyleElement(styleElement('0'));
        expect(parsed?.label).toMatchObject({ scale: 0, colorParsed: { hex: '#00FF00' } });
        const source = kmlStyleToPresentation(parsed, '名称');
        let document = createStyleDocument({ sourcePolicy: 'preserve', sourceStyles: { a: source } });
        expect(resolvePresentation(document, { featureId: 'a', state: 'selected' }).label.enabled).toBe(false);
        document = mergePresentation(document, { label: { enabled: true, fontSize: 18 } });
        expect(resolvePresentation(document, { featureId: 'a' }).label).toMatchObject({ enabled: true, fontSize: 18, color: 'rgba(0, 255, 0, 1.00)' });
    });

    it('retains transparent fill and disabled outline instead of substituting defaults', () => {
        const definition = { poly: { fill: true, outline: false, colorParsed: parseKmlColor('000000ff') }, label: { scale: 1.5, colorParsed: parseKmlColor('ff0000ff') } };
        const feature = new Feature({ geometry: new Polygon([[[0, 0], [1, 0], [1, 1], [0, 0]]]), name: 'KML来源' });
        expect(applyKmlStyleToFeature(feature, definition)).toBe(true);
        const style = feature.getStyle() as Style;
        expect(style.getFill()?.getColor()).toBe('rgba(255,0,0,0)');
        expect(style.getStroke()?.getWidth()).toBe(0);
        expect(style.getText()?.getText()).toBe('KML来源');
        expect(style.getText()?.getFill()?.getColor()).toBe('rgba(255, 0, 0, 1.00)');
        expect(feature.get('_sourcePresentation')).toMatchObject({ symbol: { fillOpacity: 0, strokeWidth: 0 }, label: { enabled: true, fontSize: 19.5 } });
    });

    it('honors line width zero and default KML name visibility without an explicit style', () => {
        const style = convertKmlStyleToOlStyle({ line: { colorParsed: parseKmlColor('ff0000ff'), width: 0 } }, { featureGeometry: 'LineString', name: '线名' })!;
        expect(style.getStroke()?.getWidth()).toBe(0);
        expect(kmlStyleToPresentation({}, '默认名称').label).toMatchObject({ enabled: true, text: '默认名称' });
        expect(kmlStyleToPresentation(parseKmlStyleElement(styleElement('2')), 'test').label?.fontSize).toBe(26);
    });

    it('keeps native KML text scale, rotation and alignment in the companion label layer', () => {
        const feature = new Feature({ geometry: new Polygon([[[0, 0], [1, 0], [1, 1], [0, 0]]]), name: '原生文字' }); feature.setId('native');
        feature.setStyle(() => new Style({ fill: new Fill({ color: 'red' }), text: new Text({ text: '原生文字', font: '12px sans-serif', scale: 1.5, rotation: .4, textAlign: 'left', offsetY: -20 }) }));
        expect(applyKmlStyleToFeature(feature, {})).toBe(true);
        const source = feature.getStyle() as Style[];
        const item = { visible: true, layer: new VectorLayer({ source: new VectorSource({ features: [feature] }) }), originalFeatureStyles: new WeakMap([[feature, source]]), presentation: createStyleDocument({ sourcePolicy: 'preserve' }) };
        const helpers = createManagedLayerStyleFeature();
        const style = helpers.buildLabelOnlyStyle(item)(feature, 1)!;
        expect(style.getText()?.getScale()).toBe(1.5);
        expect(style.getText()?.getRotation()).toBe(.4);
        expect(style.getText()?.getTextAlign()).toBe('left');
        item.presentation = mergePresentation(item.presentation, { label: { fontSize: 22, color: '#102030' } });
        const edited = helpers.buildLabelOnlyStyle(item)(feature, 1)!;
        expect(edited.getText()?.getFont()).toContain('22px');
        expect(edited.getText()?.getScale()).toBe(1);
        expect(edited.getText()?.getRotation()).toBe(.4);
        expect(edited.getText()?.getFill()?.getColor()).toBe('#102030');
    });
});
