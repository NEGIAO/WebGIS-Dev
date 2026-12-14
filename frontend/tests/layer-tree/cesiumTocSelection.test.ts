import { describe, expect, it, vi } from 'vitest';

// handleCesiumLayerTreeAction 只需要 cesiumStore 的若干方法；用 spy 桩验证不越界。
vi.mock('@cesium-domain/stores/cesiumLayerNodeBuilder', () => ({
    CESIUM_NODE_PREFIX: 'cesium:',
    CESIUM_GROUP_NODE_ID: 'cesium-data-group',
}));

import { handleCesiumLayerTreeAction } from '../../src/domains/cesium/layers/toc-adapters/cesiumTocActions';

function cesiumStoreStub() {
    return {
        records: [],
        flyTo: vi.fn(),
        setVisible: vi.fn(),
        remove: vi.fn(),
    } as any;
}

describe('Cesium TOC 单节点动作分发', () => {
    it('layer-selected 返回 false 透传给通用链（样式页编辑目标跟随 TOC 单击）', () => {
        const store = cesiumStoreStub();
        const handled = handleCesiumLayerTreeAction(
            { type: 'layer-selected', layerId: 'cesium:geo-1' },
            store,
        );
        expect(handled).toBe(false);
        expect(store.flyTo).not.toHaveBeenCalled();
    });

    it('点击 2D 节点不属于 Cesium 域，返回 false 交回通用链', () => {
        const store = cesiumStoreStub();
        expect(
            handleCesiumLayerTreeAction({ type: 'layer-selected', layerId: 'upload-2d' }, store),
        ).toBe(false);
    });

    it('view-layer 仍由 Cesium 域消费并 flyTo（回归：透传改动不影响定位）', () => {
        const store = cesiumStoreStub();
        const handled = handleCesiumLayerTreeAction(
            { type: 'view-layer', layerId: 'cesium:geo-1' },
            store,
        );
        expect(handled).toBe(true);
        expect(store.flyTo).toHaveBeenCalledWith('geo-1');
    });
});
