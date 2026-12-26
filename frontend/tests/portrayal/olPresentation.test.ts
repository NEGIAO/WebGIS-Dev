import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import Feature from 'ol/Feature';
import Draw from 'ol/interaction/Draw';
import Select from 'ol/interaction/Select';
import Point from 'ol/geom/Point';
import LineString from 'ol/geom/LineString';
import Polygon from 'ol/geom/Polygon';
import Circle from 'ol/geom/Circle';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { Circle as CircleStyle, Fill, Icon, Stroke, Style, Text } from 'ol/style';
import { clearPillLabelCache, createStyleDocument, mergePresentation, resolvePresentation } from '../../src/domains/common/portrayal';
import { compileOlGeometry, compileOlLabel, compileOlLabelAuto, compileOlPillLabel, compileOlWebGLStyle, extractOlSourcePresentation, nativeOlStylesToSymbol, olLabelGeometry } from '../../src/domains/ol/services/portrayal/olPresentationCompiler';
import { hasExplicitDrawingStyleIntent, normalizeDrawingStyleParams } from '../../src/domains/ol/drawing/registry/drawingToolRegistry';
import { STYLE_TEMPLATES } from '../../src/domains/ol/constants/mapStyles';
import { useUserLayerActions } from '../../src/domains/ol/layer/composables/useUserLayerActions';
import { createManagedLayerStyleFeature, requiresOlCanvas } from '../../src/domains/ol/layer/style/useManagedLayerStyle';
import { createManagedFeatureSerializationFeature } from '../../src/domains/ol/layer/feature/useManagedFeatureSerialization';
import { createDrawMeasureFeature } from '../../src/domains/ol/drawing/composables/useDrawMeasure';
import { createAdvancedDrawingFeature } from '../../src/domains/ol/drawing/composables/useAdvancedDrawing';
import { createGeometryEditFeature } from '../../src/domains/ol/drawing/composables/useGeometryEdit';
import { applyDrawingFeatureStyle, createSelectionHighlightStyle, setDrawingFeatureMetadata } from '../../src/domains/ol/drawing/composables/useDrawingFeatureStyle';

describe('OpenLayers expression SDK integration', () => {
    it('numeric zero feature IDs survive repeated serialization', () => {
        const feature = new Feature(new Point([0, 0])); feature.setId(0);
        const api = createManagedFeatureSerializationFeature();
        expect(api.serializeManagedFeature(feature, 'layer', 0).id).toBe('0');
        expect(api.serializeManagedFeature(feature, 'layer', 0).id).toBe('0');
    });
    it('keeps internal runtime style fields out of serialized user attributes', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), name: '业务面', _sourcePresentation: { symbol: { fillColor: '#fff' } },
            _kmlSource: true, portrayal_Fill: '#000', $runtime: 1 });
        feature.setId('f1');
        const snapshot = createManagedFeatureSerializationFeature().serializeManagedFeature(feature, 'layer', 0);
        expect(snapshot.properties).toEqual({ name: '业务面', _gid: 'f1' });
    });
    it('rule-enabled labels keep companion visible with a default-off preset', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), kind: 'a', name: '规则文字' }); feature.setId('a');
        const source = new VectorSource({ features: [feature] });
        const layer = new VectorLayer({ source }); const labelLayer = new VectorLayer({ source });
        const item = { layer, labelLayer, presentation: createStyleDocument({ renderer: { type: 'unique', field: 'kind', values: [{ value: 'a', label: { enabled: true } }] } }) };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        expect(labelLayer.getVisible()).toBe(true);
        expect((labelLayer.getStyleFunction()!(feature, 1) as Style).getText()?.getText()).toBe('规则文字');
    });
    it('compiles composite symbols and independent label appearance', () => {
        const resolved = resolvePresentation(createStyleDocument({ pointShape: 'star', pointRadius: 9, lineDash: 'dash', casingWidth: 2,
            label: { enabled: true, color: '#123456', haloWidth: 3, backgroundEnabled: true, offsetY: -20 } }));
        const styles = compileOlGeometry(resolved);
        expect(styles).toHaveLength(2);
        expect(styles[0].getStroke()?.getWidth()).toBe(5);
        expect(styles[1].getStroke()?.getLineDash()).toEqual([10, 6]);
        const label = compileOlLabel(resolved.label, '南京');
        expect(label.getText()?.getFill()?.getColor()).toBe('#123456');
        expect(label.getText()?.getOffsetY()).toBe(-20);
        expect(label.getText()?.getStroke()?.getWidth()).toBe(3);
        expect(label.getText()?.getBackgroundFill()).toBeTruthy();
    });

    it('polygon anchor stays in the surface and outside a hole', () => {
        const geometry = new Polygon([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[3, 3], [3, 7], [7, 7], [7, 3], [3, 3]]]);
        const anchor = olLabelGeometry(new Feature(geometry), 'point') as Point;
        expect(geometry.intersectsCoordinate(anchor.getCoordinates())).toBe(true);
    });

    it('source preserve, explicit merge and reset stay reversible; state does not force text on', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), name: 'source' }); feature.setId('a');
        const sourceStyle = new Style({ fill: new Fill({ color: '#ff0000' }), stroke: new Stroke({ color: '#112233', width: 4 }), text: new Text({ text: 'source' }) });
        const original = new WeakMap([[feature, sourceStyle]]);
        const source = new VectorSource({ features: [feature] });
        const layer = new VectorLayer({ source, opacity: .5 });
        const labelLayer = new VectorLayer({ source });
        const item = { layer, labelLayer, visible: true, labelVisible: false, autoLabel: true, originalFeatureStyles: original,
            presentation: createStyleDocument({ sourcePolicy: 'preserve', fillColor: '#0000ff', label: { enabled: false } }), styleConfig: {} };
        const api = createManagedLayerStyleFeature();
        api.applyManagedLayerStyle(item);
        let style = layer.getStyleFunction()!(feature, 1) as Style[];
        expect(style[0].getFill()?.getColor()).toBe('#ff0000');
        expect(style[0].getText()).toBeNull();
        item.presentation = mergePresentation(item.presentation, { sourcePolicy: 'merge', fillColor: '#0000ff' });
        api.applyManagedLayerStyle(item);
        style = layer.getStyleFunction()!(feature, 1) as Style[];
        expect(String(style.at(-1)?.getFill()?.getColor())).toContain('0,0,255');
        feature.set('_portrayalState', 'selected');
        expect(labelLayer.getStyleFunction()!(feature, 1)).toBeUndefined();
        expect(layer.getOpacity()).toBe(.5);
        item.presentation = mergePresentation(item.presentation, { sourcePolicy: 'preserve', reset: ['symbol'] });
        feature.set('_portrayalState', 'normal'); api.applyManagedLayerStyle(item);
        expect((layer.getStyleFunction()!(feature, 1) as Style[])[0].getFill()?.getColor()).toBe('#ff0000');
    });

    it('detects complex per-rule and per-feature symbols before WebGL loses their fields', () => {
        expect(requiresOlCanvas(createStyleDocument())).toBe(false);
        const classified = createStyleDocument({ renderer: { type: 'unique', field: 'type', values: [{ value: 'x', symbol: { pointShape: 'star' } }] } });
        expect(requiresOlCanvas(classified)).toBe(true);
        expect(requiresOlCanvas(createStyleDocument({ featureOverrides: { a: { symbol: { lineDash: 'dot' } } } }))).toBe(true);
    });

    it('captures a portable source baseline for project serialization', () => {
        const style = new Style({ fill: new Fill({ color: 'rgba(255,0,0,0.3)' }), stroke: new Stroke({ color: '#fff', width: 2 }) });
        const portable = extractOlSourcePresentation(style);
        const doc = createStyleDocument({ sourceStyles: { a: portable } });
        const resolved = resolvePresentation(doc, { featureId: 'a' });
        expect(resolved.symbol.fillColor).toBe('rgba(255,0,0,0.3)');
        expect(resolved.symbol.fillOpacity).toBe(1);
    });

    it('bounds oversized native source fields only in the portable sidecar', () => {
        const circle = new CircleStyle({ radius: 240, rotation: 100000, fill: new Fill({ color: 'red' }) });
        const text = new Text({ font: '180px sans-serif', scale: 3, stroke: new Stroke({ color: 'white', width: 30 }), offsetX: 3000, offsetY: -3000, repeat: 20000 });
        const style = new Style({ image: circle, stroke: new Stroke({ color: 'red', width: 100 }), text });
        const portable = extractOlSourcePresentation(style);
        expect(portable).toMatchObject({ symbol: { strokeWidth: 64, pointRadius: 128, rotation: 360000 }, label: { fontSize: 96, haloWidth: 16, offsetX: 1024, offsetY: -1024, repeat: 10000 } });
        expect(() => createStyleDocument({ sourceStyles: { a: portable } })).not.toThrow();
        expect(style.getStroke()?.getWidth()).toBe(100);
        expect(circle.getRadius()).toBe(240);
        expect(text.getOffsetX()).toBe(3000);
        const icon = new Icon({ img: { width: 600, height: 600 } as HTMLCanvasElement, width: 600 });
        const iconSource = extractOlSourcePresentation(new Style({ image: icon }));
        expect(iconSource.symbol?.iconSize).toBe(256);
        expect(() => createStyleDocument({ sourceStyles: { a: iconSource } })).not.toThrow();
        expect(icon.getWidth()).toBe(600);
    });

    it('omits nonfinite native metrics before portable document validation', () => {
        const image = new CircleStyle({ radius: Number.NaN, rotation: Number.POSITIVE_INFINITY });
        const text = new Text({ offsetX: Number.NaN, offsetY: Number.NEGATIVE_INFINITY, stroke: new Stroke({ width: Number.NaN }), repeat: Number.POSITIVE_INFINITY });
        const portable = extractOlSourcePresentation(new Style({ image, text, stroke: new Stroke({ width: Number.POSITIVE_INFINITY }) }));
        expect(portable.symbol?.pointRadius).toBeUndefined();
        expect(portable.symbol?.rotation).toBeUndefined();
        expect(portable.symbol?.strokeWidth).toBeUndefined();
        expect(portable.label?.offsetX).toBeUndefined();
        expect(portable.label?.offsetY).toBeUndefined();
        expect(portable.label?.haloWidth).toBeUndefined();
        expect(portable.label?.repeat).toBeUndefined();
        expect(() => createStyleDocument({ sourceStyles: { a: portable } })).not.toThrow();
    });

    it('reuses static Canvas styles and invalidates only when feature attributes change', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), kind: 'a' }); feature.setId('a');
        const layer = new VectorLayer({ source: new VectorSource({ features: [feature] }) });
        const item = { layer, presentation: createStyleDocument({ renderer: { type: 'unique', field: 'kind', values: [{ value: 'b', symbol: { fillColor: '#ff0000' } }] } }) };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        const getStyle = layer.getStyleFunction()!;
        const first = getStyle(feature, 1) as Style[];
        expect(getStyle(feature, 1)).toEqual(first);
        expect((getStyle(feature, 1) as Style[])[0]).toBe(first[0]);
        feature.set('kind', 'b');
        expect((getStyle(feature, 1) as Style[]).at(-1)?.getFill()?.getColor()).toContain('255,0,0');
    });

    it('flattens native polygon styles for GPU rendering while ignoring default KML pushpin icons', () => {
        const icon = new Icon({ src: 'https://maps.google.com/mapfiles/kml/pushpin/ylw-pushpin.png' });
        const polygonStyle = new Style({ fill: new Fill({ color: 'rgba(255,128,0,0.49)' }),
            stroke: new Stroke({ color: 'rgba(255,255,255,1)', width: 1 }), image: icon, text: new Text({ text: 'name' }) });
        expect(nativeOlStylesToSymbol(polygonStyle, 'Polygon')).toMatchObject({
            fillColor: 'rgba(255,128,0,0.49)', fillOpacity: 1, strokeColor: 'rgba(255,255,255,1)', strokeWidth: 1,
        });
        // 点图层图标/虚线/多描边无法在 flat WebGL 通道等价表达，必须回退 Canvas。
        expect(nativeOlStylesToSymbol(polygonStyle, 'Point')).toBeNull();
        expect(nativeOlStylesToSymbol(new Style({ stroke: new Stroke({ color: '#f00', width: 2, lineDash: [4, 2] }) }), 'LineString')).toBeNull();
        expect(nativeOlStylesToSymbol([polygonStyle, polygonStyle], 'Polygon')).toBeNull();
        expect(nativeOlStylesToSymbol(new Style({ image: new CircleStyle({ radius: 5, fill: new Fill({ color: '#00ff00' }) }) }), 'Point'))
            .toMatchObject({ pointRadius: 5, fillColor: '#00ff00' });
        // flat 样式属性名不能以单下划线开头，否则 OL 生成 a_prop__xxx 触发 GLSL 双下划线保留字错误。
        const flat = compileOlWebGLStyle() as Record<string, unknown>;
        for (const expression of Object.values(flat)) {
            if (Array.isArray(expression) && expression[0] === 'get') expect(String(expression[1]).startsWith('_')).toBe(false);
        }
    });

    it('refreshes WebGL attributes for feature edits, selection and additions; disposes listeners', () => {
        const feature = new Feature({ geometry: new Point([0, 0]), kind: 'a' }); feature.setId('a');
        const source = new VectorSource({ features: [feature] });
        // Headless test uses the actual OL source event system and a vector layer with the GPU marker.
        const layer = new VectorLayer({ source, properties: { _useWebGL: true } });
        const item: any = { layer, presentation: createStyleDocument({ renderer: { type: 'unique', field: 'kind', values: [{ value: 'b', symbol: { fillColor: '#ff0000' } }] } }) };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        feature.set('kind', 'b');
        expect(feature.get('portrayal_Fill')).toContain('255,0,0');
        feature.set('_portrayalState', 'hover');
        expect(feature.get('portrayal_Radius')).toBe(6);
        const extra = new Feature({ geometry: new Point([1, 1]), kind: 'b' }); extra.setId('b'); source.addFeature(extra);
        expect(extra.get('portrayal_Fill')).toContain('255,0,0');
        item._disposePresentationSource();
        feature.set('kind', 'a');
        expect(feature.get('portrayal_Fill')).toContain('255,0,0');
    });

    it('does not reuse native WebGL symbol cache when sourcePolicy replaces source styles', () => {
        const feature = new Feature({ geometry: new Point([0, 0]) }); feature.setId('a');
        const source = new VectorSource({ features: [feature] });
        const layer = new VectorLayer({ source, properties: { _useWebGL: true } });
        const native = new WeakMap<object, any>();
        native.set(feature, { fillColor: '#00ff00', fillOpacity: 1, strokeColor: '#00ff00', strokeWidth: 3 });
        const item: any = {
            layer,
            _nativeWebGLStyles: native,
            presentation: createStyleDocument({ sourcePolicy: 'replace', fillColor: '#ff0000', strokeColor: '#0000ff', strokeWidth: 1 }),
        };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        expect(feature.get('portrayal_Fill')).toContain('255,0,0');
        expect(feature.get('portrayal_Stroke')).toContain('0,0,255');
    });

    it('does not drop a feature whose label maxLabels override exceeds the layer budget', () => {
        const first = new Feature({ geometry: new Point([0, 0]), name: '甲' }); first.setId('a');
        const second = new Feature({ geometry: new Point([1, 1]), name: '乙' }); second.setId('b');
        const source = new VectorSource({ features: [first, second] });
        const layer = new VectorLayer({ source });
        const labelLayer = new VectorLayer({ source });
        const item: any = {
            layer,
            labelLayer,
            visible: true,
            name: '混合图层',
            presentation: createStyleDocument({
                label: { enabled: true, maxLabels: 1 },
                featureOverrides: { b: { label: { maxLabels: 2 } } },
            }),
        };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        const styleFunction = labelLayer.getStyleFunction()!;
        expect(styleFunction(second, 1)).toBeTruthy();
    });

    it('renders rounded pill plate via bitmap only when radius is set, otherwise keeps native text', () => {
        const base = resolvePresentation(createStyleDocument({ label: { enabled: true, text: '胶囊', backgroundEnabled: true } })).label;
        // 无圆角 → 回退原生 Text（直角底板），兼容既有 getText() 调用方。
        expect(compileOlPillLabel(base, '胶囊')).toBeNull();
        expect(compileOlLabelAuto(base, '胶囊').getText()?.getText()).toBe('胶囊');

        const rounded = { ...base, borderRadius: 999, borderColor: 'rgba(15,23,42,0.22)', borderWidth: 1 };
        const pill = compileOlPillLabel(rounded, '胶囊');
        // jsdom 无 canvas 2D 时位图不可用，必须回退而非静默丢字。
        if (pill) {
            expect(pill.getImage()).toBeInstanceOf(Icon);
            expect(pill.getText()).toBeNull();
        } else {
            expect(compileOlLabelAuto(rounded, '胶囊').getText()?.getText()).toBe('胶囊');
        }
        // 沿线排字与无底板不适用胶囊位图。
        expect(compileOlPillLabel({ ...rounded, placement: 'line' }, '胶囊')).toBeNull();
        expect(compileOlPillLabel({ ...rounded, backgroundEnabled: false }, '胶囊')).toBeNull();
    });

    it('detects explicit drawing panel intent against default parameters', () => {
        expect(hasExplicitDrawingStyleIntent({})).toBe(false);
        expect(hasExplicitDrawingStyleIntent(undefined)).toBe(false);
        expect(hasExplicitDrawingStyleIntent({ strokeColor: '#ff0000' })).toBe(true);
        expect(hasExplicitDrawingStyleIntent({ strokeDashType: 'dashed' })).toBe(true);
        expect(hasExplicitDrawingStyleIntent({ radius: 12 })).toBe(true);
        for (const change of [{ arrowScale: 2 }, { arrowHeadWidth: 10 }, { gradientStartColor: '#000000' },
            { gradientEndOpacity: 0.5 }, { dashLength: 20 }, { dashGap: 10 }]) {
            expect(hasExplicitDrawingStyleIntent(change)).toBe(true);
        }
    });

    it('rounded bitmap labels keep the same screen offset as native text', () => {
        const noop = () => {};
        const context = { measureText: () => ({ width: 30 }), scale: noop, save: noop, restore: noop,
            beginPath: noop, moveTo: noop, arcTo: noop, closePath: noop, fill: noop, stroke: noop, strokeText: noop, fillText: noop,
            clip: noop, fillRect: noop, createLinearGradient: () => ({ addColorStop: noop }) };
        class ImageStub { width = 100; height = 40; }
        vi.stubGlobal('Image', ImageStub);
        vi.stubGlobal('document', { createElement: () => ({ width: 100, height: 40, getContext: () => context,
            toDataURL: () => 'data:image/png;base64,b2Zmc2V0' }) });
        clearPillLabelCache();
        try {
            for (const offsetY of [-30, 30]) {
                const label = resolvePresentation(createStyleDocument({ label: { enabled: true, backgroundEnabled: true,
                    borderRadius: 12, offsetX: 7, offsetY } })).label;
                const native = compileOlLabel(label, 'offset').getText()!;
                const bitmap = compileOlPillLabel(label, 'offset')!.getImage()!;
                expect(bitmap.getDisplacement()).toEqual([native.getOffsetX(), -native.getOffsetY()]);
            }
        } finally { clearPillLabelCache(); vi.unstubAllGlobals(); }
    });

    it.each(['Arrow', 'WindArrow', 'BattleArrow'])('replace policy retains %s geometry and gradient after edits', (drawType) => {
        const feature = new Feature(new LineString([[0, 0], [100, 100], [200, 100]])); feature.setId('arrow');
        setDrawingFeatureMetadata(feature, drawType, { gradientStartColor: '#000000', gradientEndColor: '#ffffff' });
        const layer = new VectorLayer({ source: new VectorSource({ features: [feature] }) });
        createManagedLayerStyleFeature().applyManagedLayerStyle({ layer, presentation: createStyleDocument({ sourcePolicy: 'replace', strokeColor: '#ff0000' }) });
        const before = layer.getStyleFunction()!(feature, 1) as Style[];
        if (drawType === 'BattleArrow') {
            expect(before[0].getRenderer()).toBeTypeOf('function');
            const stops: unknown[] = [];
            const noop = () => {};
            before[0].getRenderer()!([[0, 0], [100, 100], [200, 100]], { geometry: feature.getGeometry(),
                context: { createLinearGradient: () => ({ addColorStop: (...args: unknown[]) => stops.push(args) }),
                    save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop, closePath: noop, fill: noop, stroke: noop },
            } as any);
            expect(stops).toEqual([[0, 'rgba(0,0,0,0.7)'], [1, 'rgba(255,255,255,0.15)']]);
        } else {
            const head = before.find((style) => style.getGeometry() instanceof Polygon)!;
            expect(head).toBeTruthy();
            const oldExtent = (head.getGeometry() as Polygon).getExtent().slice();
            feature.getGeometry()!.translate(1000, 0);
            const after = layer.getStyleFunction()!(feature, 1) as Style[];
            const newExtent = (after.find((style) => style.getGeometry() instanceof Polygon)!.getGeometry() as Polygon).getExtent();
            expect(newExtent[0]).toBeCloseTo(oldExtent[0] + 1000);
            expect(newExtent[2]).toBeCloseTo(oldExtent[2] + 1000);
        }
    });

    it('advanced circle outline commits retain their geometry radius in metadata', async () => {
        vi.stubGlobal('window', { setTimeout: vi.fn() });
        const interactions: any[] = [];
        const create = vi.fn(async (_options?: any) => 'new-circle');
        const api = createAdvancedDrawingFeature({ mapInstanceRef: { value: { addInteraction: (interaction: any) => interactions.push(interaction),
            removeInteraction: vi.fn(), getViewport: () => ({ style: {} }) } }, drawSource: new VectorSource(),
            drawingStyleParamsRef: { value: { radius: 19 } }, createManagedVectorLayer: create });
        try {
            expect(api.activateAdvancedDrawing('CircleOutline')).toBe(true);
            interactions.find((interaction) => interaction instanceof Draw).dispatchEvent({ type: 'drawend', feature: new Feature(new Circle([0, 0], 19)) });
            await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
            expect(create.mock.calls[0][0].features[0].get('styleParams').radius).toBe(19);
        } finally { api.clearAdvancedDrawingInteractions(); vi.unstubAllGlobals(); }
    });

    it('large-radius circle outline (>128m) renders and highlights without pointRadius validation crash', async () => {
        vi.stubGlobal('window', { setTimeout: vi.fn() });
        const interactions: any[] = [];
        const create = vi.fn(async (_options?: any) => 'big-circle');
        const api = createAdvancedDrawingFeature({
            mapInstanceRef: {
                value: {
                    addInteraction: (interaction: any) => interactions.push(interaction),
                    removeInteraction: vi.fn(),
                    getViewport: () => ({ style: {} }),
                },
            },
            drawSource: new VectorSource(),
            drawingStyleParamsRef: { value: normalizeDrawingStyleParams({}) },
            drawingPanelTouchedRef: { value: false },
            createManagedVectorLayer: create,
        });
        try {
            expect(api.activateAdvancedDrawing('CircleOutline')).toBe(true);
            const feature = new Feature(new Circle([12723000, 4140000], 5000));
            feature.setId('circle-big-1');
            interactions.find((interaction) => interaction instanceof Draw).dispatchEvent({ type: 'drawend', feature });
            await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

            const options = create.mock.calls[0][0];
            expect(feature.get('styleParams').radius).toBe(5000);
            expect(options.styleConfig.pointRadius).toBeUndefined();

            // 模拟真实图层渲染漏斗：sourceFor 会调用 applyDrawingFeatureStyle(feature)
            const source = new VectorSource({ features: [feature] });
            const layer = new VectorLayer({ source });
            const item = {
                layer,
                presentation: options.styleConfig.presentation,
                styleConfig: options.styleConfig,
                originalFeatureStyles: new WeakMap(),
            };
            const renderedStyles = createManagedLayerStyleFeature().buildGeometryStyle(item)(feature);
            expect(renderedStyles.length).toBeGreaterThan(0);

            // 直接调用基础样式与选中高亮样式同样不得抛 PortrayalValidationError
            expect(applyDrawingFeatureStyle(feature)).toBeTruthy();
            expect(createSelectionHighlightStyle(feature).length).toBeGreaterThan(0);
        } finally {
            api.clearAdvancedDrawingInteractions();
            vi.unstubAllGlobals();
        }
    });

    it('committing a point carries the explicit radius into the canonical document', async () => {
        setActivePinia(createPinia());
        vi.stubGlobal('window', { setTimeout: vi.fn() });
        const interactions: any[] = [];
        const create = vi.fn(async (_options?: any) => 'new-point');
        const api = createDrawMeasureFeature({ mapInstanceRef: { value: { addInteraction: (interaction: any) => interactions.push(interaction),
            removeInteraction: vi.fn(), getViewport: () => ({ style: {} }) } }, drawSource: new VectorSource(),
            drawingPanelTouchedRef: { value: true }, drawingStyleParamsRef: { value: { radius: 19 } }, createManagedVectorLayer: create });
        try {
            api.activateInteraction('Point');
            interactions.find((interaction) => interaction instanceof Draw).dispatchEvent({ type: 'drawend', feature: new Feature(new Point([0, 0])) });
            await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
            const call = create.mock.calls[0][0];
            const resolved = resolvePresentation(createStyleDocument(call.styleConfig));
            expect(resolved.symbol.pointRadius).toBe(19);
            expect(resolved.symbol.iconSize).toBe(38);
        } finally { api.clearInteractions(); vi.unstubAllGlobals(); }
    });

    it.each(['Point', 'Rectangle'])('untouched initialized %s panel still receives a random template', async (type) => {
        setActivePinia(createPinia());
        vi.stubGlobal('window', { setTimeout: vi.fn() });
        const interactions: any[] = [];
        const create = vi.fn(async (_options?: any) => 'random-layer');
        const deps = { mapInstanceRef: { value: { addInteraction: (interaction: any) => interactions.push(interaction),
            removeInteraction: vi.fn(), getViewport: () => ({ style: {} }) } }, drawSource: new VectorSource(),
            drawingStyleParamsRef: { value: normalizeDrawingStyleParams({}) }, drawStyleConfig: { value: STYLE_TEMPLATES.eco_forest },
            drawingPanelTouchedRef: { value: false }, createManagedVectorLayer: create };
        const basic = createDrawMeasureFeature(deps);
        const advanced = createAdvancedDrawingFeature(deps);
        try {
            if (type === 'Point') basic.activateInteraction(type); else advanced.activateAdvancedDrawing(type);
            const feature = new Feature(type === 'Point' ? new Point([0, 0]) : new Polygon([[[0, 0], [10, 0], [10, 10], [0, 0]]]));
            interactions.find((interaction) => interaction instanceof Draw).dispatchEvent({ type: 'drawend', feature });
            await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
            const options = create.mock.calls[0][0];
            expect(options.styleConfig.presentation.preset.id).toMatch(/^template:/);
            expect(options.autoLabel).toBe(true);
        } finally { basic.clearInteractions(); advanced.clearAdvancedDrawingInteractions(); vi.unstubAllGlobals(); }
    });

    it('an explicitly styled draw can turn labels on later through the TOC action', async () => {
        setActivePinia(createPinia());
        vi.stubGlobal('window', { setTimeout: vi.fn() });
        const interactions: any[] = [];
        const create = vi.fn(async (_options?: any) => 'explicit-label');
        const api = createDrawMeasureFeature({ mapInstanceRef: { value: { addInteraction: (interaction: any) => interactions.push(interaction),
            removeInteraction: vi.fn() } }, drawSource: new VectorSource(), drawingStyleParamsRef: { value: { strokeColor: '#ff0000' } },
            drawingPanelTouchedRef: { value: true }, createManagedVectorLayer: create });
        try {
            api.activateInteraction('Point');
            const feature = new Feature({ geometry: new Point([0, 0]), name: '后开文字' }); feature.setId('labelled');
            interactions.find((interaction) => interaction instanceof Draw).dispatchEvent({ type: 'drawend', feature });
            await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
            const options = create.mock.calls[0][0];
            const source = new VectorSource({ features: [feature] });
            const item = { ...options, id: 'explicit-label', presentation: options.styleConfig.presentation,
                layer: new VectorLayer({ source }), labelLayer: new VectorLayer({ source }), visible: true };
            const styles = createManagedLayerStyleFeature();
            styles.applyManagedLayerStyle(item);
            expect(item.labelLayer.getVisible()).toBe(false);
            const actions = useUserLayerActions({ mapInstance: { value: {} }, drawSource: source, userDataLayers: [item],
                refreshUserLayerZIndex: vi.fn(), emitUserLayersChange: vi.fn(), emitGraphicsOverview: vi.fn(),
                mergeStyleConfig: styles.mergeStyleConfig, applyManagedLayerStyle: styles.applyManagedLayerStyle });
            actions.setUserLayerLabelVisibility({ layerId: item.id, visible: true });
            expect(item.labelLayer.getVisible()).toBe(true);
            expect((item.labelLayer.getStyleFunction()!(feature, 1) as Style).getText()!.getText()).toBe('后开文字');
        } finally { api.clearInteractions(); vi.unstubAllGlobals(); }
    });

    it('editing one selected feature persists its style after deselection without changing its neighbour', () => {
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        const first = new Feature(new Point([0, 0])); first.setId('first');
        const neighbour = new Feature(new Point([10, 10])); neighbour.setId('neighbour');
        const layer = new VectorLayer({ source: new VectorSource({ features: [first, neighbour] }) });
        const item: any = { id: 'edited', layer, presentation: createStyleDocument({ sourcePolicy: 'replace' }) };
        const interactions: any[] = [];
        const api = createGeometryEditFeature({ mapInstanceRef: { value: { addInteraction: (interaction: any) => interactions.push(interaction),
            removeInteraction: vi.fn(), getViewport: () => ({ style: {} }) } }, userDataLayers: [item] });
        try {
            expect(api.activateGeometryEdit()).toBe(true);
            const select = interactions.find((interaction) => interaction instanceof Select);
            select.dispatchEvent({ type: 'select', selected: [first], deselected: [] });
            expect(api.updateSelectedDrawingStyle({ fillColor: '#ff0000', radius: 17 })).toBe(true);
            select.dispatchEvent({ type: 'select', selected: [], deselected: [first] });
            const resolved = resolvePresentation(item.presentation, { featureId: 'first' });
            expect(resolved.symbol.fillColor).toBe('#ff0000');
            expect(resolved.symbol.pointRadius).toBe(17);
            expect(first.getStyle()).toBeNull();
            expect(resolvePresentation(item.presentation, { featureId: 'neighbour' }).symbol.fillColor).not.toBe('#ff0000');
            const rendered = layer.getStyleFunction()!(first, 1) as Style[];
            expect((rendered.at(-1)!.getImage() as CircleStyle).getRadius()).toBe(17);
        } finally { api.clearGeometryEditInteractions(); vi.unstubAllGlobals(); }
    });

    it('elevates hovered and selected feature styles above normal siblings and restores on deselect', () => {
        const polygon = new Polygon([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]);
        const target = new Feature({ geometry: polygon, class: 'building' }); target.setId('building_043');
        const neighbor = new Feature({ geometry: polygon, class: 'road' }); neighbor.setId('road_001');
        const source = new VectorSource({ features: [target, neighbor] });
        const layer = new VectorLayer({ source });
        const item: any = {
            layer,
            presentation: createStyleDocument({ casingWidth: 2, fillColor: '#ef4444', strokeColor: '#a02e2e', strokeWidth: 1.5 }),
        };
        createManagedLayerStyleFeature().applyManagedLayerStyle(item);
        const getStyle = layer.getStyleFunction()!;

        // normal 状态保持默认 zIndex
        const normalStyles = getStyle(target, 1) as Style[];
        expect(normalStyles.every((s) => s.getZIndex() === undefined)).toBe(true);

        // hover 状态整体置顶且保留内部叠序（底衬 < 主填充）
        target.set('_portrayalState', 'hover');
        const hoverStyles = getStyle(target, 1) as Style[];
        expect(hoverStyles.length).toBeGreaterThanOrEqual(2);
        expect(hoverStyles[0].getZIndex()).toBe(9000);
        expect(hoverStyles[1].getZIndex()).toBe(9001);

        // selected 状态高于 hover 与同层普通相邻要素
        target.set('_portrayalState', 'selected');
        const selectedStyles = getStyle(target, 1) as Style[];
        expect(selectedStyles[0].getZIndex()).toBe(10000);
        expect(selectedStyles[1].getZIndex()).toBe(10001);
        const neighborStyles = getStyle(neighbor, 1) as Style[];
        expect(neighborStyles.every((s) => s.getZIndex() === undefined)).toBe(true);

        // 取消选中恢复默认层级
        target.set('_portrayalState', 'normal');
        const restoredStyles = getStyle(target, 1) as Style[];
        expect(restoredStyles.every((s) => s.getZIndex() === undefined)).toBe(true);
    });
});
