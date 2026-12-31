import { beforeEach, describe, expect, it, vi } from 'vitest';

const triggerBrowserDownload = vi.hoisted(() => vi.fn());
const fetchFileWithLoadingProgress = vi.hoisted(() => vi.fn());

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload,
}));

vi.mock('@common/data-import/fetchFileWithProgress', () => ({
    fetchFileWithLoadingProgress,
}));

import { createLayerExporter } from '../../src/domains/common/layer-tree/actions/layerExportService';
import { buildContextMenuItems } from '../../src/domains/common/layer-tree/menu/contextMenu';
import { handleLayerTreeContextAction } from '../../src/domains/common/layer-tree/actions/contextActionManager';
import { TOC_MENU_COMMANDS } from '../../src/domains/common/layer-tree/protocol';
import { exportCesiumRasterAsTif } from '../../src/domains/cesium/utils/cesiumRasterExport';

describe('Raster GeoTIFF (.tif) lossless export', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('exports 2D OL raster layer from transferFile, transferData, and transferUrl', async () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
        const exportLayer = createLayerExporter({ message });

        const file = new File([new Uint8Array([73, 73, 42, 0])], 'ai_restored.tif', { type: 'image/tiff' });
        exportLayer({ layerId: 'r-file', format: 'tif' }, {
            userDataLayers: [{ id: 'r-file', name: 'ai_restored', type: 'tif', metadata: { transferFile: file } }],
        });
        await Promise.resolve();
        expect(triggerBrowserDownload).toHaveBeenLastCalledWith(file, 'ai_restored.tif');
        expect(message.success).toHaveBeenCalled();

        const rawBuf = new Uint8Array([77, 77, 0, 42]).buffer;
        exportLayer({ layerId: 'r-data', format: 'tif' }, {
            userDataLayers: [{ id: 'r-data', name: 'buf_layer.tif', type: 'tiff', metadata: { transferData: rawBuf } }],
        });
        await Promise.resolve();
        expect(triggerBrowserDownload.mock.calls[1][1]).toBe('buf_layer.tif');

        const remoteBlob = new Blob(['remote-tif'], { type: 'image/tiff' });
        fetchFileWithLoadingProgress.mockResolvedValueOnce(remoteBlob);
        exportLayer({ layerId: 'r-url', format: 'tif' }, {
            userDataLayers: [{ id: 'r-url', name: 'cog_layer', type: 'tif', metadata: { transferUrl: 'https://example.com/a.tif' } }],
        });
        await vi.waitFor(() => {
            expect(triggerBrowserDownload).toHaveBeenCalledTimes(3);
        });
        expect(triggerBrowserDownload.mock.calls[2][1]).toBe('cog_layer.tif');

        // 矢量图层拒绝导出 tif
        exportLayer({ layerId: 'vec-1', format: 'tif' }, {
            userDataLayers: [{ id: 'vec-1', name: 'roads', type: 'geojson' }],
        });
        expect(message.warning).toHaveBeenCalledWith('矢量图层不支持导出为 GeoTIFF，请选择 GeoJSON / KML / CSV');
    });

    it('exposes GeoTIFF (.tif) in context menu and filters batch export to raster layers only', () => {
        const items = buildContextMenuItems({
            node: { id: 'tif-1', type: 'layer' },
            capabilities: {
                canExportData: true,
                canExportCSV: false,
                canExportTXT: false,
                canExportGeoJSON: false,
                canExportKML: false,
                canExportKMZ: false,
                canExportTIF: true,
            },
            selectionState: { isCurrentLayerSelected: false, selectedLayerIds: [] },
        });
        const exportGroup = items.find((item: any) => item.key === TOC_MENU_COMMANDS.EXPORT_SUBMENU);
        expect(exportGroup?.children).toEqual([
            { key: TOC_MENU_COMMANDS.EXPORT_TIF, label: 'GeoTIFF (.tif)' },
        ]);

        const emit = vi.fn();
        const message = { success: vi.fn(), info: vi.fn(), warning: vi.fn() };
        handleLayerTreeContextAction({
            evt: { type: 'batch-layer-operation', operation: 'export', format: 'tif', layerIds: ['tif-1', 'vec-1'] },
            selectedLayerIds: ['tif-1', 'vec-1'],
            availableLayerIds: ['tif-1', 'vec-1'],
            emit,
            message,
            resolveLayerActionsById: (id) =>
                id === 'tif-1'
                    ? { exportLayerData: true, canExportTIF: true }
                    : { exportLayerData: true, canExportTIF: false },
        });
        expect(emit).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalledWith('export-layer-data', { layerId: 'tif-1', format: 'tif' });
        expect(message.info).toHaveBeenCalled();
    });

    it('exports 3D Cesium GeoTIFF record via exportCesiumRasterAsTif', async () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
        const file = new File([new Uint8Array([73, 73, 42, 0])], 'cesium_dem.tif', { type: 'image/tiff' });
        const result = await exportCesiumRasterAsTif({ file, name: 'cesium_dem' }, { name: 'cesium_dem' }, message);
        expect(result.ok).toBe(true);
        expect(result.filename).toBe('cesium_dem.tif');
        expect(triggerBrowserDownload).toHaveBeenCalledWith(file, 'cesium_dem.tif');
    });
});
