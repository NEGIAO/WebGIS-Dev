import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';

// Cesium 端口延迟注册在测试中不可用：stub 掉 buildGroup，改为直接注入 TOC 节点验证枚举。
const mockCesiumGroup = vi.hoisted(() => ({ nodes: [] as any[] }));
vi.mock('@common/layer-tree/engineTreePort', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        getEngineTreePort: (prefix: string) =>
            prefix === 'cesium:'
                ? { buildGroup: () => mockCesiumGroup.nodes, isStyleSupported: () => true }
                : undefined,
        dispatchToEngineTree: () => false,
    };
});
vi.mock('@common/basemap/remoteServices', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return { ...actual, useRemoteServices: () => ({ records: { value: [] } }) };
});
import { collectStyleEditableLayerNodes } from '../../src/domains/common/layer-tree/stores/layer/layerHelpers';
import { useLayerStore } from '../../src/domains/common/layer-tree/stores/useLayerStore';

/** TOC layer 节点最小夹具；actions.style 是样式页签目标的唯一判据。 */
function layerNode(id: string, style: boolean | undefined, extra: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        displayName: id,
        type: 'layer',
        actions: style === undefined ? {} : { style },
        ...extra,
    };
}

describe('样式页签编辑目标枚举', () => {
    it('空树 / 仅分组时不产出任何目标，不造虚拟占位', () => {
        expect(collectStyleEditableLayerNodes([])).toEqual([]);
        expect(collectStyleEditableLayerNodes([{ id: 'folder-draw', type: 'folder', children: [] }])).toEqual([]);
    });

    it('深度优先收集可设样式节点，排除栅格、路线、在线服务子层与分组', () => {
        const tree = [
            {
                id: 'folder-2d',
                type: 'folder',
                children: [
                    layerNode('draw-shape-1', true, { sourceType: 'draw' }),
                    layerNode('route-1', false),
                    layerNode('raster-1', false),
                ],
            },
            {
                id: 'rsvc-service-1',
                type: 'folder',
                children: [layerNode('rsvc:1:L:roads', undefined)],
            },
            layerNode('district_410000', true),
            layerNode('cesium:geo-1', true, { engine: 'cesium' }),
        ];
        expect(collectStyleEditableLayerNodes(tree).map((node) => node.id)).toEqual([
            'draw-shape-1',
            'district_410000',
            'cesium:geo-1',
        ]);
    });

    it('没有 TOC 图层时 store 的目标列表为空且选中值为空串', () => {
        setActivePinia(createPinia());
        const store = useLayerStore();
        store.syncLayers([], { drawCount: 0, uploadCount: 0, layers: [] });
        expect(store.editableLayers).toEqual([]);
        expect(store.selectedEditLayerId).toBe('');
        store.setStyleTarget('');
        expect(store.selectedEditLayerId).toBe('');
    });

    it('TOC 单击活动层提升到 store，属性表打开与它同源', () => {
        setActivePinia(createPinia());
        const store = useLayerStore();
        store.syncLayers(
            [
                { id: 'upload-buildings', name: 'HENU建筑', type: 'geojson', sourceType: 'upload', featureCount: 116 },
                { id: 'upload-lake', name: 'HENU湖泊', type: 'geojson', sourceType: 'upload', featureCount: 6 },
            ],
            { drawCount: 0, uploadCount: 2, layers: [] },
        );
        expect(store.activeTocLayerId).toBe('');
        store.setActiveTocLayer('upload-lake');
        expect(store.activeTocLayerId).toBe('upload-lake');
        expect(store.editableLayers.some((item: any) => item.id === store.activeTocLayerId)).toBe(true);
        store.showAttributeTable('upload-buildings');
        expect(store.attributeTableLayerId).toBe('upload-buildings');
        expect(store.activeTocLayerId).toBe('upload-buildings');
        store.setActiveTocLayer('');
        expect(store.activeTocLayerId).toBe('');
    });

    it('按 styleEngine 过滤：2D 视图只列 2D 图层，3D 视图只列 cesium: 图层', () => {
        setActivePinia(createPinia());
        mockCesiumGroup.nodes = [{
            id: 'cesium:geo-3d', name: '三维建筑', displayName: '三维建筑',
            type: 'layer', engine: 'cesium', actions: { style: true }, children: [],
        }];
        const store = useLayerStore();
        store.syncLayers(
            [{ id: 'upload-2d', name: '二维建筑', type: 'geojson', sourceType: 'upload', featureCount: 10 }],
            { drawCount: 0, uploadCount: 1, layers: [] },
        );

        // 默认 2D 口径：即便 TOC 树里同时存在 3D 节点，也只枚举 2D 图层
        expect(store.editableLayers.map((item: any) => item.id)).toEqual(['upload-2d']);

        store.setStyleEngine('cesium');
        expect(store.editableLayers.map((item: any) => item.id)).toEqual(['cesium:geo-3d']);
        expect(store.editableLayers[0].name).toBe('[3D] 三维建筑');

        store.setStyleEngine('ol');
        expect(store.editableLayers.map((item: any) => item.id)).toEqual(['upload-2d']);
        mockCesiumGroup.nodes = [];
    });

    it('切换引擎时清掉不属于新口径的编辑目标与活动层，避免跨引擎残留 ID', () => {
        setActivePinia(createPinia());
        mockCesiumGroup.nodes = [{
            id: 'cesium:geo-3d', name: '三维建筑', displayName: '三维建筑',
            type: 'layer', engine: 'cesium', actions: { style: true }, children: [],
        }];
        const store = useLayerStore();
        store.syncLayers(
            [{ id: 'upload-2d', name: '二维建筑', type: 'geojson', sourceType: 'upload' }],
            { drawCount: 0, uploadCount: 1, layers: [] },
        );
        store.setStyleTarget('upload-2d');
        store.setActiveTocLayer('upload-2d');

        store.setStyleEngine('cesium');
        expect(store.selectedEditLayerId).toBe('cesium:geo-3d');
        expect(store.activeTocLayerId).toBe('');

        store.setStyleEngine('ol');
        expect(store.selectedEditLayerId).toBe('upload-2d');
        mockCesiumGroup.nodes = [];
    });

    it('真实绘制图层只出现其 TOC 节点 id，不出现「绘制图形」计数占位', () => {
        setActivePinia(createPinia());
        const store = useLayerStore();
        store.syncLayers(
            [
                {
                    id: 'draw-2026-12-13',
                    name: '绘制图形 1',
                    type: 'geojson',
                    sourceType: 'draw',
                    featureCount: 2,
                },
            ],
            { drawCount: 2, uploadCount: 0, layers: [] },
        );
        expect(store.editableLayers).toEqual([{ id: 'draw-2026-12-13', name: '绘制图形 1 (2)' }]);
        expect(store.selectedEditLayerId).toBe('draw-2026-12-13');
    });
});
