import { ownImportBlob, importContext } from '../cesiumImportResources';
import { parseNodataSpec } from '@common/data-import/rasterUtils';
/**
 * geotiffLoader.js
 * GeoTIFF 影像加载器
 *
 * 支持单波段（高程色带）和三波段 RGB 影像。
 * 处理 EPSG:4326 / EPSG:3857 投影坐标系。
 *
 * 工具函数（ensureGeoTIFF、extractGeoTiffBbox、isGeographicBbox、detectCRS 等）
 * 统一在 ../geoTiffUtils.js 中维护，本模块仅负责 Cesium 场景加载逻辑。
 */

import {
    ensureGeoTIFF,
    extractGeoTiffBbox,
    isGeographicBbox,
    detectCRS,
    transformMercatorTo4326,
    readGdalNoData,
    renderGeoTiffToCanvas,
} from '../geoTiffUtils';

// ---- 主加载函数 ----

/**
 * 加载 GeoTIFF 影像数据到 Cesium
 *
 * 通过 geotiff.js 解析文件，提取地理参考信息，
 * 渲染到 canvas 后使用 SingleTileImageryProvider 添加到场景。
 * 单波段数据额外缓存原始栅格，供后续 stretchRasterToHeight 使用。
 *
 * @param {Object} ctx
 * @param {File} ctx.file
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 * @param {Map<string, object>} ctx.rasterCache - 单波段栅格数据缓存
 */
export interface GeoTiffLoadOptions {
    file: File;
    getCesium: () => any;
    getViewer: () => any;
    message: { success: (msg: string) => any; warning?: (msg: string) => any };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
    rasterCache: Map<string, any>;
}

export async function loadGeoTIFF({
    file,
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
    rasterCache,
}: GeoTiffLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const context = importContext(getViewer);
    context?.reportProgress({ stage: 'parsing', message: '正在读取 GeoTIFF 元数据…' });
    await context?.yieldToMain();
    const { fromBlob } = await ensureGeoTIFF();
    const tiff = await fromBlob(file, context?.signal);
    const image = await tiff.getImage();

    // 文件自带 GDAL_NODATA 时导入即生效（用户决策：导入即自动应用）；
    // 解析成规格后再下发，与右键菜单的手动输入共用同一套判据
    const gdalNodata = readGdalNoData(image);
    const nodataSpec = gdalNodata === null ? null : parseNodataSpec(gdalNodata).spec;
    const {
        canvas: canvasImageData,
        width,
        height,
        samplesPerPixel,
        singleBandRaster,
        hasAlphaBand,
        sourceWidth, sourceHeight, downsampled,
    } = await renderGeoTiffToCanvas(image, nodataSpec, context);
    context?.assertCurrent();
    if (downsampled) message.warning?.(`GeoTIFF ${sourceWidth}×${sourceHeight} 像元已生成 ${width}×${height} 渲染预览，原始文件已保留`);
    context?.reportProgress({ stage: 'preparing', message: '正在创建栅格纹理…' });
    await context?.yieldToMain();
    const isMultiBand = samplesPerPixel >= 3;

    let pendingEntry: any = null;
    if (singleBandRaster) {
        const rasterLen = width * height;
        const rawData = new Float32Array(rasterLen);
        for (let i = 0; i < rasterLen; i++) rawData[i] = singleBandRaster[i];
        pendingEntry = {
            id: null,
            data: rawData,
            width,
            height,
            canvas: canvasImageData,
            nodataValue: nodataSpec ? nodataSpec.raw : null,
            /** 文件是否自带 alpha 波段：高程网格据此判断贴图含透明像元 */
            hasAlphaBand,
        };
    }

    // 提取地理包围盒
    let bbox: any;
    try {
        bbox = extractGeoTiffBbox(image);
    } catch {
        throw new Error(
            'GeoTIFF 缺少地理参考信息（ModelTiepoint/ModelPixelScale），无法确定影像在地图上的位置。请使用包含地理参考的 GeoTIFF。',
        );
    }

    const crs = detectCRS(image, bbox);
    if (crs === '3857') {
        bbox = await transformMercatorTo4326(bbox);
    } else if (crs !== '4326') {
        throw new Error(
            `GeoTIFF 使用未知投影坐标系（包围盒: ${bbox.west.toFixed(1)}, ${bbox.south.toFixed(1)}, ${bbox.east.toFixed(1)}, ${bbox.north.toFixed(1)}），目前仅支持 EPSG:4326 和 EPSG:3857（Web Mercator）。`,
        );
    }

    if (!isGeographicBbox(bbox)) {
        throw new Error('CRS 转换后包围盒不在地理范围内，可能为不支持的投影坐标系。');
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
        canvasImageData.toBlob((result) => {
            if (result) resolve(result);
            else reject(new Error('GeoTIFF 图像转换 Blob 失败'));
        });
    });
    const blobUrl = ownImportBlob(getViewer, URL.createObjectURL(blob));

    const rectangle = Cesium.Rectangle.fromDegrees(bbox.west, bbox.south, bbox.east, bbox.north);

    const provider = new Cesium.SingleTileImageryProvider({ url: blobUrl, rectangle });
    const layer = viewer.imageryLayers.addImageryProvider(provider);

    const id = `tif_${++nextId.current}`;
    if (pendingEntry) {
        pendingEntry.id = id;
        pendingEntry.bbox = bbox;
        rasterCache.set(id, pendingEntry);
    }

    const record = {
        id,
        name: file.name,
        type: 'tif',
        entity: layer,
        blobUrl,
        rectangle,
        samplesPerPixel,
        /** 右键「背景透明（NoData）」重算渲染所需的原始文件句柄 */
        file,
        /** 当前生效的 NoData 规格文本（null = 未掩膜） */
        nodataValue: nodataSpec ? nodataSpec.raw : null,
        /** 文件 alpha 波段号（1-based）；0 = 无 alpha */
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    viewer.camera.flyTo({ destination: rectangle, duration: 2 });

    const bandInfo = isMultiBand ? `${samplesPerPixel}波段RGB` : '单波段（可拉伸到高程）';
    const nodataInfo = nodataSpec ? `，背景值 ${nodataSpec.raw} 已透明` : '';
    const alphaInfo = hasAlphaBand ? '，文件透明通道已生效' : '';
    message.success(`GeoTIFF "${file.name}" 加载成功（${bandInfo}${nodataInfo}${alphaInfo}）`);

    return record;
}
