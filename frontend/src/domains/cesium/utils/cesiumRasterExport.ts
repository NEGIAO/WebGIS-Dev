/**
 * Cesium 三维 GeoTIFF 图层无损导出封装。
 * 复用 common 公共导出服务，保持 useCesiumLayerAdapter.ts 体量精简。
 */
import { exportRasterLayerAsTif, type RasterExportResult } from '@common/layer-tree/actions/rasterExportService';

export async function exportCesiumRasterAsTif(
    importRecord: any,
    layerRecord: any,
    message: any,
): Promise<RasterExportResult> {
    return exportRasterLayerAsTif({
        name: String(layerRecord?.name || importRecord?.name || 'raster'),
        file: importRecord?.file instanceof Blob ? importRecord.file : null,
        url: importRecord?.sourceUrl || null,
        message,
    });
}
