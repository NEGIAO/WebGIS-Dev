import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, defineComponent, nextTick, ref } from 'vue';
import { File as NodeFile } from 'node:buffer';
import {
    createStyleDocument, getPresentation, importPresentationProject, registerPresentationPort,
    serializePresentation, type PresentationPort, type TargetCapabilities, type TargetRef,
} from '../../src/domains/common/portrayal';
import { useStyleEditor } from '../../src/domains/common/layer-tree/style/useStyleEditor';
import { usePresentationEditor } from '../../src/domains/common/layer-tree/style/usePresentationEditor';
import { useBatchPresentationEditor } from '../../src/domains/common/layer-tree/style/useBatchPresentationEditor';
import { useHomeTocAndAttributeActions } from '../../src/app/composables/useHomeTocAndAttributeActions';
import { useCesiumSceneFacade } from '../../src/domains/cesium/composables/interaction/useCesiumSceneFacade';

vi.mock('@common/layer-tree/stores/useTOCStore', () => ({ useTOCStore: () => ({}) }));
vi.mock('@common/composables/useTimerRegistry', () => ({ useTimerRegistry: () => ({ later: vi.fn() }) }));

const disposers: Array<() => void> = [];
afterEach(() => { disposers.splice(0).reverse().forEach((dispose) => dispose()); vi.unstubAllGlobals(); });
const capabilities: TargetCapabilities = {
    renderer: 'ol-canvas', symbol: { support: 'native' }, label: { support: 'native' }, rules: { support: 'native' },
    linePlacement: { support: 'native' }, declutter: { support: 'native' }, fillPattern: { support: 'native' },
};

/** 创建真实中立端口，让断言覆盖最终文档而不是分发次数。 */
function register(target: TargetRef, document = createStyleDocument(), extra: Partial<PresentationPort> = {}) {
    let rendered = document;
    const unregister = registerPresentationPort({ target, capabilities, exists: () => true, read: () => rendered,
        apply: (next) => { rendered = next; return true; }, ...extra });
    disposers.push(unregister);
    return { unregister, rendered: () => rendered };
}

/** 无DOM宿主执行真实Vue生命周期与同步目标监听。 */
function mountHook<T>(hook: () => T): T {
    type Node = { parent: Node | null; children: Node[] };
    const node = (): Node => ({ parent: null, children: [] });
    const renderer = createRenderer<Node, Node>({
        createElement: node, createText: node, createComment: node,
        setText() {}, setElementText() {}, patchProp() {},
        parentNode: (item) => item.parent, nextSibling: () => null,
        insert(item, parent) { item.parent = parent; parent.children.push(item); },
        remove(item) { if (item.parent) item.parent.children = item.parent.children.filter((entry) => entry !== item); },
    });
    let value!: T;
    const app = renderer.createApp(defineComponent({ setup() { value = hook(); return () => null; } }));
    app.mount(node()); disposers.push(() => app.unmount());
    return value;
}

/** 模拟用户选中文件，text承诺允许在读取期间切层。 */
function fileEvent(text: () => Promise<string>) {
    const input = { files: [{ size: 100, text }], value: 'style.json' };
    return { event: { target: input } as unknown as Event, input };
}

describe('cross-engine delivery and asynchronous editing', () => {
    it('2D to 3D captures style before OL teardown and applies it to the returned owner', async () => {
        vi.stubGlobal('File', NodeFile);
        const source: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'transfer-source' };
        const target: TargetRef = { sceneId: 'cesium-main', engine: 'cesium', layerId: 'transfer-imported' };
        const document = createStyleDocument({ fillColor: '#123456', label: { enabled: true, field: 'name', haloWidth: 4 }, featureOverrides: { stable: { symbol: { pointRadius: 17 } } } });
        const sourcePort = register(source, document);
        const imported = { id: target.layerId, type: 'geojson' };
        const records = ref<any[]>([]);
        const message = { warning: vi.fn(), error: vi.fn(), success: vi.fn() };
        const facade = mountHook(() => useCesiumSceneFacade({
            getCesium: () => undefined, getViewer: () => undefined, emit: vi.fn(), message,
            cesiumReady: ref(true), activeBasemap: ref(''), basemapOptions: ref([]), layers: {}, syncBasemapToUrl: vi.fn(),
            dataImport: { loadedDataSources: records }, handleDataImport: async () => {
                // 另一批次同时完成，不能靠全局数组的第一个新增id猜归属。
                records.value.push({ id: 'unrelated-import' }, imported);
                register(target);
                return [imported];
            },
        }));
        const routing = useHomeTocAndAttributeActions({
            mapContainerRef: ref({ exportUserLayerGeoJSON: () => ({ name: '测试', text: '{"type":"FeatureCollection","features":[]}' }) }),
            cesiumContainerRef: ref({ importUserData: facade.importUserData }), is3DMode: ref(false), userLayers: ref([]), baseLayers: ref([]),
            toolboxOverview: ref({ drawCount: 0, uploadCount: 0, layers: [] }),
            setMapView: async () => { sourcePort.unregister(); return true; }, waitForAgentMapViewReady: async () => true,
            message, t: (key) => key, attrStore: {}, tocStore: {}, layerStore: {},
        });
        await routing.handleImportOlLayerTo3D({ layerId: source.layerId });
        expect(getPresentation(target)?.document).toEqual(document);
        expect(getPresentation(target)?.resolved.label.field).toBe('name');
        expect(getPresentation({ ...target, featureId: 'stable' })?.resolved.symbol.pointRadius).toBe(17);
        expect(message.warning).not.toHaveBeenCalled();
    });

    it('style file finishing after a target switch cannot write to either layer', async () => {
        const a: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'async-a' };
        const b: TargetRef = { ...a, layerId: 'async-b' }; register(a); register(b);
        const selected = ref(a.layerId);
        const editor = mountHook(() => usePresentationEditor(useStyleEditor(), selected));
        let release!: (value: string) => void;
        const selectedFile = fileEvent(() => new Promise<string>((resolve) => { release = resolve; }));
        const pending = editor.importStyle(selectedFile.event);
        await Promise.resolve();
        selected.value = b.layerId;
        release(serializePresentation(createStyleDocument({ strokeWidth: 15 })));
        await pending;
        expect(getPresentation(a)?.revision).toBe(0); expect(getPresentation(b)?.revision).toBe(0);
        expect(editor.target.value?.layerId).toBe(b.layerId); expect(editor.error.value).toBe('');
        expect(selectedFile.input.value).toBe(''); expect(editor.busy.value).toBe(false);
    });

    it('file reads cannot cross an unregister and recreation of the same layer id', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'async-recreated' };
        const old = register(target);
        const editor = mountHook(() => usePresentationEditor(useStyleEditor(), ref(target.layerId)));
        let release!: (value: string) => void;
        const selectedFile = fileEvent(() => new Promise<string>((resolve) => { release = resolve; }));
        const pending = editor.importStyle(selectedFile.event); await Promise.resolve();
        old.unregister(); register(target, createStyleDocument({ strokeWidth: 6 }));
        release(serializePresentation(createStyleDocument({ strokeWidth: 15 }))); await pending;
        expect(getPresentation(target)?.resolved.symbol.strokeWidth).toBe(6);
        expect(editor.snapshot.value?.resolved.symbol.strokeWidth).toBe(6);
    });

    it('a stale preview never commits after its owner selection changes', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'preview-pending' };
        const other = { ...target, layerId: 'preview-other' };
        let release!: () => void;
        let waiting = false;
        register(target, createStyleDocument(), { prepare: () => waiting ? new Promise<void>((resolve) => { release = resolve; }) : undefined });
        register(other);
        const selected = ref(target.layerId);
        const forms = useStyleEditor();
        const editor = mountHook(() => usePresentationEditor(forms, selected));
        forms.styleForm.value.strokeWidth = 10; await editor.previewStyle();
        waiting = true;
        const pending = editor.applyStyle(); await Promise.resolve(); await Promise.resolve();
        selected.value = other.layerId; waiting = false; release();
        await pending; await nextTick();
        expect(getPresentation(target)?.revision).toBe(0); expect(getPresentation(other)?.revision).toBe(0);
        expect(editor.previewing.value).toBe(false); expect(editor.error.value).toBe('');
    });

    it('project cancellation stops after an in-flight loader and never applies stale styles', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'project-cancelled' };
        let current = true; let release!: () => void; const started: string[] = [];
        const pending = importPresentationProject({ schemaVersion: 1, type: 'webgis-presentation-project', layers: [
            { target, document: createStyleDocument({ strokeWidth: 19 }) },
            { target: { ...target, layerId: 'never-started' }, document: createStyleDocument() },
        ] }, async (layer) => {
            started.push(layer.target.layerId);
            await new Promise<void>((resolve) => { release = resolve; }); register(target); return target;
        }, { isCurrent: () => current });
        current = false; release();
        expect(await pending).toEqual([]); expect(started).toEqual([target.layerId]);
        expect(getPresentation(target)?.resolved.symbol.strokeWidth).toBe(1);
    });

    it('batch edits preserve mixed fields until explicitly unified and keep each source policy', async () => {
        const a: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'mixed-a' };
        const b: TargetRef = { ...a, layerId: 'mixed-b' };
        register(a, createStyleDocument({ sourcePolicy: 'preserve', fillColor: '#123456', label: { enabled: false } }));
        register(b, createStyleDocument({ sourcePolicy: 'replace', fillColor: '#abcdef', label: { enabled: true } }));
        const state = mountHook(() => {
            const forms = useStyleEditor(); const selected = ref(a.layerId);
            const primary = usePresentationEditor(forms, selected);
            return { forms, primary, batch: useBatchPresentationEditor(forms, primary, selected, ref([a.layerId, b.layerId])) };
        });
        state.batch.enabled.value = true;
        expect(state.batch.mixedFields.value.map((field) => field.path)).toContain('label.enabled');
        state.forms.styleForm.value.strokeWidth = 8;
        state.batch.forceField('label.enabled');
        await state.batch.apply();
        expect(getPresentation(a)?.document.sourcePolicy).toBe('merge');
        expect(getPresentation(b)?.document.sourcePolicy).toBe('replace');
        expect(getPresentation(a)?.resolved.symbol.strokeWidth).toBe(8);
        expect(getPresentation(b)?.resolved.symbol.strokeWidth).toBe(8);
        expect(getPresentation(a)?.document.symbolOverrides.fillColor).toBe('#123456');
        expect(getPresentation(b)?.document.symbolOverrides.fillColor).toBe('#abcdef');
        expect(getPresentation(b)?.resolved.label.enabled).toBe(false);
        expect(state.batch.outcomes.value.every((entry) => entry.result.success)).toBe(true);
    });

    it('batch conflicts are reported per owner without overwriting its newer value', async () => {
        const a: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'batch-a' };
        const b: TargetRef = { ...a, layerId: 'batch-b' };
        register(a); register(b);
        const state = mountHook(() => {
            const forms = useStyleEditor(); const selected = ref(a.layerId);
            const primary = usePresentationEditor(forms, selected);
            return { forms, batch: useBatchPresentationEditor(forms, primary, selected, ref([a.layerId, b.layerId])) };
        });
        state.batch.enabled.value = true;
        // 模拟另一个入口在面板编辑期间成功提交。
        const { updatePresentation } = await import('../../src/domains/common/portrayal');
        await updatePresentation({ target: b, patch: { strokeWidth: 19 } });
        state.forms.styleForm.value.strokeWidth = 7;
        await state.batch.apply();
        expect(state.batch.outcomes.value.map((entry) => entry.result.code)).toEqual(['OK', 'REVISION_CONFLICT']);
        expect(getPresentation(a)?.resolved.symbol.strokeWidth).toBe(7);
        expect(getPresentation(b)?.resolved.symbol.strokeWidth).toBe(19);
    });

    it('editing numeric rule colors retains filters, branch labels and fallback symbols', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'numeric-rules' };
        const document = createStyleDocument({ renderer: { type: 'rules', defaultSymbol: { pointRadius: 11 }, rules: [
            { id: 'large', filter: { op: '>=', left: { op: 'get', field: 'height' }, right: { op: 'literal', value: 10 } },
                symbol: { fillColor: '#123456', strokeWidth: 6 }, label: { enabled: true, text: '高' } },
        ] } });
        register(target, document);
        const editor = mountHook(() => usePresentationEditor(useStyleEditor(), ref(target.layerId)));
        expect(editor.rules.value[0].numeric).toBe(true);
        editor.rules.value[0].color = '#abcdef';
        await editor.applyStyle();
        const renderer = getPresentation(target)!.document.renderer;
        expect(renderer).toMatchObject({ type: 'rules', defaultSymbol: { pointRadius: 11 }, rules: [
            { filter: document.renderer.type === 'rules' ? document.renderer.rules[0].filter : undefined,
                symbol: { fillColor: '#abcdef', strokeWidth: 6 }, label: { enabled: true, text: '高' } },
        ] });
    });

    it('color-only edits preserve complex ASTs and each rule field', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'complex-rules' };
        const document = createStyleDocument({ renderer: { type: 'rules', rules: [
            { id: 'complex', filter: { op: 'all', args: [
                { op: 'has', field: 'name' }, { op: '>', left: { op: 'get', field: 'value' }, right: { op: 'literal', value: 5 } },
            ] }, symbol: { fillColor: '#123456' } },
            { id: 'other', filter: { op: '==', left: { op: 'get', field: 'enabled' }, right: { op: 'literal', value: true } },
                symbol: { fillColor: '#654321' } },
        ] } });
        register(target, document);
        const editor = mountHook(() => usePresentationEditor(useStyleEditor(), ref(target.layerId)));
        editor.rules.value[0].color = '#abcdef';
        await editor.applyStyle();
        expect(editor.error.value).toBe('');
        const renderer = getPresentation(target)!.document.renderer;
        expect(renderer.type).toBe('rules');
        if (renderer.type === 'rules' && document.renderer.type === 'rules') {
            expect(renderer.rules.map((rule) => rule.filter)).toEqual(document.renderer.rules.map((rule) => rule.filter));
            expect(renderer.rules[0].symbol?.fillColor).toBe('#abcdef');
        }
    });

    it('unique values retain boolean/null types and branch overrides while editing titles', async () => {
        const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'typed-unique' };
        register(target, createStyleDocument({ renderer: { type: 'unique', field: 'status', defaultSymbol: { strokeWidth: 9 }, values: [
            { value: false, symbol: { fillColor: '#123456', pointRadius: 12 }, labelVisibility: 'off' },
            { value: null, symbol: { fillColor: '#654321' }, label: { color: '#fedcba' } },
        ] } }));
        const editor = mountHook(() => usePresentationEditor(useStyleEditor(), ref(target.layerId)));
        editor.rules.value[0].title = '停用';
        await editor.applyStyle();
        expect(getPresentation(target)?.document.renderer).toMatchObject({ type: 'unique', defaultSymbol: { strokeWidth: 9 }, values: [
            { value: false, title: '停用', symbol: { pointRadius: 12 }, labelVisibility: 'off' },
            { value: null, label: { color: '#fedcba' } },
        ] });
    });
});
