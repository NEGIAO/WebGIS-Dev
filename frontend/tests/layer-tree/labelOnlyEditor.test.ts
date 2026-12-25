/* eslint-disable vue/one-component-per-file -- 无 DOM 测试宿主与组件替身。 */
import { createRenderer, defineComponent, nextTick, reactive, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createStyleDocument, registerPresentationPort, type StyleDocument, type TargetCapabilities,
} from '../../src/domains/common/portrayal';
import { setActiveEngineType } from '../../src/domains/common/map-adapter/useMapEngineAdapter';

const store = reactive({ selectedEditLayerId: 'label-only', editableLayers: [{ id: 'label-only', name: '影像' }],
    activeTocLayerId: '', attributeTableLayerId: '', setStyleTarget: vi.fn() });
vi.mock('@common/layer-tree/stores/useLayerStore', () => ({ useLayerStore: () => store }));
vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@common/ui/ThemedSelect.vue', () => ({ default: defineComponent({ render: () => null }) }));
vi.mock('@common/portrayal/components/PortrayalShowcasePanel.vue', () => ({ default: defineComponent({ render: () => null }) }));

import { Instance } from '../../src/domains/common/layer-tree/components/TOCStyleTab';
import { usePresentationEditor } from '../../src/domains/common/layer-tree/style/usePresentationEditor';
import { useStyleEditor } from '../../src/domains/common/layer-tree/style/useStyleEditor';

const disposers: Array<() => void> = [];
afterEach(() => { disposers.splice(0).reverse().forEach((dispose) => dispose()); setActiveEngineType('openlayers'); });
const capabilities: TargetCapabilities = { renderer: 'raster', symbol: { support: 'unsupported' }, label: { support: 'native' },
    linePlacement: { support: 'unsupported' }, declutter: { support: 'native' }, fillPattern: { support: 'unsupported' }, rules: { support: 'unsupported' }, fields: [] };

function mount<T>(setup: () => T): T {
    let value!: T;
    const renderer = createRenderer<any, any>({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
        setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
    const app = renderer.createApp(defineComponent({ setup() { value = setup(); return () => null; } }));
    app.mount({}); disposers.push(() => app.unmount()); return value;
}

describe('label-only editing', () => {
    it('opens label settings with an automatic fallback choice when there are no attribute fields', async () => {
        let document = createStyleDocument();
        disposers.push(registerPresentationPort({ target: { sceneId: 'ol-main', engine: 'openlayers', layerId: 'label-only' },
            capabilities, exists: () => true, read: () => document, apply: (next) => { document = next; return true; } }));
        const editor = mount(() => new Instance({ selectedLayerIds: [] }, {} as any));
        expect(editor.presentation.tab.value).toBe('label');
        expect(editor.tabs.value.find((tab) => tab.value === 'symbol')?.disabled).toBe(true);
        expect(editor.labelFieldOptions.value).toEqual([{ value: '', label: 'portrayal.autoField' }]);
        editor.labelForm.value.enabled = true;
        await editor.applyStyle();
        expect(document.label.enabled).toBe(true);
        expect(document.label.text || '').toBe('');
        expect(document.symbolOverrides).toEqual({});
    });

    it('edits a shared remote-service target in the currently active engine', async () => {
        let olDocument = createStyleDocument(); let cesiumDocument = createStyleDocument();
        const id = 'rsvc:shared';
        for (const engine of ['openlayers', 'cesium'] as const) disposers.push(registerPresentationPort({
            target: { sceneId: engine === 'cesium' ? 'cesium-main' : 'ol-main', engine, layerId: id }, capabilities,
            exists: () => true, read: () => engine === 'cesium' ? cesiumDocument : olDocument,
            apply: (next: StyleDocument) => { if (engine === 'cesium') cesiumDocument = next; else olDocument = next; return true; },
        }));
        const forms = useStyleEditor(); const editor = mount(() => usePresentationEditor(forms, ref(id)));
        expect(editor.target.value?.engine).toBe('openlayers');
        setActiveEngineType('cesium'); await nextTick();
        expect(editor.target.value?.engine).toBe('cesium');
        forms.labelForm.value.enabled = true;
        await editor.applyStyle();
        expect(cesiumDocument.label.enabled).toBe(true);
        expect(olDocument.label.enabled).toBeUndefined();
    });
});
