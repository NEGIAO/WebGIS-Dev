/**
 * 非地理参考 TIFF 兜底图层（从 useLayerDataImport 拆出）
 *
 * 无坐标参考的 TIF 无法落真实地理范围：按当前视图中心临时落图，
 * 使用有界预览，原始像元通过单像素窗口查询；不属于受管 GeoTIFF 链路。
 *
 * 透明（NoData）语义：
 * - 单波段：像素值等于 NoData 或越出拉伸范围 → alpha = 0；
 * - 多波段：**所有参与显示的波段同时等于 NoData** → alpha = 0（不能用 any：
 *   纯红像素的 G/B 恰为 0，用 any 会把正常像素判成背景）；
 * - 4 波段 RGBA：第 4 波段按 alpha 直接参与合成（NoData 仍可叠加）。
 * 改 NoData 需要重绘预览图，因此波段数组与统计量都保留到图层元数据里
 * （采样器本就闭包持有 bands，这里不额外增加内存峰值）。
 */

import ImageLayer from 'ol/layer/Image';
import ImageStatic from 'ol/source/ImageStatic';
import { fromLonLat } from 'ol/proj';
import { rasterPreviewSize, readRasterPreview } from '@common/data-import/rasterPreview';
import {
    getBandMinMax,
    detectDataRange,
    detectAlphaBandIndex,
    readGdalNoData,
    parseNodataSpec,
    type NodataSpec,
} from '@common/data-import/rasterUtils';
import {
    detectDefaultRasterColorRamp,
    isValidRasterColorRampId,
    type RasterColorRampId,
} from '@common/data-import/rasterColorRamp';
import { renderBandsToCanvas } from '@common/data-import/webglRasterRenderer';
import { Z_BAND } from '@ol/layer/zIndexBands';

/** 地图 fit 动画时的边距（像素） */
const FIT_PADDING = [50, 50, 50, 50];

/** 地图 fit 动画最大缩放级别 */
const FIT_MAX_ZOOM = 18;

/** 短动画（非地理参考落图后 fit） */
const FIT_DURATION_SHORT = 700;

/**
 * 图片加载完成后回收 Blob URL
 * @param source ImageStatic 源
 * @param url 待回收的对象 URL
 */
function revokeAfterLoad(source: any, url: string) {
    const revoke = () => URL.revokeObjectURL(url);
    source.once('imageloadend', revoke);
    source.once('imageloaderror', revoke);
}

export interface NonGeorefTiffDeps {
    mapInstance: { value: any };
    reportImportProgress: (state?: any) => void;
    /** 图层树登记与标准化项 */
    addManagedLayerRecord: (record: any) => void;
    buildStandardLayerItem: (args: any) => any;
    /** rasterSamplers 提供的源/池获取器与采样工具 */
    getGeotiffFromBlob: (...args: any[]) => Promise<any>;
    getPool: () => Promise<any>;
    createExtentRasterSampler: (...args: any[]) => any;
    createRasterSampler: (...args: any[]) => any;
    buildRgbaFromBands: (...args: any[]) => any;
    projectExtentToMapView: (...args: any[]) => any;
    initialView: any;
    message: any;
}

/**
 * 创建非地理参考 TIFF 图层构造函数
 * @param deps 依赖注入（见 NonGeorefTiffDeps）
 * @returns createNonGeorefTiffLayer
 */
export function createNonGeorefTiffLayerFactory({
    mapInstance,
    message,
    initialView,
    reportImportProgress,
    addManagedLayerRecord,
    buildStandardLayerItem,
    getGeotiffFromBlob,
    getPool,
    createExtentRasterSampler,
    createRasterSampler,
    buildRgbaFromBands,
    projectExtentToMapView,
}: NonGeorefTiffDeps) {
    async function createNonGeorefTiffLayer({
        blob,
        name,
        type,
        sourceType,
        fitView = false,
        imageExtent = null,
        projection = null,
        alertMessage = '该 TIF 未检测到坐标参考，已按当前视图中心临时加载。',
        metadata = { noGeorefFallback: true },
        nodataValue = null,
        stretchRange = null,
        packet = null,
        maxPreviewSide = null,
        maxPreviewPixels = null,
        transferFile = null,
        transferData = null,
        transferUrl = null,
        datumWarning = '',
        /** 传入 File 对象时，大文件走 Worker 解码路径 */
        file = null,
        importContext,
    }: Record<string, any>) {
        if (!mapInstance.value) return null;
        importContext?.assertCurrent();
        const sourceBlob = blob || file;
        if (!sourceBlob) throw new Error('缺少栅格源文件');
        /** 文件自带 alpha 波段号（1-based）；null = 无可信声明，按无 alpha 处理 */
        let alphaBandIndex: number | null = null;
        const geotiffFromBlob = await getGeotiffFromBlob();
        const pool = await getPool();
        let tiff: any = await geotiffFromBlob(sourceBlob);
        let tiffAdopted = false;
        const closeTiff = async () => {
            const target = tiff;
            tiff = null;
            try {
                await target?.close?.();
            } catch {
                /* ignore */
            }
        };
        importContext?.defer(() => {
            if (!tiffAdopted) void closeTiff();
        });
        const image = await tiff.getImage();
        importContext?.assertCurrent();
        const sourceWidth = image.getWidth();
        const sourceHeight = image.getHeight();
        const sourceBandCount = image.getSamplesPerPixel();
        const previewLimits =
            maxPreviewSide || maxPreviewPixels
                ? {
                      ...(maxPreviewSide ? { maxSide: maxPreviewSide } : {}),
                      ...(maxPreviewPixels ? { maxPixels: maxPreviewPixels } : {}),
                  }
                : undefined;
        const { width, height } = rasterPreviewSize(sourceWidth, sourceHeight, previewLimits);
        const downsampled = width !== sourceWidth || height !== sourceHeight;
        if (nodataValue === null) nodataValue = readGdalNoData(image);
        alphaBandIndex = detectAlphaBandIndex(image, sourceBandCount);
        reportImportProgress({ phase: 'decoding', message: `正在生成栅格预览：${name}` });
        const previewOptions = { ...(pool ? { pool } : {}), ...(sourceBandCount > 4 ? { samples: [0, 1, 2] } : {}) };
        const rasters = await readRasterPreview(image, previewOptions, width, height, importContext, false, Number((sourceBlob as any).size) || undefined);
        importContext?.assertCurrent();
        const bands = Array.isArray(rasters) ? rasters : [rasters];
        const bandStats = bands.slice(0, 3).map(getBandMinMax);
        // alpha 波段由 ExtraSamples 判据确定（4 波段 RGBA 或 2 波段 LA），不按波段数猜
        const alphaStats =
            alphaBandIndex !== null && bands[alphaBandIndex - 1]
                ? getBandMinMax(bands[alphaBandIndex - 1])
                : null;
        const isSingleBand = bands.length === 1;
        let singleBandStretch: any = null;
        if (stretchRange && Number.isFinite(stretchRange.min) && Number.isFinite(stretchRange.max)) {
            singleBandStretch = stretchRange;
        } else if (isSingleBand) {
            const r = detectDataRange(bands[0], { nodataValue });
            if (!downsampled) nodataValue = r.nodataValue;
            singleBandStretch = { min: r.min, max: r.max, estimated: downsampled };
        }
        const stretchMin = !downsampled && Number.isFinite(singleBandStretch?.min) ? singleBandStretch.min : null;
        const stretchMax = !downsampled && Number.isFinite(singleBandStretch?.max) ? singleBandStretch.max : null;

        const pixelCount = width * height;

        // NoData 规格（单值 / 多值 / 区间）用可变容器承载：改值后重绘读到的必须是新值
        const initialSpec = parseNodataSpec(nodataValue === null ? '' : nodataValue);
        const nodataState: { spec: NodataSpec | null; text: string } = {
            spec: initialSpec.error ? null : initialSpec.spec,
            text: initialSpec.error ? '' : initialSpec.spec.raw,
        };
        let photometric: number | null = null;
        try {
            const rawPhoto = image?.fileDirectory?.getValue?.('PhotometricInterpretation');
            if (typeof rawPhoto === 'number' || (typeof rawPhoto === 'string' && rawPhoto.trim() !== '')) {
                const value = Number(rawPhoto);
                if (Number.isFinite(value)) photometric = value;
            }
        } catch {
            photometric = null;
        }
        const colorRampState: { value: RasterColorRampId } = {
            value: isSingleBand
                ? detectDefaultRasterColorRamp({ name, photometric })
                : 'elevation',
        };
        /**
         * 渲染预览 PNG。
         *
         * 渲染策略：
         * - 多波段（3/4 波段）且**未指定 NoData**：WebGL 着色器，原始数据直接上传 GPU；
         * - 单波段 或 指定了 NoData：CPU 循环（WebGL 路径不做值掩膜，交给 CPU 保证正确性）。
         */
        const renderPreviewBlob = async (signal?: AbortSignal): Promise<Blob> => {
            signal?.throwIfAborted();
            const activeSpec = nodataState.spec;
            let canvas: HTMLCanvasElement | null = null;

            if (!isSingleBand && bands.length >= 3 && activeSpec === null) {
                canvas = renderBandsToCanvas({
                    bands,
                    width,
                    height,
                    bandStats,
                    alphaStats,
                });
            }

            if (!canvas) {
                const rgba = await buildRgbaFromBands({
                    bands,
                    pixelCount,
                    isSingleBand,
                    singleBandStretch,
                    stretchMin,
                    stretchMax,
                    nodataSpec: activeSpec,
                    bandStats,
                    alphaStats,
                    alphaBandIndex,
                    colorRamp: colorRampState.value,
                    name,
                    signal,
                });

                canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) throw new Error('无法创建画布渲染上下文');
                ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
            }

            const out = await new Promise<Blob>((resolve, reject) => {
                canvas!.toBlob((value: Blob | null) => {
                    if (value) resolve(value);
                    else reject(new Error('无法生成影像预览'));
                }, 'image/png');
            });
            canvas.width = 0;
            canvas.height = 0;
            return out;
        };

        const pngBlob = await renderPreviewBlob(importContext?.signal);
        importContext?.assertCurrent();
        if (!pngBlob) {
            throw new Error('无法生成影像预览 Blob');
        }
        const pngUrl = URL.createObjectURL(pngBlob);
        importContext?.defer(() => URL.revokeObjectURL(pngUrl));

        const view = mapInstance.value.getView();
        const layerProjection = projection || view.getProjection();
        const center = view.getCenter() || fromLonLat(initialView.center);
        const resolution = view.getResolution() || 1;
        const extent =
            imageExtent && imageExtent.every((v: number) => Number.isFinite(v))
                ? imageExtent
                : [
                      center[0] - (sourceWidth * resolution) / 2,
                      center[1] - (sourceHeight * resolution) / 2,
                      center[0] + (sourceWidth * resolution) / 2,
                      center[1] + (sourceHeight * resolution) / 2,
                  ];

        /**
         * 构造 ImageStatic 源。
         *
         * 为什么不用 `source.setUrl()`：OL 的 `ImageStatic` 没有暴露 setUrl
         * （只有 getUrl），刷新预览图必须整体换源。
         */
        const createImageSource = (objectUrl: string) => {
            const src = new ImageStatic({
                url: objectUrl,
                imageExtent: extent,
                projection: layerProjection,
            });
            revokeAfterLoad(src, objectUrl);
            return src;
        };
        const imageSource = createImageSource(pngUrl);

        const layer = new ImageLayer({
            source: imageSource,
            zIndex: Z_BAND.DATA,
            properties: { name },
        });

        const ownerMap = mapInstance.value;
        importContext?.defer(() => { ownerMap?.removeLayer(layer); layer.dispose?.(); });
        importContext?.assertCurrent();
        try {
        ownerMap.addLayer(layer);
        const rasterSampler = downsampled || sourceBandCount > 4 ? createRasterSampler({
            width: sourceWidth,
            height: sourceHeight,
            extent,
            projection: layerProjection,
            getNodataSpec: () => nodataState.spec,
            alphaBandIndex,
            readPixelValues: async (px: number, py: number) => {
                const pixel = await image.readRasters({ window: [px, py, px + 1, py + 1], ...(pool ? { pool } : {}) });
                return (Array.isArray(pixel) ? pixel : [pixel]).map((band: any) => band[0]);
            },
        }) : createExtentRasterSampler({
            bands, width, height,
            extent,
            projection: layerProjection,
            getNodataSpec: () => nodataState.spec,
            stretchRange: isSingleBand ? singleBandStretch : null,
            alphaBandIndex,
        });
        const standardTocItem = buildStandardLayerItem({
            name,
            layerType: type || 'tif',
            sourceType,
            featureCount: 1,
            packet,
            metadata: {
                sourceProjection: layerProjection,
                sourceExtent: extent,
                sourceWidth, sourceHeight, previewWidth: width, previewHeight: height,
                nodataValue: nodataState.text,
                rasterBandCount: sourceBandCount,
                rasterColorRamp: isSingleBand ? colorRampState.value : null,
                canExportTif: Boolean(transferFile || file || transferData || transferUrl || blob),
            },
        });
        let activePngUrl = pngUrl;
        let redrawSeq = 0;
        let disposed = false;
        const redrawPreview = async () => {
            const seq = ++redrawSeq;
            const nextBlob = await renderPreviewBlob();
            if (disposed || seq !== redrawSeq) return;
            const nextUrl = URL.createObjectURL(nextBlob);
            if (disposed || seq !== redrawSeq) {
                URL.revokeObjectURL(nextUrl);
                return;
            }
            const prevUrl = activePngUrl;
            const prevSource = layer.getSource?.();
            activePngUrl = nextUrl;
            const nextSource = createImageSource(nextUrl);
            layer.setSource(nextSource);
            if (prevSource && prevSource !== nextSource) {
                prevSource.dispose?.();
            }
            if (prevUrl && prevUrl !== nextUrl) {
                URL.revokeObjectURL(prevUrl);
            }
        };
        const id = addManagedLayerRecord({
            disposeResources: () => {
                disposed = true;
                redrawSeq += 1;
                if (activePngUrl) {
                    URL.revokeObjectURL(activePngUrl);
                    activePngUrl = '';
                }
                layer.getSource?.()?.dispose?.();
                void closeTiff();
            },
            name,
            type,
            sourceType,
            featureCount: 1,
            styleConfig: null,
            metadata: {
                ...(metadata || {}),
                sourceWidth, sourceHeight, previewWidth: width, previewHeight: height,
                standardTocItem,
                rasterSampler,
                rasterBandCount: sourceBandCount,
                rasterColorRamp: isSingleBand ? colorRampState.value : null,
                nodataValue: nodataState.text,
                stretchRange: isSingleBand ? singleBandStretch : null,
                sourceProjection: layerProjection,
                sourceExtent: extent,
                transferFile: transferFile || file || null,
                transferData: transferData || null,
                transferBlob: blob instanceof Blob ? blob : null,
                transferUrl: transferUrl || null,
                datumWarning: datumWarning || '',
                /** 右键「设置 NoData」入口：重绘预览图并整体替换 ImageStatic 源 */
                applyRasterNodata: async (value: string | null) => {
                    const parsed = parseNodataSpec(value ?? '');
                    if (parsed.error) {
                        throw new Error(parsed.error);
                    }
                    const prevSpec = nodataState.spec;
                    const prevText = nodataState.text;
                    nodataState.spec = parsed.spec.values.length || parsed.spec.ranges.length
                        ? parsed.spec
                        : null;
                    nodataState.text = nodataState.spec ? parsed.spec.raw : '';
                    try {
                        await redrawPreview();
                    } catch (error) {
                        nodataState.spec = prevSpec;
                        nodataState.text = prevText;
                        throw error;
                    }
                    return { nodataValue: nodataState.text };
                },
                /** 单波段色带切换入口：重绘预览图并整体替换 ImageStatic 源 */
                applyRasterColorRamp: isSingleBand
                    ? async (rampId: string) => {
                          if (!isValidRasterColorRampId(rampId)) {
                              throw new Error(`不支持的色带：${rampId}`);
                          }
                          const prevRamp = colorRampState.value;
                          colorRampState.value = rampId;
                          try {
                              await redrawPreview();
                          } catch (error) {
                              colorRampState.value = prevRamp;
                              throw error;
                          }
                          return { colorRamp: colorRampState.value };
                      }
                    : undefined,
            },
            layer,
        });
        tiffAdopted = true;

        try {
        if (fitView) {
            const fitExtent = projectExtentToMapView(extent, layerProjection) || extent;
            mapInstance.value.getView().fit(fitExtent, {
                padding: FIT_PADDING,
                duration: FIT_DURATION_SHORT,
                maxZoom: FIT_MAX_ZOOM,
            });
        }

        if (datumWarning) {
            message.warning(datumWarning, { duration: 6000 });
        }
        if (alertMessage) {
            message.warning(alertMessage, { duration: 5200 });
        }
        } catch (viewError) { if (importContext) importContext.warning(viewError); else message.warning('图层已加载，视图定位失败'); }
        return id;
        } catch (error) {
            ownerMap?.removeLayer(layer);
            layer.dispose?.();
            URL.revokeObjectURL(pngUrl);
            await closeTiff();
            throw error;
        }
    }
    return { createNonGeorefTiffLayer };
}
