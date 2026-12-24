/**
 * geoTiffUtils.js
 * GeoTIFF 解析、投影、色带渲染等纯工具函数
 *
 * 从 useCesiumDataImport.js 中提取的顶层辅助函数，不依赖 Vue 或 Cesium 实例。
 */

import {
    nodataSpecMatches,
    nodataSpecMatchesAll,
    type NodataSpec,
} from '@common/data-import/rasterUtils';
import { ensureProjectionAvailable } from '@common/data-import/crs/crsUtils';
// 深导入轻量 client：`@/api/backend` 聚合桶会连带全部 API 模块进入 chunk
import backendAPI from '@/api/backend/client';
import type { ImportContext } from '@common/data-import/pipeline';
import { rasterPreviewSize, readRasterPreview } from './rasterPreview';
import { sampleRasterRampRgb } from '@common/data-import/rasterColorRamp';

// ── 懒加载缓存 ──────────────────────────────────────────
let proj4Cache: any = null;
let geotiffCache: any = null;

/**
 * 懒加载 geotiff.js 解析库
 * @returns {Promise<{ fromArrayBuffer: Function }>}
 */
export async function ensureGeoTIFF() {
    if (geotiffCache) return geotiffCache;
    const GeoTIFF = await import('geotiff');
    geotiffCache = { fromArrayBuffer: GeoTIFF.fromArrayBuffer, fromBlob: GeoTIFF.fromBlob };
    return geotiffCache;
}

/**
 * 从 GeoTIFF 的 model tiepoint + pixel scale 计算地理包围盒（度）
 *
 * 使用 geotiff.js 自带的 getOrigin/getResolution 同步 API，
 * 它们内部正确地处理了 ModelTiepoint、ModelPixelScale 和 ModelTransformation，
 * 以及 Y 分辨率的正负符号。
 *
 * @param {import('geotiff').GeoTIFFImage} image
 * @returns {{ west: number, south: number, east: number, north: number }}
 * @throws {Error} GeoTIFF 缺少地理参考信息
 */
export function extractGeoTiffBbox(image: any) {
    // getOrigin()/getResolution() 抛出 Error 表示无地理参考
    const origin = image.getOrigin();           // [x, y, z] 左上角模型坐标
    const resolution = image.getResolution();   // [resX, resY, resZ]（resY 已取反处理）
    const w = image.getWidth();
    const h = image.getHeight();

    const xMin = origin[0];
    const xMax = origin[0] + w * resolution[0];
    const yMin = origin[1];
    const yMax = origin[1] + h * resolution[1];

    return {
        west: Math.min(xMin, xMax),
        east: Math.max(xMin, xMax),
        south: Math.min(yMin, yMax),
        north: Math.max(yMin, yMax),
    };
}

/**
 * 判断包围盒数值是否为地理坐标（度）
 * @param {{ west:number, south:number, east:number, north:number }} bbox
 * @returns {boolean}
 */
export function isGeographicBbox(bbox: any) {
    return (
        bbox.west >= -180 && bbox.east <= 180 &&
        bbox.south >= -90 && bbox.north <= 90 &&
        bbox.west < bbox.east && bbox.south < bbox.north
    );
}

/**
 * 经典高程色带颜色停点（从低到高）
 * 每项：{ pos: 0-1, r, g, b }
 */
export const ELEVATION_RAMP = [
    { pos: 0.00, r: 0x1a, g: 0x52, b: 0x2e }, // 深绿
    { pos: 0.12, r: 0x4b, g: 0x9e, b: 0x3e }, // 绿
    { pos: 0.25, r: 0x7f, g: 0xbc, b: 0x40 }, // 亮绿
    { pos: 0.35, r: 0xa8, g: 0xc8, b: 0x4b }, // 黄绿
    { pos: 0.45, r: 0xd4, g: 0xc8, b: 0x4a }, // 黄
    { pos: 0.55, r: 0xd4, g: 0x9c, b: 0x3a }, // 橙
    { pos: 0.65, r: 0xc2, g: 0x7a, b: 0x38 }, // 浅棕
    { pos: 0.75, r: 0x9c, g: 0x5c, b: 0x2e }, // 棕
    { pos: 0.84, r: 0x8c, g: 0x68, b: 0x54 }, // 粉棕
    { pos: 0.92, r: 0xc8, g: 0xbe, b: 0xb4 }, // 浅灰
    { pos: 1.00, r: 0xfa, g: 0xf5, b: 0xef }, // 近白
];

/**
 * 在色带中查找 t 对应的 RGBA 颜色（线性插值）
 * @param {number} t - 归一化值 [0, 1]
 * @param {{ r:number, g:number, b:number }} out - 输出对象
 */
export function rampLookup(t: any, out: { r: number; g: number; b: number }) {
    // 钳位
    if (t <= 0) { out.r = ELEVATION_RAMP[0].r; out.g = ELEVATION_RAMP[0].g; out.b = ELEVATION_RAMP[0].b; return; }
    if (t >= 1) { out.r = ELEVATION_RAMP[ELEVATION_RAMP.length - 1].r; out.g = ELEVATION_RAMP[ELEVATION_RAMP.length - 1].g; out.b = ELEVATION_RAMP[ELEVATION_RAMP.length - 1].b; return; }

    // 二分查找所在区间
    let lo = 0;
    let hi = ELEVATION_RAMP.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t < ELEVATION_RAMP[mid].pos) hi = mid;
        else lo = mid;
    }

    const a = ELEVATION_RAMP[lo];
    const b = ELEVATION_RAMP[hi];
    const f = (t - a.pos) / (b.pos - a.pos);
    out.r = Math.round(a.r + (b.r - a.r) * f);
    out.g = Math.round(a.g + (b.g - a.g) * f);
    out.b = Math.round(a.b + (b.b - a.b) * f);
}

/**
 * 交错样本中「所有参与判定的波段都命中 NoData 规格」才判为背景。
 *
 * 与二维侧同口径：规格支持单值 / 多值 / 区间，且必须用 `all`（用 `any` 会把
 * 纯红像素这类「只有部分波段为 0」的像元整片吃掉）。
 */
function isAllSamplesNoData(
    raw: any,
    offset: number,
    bandCount: number,
    nodataSpec: NodataSpec | null,
): boolean {
    if (!nodataSpec) return false;
    const values: number[] = [];
    for (let band = 0; band < bandCount; band += 1) values.push(raw[offset + band]);
    return nodataSpecMatchesAll(nodataSpec, values);
}

/**
 * 读取文件自带的 alpha 波段下标（0-based），没有则返回 -1
 *
 * 判据与二维侧一致：TIFF 的 `ExtraSamples` 含 1（预乘）或 2（非预乘），
 * 且波段数是 4（RGBA）或 2（LA）——其它波段数的附加样本不一定是整幅不透明度。
 * 坐标回注（/api/georef/restore）写出的 RGBA GeoTIFF 正是这种布局。
 *
 * @param {import('geotiff').GeoTIFFImage} image
 * @returns {number} alpha 样本下标；文件无 alpha 波段时返回 -1
 */
export function readAlphaBandIndex(image: any): number {
    const samplesPerPixel = Number(image?.getSamplesPerPixel?.()) || 1;
    if (samplesPerPixel !== 4 && samplesPerPixel !== 2) return -1;
    let extraSamples: any;
    try {
        extraSamples = image?.fileDirectory?.getValue?.('ExtraSamples');
    } catch {
        return -1;
    }
    if (!extraSamples?.length) return -1;
    const values = Array.from(extraSamples as ArrayLike<number>).map((v) => Number(v));
    return values.some((v) => v === 1 || v === 2) ? samplesPerPixel - 1 : -1;
}

/**
 * 读取光度解释（PhotometricInterpretation），读不到时返回 null
 *
 * geotiff.js 的 fileDirectory 字段是延迟解析的，直接取属性恒为 undefined，
 * 必须走 getValue —— 否则「调色板 / CMYK / YCbCr 需要 readRGB 转换」这条分支永不命中。
 *
 * @param {import('geotiff').GeoTIFFImage} image
 * @returns {number|null}
 */
export function readPhotometricInterpretation(image: any): number | null {
    let raw: any;
    try {
        raw = image?.fileDirectory?.getValue?.('PhotometricInterpretation');
    } catch {
        return null;
    }
    if (raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
}

/**
 * 将单波段 TypedArray 渲染为 RGBA ImageData（经典高程色带）
 * 自动拉伸栅格值到 [0, 1] 后映射到色带
 *
 * @param {TypedArray} raster - 原始栅格数据
 * @param {number} width
 * @param {number} height
 * @param {ImageData} imageData
 * @param {{ min?: number, max?: number }} [range] - 可选的显式拉伸范围
 * @param {Object|null} [nodataSpec] - NoData 规格：命中的像元输出全透明，且不参与拉伸统计
 * @param {string} [colorRamp] - 色带 id（见 rasterColorRamp），默认经典高程
 */
export function renderSingleBandToImageData(
    raster: any,
    width: number,
    height: number,
    imageData: any,
    range?: { min?: number; max?: number },
    nodataSpec: NodataSpec | null = null,
    colorRamp: string = 'elevation',
) {
    let min = range?.min ?? Infinity;
    let max = range?.max ?? -Infinity;
    const len = Math.min(raster.length, width * height);
    const hasNodata = Boolean(nodataSpec?.values?.length || nodataSpec?.ranges?.length);

    // 未指定范围时自动计算；背景像元必须排除，否则大面积背景会把有效值的色带压扁
    if (range?.min === undefined) {
        for (let i = 0; i < len; i++) {
            const v = raster[i];
            if (!Number.isFinite(v)) continue;
            if (hasNodata && nodataSpecMatches(nodataSpec, v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
        }
    }
    // 整幅都是背景（或全是 NaN）时没有任何有效值，退回单位范围避免色带除零
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        min = 0;
        max = 1;
    }

    const rangeVal = max - min || 1;
    const color = { r: 0, g: 0, b: 0 };

    for (let i = 0; i < len; i++) {
        const idx = i * 4;
        const v = raster[i];
        if (hasNodata && nodataSpecMatches(nodataSpec, v)) {
            imageData.data[idx + 3] = 0;
            continue;
        }
        const t = (v - min) / rangeVal;
        sampleRasterRampRgb(colorRamp, t, color);
        imageData.data[idx] = color.r;
        imageData.data[idx + 1] = color.g;
        imageData.data[idx + 2] = color.b;
        imageData.data[idx + 3] = 255;
    }
}

/**
 * 将 RGB 交错数组渲染为 RGBA ImageData
 * @param {Uint8Array} rgbData - readRGB() 返回的交错 Uint8Array
 * @param {number} width
 * @param {number} height
 * @param {ImageData} imageData
 */
export function renderRGBToImageData(rgbData: any, width: number, height: number, imageData: any) {
    const len = Math.min(Math.floor(rgbData.length / 3), width * height);
    for (let i = 0; i < len; i++) {
        const idx = i * 4;
        const srcIdx = i * 3;
        imageData.data[idx] = rgbData[srcIdx];
        imageData.data[idx + 1] = rgbData[srcIdx + 1];
        imageData.data[idx + 2] = rgbData[srcIdx + 2];
        imageData.data[idx + 3] = 255;
    }
}

/**
 * 原始交错样本 → RGBA：颜色取前 3 个样本，alpha 由 alpha 波段或 NoData 掩膜决定
 *
 * 仅用于 PhotometricInterpretation = RGB（或未声明）的影像——此时样本值即显示值，
 * ImageData 的 Uint8ClampedArray 会自动钳位到 0~255。
 *
 * @param {TypedArray} raw - readRasters({ interleave: true }) 的结果
 * @param {number} samplesPerPixel - 每像元样本数
 * @param {number} width
 * @param {number} height
 * @param {ImageData} imageData
 * @param {Object|null} [nodataSpec] - NoData 规格；所有数据波段都命中时输出全透明
 * @param {number} [alphaBandIndex] - alpha 样本下标（-1 = 不接文件 alpha）
 * @param {number} [nodataBandCount] - 参与 NoData 判定的数据波段数；缺省按 alphaBandIndex 推导，
 *        忽略 alpha 时须显式传入，避免把第 4 波段重新算进「全部波段都等于」的比较
 */
export function renderRawInterleavedToImageData(
    raw: any,
    samplesPerPixel: number,
    width: number,
    height: number,
    imageData: any,
    nodataSpec: NodataSpec | null = null,
    alphaBandIndex = -1,
    nodataBandCount?: number,
) {
    const spp = Math.max(1, Number(samplesPerPixel) || 1);
    // alpha 波段不是数据波段，不参与「全部波段都等于 NoData」的判定
    const dataBandCount = Number.isFinite(Number(nodataBandCount))
        ? Math.max(1, Math.min(Number(nodataBandCount), spp))
        : alphaBandIndex >= 0
          ? Math.max(1, spp - 1)
          : spp;
    const len = Math.min(Math.floor(raw.length / spp), width * height);
    const hasNodata = Boolean(nodataSpec?.values?.length || nodataSpec?.ranges?.length);

    for (let i = 0; i < len; i++) {
        const src = i * spp;
        const idx = i * 4;
        imageData.data[idx] = raw[src];
        imageData.data[idx + 1] = dataBandCount > 1 ? raw[src + 1] : raw[src];
        imageData.data[idx + 2] = dataBandCount > 2 ? raw[src + 2] : raw[src];
        let alpha = alphaBandIndex >= 0 ? raw[src + alphaBandIndex] : 255;
        if (hasNodata && isAllSamplesNoData(raw, src, dataBandCount, nodataSpec)) alpha = 0;
        imageData.data[idx + 3] = alpha;
    }
}

/**
 * 只改 alpha：把文件自带的 alpha 波段写进 ImageData
 *
 * 颜色已由色带 / readRGB() 写入，alpha 波段必须单独接回，
 * 否则坐标回注写出的透明背景会在三维里退化成实心色块。
 *
 * @param {TypedArray} raw - readRasters({ interleave: true }) 的结果
 * @param {number} samplesPerPixel
 * @param {number} alphaBandIndex - alpha 样本下标（-1 时直接返回）
 * @param {number} width
 * @param {number} height
 * @param {ImageData} imageData
 */
export function applyAlphaBandToImageData(
    raw: any,
    samplesPerPixel: number,
    alphaBandIndex: number,
    width: number,
    height: number,
    imageData: any,
) {
    if (alphaBandIndex < 0) return;
    const spp = Math.max(1, Number(samplesPerPixel) || 1);
    const len = Math.min(Math.floor(raw.length / spp), width * height);
    for (let i = 0; i < len; i++) {
        imageData.data[i * 4 + 3] = raw[i * spp + alphaBandIndex];
    }
}

/**
 * 只改 alpha：把「所有参与判定的波段都等于 NoData」的像元置为全透明
 *
 * 颜色已由 readRGB() 写入（调色板 / CMYK / YCbCr 等非 RGB 光度解释需要它做转换），
 * 但值掩膜必须基于**原始样本**，故单独读一次原始栅格。
 *
 * @param {TypedArray} raw - readRasters({ interleave: true }) 的结果
 * @param {number} samplesPerPixel
 * @param {number} width
 * @param {number} height
 * @param {ImageData} imageData
 * @param {Object|null} nodataSpec - NoData 规格
 * @param {number} [bandCount] - 参与判定的波段数（默认全部样本；alpha 波段须排除）
 */
export function applyNoDataMaskToImageData(
    raw: any,
    samplesPerPixel: number,
    width: number,
    height: number,
    imageData: any,
    nodataSpec: NodataSpec | null,
    bandCount: number = samplesPerPixel,
) {
    if (!nodataSpec?.values?.length && !nodataSpec?.ranges?.length) return;
    const spp = Math.max(1, Number(samplesPerPixel) || 1);
    const compareCount = Math.max(1, Math.min(Number(bandCount) || spp, spp));
    const len = Math.min(Math.floor(raw.length / spp), width * height);
    for (let i = 0; i < len; i++) {
        if (isAllSamplesNoData(raw, i * spp, compareCount, nodataSpec)) {
            imageData.data[i * 4 + 3] = 0;
        }
    }
}

/**
 * 把 GeoTIFF 影像渲染成 canvas（单波段高程色带 / 多波段 RGB），可选 NoData 透明
 *
 * 导入与右键改值共用同一入口，保证两条链路的渲染口径完全一致。
 * 文件自带 alpha 波段（坐标回注写出的 RGBA）时，alpha 直接取自该波段，
 * 透明背景在三维里不会退化成实心色块。
 *
 * @param {import('geotiff').GeoTIFFImage} image
 * @param {Object|null} [nodataSpec] - NoData 规格；null 表示不掩膜
 * @returns {Promise<{ canvas: HTMLCanvasElement, width: number, height: number, samplesPerPixel: number, singleBandRaster: any, hasAlphaBand: boolean }>}
 *          singleBandRaster 仅单波段与 2 波段 LA 时返回（拉伸到高程需要原始值），3 波段及以上为 null；
 *          hasAlphaBand 反映文件真实标签（决定 alpha 是否参与合成）
 */
export async function renderGeoTiffToCanvas(
    image: any,
    nodataSpec: NodataSpec | null = null,
    context?: ImportContext,
    fileSizeBytes?: number,
    colorRamp: string = 'elevation',
) {
    const sourceWidth = image.getWidth(); const sourceHeight = image.getHeight();
    const { width, height } = rasterPreviewSize(sourceWidth, sourceHeight);
    const readRasters = (options: any) => readRasterPreview(image, options, width, height, context, false, fileSizeBytes);
    const readRGB = (options: any) => readRasterPreview(image, options, width, height, context, true, fileSizeBytes);
    const samplesPerPixel = Number(image.getSamplesPerPixel()) || 1;
    const fileAlphaBandIndex = readAlphaBandIndex(image);
    // 有 alpha 波段就自动接回，不再提供「忽略」开关（与二维侧同口径）
    const alphaBandIndex = fileAlphaBandIndex;
    /** 参与 NoData 判定的波段数：alpha 波段不是数据波段，忽略显示时也必须排除 */
    const nodataBandCount =
        fileAlphaBandIndex >= 0 ? Math.max(1, samplesPerPixel - 1) : samplesPerPixel;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D Canvas 上下文');
    const imageData = ctx.createImageData(width, height);

    let singleBandRaster: any = null;

    /** 2 波段 LA（灰度 + alpha）：样本值即显示值，套高程色带会把影像染成地形色 */
    const isGrayAlpha = samplesPerPixel === 2 && fileAlphaBandIndex >= 0;

    if (samplesPerPixel >= 3) {
        // Preview only RGB plus an explicitly tagged alpha band. Reading all multispectral bands
        // multiplies preview memory; NoData here compares the displayed data bands only.
        const displaySamples = [0, 1, 2];
        if (alphaBandIndex >= 0 && !displaySamples.includes(alphaBandIndex)) displaySamples.push(alphaBandIndex);
        const displayAlphaIndex = displaySamples.indexOf(alphaBandIndex);
        const displayDataBands = 3;
        // 光度解释为 RGB（2）或未声明时样本值即显示值，单次读取即可同时出颜色与掩膜
        const photometric = readPhotometricInterpretation(image);
        const rawIsDisplay = photometric === null || photometric === 2;
        if (rawIsDisplay) {
            const raw = await readRasters({ interleave: true, samples: displaySamples });
            renderRawInterleavedToImageData(
                raw, displaySamples.length, width, height, imageData, nodataSpec,
                displayAlphaIndex, displayDataBands,
            );
        } else {
            const rgb = await readRGB({ interleave: true });
            renderRGBToImageData(rgb, width, height, imageData);
            if (nodataSpec || alphaBandIndex >= 0) {
                const raw = await readRasters({ interleave: true, samples: displaySamples });
                applyAlphaBandToImageData(raw, displaySamples.length, displayAlphaIndex, width, height, imageData);
                applyNoDataMaskToImageData(
                    raw, displaySamples.length, width, height, imageData, nodataSpec, displayDataBands,
                );
            }
        }
    } else if (isGrayAlpha) {
        const raw = await readRasters({ interleave: true });
        renderRawInterleavedToImageData(
            raw, samplesPerPixel, width, height, imageData, nodataSpec,
            alphaBandIndex, nodataBandCount,
        );
        // 灰度波段仍单独缓存，「拉伸到高程」沿用单波段口径
        const pixelCount = Math.min(width * height, Math.floor(raw.length / samplesPerPixel));
        singleBandRaster = new Float32Array(pixelCount);
        for (let i = 0; i < pixelCount; i += 1) singleBandRaster[i] = raw[i * samplesPerPixel];
    } else {
        const rasters = await readRasters({ samples: [0] });
        singleBandRaster = rasters[0];
        renderSingleBandToImageData(singleBandRaster, width, height, imageData, undefined, nodataSpec, colorRamp);
    }

    ctx.putImageData(imageData, 0, 0);
    return {
        canvas,
        width,
        height,
        samplesPerPixel,
        singleBandRaster,
        hasAlphaBand: fileAlphaBandIndex >= 0,
        sourceWidth, sourceHeight,
        downsampled: width !== sourceWidth || height !== sourceHeight,
    };
}

/**
 * 懒加载 proj4 重投影库
 * @returns {Promise<Function>} proj4 函数
 */
export async function ensureProj4() {
    if (proj4Cache) return proj4Cache;
    const proj4 = await import('proj4');
    // 注册 3857 → 4326 转换（proj4 内置支持）
    proj4Cache = proj4.default;
    return proj4Cache;
}

/** 3857 坐标范围（Web Mercator 有效范围） */
export const MERCATOR_BOUNDS = {
    min: -20037508.34,
    max: 20037508.34,
};

/**
 * 判断包围盒数值是否为 Web Mercator（3857）范围
 * @param {{ west:number, south:number, east:number, north:number }} bbox
 * @returns {boolean}
 */
export function isMercatorBbox(bbox: any) {
    const { min, max } = MERCATOR_BOUNDS;
    return (
        bbox.west >= min && bbox.east <= max &&
        bbox.south >= min && bbox.north <= max &&
        bbox.west < bbox.east && bbox.south < bbox.north
    );
}

/**
 * 检测 GeoTIFF 的 CRS，返回规范化 EPSG 编码或 null。
 * 优先级：ProjectedCSTypeGeoKey（900913 归一为 EPSG:3857）> GeographicTypeGeoKey > 坐标范围推断。
 */
export function detectCRS(image: any, bbox: { west: number; south: number; east: number; north: number }): string | null {
    const geoKeys = image.getGeoKeys?.();
    if (geoKeys) {
        const projKey = Number(geoKeys.ProjectedCSTypeGeoKey);
        // 32767 = user-defined：投影类型未声明，不能落到 GeographicTypeGeoKey 把米制坐标误当经纬度
        if (projKey === 32767) return null;
        if (Number.isFinite(projKey) && projKey > 0) {
            return projKey === 900913 ? 'EPSG:3857' : `EPSG:${projKey}`;
        }
        const geoKey = Number(geoKeys.GeographicTypeGeoKey);
        if (Number.isFinite(geoKey) && geoKey > 0 && geoKey !== 32767) {
            return `EPSG:${geoKey}`;
        }
    }
    // 无 GeoKeys 时从数值范围推测
    if (isGeographicBbox(bbox)) return 'EPSG:4326';
    if (isMercatorBbox(bbox)) return 'EPSG:3857';
    return null;
}

/**
 * 使用 proj4 将任意已注册/后端可解析投影的包围盒四顶点变换为 WGS84 包围盒。
 */
export async function reprojectGeoTiffBboxTo4326(
    bbox: { west: number; south: number; east: number; north: number },
    sourceCrs: string,
): Promise<{ west: number; south: number; east: number; north: number }> {
    const resolved = await ensureProjectionAvailable(sourceCrs);
    if (!resolved) {
        throw new Error(`无法解析 GeoTIFF 源坐标系：${sourceCrs}`);
    }
    const proj4 = await ensureProj4();
    const corners: Array<[number, number]> = [
        [bbox.west, bbox.south],
        [bbox.east, bbox.south],
        [bbox.east, bbox.north],
        [bbox.west, bbox.north],
    ];
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const [x, y] of corners) {
        const [lon, lat] = proj4(resolved, 'EPSG:4326', [x, y]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
            throw new Error(`GeoTIFF 坐标变换产生非有限值（${sourceCrs} → EPSG:4326）`);
        }
        if (lon < west) west = lon;
        if (lon > east) east = lon;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
    }
    return { west, south, east, north };
}

/**
 * 将 3857（Web Mercator）包围盒投影到 4326（WGS84）
 */
export async function transformMercatorTo4326(bbox3857: any) {
    return reprojectGeoTiffBboxTo4326(bbox3857, 'EPSG:3857');
}

/** 后端栅格重投影成功结果 */
export interface BackendReprojectSuccess {
    file: File;
    sourceCrs: string;
    datumWarning: string;
    error?: undefined;
}

/** 后端栅格重投影失败结果（带原因，供调用方决定近似/失败提示） */
export interface BackendReprojectFailure {
    file: null;
    /** 面向用户的失败原因（后端 400 的 detail 或网络错误） */
    error: string;
    /** HTTP 状态码；无响应时为 0 */
    status: number;
    /** 请求被调用方取消（导入中止） */
    aborted?: boolean;
}

export type BackendReprojectResult = BackendReprojectSuccess | BackendReprojectFailure;

/** 读取响应头（axios AxiosHeaders 大小写不敏感，普通对象回退小写键） */
function readResponseHeader(headers: any, name: string): string {
    if (!headers) return '';
    if (typeof headers.get === 'function') {
        const value = headers.get(name);
        if (value != null) return String(value);
    }
    const lower = name.toLowerCase();
    const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
    return key ? String(headers[key] ?? '') : '';
}

/** 解码后端 percent-encoded 响应头文本（如 X-Datum-Warning），失败时返回原文 */
function decodeHeaderText(value: string): string {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/**
 * 调用后端 rasterio.warp 将非 EPSG:4326/3857 GeoTIFF 重投影为规范的 EPSG:4326 GeoTIFF，
 * 消除旋转/大范围投影直接按矩形贴图造成的几何畸变。
 *
 * 注意（V3.7.43 评审 P1 修复）：
 * - backendAPI 默认 `Content-Type: application/json`，axios 会把 FormData 整体 JSON 序列化，
 *   后端收不到文件直接 422；必须置 `headers: { 'Content-Type': null }` 让浏览器生成 multipart boundary；
 * - 拦截器对 `arraybuffer` 响应返回完整 AxiosResponse，数据在 `response.data`、元信息在 `response.headers`；
 * - 后台请求带 `silent: true`，失败由调用方按原因决定提示，不弹全局错误 toast。
 */
export async function reprojectGeoTiffViaBackend(
    file: File,
    sourceCrs = '',
    targetCrs: 'EPSG:4326' | 'EPSG:3857' = 'EPSG:4326',
    options: { signal?: AbortSignal } = {},
): Promise<BackendReprojectResult> {
    try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('target_crs', targetCrs);
        if (sourceCrs.trim()) formData.append('source_crs', sourceCrs.trim());

        const response = (await backendAPI.post('/api/geo/raster/reproject', formData, {
            responseType: 'arraybuffer',
            timeout: 120000,
            silent: true,
            headers: { 'Content-Type': null } as any,
            signal: options.signal,
        })) as any;

        const data = response?.data;
        if (!(data instanceof ArrayBuffer) || data.byteLength === 0) {
            return {
                file: null,
                error: '后端未返回重投影结果',
                status: Number(response?.status) || 0,
            };
        }

        const outFile = new File([data], file.name, { type: 'image/tiff' });
        return {
            file: outFile,
            sourceCrs: sourceCrs || '',
            datumWarning: decodeHeaderText(readResponseHeader(response?.headers, 'x-datum-warning')),
        };
    } catch (error: any) {
        if (error?.code === 'ERR_CANCELED' || options.signal?.aborted) {
            return { file: null, error: '已取消', status: 0, aborted: true };
        }
        return {
            file: null,
            error: String(error?.message || error || '重投影请求失败'),
            status: Number(error?.status) || 0,
        };
    }
}
