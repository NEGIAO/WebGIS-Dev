import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildContextMenuItems } from '../../src/domains/common/layer-tree/menu/contextMenu';
import { dispatchContextMenuCommand } from '../../src/domains/common/layer-tree/menu/commandDispatcher';
import { TOC_MENU_COMMANDS, TOC_LAYER_DRAG_MIME } from '../../src/domains/common/layer-tree/protocol';
import {
    clearTocLayerDragPayload,
    setTocLayerDragPayload,
} from '../../src/domains/common/layer-tree/dragPayload';
import { useGisDropZone } from '../../src/domains/common/data-import/useGisDropZone';
import { formatLoadingProgressDetail } from '../../src/domains/common/data-import/progressFormat';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';
import { handleCesiumLayerTreeAction } from '../../src/domains/cesium/layers/toc-adapters/cesiumTocActions';

vi.mock('@cesium-domain/stores/cesiumLayerNodeBuilder', () => ({
    CESIUM_NODE_PREFIX: 'cesium:',
    CESIUM_GROUP_NODE_ID: 'cesium-data-group',
}));

afterEach(() => {
    clearTocLayerDragPayload();
    setActivePinia(undefined);
});

describe('TOC 跨引擎导入菜单', () => {
    it('按能力位动态输出「导入到 3D」或「导入到 2D」', () => {
        const to3d = buildContextMenuItems({
            node: { id: 'ol-1', type: 'layer', actions: {} },
            capabilities: { canImportTo3D: true },
        });
        expect(to3d.some((item) => item.key === TOC_MENU_COMMANDS.IMPORT_TO_3D)).toBe(true);
        expect(to3d.some((item) => item.key === TOC_MENU_COMMANDS.IMPORT_TO_2D)).toBe(false);

        const to2d = buildContextMenuItems({
            node: { id: 'cesium:tif_1', type: 'layer', actions: {} },
            capabilities: { canImportTo2D: true },
        });
        expect(to2d.some((item) => item.key === TOC_MENU_COMMANDS.IMPORT_TO_2D)).toBe(true);
        expect(to2d.some((item) => item.key === TOC_MENU_COMMANDS.IMPORT_TO_3D)).toBe(false);
    });

    it('import-to-2d 命令产出对应事件，且不被 Cesium 分流器吞掉', () => {
        const events = dispatchContextMenuCommand({
            key: TOC_MENU_COMMANDS.IMPORT_TO_2D,
            node: { id: 'cesium:tif_1', actions: {} } as any,
        });
        expect(events).toEqual([{ type: 'import-to-2d', payload: { layerId: 'cesium:tif_1' } }]);

        const store = { records: [], flyTo: vi.fn(), setVisible: vi.fn(), remove: vi.fn() } as any;
        expect(
            handleCesiumLayerTreeAction(
                { type: 'import-to-2d', layerId: 'cesium:tif_1' },
                store,
            ),
        ).toBe(false);
    });
});

describe('TOC 图层拖拽到地图容器', () => {
    function dragEvent(layerId: string) {
        return {
            dataTransfer: {
                types: [TOC_LAYER_DRAG_MIME],
                dropEffect: '',
                getData: (type: string) => (type === TOC_LAYER_DRAG_MIME ? layerId : ''),
            },
        } as unknown as DragEvent;
    }

    it('OL 容器接收可转换的 3D 图层并拒绝 2D 图层', () => {
        const onLayerDrop = vi.fn();
        const zone = useGisDropZone({
            onUpload: vi.fn(),
            onLayerDrop,
            canAcceptLayerDrop: (id) => id.startsWith('cesium:'),
        });

        setTocLayerDragPayload({ layerId: 'ol-1', engine: 'ol', convertible: true });
        zone.handleDragOver(dragEvent('ol-1'));
        expect(zone.isDragging.value).toBe(false);
        zone.handleDrop(dragEvent('ol-1'));
        expect(onLayerDrop).not.toHaveBeenCalled();

        setTocLayerDragPayload({ layerId: 'cesium:geo-1', engine: 'cesium', convertible: true });
        zone.handleDragOver(dragEvent('cesium:geo-1'));
        expect(zone.isDragging.value).toBe(true);
        expect(zone.dragKind.value).toBe('layer');
        zone.handleDrop(dragEvent('cesium:geo-1'));
        expect(onLayerDrop).toHaveBeenCalledWith('cesium:geo-1');
        expect(zone.isDragging.value).toBe(false);
    });

    it('未提供 onLayerDrop 的上传区忽略图层拖拽', () => {
        const onUpload = vi.fn();
        const zone = useGisDropZone({ onUpload });
        setTocLayerDragPayload({ layerId: 'cesium:geo-1', engine: 'cesium', convertible: true });
        zone.handleDragOver(dragEvent('cesium:geo-1'));
        expect(zone.isDragging.value).toBe(false);
        expect(zone.handleDrop(dragEvent('cesium:geo-1'))).toBeNull();
        expect(onUpload).not.toHaveBeenCalled();
    });
});

describe('统一 loading 遮罩进度明细', () => {
    it('按字节实时刷新进度与已加载/总量文本，并在隐藏时清理', () => {
        setActivePinia(createPinia());
        const app = useAppStore();
        app.showLoading('体积云资源加载中…', {
            owner: 'cloud',
            timeoutMs: 0,
            progress: 0,
            progressDetail: { loaded: 0, unit: 'bytes', label: '下载资源' },
        });
        app.setLoadingProgressDetail(
            { loaded: 1.2 * 1024 ** 2, total: 7.5 * 1024 ** 2, unit: 'bytes', label: '下载资源' },
            'cloud',
        );
        expect(app.loadingProgress).toBeCloseTo(1.2 / 7.5, 5);
        expect(formatLoadingProgressDetail(app.loadingProgressDetail)).toBe(
            '1.2 MiB / 7.5 MiB (16%)',
        );
        // owner 不匹配的过期任务不得污染当前遮罩
        app.setLoadingProgressDetail({ loaded: 1, total: 2, unit: 'bytes' }, 'other');
        expect(app.loadingProgressDetail?.total).toBe(7.5 * 1024 ** 2);
        app.hideLoading('cloud');
        expect(app.loading).toBe(false);
        expect(app.loadingProgressDetail).toBeNull();
    });
});
