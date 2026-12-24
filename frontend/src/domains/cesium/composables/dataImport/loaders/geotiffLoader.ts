import { ownImportBlob, importContext } from '../cesiumImportResources';
import { parseNodataSpec, readGdalNoData } from '@common/data-import/rasterUtils';
import { confirmNonNativeCrs, isNativeCrs } from '@common/data-import/crs/crsConfirm';
import { isGeographicCrs } from '@common/data-import/crs/crsUtils';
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
    reprojectGeoTiffBboxTo4326,
    reprojectGeoTiffViaBackend,
    renderGeoTiffToCanvas,
    readPhotometricInterpretation,
} from '../geoTiffUtils';
import { isViewerAlive } from '../../../utils/viewerGuard';
import { detectDefaultRasterColorRamp } from '@common/data-import/rasterColorRamp';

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
    overrideCrs?: string;
    getCesium: () => any;
    getViewer: () => any;
    message: { success: (msg: string) => any; warning?: (msg: string) => any };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
    rasterCache: Map<string, any>;
}

export async function loadGeoTIFF({
    file,
    overrideCrs = '',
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
    let activeFile = file;
    let tiff = await fromBlob(activeFile, context?.signal);
    try {
    let image = await tiff.getImage();

    // 提取地理包围盒与源坐标系（支持任意 GeoKeys / overrideCrs；非 4326/3857 优先走后端 rasterio.warp 精确重投影）
    let bbox: any;
    try {
        bbox = extractGeoTiffBbox(image);
    } catch {
        throw new Error(
            'GeoTIFF 缺少地理参考信息（ModelTiepoint/ModelPixelScale），无法确定影像在地图上的位置。请使用包含地理参考的 GeoTIFF。',
        );
    }

    const forcedCrs = String(overrideCrs || '').trim();
    const detectedCrs = forcedCrs || detectCRS(image, bbox);
    if (!detectedCrs) {
        throw new Error(
            `GeoTIFF 缺少可识别的投影信息（包围盒: ${bbox.west.toFixed(1)}, ${bbox.south.toFixed(1)}, ${bbox.east.toFixed(1)}, ${bbox.north.toFixed(1)}），请在导入区手动指定源坐标系。`,
        );
    }

    const normalizedCrs = /^\d{3,6}$/.test(detectedCrs) ? `EPSG:${detectedCrs}` : detectedCrs;
    const isNativeCrsCode = isNativeCrs(normalizedCrs);
    let reprojectedByBackend = false;
    let datumWarning = '';
    if (!isNativeCrsCode) {
        await confirmNonNativeCrs(context, {
            code: normalizedCrs,
            datasetName: file.name,
            confidence: forcedCrs ? 'override' : 'declared',
            // 后端重投影会消耗服务端资源与配额：即使手动指定了源坐标系，也在加载遮罩中确认一次
            forceConfirm: true,
            sourceLabel: forcedCrs ? '手动指定' : 'GeoTIFF GeoKeys',
            fileSizeBytes: file.size,
        });
        context?.reportProgress({ stage: 'parsing', message: `正在重投影 GeoTIFF（${normalizedCrs} → EPSG:4326）…` });
        const warped = await reprojectGeoTiffViaBackend(file, forcedCrs || normalizedCrs, 'EPSG:4326', {
            signal: context?.signal,
        });
        if (warped.file) {
            // 旧 tiff 句柄不再使用，释放其内部数组缓冲（geotiff.close() 可能返回 false / 无返回，容错处理）
            try {
                await (tiff as any)?.close?.();
            } catch {
                /* 释放旧句柄失败不影响已取得的重投影结果 */
            }
            activeFile = warped.file;
            tiff = await fromBlob(activeFile, context?.signal);
            image = await tiff.getImage();
            bbox = extractGeoTiffBbox(image);
            reprojectedByBackend = true;
            datumWarning = warped.datumWarning;
        } else if (warped.aborted) {
            throw new Error('GeoTIFF 导入已取消');
        } else {
            // 后端重投影失败：地理坐标系可安全降级为包围盒换算（无旋转畸变）；
            // 投影坐标系按矩形拉伸会明显变形，不能静默近似，直接给出失败原因。
            const geographic = await isGeographicCrs(normalizedCrs);
            if (!geographic) {
                throw new Error(`GeoTIFF 重投影失败（${normalizedCrs} → EPSG:4326）：${warped.error}`);
            }
            message.warning?.(`后端重投影不可用，已按包围盒近似换算 ${normalizedCrs}（地理坐标系，无旋转畸变）：${warped.error}`);
        }
    }

    if (!reprojectedByBackend && normalizedCrs.toUpperCase() !== 'EPSG:4326') {
        try {
            bbox = await reprojectGeoTiffBboxTo4326(bbox, normalizedCrs);
            if (normalizedCrs.toUpperCase() !== 'EPSG:3857' && isNativeCrsCode) {
                message.warning?.(`已离线将 ${normalizedCrs} 包围盒近似变换为 WGS84（大范围投影建议连接后端以消除畸变）`);
            }
        } catch (err: any) {
            throw new Error(
                `GeoTIFF 坐标系 ${normalizedCrs} 转换失败：${err?.message || err}。`,
                { cause: err },
            );
        }
    }

    if (!isGeographicBbox(bbox)) {
        throw new Error('CRS 转换后包围盒不在地理范围内，可能为不支持或声明错误的投影坐标系。');
    }

    // 文件自带 GDAL_NODATA 时导入即生效（用户决策：导入即自动应用）；
    // 解析成规格后再下发，与右键菜单的手动输入共用同一套判据
    const gdalNodata = readGdalNoData(image);
    const nodataSpec = gdalNodata === null ? null : parseNodataSpec(gdalNodata).spec;
    // 单波段默认色带：锁眼/全色/黑白类影像默认灰度，DEM 类默认经典高程
    const rasterColorRamp = Number(image.getSamplesPerPixel?.()) === 1
        ? detectDefaultRasterColorRamp({
              name: file.name,
              photometric: readPhotometricInterpretation(image),
          })
        : null;
    const {
        canvas: canvasImageData,
        width,
        height,
        samplesPerPixel,
        singleBandRaster,
        hasAlphaBand,
        sourceWidth, sourceHeight, downsampled,
    } = await renderGeoTiffToCanvas(image, nodataSpec, context, activeFile.size, rasterColorRamp ?? 'elevation');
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

    const blob = await new Promise<Blob>((resolve, reject) => {
        canvasImageData.toBlob((result) => {
            if (result) resolve(result);
            else reject(new Error('GeoTIFF 图像转换 Blob 失败'));
        });
    });
    const blobUrl = ownImportBlob(getViewer, URL.createObjectURL(blob));
    if (!isViewerAlive(viewer)) {
        try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
        return null;
    }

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
        /** 单波段栅格当前色带 id（多波段为 null） */
        rasterColorRamp,
        /** 右键「背景透明（NoData）」与色带切换重算渲染所需的 GeoTIFF 文件句柄（若已重投影则保持与 rectangle 一致） */
        file: activeFile,
        sourceCrs: normalizedCrs,
        /** 后端重投影返回的基准转换警告（如西安 80 / 北京 54 无七参数）；无则为空串 */
        datumWarning,
        /** 当前生效的 NoData 规格文本（null = 未掩膜） */
        nodataValue: nodataSpec ? nodataSpec.raw : null,
        /** 文件 alpha 波段号（1-based）；0 = 无 alpha */
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    viewer.camera.flyTo({ destination: rectangle, duration: 2 });

    if (datumWarning) message.warning?.(datumWarning);
    const bandInfo = isMultiBand ? `${samplesPerPixel}波段RGB` : '单波段（可拉伸到高程）';
    const nodataInfo = nodataSpec ? `，背景值 ${nodataSpec.raw} 已透明` : '';
    const alphaInfo = hasAlphaBand ? '，文件透明通道已生效' : '';
    message.success(`GeoTIFF "${file.name}" 加载成功（${bandInfo}${nodataInfo}${alphaInfo}）`);

    return record;
    } finally {
        try { await (tiff as any)?.close?.(); } catch { /* ignore */ }
    }
}
