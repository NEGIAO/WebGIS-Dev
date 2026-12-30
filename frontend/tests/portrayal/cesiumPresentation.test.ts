import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { createStyleDocument, mergePresentation, resolvePresentation, updatePresentation, getPresentation } from '../../src/domains/common/portrayal';
import { applyCesiumEntityPresentation, cesiumBusinessEntities, disposeCesiumEntityPresentation, setCesiumEntityState } from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';
import { entityLabelAnchor, polygonLabelAnchor } from '../../src/domains/cesium/services/portrayal/cesiumPortrayalGeometry';
import { applyVectorDataSourceOpacity, invalidateVectorColorSnapshots } from '../../src/domains/cesium/composables/dataImport/display/vectorColorScaling';
import { encodeDrawPayload, decodeDrawPayload } from '../../src/domains/cesium/services/portrayal/cesiumDrawSnapshot';
import { pooledCesiumMaterial } from '../../src/domains/cesium/services/portrayal/cesiumMaterialPool';
import { createCesiumPresentationBridge } from '../../src/domains/cesium/services/portrayal/cesiumPresentationBridge';
import { collectEntityShapes } from '../../src/domains/cesium/utils/cesiumLayerSerialization';
import { cesiumLabelOptions, cesiumPillBillboard } from '../../src/domains/cesium/services/portrayal/cesiumLabelStyle';

const { pillEnabled } = vi.hoisted(() => ({ pillEnabled: { value: false } }));
vi.mock('../../src/domains/common/portrayal/symbolForge', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/domains/common/portrayal/symbolForge')>();
    return { ...actual, forgePillLabel: (spec: Parameters<typeof actual.forgePillLabel>[0]) => pillEnabled.value
        ? { dataUrl: 'data:image/png;base64,cGlsbA==', width: 100, height: 32 } : actual.forgePillLabel(spec) };
});

const time = C.JulianDate.fromIso8601('2026-12-13T00:00:00Z');
const collections: C.EntityCollection[] = [];
afterEach(() => { pillEnabled.value = false; collections.forEach((collection) => disposeCesiumEntityPresentation(collection)); collections.length = 0; });
function source() { const data = new C.CustomDataSource('test'); collections.push(data.entities); return data; }

describe('Cesium expression SDK integration', () => {
    it('inherited feature and rule distance inversions reject before changing any entity or part', () => {
        const data = source();
        const ring = C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]);
        const first = data.entities.add({ id: 'valid', polygon: { hierarchy: ring }, properties: { group: 'other' } });
        data.entities.add({ id: 'invalid', polygon: { hierarchy: ring }, properties: { group: 'bad' } });
        const original = createStyleDocument({ sourcePolicy: 'replace', label: { enabled: true, text: '原标签', nearDistance: 500 } });
        applyCesiumEntityPresentation(C, data.entities, original, { time });
        const originalEntities = [...data.entities.values];
        const polygon = first.polygon, label = first.label;
        const variants = [
            { featureOverrides: { invalid: { label: { farDistance: 100 } } } },
            { renderer: { type: 'unique', field: 'group', values: [{ value: 'bad', label: { farDistance: 100 } }] } },
            { featureOverrides: { invalid: { label: { farDistance: 500 } } } },
        ];
        for (const patch of variants) {
            const candidate = mergePresentation(original, patch);
            expect(() => applyCesiumEntityPresentation(C, data.entities, candidate, { time })).toThrow('label.farDistance');
            expect(data.entities.values).toEqual(originalEntities);
            expect(first.polygon).toBe(polygon);
            expect(first.label).toBe(label);
        }
    });

    it('native and pill constructors reject non-finite or equal final distance bounds', () => {
        const label = resolvePresentation(createStyleDocument()).label;
        for (const bounds of [{ nearDistance: 1, farDistance: 1 }, { nearDistance: 0, farDistance: Number.POSITIVE_INFINITY },
            { nearDistance: Number.NaN, farDistance: 100 }]) {
            const invalid = { ...label, ...bounds, backgroundEnabled: true, borderRadius: 999 };
            expect(() => cesiumLabelOptions(C, invalid, '标签')).toThrow('label.farDistance');
            expect(() => cesiumPillBillboard(C, invalid, '标签')).toThrow('label.farDistance');
        }
    });

    it('service reports failed inherited distance application and retains committed scene settings', async () => {
        const data = source();
        const entity = data.entities.add({ id: 'range-feature', position: C.Cartesian3.fromDegrees(110, 30), point: { color: C.Color.RED } });
        const record = { id: 'distance-service', type: 'geojson', presentation: createStyleDocument({ label: { enabled: true, text: '有效标签', nearDistance: 500 } }) };
        const target = { sceneId: 'cesium-main', engine: 'cesium' as const, layerId: record.id };
        const viewer = { entities: new C.EntityCollection(), isDestroyed: () => false, scene: { requestRender: vi.fn() },
            clock: { currentTime: time, onTick: new C.Event() }, camera: { changed: new C.Event(), moveEnd: new C.Event() } };
        const bridge = createCesiumPresentationBridge({ getCesium: () => C, getViewer: () => viewer as unknown as C.Viewer,
            listRecords: () => [record], findImport: () => ({ entity: data }), commit: (_id, document) => { record.presentation = document; },
            draw: { isManaged: () => false, updateStyleById: () => false }, route: { isManaged: () => false } });
        try {
            bridge.sync();
            const revision = getPresentation(target)!.revision;
            const result = await updatePresentation({ target: { ...target, featureId: entity.id }, patch: { label: { farDistance: 100 } } });
            expect(result.code).toBe('APPLY_FAILED');
            expect(result.success).toBe(false);
            expect(getPresentation(target)!.revision).toBe(revision);
            expect(getPresentation(target)!.document.featureOverrides).toEqual({});
            expect(entity.label!.distanceDisplayCondition!.getValue(time).far).toBeGreaterThan(500);
            expect(entity.label!.text!.getValue(time)).toBe('有效标签');
        } finally { bridge.dispose(); }
    });

    it('render-only polygon outlines, line casings and label pills stay outside business exports', () => {
        pillEnabled.value = true;
        const data = source();
        data.entities.add({ id: 'export-area', polygon: { hierarchy: C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]) } });
        data.entities.add({ id: 'export-line', polyline: { positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 31]) } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace', casingWidth: 2,
            label: { enabled: true, text: '导出测试', backgroundEnabled: true, borderRadius: 999 } }), { time });
        expect(result.parts.length).toBeGreaterThan(2);
        const business = cesiumBusinessEntities(data.entities);
        expect(business.map((entity) => entity.id)).toEqual(['export-area', 'export-line']);
        expect(collectEntityShapes(C, business).map((shape) => shape.type)).toEqual(['polygon', 'line']);
    });

    it('rectangle labels follow dynamic coordinates and top surfaces across the dateline', () => {
        const data = source();
        const later = C.JulianDate.addSeconds(time, 10, new C.JulianDate());
        const rectangle = data.entities.add({ rectangle: {
            coordinates: new C.CallbackProperty((at) => C.JulianDate.equals(at!, time)
                ? C.Rectangle.fromDegrees(179, 20, -179, 22) : C.Rectangle.fromDegrees(110, 30, 112, 32), false),
            height: 50, extrudedHeight: 120,
        } });
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ label: { enabled: true, text: '矩形' } }), { time });
        const initial = C.Cartographic.fromCartesian(rectangle.position!.getValue(time)!);
        const changed = C.Cartographic.fromCartesian(rectangle.position!.getValue(later)!);
        expect(Math.abs(C.Math.toDegrees(initial.longitude))).toBeCloseTo(180);
        expect(C.Math.toDegrees(initial.latitude)).toBeCloseTo(21);
        expect(initial.height).toBeCloseTo(120, 4);
        expect(C.Math.toDegrees(changed.longitude)).toBeCloseTo(111);
        expect(C.Math.toDegrees(changed.latitude)).toBeCloseTo(31);
        expect(rectangle.position!.isConstant).toBe(false);
        expect(rectangle.label!.heightReference!.getValue(time)).toBe(C.HeightReference.NONE);
    });

    it('pill labels retain native relative-to-terrain reference on extruded polygons', () => {
        pillEnabled.value = true;
        const data = source();
        const entity = data.entities.add({ polygon: {
            hierarchy: C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]), height: 0, extrudedHeight: 60,
            heightReference: C.HeightReference.RELATIVE_TO_GROUND, extrudedHeightReference: C.HeightReference.RELATIVE_TO_GROUND,
        } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace',
            label: { enabled: true, text: '相对地形', backgroundEnabled: true, borderRadius: 999 } }), { time });
        const pill = result.labels[0];
        expect(pill.pill).toEqual({ width: 100, height: 32 });
        expect(pill.entity.parent).toBe(entity);
        expect(pill.entity.billboard!.heightReference!.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        expect(C.Cartographic.fromCartesian(pill.entity.position!.getValue(time)!).height).toBeCloseTo(60, 4);
    });

    it('same layer id rebinding applies committed styles to the replacement source and releases old parts', () => {
        const oldSource = source(), nextSource = source();
        const ring = C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]);
        oldSource.entities.add({ id: 'stable', polygon: { hierarchy: ring, material: C.Color.RED }, properties: { name: '旧数据' } });
        const next = nextSource.entities.add({ id: 'stable', polygon: { hierarchy: ring, material: C.Color.BLUE }, properties: { name: '新数据', newField: 1 } });
        let imported = { entity: oldSource };
        const record = { id: 'rebind-source', type: 'geojson', opacity: .5, presentation: createStyleDocument({ sourcePolicy: 'replace',
            fillColor: '#00ff00', fillOpacity: 1, label: { enabled: true, field: 'name' } }) };
        const viewer = { entities: new C.EntityCollection(), isDestroyed: () => false, scene: { requestRender: vi.fn() },
            clock: { currentTime: time, onTick: new C.Event() }, camera: { changed: new C.Event(), moveEnd: new C.Event() } };
        const bridge = createCesiumPresentationBridge({ getCesium: () => C, getViewer: () => viewer as unknown as C.Viewer,
            listRecords: () => [record], findImport: () => imported, commit: (_id, document) => { record.presentation = document; },
            draw: { isManaged: () => false, updateStyleById: () => false }, route: { isManaged: () => false } });
        try {
            bridge.sync();
            expect(oldSource.entities.values.length).toBeGreaterThan(1);
            imported = { entity: nextSource };
            bridge.sync();
            expect(oldSource.entities.values).toHaveLength(1);
            expect(next.label!.text!.getValue(time)).toBe('新数据');
            expect(next.polygon!.material!.getValue(time).color).toEqual(C.Color.LIME.withAlpha(.5));
            expect(nextSource.entities.values.length).toBeGreaterThan(1);
        } finally { bridge.dispose(); }
    });

    it('source sidecar bounds portable numbers without modifying native properties', () => {
        const data = source();
        const position = C.Cartesian3.fromDegrees(110, 30);
        const zero = data.entities.add({ id: 'zero', position, label: { text: 'zero', font: '20px serif', scale: 0 } });
        const large = data.entities.add({ id: 'large', position, point: { pixelSize: 2000 },
            polyline: { positions: [position, C.Cartesian3.fromDegrees(111, 31)], width: 1000 },
            billboard: { image: 'https://example.com/icon.png', width: 3000, scale: 10, rotation: 1e9 },
            label: { text: 'a'.repeat(5000), font: `500px ${'serif,'.repeat(80)}`, scale: 5, outlineWidth: 100, pixelOffset: new C.Cartesian2(-5000, 5000) } });
        const invalid = data.entities.add({ id: 'invalid', position, point: { pixelSize: Number.POSITIVE_INFINITY },
            label: { text: 'invalid', font: '20px serif', scale: Number.NaN } });
        const doc = createStyleDocument({ sourcePolicy: 'preserve' });
        const result = applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(() => createStyleDocument({ ...doc, sourceStyles: result.sourceStyles })).not.toThrow();
        expect(result.sourceStyles.zero.label?.fontSize).toBe(6);
        expect(result.sourceStyles.large.symbol).toMatchObject({ strokeWidth: 64, pointRadius: 128, iconSize: 256, rotation: -360000 });
        expect(result.sourceStyles.large.label).toMatchObject({ fontSize: 96, haloWidth: 16, offsetX: -1024, offsetY: 1024 });
        expect(result.sourceStyles.invalid.symbol?.pointRadius).toBeUndefined();
        expect(result.sourceStyles.invalid.label?.fontSize).toBeUndefined();
        expect(zero.label?.scale?.getValue(time)).toBe(0);
        expect(large.label?.font?.getValue(time)).toBe(`500px ${'serif,'.repeat(80)}`);
        expect(large.polyline?.width?.getValue(time)).toBe(1000);
        expect(large.point?.pixelSize?.getValue(time)).toBe(2000);
        expect(large.billboard?.width?.getValue(time)).toBe(3000);
        expect(invalid.point?.pixelSize?.getValue(time)).toBe(Number.POSITIVE_INFINITY);
    });

    it('polygon label anchors follow elevated and extruded top heights with native terrain references', () => {
        const data = source();
        const ring = C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]);
        const elevated = data.entities.add({ id: 'label-high', polygon: { hierarchy: ring, height: 100 }, properties: { name: 'high' } });
        const extruded = data.entities.add({ id: 'label-volume', polygon: { hierarchy: ring, height: 0, extrudedHeight: 80 }, properties: { name: 'volume' } });
        const relative = data.entities.add({ id: 'label-relative', polygon: { hierarchy: ring, height: 0, extrudedHeight: 60,
            heightReference: C.HeightReference.RELATIVE_TO_GROUND, extrudedHeightReference: C.HeightReference.RELATIVE_TO_GROUND }, properties: { name: 'relative' } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace', label: { enabled: true } }), { time });
        expect(C.Cartographic.fromCartesian(entityLabelAnchor(C, elevated, time)!).height).toBeCloseTo(100, 4);
        expect(C.Cartographic.fromCartesian(entityLabelAnchor(C, extruded, time)!).height).toBeCloseTo(80, 4);
        expect(elevated.label?.heightReference?.getValue(time)).toBe(C.HeightReference.NONE);
        expect(extruded.label?.heightReference?.getValue(time)).toBe(C.HeightReference.NONE);
        expect(C.Cartographic.fromCartesian(relative.position!.getValue(time)!).height).toBeCloseTo(60, 4);
        expect(relative.label?.heightReference?.getValue(time)).toBe(C.HeightReference.RELATIVE_TO_GROUND);
        expect(result.diagnostics.some((entry) => entry.code === 'LABEL_TERRAIN_ANCHOR')).toBe(true);
    });

    it('wide polygon rings follow elevated/extruded top surfaces and dynamic height', () => {
        const data = source();
        const ring = C.Cartesian3.fromDegreesArrayHeights([110, 30, 4, 111, 30, 8, 111, 31, 12]);
        const next = C.JulianDate.addSeconds(time, 10, new C.JulianDate());
        data.entities.add({ id: 'elevated', polygon: { hierarchy: ring, height: new C.CallbackProperty((at) => C.JulianDate.equals(at!, time) ? 100 : 120, false) } });
        data.entities.add({ id: 'extruded', polygon: { hierarchy: ring, height: 15, extrudedHeight: 80 } });
        data.entities.add({ id: 'downward', polygon: { hierarchy: ring, height: 50, extrudedHeight: -10 } });
        data.entities.add({ id: 'per-position', polygon: { hierarchy: ring, perPositionHeight: true, height: 200, extrudedHeight: -10 } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace', strokeWidth: 5 }), { time });
        const heights = (owner: string, at = time) => result.parts.find((part) => part.parent?.id === owner)!.polyline!.positions!.getValue(at)
            .map((position: C.Cartesian3) => C.Cartographic.fromCartesian(position).height);
        expect(heights('elevated')).toEqual(expect.arrayContaining([expect.closeTo(100, 4)]));
        expect(heights('elevated', next).every((height: number) => Math.abs(height - 120) < .001)).toBe(true);
        expect(heights('extruded').every((height: number) => Math.abs(height - 80) < .001)).toBe(true);
        expect(heights('downward').every((height: number) => Math.abs(height - 50) < .001)).toBe(true);
        expect(heights('per-position')).toEqual([expect.closeTo(4, 4), expect.closeTo(8, 4), expect.closeTo(12, 4), expect.closeTo(4, 4)]);
        expect(result.parts.every((part) => part.polyline?.clampToGround?.getValue(time) === false)).toBe(true);
    });

    it('relative terrain polygon uses native outline and reports wide-line limitation', () => {
        const data = source();
        const entity = data.entities.add({ polygon: { hierarchy: C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]),
            height: 30, heightReference: C.HeightReference.RELATIVE_TO_GROUND } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'replace', strokeWidth: 6 }), { time });
        expect(result.parts).toHaveLength(0);
        expect(entity.polygon?.outline?.getValue(time)).toBe(true);
        expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'POLYGON_OUTLINE_TERRAIN_REFERENCE')).toBe(true);
    });

    it('preserves clamped label-only KML placemark depth test disabling', () => {
        const data = source();
        const entity = data.entities.add({
            id: 'label-only-clamp',
            position: C.Cartesian3.fromDegrees(110, 30),
            label: {
                text: '山峰标注',
                heightReference: C.HeightReference.CLAMP_TO_GROUND,
            },
        });
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'preserve' }), { time });
        expect(entity.label?.disableDepthTestDistance?.getValue(time)).toBe(Number.POSITIVE_INFINITY);
    });

    it('pooled material containers remain isolated across layer opacity changes', () => {
        for (const dash of ['solid', 'dash'] as const) {
            const a = source(), b = source();
            const first = pooledCesiumMaterial(C, { color: 'rgba(255,0,0,.8)', opacity: .5, dash });
            const second = pooledCesiumMaterial(C, { color: 'rgba(255,0,0,.8)', opacity: .5, dash });
            const line = { positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 31]) };
            a.entities.add({ polyline: { ...line, material: first } });
            b.entities.add({ polyline: { ...line, material: second } });
            expect(first).not.toBe(second);
            applyVectorDataSourceOpacity(C, a, .25);
            expect(first.getValue(time).color.alpha).toBeCloseTo(.1);
            expect(second.getValue(time).color.alpha).toBeCloseTo(.4);
            applyVectorDataSourceOpacity(C, b, .5);
            applyVectorDataSourceOpacity(C, a, 1);
            expect(first.getValue(time).color.alpha).toBeCloseTo(.4);
            expect(second.getValue(time).color.alpha).toBeCloseTo(.2);
            const third = pooledCesiumMaterial(C, { color: 'rgba(255,0,0,.8)', opacity: .5, dash });
            expect(third.getValue(time).color.alpha).toBeCloseTo(.4);
        }
    });

    it('creates field labels and wide outer/hole outlines with owner cleanup', () => {
        const data = source();
        const outer = C.Cartesian3.fromDegreesArray([110, 30, 112, 30, 112, 32, 110, 32]);
        const hole = C.Cartesian3.fromDegreesArray([110.8, 30.8, 110.8, 31.2, 111.2, 31.2, 111.2, 30.8]);
        const entity = data.entities.add({ id: 'area', polygon: { hierarchy: new C.PolygonHierarchy(outer, [new C.PolygonHierarchy(hole)]), material: C.Color.RED }, properties: { name: '面含孔洞' } });
        const doc = createStyleDocument({ sourcePolicy: 'replace', strokeWidth: 5, label: { enabled: true, field: 'name', haloWidth: 3 } });
        const result = applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(result.parts).toHaveLength(2);
        expect(result.parts.every((part) => part.parent === entity)).toBe(true);
        expect(entity.label?.text?.getValue(time)).toBe('面含孔洞');
        expect(entity.label?.outlineWidth?.getValue(time)).toBe(3);
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(data.entities.values).toHaveLength(3);
        disposeCesiumEntityPresentation(data.entities);
        expect(data.entities.values).toHaveLength(1);
    });

    it('dynamic color survives unrelated edits and alpha is reapplied from source', () => {
        const data = source();
        const dynamic = new C.CallbackProperty(() => C.Color.RED.withAlpha(.8), false);
        const entity = data.entities.add({ id: 'dynamic', polyline: { positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 31]), material: new C.ColorMaterialProperty(dynamic) }, properties: { name: 'dynamic' } });
        let doc = createStyleDocument({ label: { enabled: true } });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(entity.polyline?.material?.isConstant).toBe(false);
        applyVectorDataSourceOpacity(C, data, .5);
        expect(entity.polyline!.material!.getValue(time).color.alpha).toBeCloseTo(.4);
        doc = mergePresentation(doc, { strokeWidth: 7 });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        invalidateVectorColorSnapshots(data, true); applyVectorDataSourceOpacity(C, data, .5);
        expect(entity.polyline?.material?.isConstant).toBe(false);
        expect(entity.polyline!.material!.getValue(time).color.alpha).toBeCloseTo(.4);
        applyVectorDataSourceOpacity(C, data, 1);
        expect(entity.polyline!.material!.getValue(time).color.alpha).toBeCloseTo(.8);
    });

    it('closed labels remain closed through selected state; clear state restores current style', () => {
        const data = source();
        const entity = data.entities.add({ id: 'point', position: C.Cartesian3.fromDegrees(110, 30), point: { color: C.Color.RED }, properties: { name: 'zero' } });
        let doc = createStyleDocument({ sourcePolicy: 'replace', fillColor: '#0000ff', label: { enabled: false } });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        setCesiumEntityState(data.entities, entity.id, 'selected');
        const result = applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(entity.label?.show?.getValue(time)).toBe(false);
        expect(result.labels[0].spec.enabled).toBe(false);
        doc = mergePresentation(doc, { fillColor: '#00ff00' });
        setCesiumEntityState(data.entities, entity.id, 'normal');
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        expect(entity.point?.color?.getValue(time).green).toBe(1);
    });

    it('portable source style wins over loader defaults on restore', () => {
        const data = source();
        const entity = data.entities.add({ id: 'a', polygon: { hierarchy: C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]), material: C.Color.BLUE } });
        const doc = createStyleDocument({ sourcePolicy: 'preserve', sourceStyles: { a: { symbol: { fillColor: 'rgba(255,0,0,0.3)', fillOpacity: 1 } } } });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        const fill = entity.polygon!.material!.getValue(time).color;
        expect(fill.red).toBe(1); expect(fill.blue).toBe(0); expect(fill.alpha).toBeCloseTo(.3);
    });

    it('anchor avoids a central hole and snapshot restores real Cartesian3', () => {
        const outer = C.Cartesian3.fromDegreesArray([110, 30, 112, 30, 112, 32, 110, 32]);
        const hole = C.Cartesian3.fromDegreesArray([110.5, 30.5, 110.5, 31.5, 111.5, 31.5, 111.5, 30.5]);
        const anchor = C.Cartographic.fromCartesian(polygonLabelAnchor(C, new C.PolygonHierarchy(outer, [new C.PolygonHierarchy(hole)]))!);
        const lon = C.Math.toDegrees(anchor.longitude), lat = C.Math.toDegrees(anchor.latitude);
        expect(lon >= 110.5 && lon <= 111.5 && lat >= 30.5 && lat <= 31.5).toBe(false);
        const payload = { positions: [outer[0]], measurement: 0, nested: { a: outer[1] } };
        const restored = decodeDrawPayload(C, JSON.parse(JSON.stringify(encodeDrawPayload(C, payload)))) as typeof payload;
        expect(restored.positions[0]).toBeInstanceOf(C.Cartesian3);
        expect(C.Cartesian3.equals(restored.nested.a, outer[1])).toBe(true);
        expect(restored.measurement).toBe(0);
        expect(resolvePresentation(createStyleDocument()).label.depthTest).toBe(true);
    });

    it('clamped labels, pills, and preserved source labels disable hardware depth test to avoid Cesium 1.132 clipping', () => {
        const label = { ...resolvePresentation(createStyleDocument()).label, enabled: true, depthTest: true, backgroundEnabled: true, borderRadius: 999 };
        expect(cesiumLabelOptions(C, label, '贴地标注', true).disableDepthTestDistance).toBe(Number.POSITIVE_INFINITY);
        expect(cesiumLabelOptions(C, label, '浮动标注', false).disableDepthTestDistance).toBe(0);

        pillEnabled.value = true;
        expect(cesiumPillBillboard(C, label, '贴地胶囊', true)?.options.disableDepthTestDistance).toBe(Number.POSITIVE_INFINITY);
        expect(cesiumPillBillboard(C, label, '浮动胶囊', false)?.options.disableDepthTestDistance).toBe(0);

        const data = source();
        const clampedEntity = data.entities.add({
            id: 'kml-clamped-label',
            position: C.Cartesian3.fromDegrees(117.9, 37.5),
            point: { heightReference: C.HeightReference.CLAMP_TO_GROUND },
            label: { text: '滨州', show: true, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: 0 },
        });
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'preserve' }), { time });
        expect(clampedEntity.label?.disableDepthTestDistance?.getValue(time)).toBe(Number.POSITIVE_INFINITY);

        const explicitEntity = data.entities.add({
            id: 'kml-clamped-explicit-ddt',
            position: C.Cartesian3.fromDegrees(117.9, 37.5),
            point: { heightReference: C.HeightReference.CLAMP_TO_GROUND },
            label: { text: '滨州', show: true, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: 5000 },
        });
        applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'preserve' }), { time });
        expect(explicitEntity.label?.disableDepthTestDistance?.getValue(time)).toBe(5000);
    });

    it('recreates derived polygon outline parts when clampToGround flips so Cesium switches geometry updaters', () => {
        const data = source();
        const entity = data.entities.add({
            id: 'poly-clamp-flip',
            polygon: {
                hierarchy: C.Cartesian3.fromDegreesArray([110, 30, 110.5, 30, 110.5, 30.5]),
                height: 0,
                material: C.Color.ORANGE,
            },
        });
        const doc = createStyleDocument({
            sourcePolicy: 'replace',
            fillColor: '#f28e2b',
            strokeColor: '#f28e2b',
            strokeWidth: 2,
        });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        const initialOutline = data.entities.getById('poly-clamp-flip:portrayal:outline:0')!;
        expect(initialOutline.polyline?.clampToGround?.getValue(time)).toBe(false);

        // Simulate clamping to terrain (clearing explicit height triggers definitionChanged -> syncPolygonOutlineParts)
        entity.polygon!.height = undefined;
        const nextOutline = data.entities.getById('poly-clamp-flip:portrayal:outline:0')!;
        expect(nextOutline).not.toBe(initialOutline);
        expect(nextOutline.polyline?.clampToGround?.getValue(time)).toBe(true);
        expect(nextOutline.polyline?.classificationType?.getValue(time)).toBe(C.ClassificationType.BOTH);
    });

    it('recreates derived polyline casing when clampToGround flips and keeps relative zIndex', () => {
        const data = source();
        const line = data.entities.add({
            id: 'line-clamp-flip',
            polyline: {
                positions: C.Cartesian3.fromDegreesArray([110, 30, 110.5, 30.5]),
                clampToGround: false,
                width: 3,
                material: C.Color.BLUE,
                zIndex: 4,
            },
        });
        const doc = createStyleDocument({
            sourcePolicy: 'replace',
            strokeColor: '#2563eb',
            strokeWidth: 3,
            casingColor: '#ffffff',
            casingWidth: 2,
        });
        applyCesiumEntityPresentation(C, data.entities, doc, { time });
        const initialCasing = data.entities.getById('line-clamp-flip:portrayal:casing')!;
        expect(initialCasing.polyline?.clampToGround?.getValue(time)).toBe(false);

        line.polyline!.clampToGround = new C.ConstantProperty(true);
        const nextCasing = data.entities.getById('line-clamp-flip:portrayal:casing')!;
        expect(nextCasing).not.toBe(initialCasing);
        expect(nextCasing.polyline?.clampToGround?.getValue(time)).toBe(true);
        expect(nextCasing.polyline?.classificationType?.getValue(time)).toBe(C.ClassificationType.BOTH);
        expect(nextCasing.polyline?.zIndex?.getValue(time)).toBe(3);
    });
});
