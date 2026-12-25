import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    computeLayersParam, getRemoteService, registerRemoteService, renameRemoteService,
    setRemoteServiceLabelVisible, unregisterRemoteService, useRemoteServices,
} from '../../src/domains/common/basemap/remoteServices';
import { buildRemoteServiceGroup } from '../../src/domains/common/basemap/remoteServiceNodeBuilder';
import { handleRemoteServiceAction } from '../../src/domains/common/basemap/remoteServiceTocActions';
import { buildContextMenuItems } from '../../src/domains/common/layer-tree/menu/contextMenu';
import { TOC_MENU_COMMANDS } from '../../src/domains/common/layer-tree/protocol';
import { collectStyleEditableLayerNodes } from '../../src/domains/common/layer-tree/stores/layer/layerHelpers';

vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ warning: vi.fn() }) }));

afterEach(() => {
    for (const record of [...useRemoteServices().records.value]) unregisterRemoteService(record.id);
});

function service() {
    return registerRemoteService({
        kind: 'wms', url: 'https://labels.example/wms', endpoint: 'https://labels.example/wms',
        title: '影像服务', layerLabel: '', selectedLayerId: 'roads', layersParam: 'roads', queryable: false,
        sublayers: [{ name: 'roads', title: 'Roads', label: '道路' }], selectedIds: ['roads'],
    });
}

describe('remote layer labels and names', () => {
    it('stores service and sublayer label intent independently and maps them back to the TOC', () => {
        const id = service();
        expect(setRemoteServiceLabelVisible(id, true)).toBe(true);
        expect(setRemoteServiceLabelVisible(id, true, 'roads')).toBe(true);
        let node = buildRemoteServiceGroup([getRemoteService(id)!])[0].children[0];
        expect(node.labelVisible).toBe(true);
        expect(node.actions.label).toBe(true);
        expect(node.children[0].labelVisible).toBe(true);
        expect(node.children[0].actions.label).toBe(true);
        expect(setRemoteServiceLabelVisible(id, false)).toBe(true);
        node = buildRemoteServiceGroup([getRemoteService(id)!])[0].children[0];
        expect(node.labelVisible).toBe(false);
        expect(node.children[0].labelVisible).toBe(true);
        expect(setRemoteServiceLabelVisible(id, true, 'missing')).toBe(false);
    });

    it('TOC actions rename fallback text without changing request identifiers or selected layers', () => {
        const id = service();
        const before = computeLayersParam(getRemoteService(id)!);
        expect(handleRemoteServiceAction({ type: 'rename-layer', layerId: `rsvc:${id}`, newName: '新服务名称' })).toBe(true);
        expect(handleRemoteServiceAction({ type: 'rename-layer', layerId: `rsvc:${id}:L:roads`, newName: '新道路名称' })).toBe(true);
        expect(handleRemoteServiceAction({ type: 'toggle-layer-label-visibility', layerId: `rsvc:${id}:L:roads`, visible: true })).toBe(true);
        const record = getRemoteService(id)!;
        expect(record.title).toBe('新服务名称');
        expect(record.sublayers[0]).toMatchObject({ name: 'roads', title: 'Roads', label: '新道路名称' });
        expect(record.sublayerLabelVisibilities).toEqual({ roads: true });
        expect(computeLayersParam(record)).toBe(before);
        expect(record.endpoint).toBe('https://labels.example/wms');
        expect(renameRemoteService(id, '   ')).toBe(false);
        expect(handleRemoteServiceAction({ type: 'rename-layer', layerId: 'upload-local', newName: 'local' })).toBe(false);
    });

    it('service folders expose working rename and label commands even without sublayers', () => {
        const node = { id: 'rsvc:test', type: 'folder' };
        const keys = buildContextMenuItems({ node, capabilities: { canToggleLabel: true } }).map((item) => item.key);
        expect(keys).toContain(TOC_MENU_COMMANDS.RENAME);
        expect(keys).toContain(TOC_MENU_COMMANDS.LABEL);
        expect(buildContextMenuItems({ node: { id: 'ordinary-folder', type: 'folder' } })).toEqual([]);
    });

    it('label-only raster and service nodes remain available as editing targets', () => {
        const nodes = [{ id: 'rsvc:test', type: 'folder', actions: { label: true }, children: [
            { id: 'rsvc:test:L:roads', type: 'layer', actions: { label: true, style: false } },
        ] }, { id: 'raster', type: 'layer', actions: { label: true, style: false } }];
        expect(collectStyleEditableLayerNodes(nodes).map((node) => node.id)).toEqual(['rsvc:test', 'rsvc:test:L:roads', 'raster']);
    });
});
