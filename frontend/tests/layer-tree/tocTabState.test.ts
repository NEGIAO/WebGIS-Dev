import { readFileSync } from 'node:fs';
import { compile } from '@vue/compiler-dom';
import { parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({}) }));
vi.mock('@common/layer-tree/stores/useLayerStore', () => ({
    useLayerStore: () => ({ selectedEditLayerId: 'layer-1', editableLayers: [], setStyleTarget: vi.fn() }),
}));
vi.mock('@common/data-import/useGisLoader', () => ({ useGisLoader: () => ({}) }));
vi.mock('@common/data-import/useGisDropZone', async () => {
    const { ref } = await import('vue');
    return { useGisDropZone: () => ({ isDragging: ref(false) }) };
});
vi.mock('@common/layer-tree/composables/useSharedResources', async () => {
    const { ref } = await import('vue');
    return {
        useSharedResources: () => ({ sharedLoader: { resources: ref<string[]>([]) }, lastScanAttempted: ref(false) }),
    };
});
vi.mock('@common/ui/ThemedSelect.vue', () => ({ default: Vue.defineComponent({ render: () => null }) }));
vi.mock('@common/layer-tree/components/SharedResourceTreeItem.vue', () => ({ default: Vue.defineComponent({ render: () => null }) }));

import UploadSection, { Instance as UploadInstance } from '../../src/domains/common/layer-tree/components/TOCUploadAndSharedSection';
import StyleTab, { Instance as StyleInstance } from '../../src/domains/common/layer-tree/components/TOCStyleTab';

interface HostNode {
    parent: HostNode | null;
    children: HostNode[];
    style: Record<string, string>;
}

/** 创建内存宿主，驱动真实 Vue 挂载/卸载与 v-show，无需浏览器 DOM。 */
function createHostRenderer() {
    const createNode = (): HostNode => ({ parent: null, children: [], style: {} });
    const renderer = Vue.createRenderer<HostNode, HostNode>({
        createElement: createNode,
        createText: createNode,
        createComment: createNode,
        setText() {},
        setElementText() {},
        patchProp() {},
        parentNode: (node) => node.parent,
        nextSibling(node) {
            if (!node.parent) return null;
            return node.parent.children[node.parent.children.indexOf(node) + 1] || null;
        },
        insert(node, parent, anchor = null) {
            if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
            const index = anchor ? parent.children.indexOf(anchor) : -1;
            parent.children.splice(index < 0 ? parent.children.length : index, 0, node);
            node.parent = parent;
        },
        remove(node) {
            if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
            node.parent = null;
        },
    });
    return { renderer, root: createNode() };
}

describe('TOC tab state', () => {
    it('retains CRS, scanned resources and style values across tabs while downloads still unmount', async () => {
        const source = readFileSync(new URL('../../src/domains/common/layer-tree/components/TOCPanel.vue', import.meta.url), 'utf8');
        const template = parse(source).descriptor.template!.content;
        // 编译生产模板：仅隔离地图/网络依赖，实际执行页签条件与子组件生命周期。
        const render = new Function('Vue', compile(template, { mode: 'function' }).code)(Vue);
        const uploads: UploadInstance[] = [];
        const styles: StyleInstance[] = [];
        const activeTab = Vue.ref('layers');
        const downloadUnmounted = vi.fn();
        const placeholder = Vue.defineComponent({ render: () => null });
        const components = Object.fromEntries([
            'X', 'LayerPanel', 'AmapAoiInjectDialog', 'LayerPropertiesDialog', 'ThemedSelect',
            'AccordionCard', 'PenTool', 'Eraser', 'Maximize', 'Crosshair', 'Navigation', 'SearchIcon', 'LocateFixed',
        ].map((name) => [name, placeholder]));
        const panel = Vue.defineComponent({
            components: {
                ...components,
                TOCUploadAndSharedSection: Vue.defineComponent({
                    ...UploadSection,
                    setup(props, ctx) {
                        const instance = new UploadInstance(props, ctx);
                        uploads.push(instance);
                        return instance;
                    },
                    render: () => null,
                }),
                TOCStyleTab: Vue.defineComponent({
                    ...StyleTab,
                    setup(props, ctx) {
                        const instance = new StyleInstance(props, ctx);
                        styles.push(instance);
                        return instance;
                    },
                    render: () => null,
                }),
                MapDownloader: Vue.defineComponent({
                    setup() { Vue.onUnmounted(downloadUnmounted); },
                    render: () => null,
                }),
            },
            setup: () => ({
                activeTab, isPanelActive: true, tabIndex: 0, tabItems: [], t: (key: string) => key, emit: vi.fn(),
                multiSelectedLayerIds: [], handleLayerTreeAction: vi.fn(), uploadProgress: {},
                manualAoiDialogVisible: false, manualAoiPoiId: '', manualAoiJsonText: '', manualAoiDetailUrl: '',
                manualAoiSourceLayerName: '', manualAoiError: '', openManualAoiDetailLink: vi.fn(),
                drawAmapAoiFromManualJson: vi.fn(), closeManualAoiDialog: vi.fn(),
                propertiesDialogVisible: false, propertiesDialogLayer: null, handleReprojectLayer: vi.fn(),
            }),
            render,
        });
        const { renderer, root } = createHostRenderer();
        const app = renderer.createApp(panel);
        app.mount(root);
        try {
            uploads[0].importCrsCustom.value = 'EPSG:4547';
            uploads[0].lastScanAttempted.value = true;
            uploads[0].sharedLoader.resources.value = ['sample.geojson'] as any;
            activeTab.value = 'style';
            await Vue.nextTick();
            styles[0].styleForm.value.fillColor = '#123456';
            styles[0].styleForm.value.fillOpacityPct = 72;
            activeTab.value = 'download';
            await Vue.nextTick();
            activeTab.value = 'layers';
            await Vue.nextTick();
            expect(uploads).toHaveLength(1);
            expect(uploads[0].importCrsOverride.value).toBe('EPSG:4547');
            expect(uploads[0].lastScanAttempted.value).toBe(true);
            expect(uploads[0].sharedLoader.resources.value).toEqual(['sample.geojson']);
            expect(downloadUnmounted).toHaveBeenCalledOnce();
            activeTab.value = 'style';
            await Vue.nextTick();
            expect(styles).toHaveLength(1);
            expect(styles[0].styleEditor.buildStylePayload()).toMatchObject({ fillColor: '#123456', fillOpacity: 0.72 });
        } finally {
            app.unmount();
        }
    });
});
