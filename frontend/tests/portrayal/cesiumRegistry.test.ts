import { afterEach, describe, expect, it, vi } from 'vitest';
import { File as NodeFile } from 'node:buffer';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { createDrawEntityFactory } from '../../src/domains/cesium/composables/draw/drawEntityFactory';
import { createDrawHandleRegistry } from '../../src/domains/cesium/composables/draw/drawHandleRegistry';
import { createStyleDocument, resolvePresentation, exportPresentationProject, importPresentationProject,
    registerPresentationPort, registerPresentationProjectCodec, getPresentation, type TargetRef } from '../../src/domains/common/portrayal';
import { createCesiumProjectCodec } from '../../src/domains/cesium/services/portrayal/cesiumProjectCodec';
import { cesiumEntityCapabilities } from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';

const { pillEnabled } = vi.hoisted(() => ({ pillEnabled: { value: false } }));
vi.mock('../../src/domains/common/portrayal/symbolForge', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/domains/common/portrayal/symbolForge')>();
    return { ...actual, forgePillLabel: (spec: Parameters<typeof actual.forgePillLabel>[0]) => pillEnabled.value
        ? { dataUrl: 'data:image/png;base64,cGlsbA==', width: 100, height: 32 } : actual.forgePillLabel(spec) };
});
afterEach(() => { pillEnabled.value = false; });

/** 使用真实Entity/Property工厂和内存集合，隔离WebGL与地形服务。 */
function setup() {
    const entities = new C.EntityCollection();
    const records = new Map<string, Record<string, unknown>>();
    const viewer = { entities, scene: { requestRender() {} }, isDestroyed: () => false };
    const style = { fillColor: '#27ae60', fillOpacity: .3, outlineColor: '#ffffff', outlineWidth: 2, showVertices: false, vertexSize: 5 };
    const factory = createDrawEntityFactory({ getCesium: () => C, getViewer: () => viewer });
    const registry = createDrawHandleRegistry({
        getCesium: () => C, getViewer: () => viewer, viewerAlive: () => true, factory, styleParams: style,
        measureOptions: { measure: true, showArea: true, showPerimeter: true },
        cesiumLayersStore: { registerDrawing: (value: { id: string }) => records.set(value.id, { ...value, visible: true, opacity: 1 }),
            getRecord: (id: string) => records.get(id), purgeRecord: (id: string) => records.delete(id) },
        toLonLat: (position: C.Cartesian3) => { const p = C.Cartographic.fromCartesian(position); return [C.Math.toDegrees(p.longitude), C.Math.toDegrees(p.latitude)]; },
        surfacePolylineLength: () => 1000, isFiniteCartesian: (p: C.Cartesian3) => Number.isFinite(p.x),
        toPlainResult: (handle: { id: string }) => ({ id: handle.id }), cancelActive() {},
    });
    const handle = registry.createHandle({ type: 'MeasureDistance', positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 31]), lonLats: [[110, 30], [111, 31]], length: 1000 });
    if (!handle) throw new Error('failed to create measurement');
    return { registry, handle, entities, records, viewer };
}

describe('Cesium measurement owner lifecycle', () => {
    it('ordinary rectangle receives a visible center annotation', () => {
        const { registry } = setup();
        const handle = registry.createHandle({ type: 'Rectangle', positions: C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31, 110, 31]),
            lonLats: [[110, 30], [111, 30], [111, 31], [110, 31]], rectangle: { west: 110, south: 30, east: 111, north: 31 } })!;
        registry.updateStyleById(handle.id, { label: { enabled: true, text: '矩形标签' } });
        const primary = handle.entities[0];
        const position = C.Cartographic.fromCartesian(primary.position.getValue(C.JulianDate.now()));
        expect(C.Math.toDegrees(position.longitude)).toBeCloseTo(110.5);
        expect(C.Math.toDegrees(position.latitude)).toBeCloseTo(30.5);
        expect(primary.label.show.getValue(C.JulianDate.now())).toBe(true);
        expect(registry.getEntitiesById(handle.id)!.labelEntries.some((entry) => entry.entity === primary)).toBe(true);
        registry.reset();
    });

    it('draw pill labels remain in layout candidates and discard auxiliary boundary labels', () => {
        pillEnabled.value = true;
        const { registry, entities } = setup();
        for (const type of ['Point', 'LineString', 'Polygon']) {
            const positions = C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]);
            const handle = registry.createHandle({ type, positions: type === 'Point' ? positions.slice(0, 1) : positions,
                lonLats: [[110, 30], [111, 30], [111, 31]] })!;
            registry.updateStyleById(handle.id, { label: { enabled: true, text: '圆角标签', backgroundEnabled: true, borderRadius: 999 } });
            const runtime = registry.getEntitiesById(handle.id)!;
            const pills = runtime.labelEntries.filter((entry) => entry.pill);
            expect(pills).toHaveLength(1);
            expect(pills[0].entity.parent).toBe(handle.entities[0]);
            expect(pills[0]).toMatchObject({ text: '圆角标签', pill: { width: 100, height: 32 } });
            expect(runtime.entities.filter((entity) => entity.parent && entity.billboard)).toHaveLength(1);
            registry.setVisible(handle.id, false);
            expect(pills[0].entity.billboard!.show!.getValue(C.JulianDate.now())).toBe(false);
            registry.setVisible(handle.id, true);
            expect(pills[0].entity.billboard!.show!.getValue(C.JulianDate.now())).toBe(true);
            registry.setLabelVisible(handle.id, false);
            expect(registry.getEntitiesById(handle.id)!.labelEntries.filter((entry) => entry.pill)
                .every((entry) => entry.entity.billboard!.show!.getValue(C.JulianDate.now()) === false)).toBe(true);
        }
        registry.reset();
        expect(entities.values).toHaveLength(0);
    });

    it('ordinary point/line/polygon draws create field/text annotations in layout candidates', () => {
        const { registry } = setup();
        const positions = C.Cartesian3.fromDegreesArray([110, 30, 111, 30, 111, 31]);
        for (const type of ['Point', 'LineString', 'Polygon']) {
            const handle = registry.createHandle({ type, positions: type === 'Point' ? positions.slice(0, 1) : positions,
                lonLats: [[110, 30], [111, 30], [111, 31]] })!;
            const primary = handle.entities[0];
            primary.properties = new C.PropertyBag({ name: '绘制字段' });
            registry.updateStyleById(handle.id, { label: { enabled: true, field: 'name' } });
            expect(primary.label?.text?.getValue(C.JulianDate.now())).toBe('绘制字段');
            expect(registry.getEntitiesById(handle.id)!.labelEntries.some((entry) => entry.entity === primary && entry.spec.enabled)).toBe(true);
            registry.updateStyleById(handle.id, { label: { text: '固定注记' } });
            expect(primary.label?.text?.getValue(C.JulianDate.now())).toBe('固定注记');
            registry.setLabelVisible(handle.id, false);
            expect(primary.show).toBe(true);
            expect(primary.label?.show?.getValue(C.JulianDate.now())).toBe(false);
        }
        registry.reset();
    });

    it('measurement feature-off remains off through global enable, owner toggles and label rebuild', () => {
        const { registry, handle } = setup();
        const featureId = handle.entities[0].id;
        registry.updateStyleById(handle.id, { label: { enabled: true }, featureOverrides: { [featureId]: { labelVisibility: 'off' } } });
        const check = () => {
            const runtime = registry.getEntitiesById(handle.id)!;
            expect(runtime.labels.length).toBeGreaterThan(0);
            expect(runtime.labels.every((entity) => entity.show === false && entity.label?.show?.getValue(C.JulianDate.now()) === false)).toBe(true);
            expect(runtime.labelEntries.every((entry) => entry.spec.enabled === false)).toBe(true);
        };
        check();
        registry.setLabelVisible(handle.id, true);
        registry.setVisible(handle.id, false); registry.setVisible(handle.id, true);
        registry.setMeasureOptions({ showPerimeter: true });
        registry.updateStyle({ label: { enabled: true } });
        check();
        registry.reset();
    });

    it('per-result labels stay off across owner hide/show and global rebuild', () => {
        const { registry, handle, entities } = setup();
        registry.setLabelVisible(handle.id, false);
        registry.setVisible(handle.id, false); registry.setVisible(handle.id, true);
        registry.setMeasureOptions({ showPerimeter: true });
        expect(registry.getEntitiesById(handle.id)?.labels.every((entity) => entity.show === false)).toBe(true);
        expect(resolvePresentation(registry.getPresentation(handle.id)!).label.enabled).toBe(false);
        registry.reset(); expect(entities.values).toHaveLength(0);
    });

    it('rebuild does not progressively multiply label alpha or reset earlier patches', () => {
        const { registry, handle } = setup();
        registry.updateStyleById(handle.id, { strokeColor: '#ff0000', label: { color: '#000000' } });
        registry.setOpacity(handle.id, .5);
        for (let i = 0; i < 3; i++) registry.setMeasureOptions({ showPerimeter: true });
        const label = registry.getEntitiesById(handle.id)!.labels[0];
        expect(label.label?.fillColor?.getValue(C.JulianDate.now()).alpha).toBeCloseTo(.5);
        registry.updateStyleById(handle.id, { strokeWidth: 7 });
        const resolved = resolvePresentation(registry.getPresentation(handle.id)!);
        expect(resolved.symbol.strokeColor).toBe('#ff0000');
        expect(resolved.symbol.strokeWidth).toBe(7);
        registry.reset();
    });

    it('preview leaves committed intent unchanged; snapshot restores geometry through registry', () => {
        const { registry, handle, records } = setup();
        const before = registry.getPresentation(handle.id)!;
        registry.previewPresentation(handle.id, createStyleDocument({ sourcePolicy: 'replace', strokeWidth: 9 }));
        expect(registry.getPresentation(handle.id)).toEqual(before);
        registry.updateStyleById(handle.id, { presentation: before });
        registry.setLabelVisible(handle.id, false); registry.setOpacity(handle.id, .4);
        const snapshot = JSON.parse(JSON.stringify(registry.exportSnapshot(handle.id)));
        registry.reset();
        const restored = registry.restoreSnapshot(snapshot)!;
        expect(records.has(restored)).toBe(true);
        expect(registry.getShapesById(restored)[0].lonLats).toEqual([[110, 30], [111, 31]]);
        expect(resolvePresentation(registry.getPresentation(restored)!).label.enabled).toBe(false);
        registry.reset();
    });

    it('whole project codec restores measurement owner state and stable per-entity overrides', async () => {
        const { registry, handle, records, viewer } = setup();
        const releases: Array<() => void> = [];
        const oldEntityId = handle.entities[0].id;
        const document = createStyleDocument({ sourcePolicy: 'replace', label: { enabled: true },
            featureOverrides: { [oldEntityId]: { symbol: { strokeColor: '#ff0000', strokeWidth: 11 }, labelVisibility: 'off' } },
            sourceStyles: { [oldEntityId]: { symbol: { strokeColor: '#0000ff' } } } });
        registry.updateStyleById(handle.id, { presentation: document });
        registry.setLabelVisible(handle.id, false); registry.setVisible(handle.id, false); registry.setOpacity(handle.id, .4);
        /** 桥接实际draw registry，项目service最后一次完整文档回放也必须保留业务实体身份。 */
        const sync = () => {
            for (const id of records.keys()) releases.push(registerPresentationPort({
                target: { sceneId: 'cesium-main', engine: 'cesium', layerId: id }, capabilities: cesiumEntityCapabilities(),
                exists: () => registry.isManaged(id), read: () => registry.getPresentation(id),
                apply: (next) => registry.updateStyleById(id, { presentation: next }),
            }));
        };
        const codec = createCesiumProjectCodec({ getCesium: () => C, getViewer: () => viewer as unknown as C.Viewer,
            findImport: () => null, draw: registry, loadDataFile: async () => undefined, sync,
            restoreOwnerState: (id, state) => {
                Object.assign(records.get(id)!, state);
                registry.setVisible(id, state.visible); registry.setOpacity(id, state.opacity);
                if (state.labelVisible !== undefined) registry.setLabelVisible(id, state.labelVisible);
            } });
        releases.push(registerPresentationProjectCodec('cesium', codec));
        try {
            sync();
            const project = JSON.parse(JSON.stringify(exportPresentationProject()));
            registry.reset();
            const [outcome] = await importPresentationProject(project);
            expect(outcome.result.success).toBe(true);
            const id = outcome.target.layerId;
            const restored = registry.getEntitiesById(id)!.entities[0];
            expect(restored.id).toBe(oldEntityId); expect(restored.show).toBe(false);
            expect(records.get(id)).toMatchObject({ visible: false, opacity: .4, labelVisible: false });
            expect(restored.polyline.width.getValue(C.JulianDate.now())).toBe(11);
            expect(restored.polyline.material.getValue(C.JulianDate.now()).color.alpha).toBeCloseTo(.4);
            const restoredDocument = getPresentation(outcome.target)!.document;
            expect(restoredDocument.featureOverrides[oldEntityId].labelVisibility).toBe('off');
            expect(restoredDocument.sourceStyles?.[oldEntityId].symbol?.strokeColor).toBe('#0000ff');
            registry.setVisible(id, true);
            expect(registry.getEntitiesById(id)!.labels.every((entity) => entity.show === false)).toBe(true);
        } finally { releases.reverse().forEach((release) => release()); registry.reset(); }
    });

    it('CZML codec preserves source packets and hidden opacity through real data source restore', async () => {
        vi.stubGlobal('File', NodeFile);
        vi.stubGlobal('Image', class {});
        const packets = [{ id: 'document', version: '1.0' }, { id: 'czml-stable', position: { cartographicDegrees: [110, 30, 50] }, point: { pixelSize: 7 } }];
        const initial = await C.CzmlDataSource.load(packets);
        const imports = new Map<string, any>([['czml-old', { id: 'czml-old', name: 'trajectory.czml', type: 'czml', entity: initial, sourcePackets: packets }]]);
        const states = new Map<string, any>([['czml-old', { visible: false, opacity: .3, labelVisible: false }]]);
        const target: TargetRef = { sceneId: 'cesium-main', engine: 'cesium', layerId: 'czml-old' };
        const codec = createCesiumProjectCodec({
            getCesium: () => C, getViewer: () => ({ clock: { currentTime: C.JulianDate.now() } }) as C.Viewer,
            findImport: (id) => imports.get(id) || null, draw: { isManaged: () => false }, sync() {}, getRecord: (id) => states.get(id),
            loadDataFile: async (file) => {
                const content = JSON.parse(await file.text());
                const entity = await C.CzmlDataSource.load(content);
                imports.set('czml-restored', { id: 'czml-restored', type: 'czml', entity, sourcePackets: content });
                return { id: 'czml-restored' };
            },
            restoreOwnerState: (id, state) => { states.set(id, state); imports.get(id).entity.show = state.visible; },
        });
        try {
            const data = JSON.parse(JSON.stringify(codec.exportData(target)));
            imports.delete(target.layerId);
            const restored = await codec.restore({ target, data, document: createStyleDocument({ sourcePolicy: 'preserve' }) });
            expect(restored?.layerId).toBe('czml-restored');
            expect(states.get('czml-restored')).toEqual({ visible: false, opacity: .3, labelVisible: false });
            expect(imports.get('czml-restored').sourcePackets).toEqual(packets);
            expect(imports.get('czml-restored').entity.entities.getById('czml-stable')).toBeDefined();
            expect(imports.get('czml-restored').entity.show).toBe(false);
        } finally { vi.unstubAllGlobals(); }
    });
});
