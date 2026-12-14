/**
 * 非地理参考 TIFF 兜底图层（从 useLayerDataImport 拆出）
 *
 * 无坐标参考的 TIF 无法落真实地理范围：按当前视图中心临时落图，
 * 支持单波段灰度渲染与 Worker 解码大文件；不属于受管 GeoTIFF 链路。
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
import { loadTifInWorker, isLargeFile } from '@common/data-import/tifUtils';
import {
    getBandMinMax,
    detectDataRange,
    detectAlphaBandIndex,
    parseNodataSpec,
    type NodataSpec,
} from '@common/data-import/rasterUtils';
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
        /** 传入 File 对象时，大文件走 Worker 解码路径 */
        file = null,
        importContext,
    }: Record<string, any>) {
        if (!mapInstance.value) return null;

        let width, height, bands, workerNodata;
        /** 文件自带 alpha 波段号（1-based）；null = 无可信声明，按无 alpha 处理 */
        let alphaBandIndex: number | null = null;

        // 大文件（>50MB）：用 Worker 解码，不阻塞主线程
        if (file && isLargeFile(file)) {
            reportImportProgress({
                phase: 'decoding',
                message: `正在后台解码大 TIF 文件：${name}（0%）`,
            });
            const decoded = await loadTifInWorker(file, (progress: number, phase?: string) => {
                reportImportProgress({
                    phase: phase || 'decoding',
                    message: `正在后台解码大 TIF 文件：${name}（${progress}%）`,
                });
            });
            width = (decoded as any).width;
            height = (decoded as any).height;
            bands = (decoded as any).data; // Float32Array[]
            workerNodata = (decoded as any).nodata;
            alphaBandIndex = (decoded as any).alphaBandIndex ?? null;
            if (nodataValue === null && workerNodata !== null && workerNodata !== undefined) {
                nodataValue = workerNodata;
            }
            reportImportProgress({
                phase: 'decoding',
                message: `解码完成：${name}（${(decoded as any).elapsed}ms）`,
            });
        } else {
            // 小文件：主线程直接解码，使用 Worker Pool 并行解压
            const geotiffFromBlob = await getGeotiffFromBlob();
            const pool = await getPool();
            const tiff = await geotiffFromBlob(blob);
            const image = await tiff.getImage();
            width = image.getWidth();
            height = image.getHeight();
            alphaBandIndex = detectAlphaBandIndex(image, image.getSamplesPerPixel());

            const readOpts = pool ? { pool } : {};
            const rasters = await image.readRasters(readOpts);
            bands = Array.isArray(rasters) ? rasters : [rasters];
        }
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
            nodataValue = r.nodataValue;
            singleBandStretch = { min: r.min, max: r.max };
        }
        const stretchMin = Number.isFinite(singleBandStretch?.min) ? singleBandStretch.min : null;
        const stretchMax = Number.isFinite(singleBandStretch?.max) ? singleBandStretch.max : null;

        const pixelCount = width * height;

        // NoData 规格（单值 / 多值 / 区间）用可变容器承载：改值后重绘读到的必须是新值
        const initialSpec = parseNodataSpec(nodataValue === null ? '' : nodataValue);
        const nodataState: { spec: NodataSpec | null; text: string } = {
            spec: initialSpec.error ? null : initialSpec.spec,
            text: initialSpec.error ? '' : initialSpec.spec.raw,
        };
        /**
         * 渲染预览 PNG。
         *
         * 渲染策略：
         * - 多波段（3/4 波段）且**未指定 NoData**：WebGL 着色器，原始数据直接上传 GPU；
         * - 单波段 或 指定了 NoData：CPU 循环（WebGL 路径不做值掩膜，交给 CPU 保证正确性）。
         */
        const renderPreviewBlob = async (): Promise<Blob> => {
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
                    name,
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

        const pngBlob = await renderPreviewBlob();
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
                      center[0] - (width * resolution) / 2,
                      center[1] - (height * resolution) / 2,
                      center[0] + (width * resolution) / 2,
                      center[1] + (height * resolution) / 2,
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
        const rasterSampler = createExtentRasterSampler({
            bands,
            width,
            height,
            extent,
            projection: layerProjection,
            getNodataSpec: () => nodataState.spec,
            stretchRange: isSingleBand ? singleBandStretch : null,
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
                nodataValue: nodataState.text,
                rasterBandCount: bands.length,
            },
        });
        const id = addManagedLayerRecord({
            disposeResources: () => { URL.revokeObjectURL(pngUrl); layer.getSource()?.dispose?.(); },
            name,
            type,
            sourceType,
            featureCount: 1,
            styleConfig: null,
            metadata: {
                ...(metadata || {}),
                standardTocItem,
                rasterSampler,
                rasterBandCount: bands.length,
                nodataValue: nodataState.text,
                stretchRange: isSingleBand ? singleBandStretch : null,
                sourceProjection: layerProjection,
                sourceExtent: extent,
                /** 右键「设置 NoData」入口：重绘预览图并整体替换 ImageStatic 源 */
                applyRasterNodata: async (value: string | null) => {
                    const parsed = parseNodataSpec(value ?? '');
                    if (parsed.error) {
                        throw new Error(parsed.error);
                    }
                    nodataState.spec = parsed.spec.values.length || parsed.spec.ranges.length
                        ? parsed.spec
                        : null;
                    nodataState.text = nodataState.spec ? parsed.spec.raw : '';
                    const nextBlob = await renderPreviewBlob();
                    layer.setSource(createImageSource(URL.createObjectURL(nextBlob)));
                    return { nodataValue: nodataState.text };
                },
            },
            layer,
        });

        try {
        if (fitView) {
            const fitExtent = projectExtentToMapView(extent, layerProjection) || extent;
            mapInstance.value.getView().fit(fitExtent, {
                padding: FIT_PADDING,
                duration: FIT_DURATION_SHORT,
                maxZoom: FIT_MAX_ZOOM,
            });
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
            throw error;
        }
    }
    return { createNonGeorefTiffLayer };
}
