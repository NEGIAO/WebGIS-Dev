import { createPinia, setActivePinia } from 'pinia';
import * as Vue from 'vue';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', async (importOriginal) => ({
    ...(await importOriginal<any>()),
    useLocale: () => ({ t: (k: string) => k }),
}));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({}) }));
vi.mock('@common/ui/ThemedSelect.vue', () => ({ default: Vue.defineComponent({ render: () => null }) }));
vi.mock('@common/portrayal/components/PortrayalShowcasePanel.vue', () => ({ default: Vue.defineComponent({ render: () => null }) }));

import { Instance as StyleInstance } from '../../src/domains/common/layer-tree/components/TOCStyleTab';
import { Instance as TreeItemInstance } from '../../src/domains/common/layer-tree/components/TOCTreeItem';
import { useLayerStore } from '../../src/domains/common/layer-tree/stores/useLayerStore';

/** 构造最小 TOCTreeItem props，覆盖 handleLabelClick 所需的 node 字段。 */
function minimalNodeProps(node: any) {
    return {
        node,
        activeLayerId: '',
        selectedLayerIds: [],
        searchActive: false,
        engine: 'openlayers',
        availableLayerIds: [],
        resolveLayerActionsById: () => ({}),
    } as any;
}

/** 复现 B3：TOC 单击换选图层后，样式页编辑目标是否跟随 activeTocLayerId。 */
describe('B3 编辑目标跟随复现', () => {
    it('点图层名（.row-label / handleLabelClick）应发出 layer-selected', () => {
        const emit = vi.fn();
        const scope = Vue.effectScope();
        const inst = scope.run(() => new TreeItemInstance(
            minimalNodeProps({ id: 'upload-lake', type: 'layer', name: 'HENU湖泊' }),
            { emit } as any,
        ))!;
        inst.handleLabelClick();
        expect(emit).toHaveBeenCalledWith('action', { type: 'layer-selected', layerId: 'upload-lake' });
        // folder 名字点击不发 layer-selected（触屏展开语义不变）
        emit.mockClear();
        const folder = scope.run(() => new TreeItemInstance(
            minimalNodeProps({ id: 'folder-2d', type: 'folder', name: '二维图层', children: [] }),
            { emit } as any,
        ))!;
        folder.handleLabelClick();
        expect(emit).not.toHaveBeenCalledWith('action', expect.objectContaining({ type: 'layer-selected' }));
        scope.stop();
    });

    it('换选活动层后目标应跟随', async () => {
        setActivePinia(createPinia());
        const store = useLayerStore();
        store.syncLayers(
            [
                { id: 'upload-buildings', name: 'HENU建筑', type: 'geojson', sourceType: 'upload', featureCount: 116 },
                { id: 'upload-lake', name: 'HENU湖泊', type: 'geojson', sourceType: 'upload', featureCount: 6 },
            ],
            { drawCount: 0, uploadCount: 2, layers: [] },
        );

        const scope = Vue.effectScope();
        const props = { selectedLayerIds: [] as string[] };
        scope.run(() => new StyleInstance(props as any, { emit: vi.fn() } as any));

        // 首次：模拟 TOC 单击建筑
        store.setActiveTocLayer('upload-buildings');
        await Vue.nextTick();
        const afterFirst = store.selectedEditLayerId;

        // 换选湖泊
        store.setActiveTocLayer('upload-lake');
        await Vue.nextTick();
        const afterSecond = store.selectedEditLayerId;

        scope.stop();
        expect({ afterFirst, afterSecond, editable: store.editableLayers.map((l: any) => l.id) }).toEqual({
            afterFirst: 'upload-buildings',
            afterSecond: 'upload-lake',
            editable: ['upload-buildings', 'upload-lake'],
        });
    });
});
