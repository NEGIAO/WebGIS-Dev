/**
 * geotiffOverviewSource.ts — 无金字塔 GeoTIFF 虚拟多级金字塔 DataTile 数据源
 *
 * 背景：OL 10 `WebGLTileLayer` 默认 `cacheSize=512`。若单层无金字塔 GeoTIFF 含大量小瓦片
 * （例如 9040×2863、128×128 分块 = 1,633 块），缩至全幅时每帧都会超出缓存并销毁重建纹理，
 * 导致「缩小时显示不全，必须放大才能看到」。
 *
 * 方案：
 * - 启动时只读一次有界基础概览（桌面 2048² / 移动 1024²），在内存逐级构建 2x 降采样金字塔，
 *   直至 `z=0` 仅 1~4 张瓦片覆盖全幅；
 * - 缩小浏览直接从内存切片（<0.5 ms、零 I/O、零缓存抖动）；
 * - 放大超过基础概览分辨率时，按 256×256（或 512×512）合并窗口按需直读原始 TIFF 像元。
 */

import DataTileSource from 'ol/source/DataTile';
import TileGrid from 'ol/tilegrid/TileGrid';
import { readRasterPreview } from '@common/data-import/rasterPreview';
import type { ImportContext } from '@common/data-import/pipeline';

const MAX_VIRTUAL_PYRAMID_PIXELS = 120_000_000;
const MIN_NATIVE_TILES_FOR_PYRAMID = 48;
/** 需要跳过虚拟金字塔的光度解释（Palette / CMYK / YCbCr / CIELab / ICCLab） */
const UNSUPPORTED_PHOTOMETRIC = new Set([3, 5, 6, 8, 9]);

export interface VirtualPyramidEligibilityParams {
    hasOverviews: boolean;
    width: number;
    height: number;
    tileWidth: number;
    tileHeight: number;
    bandCount: number;
    alphaBandIndex: number | null;
    photometric: number | null;
    hasRotationMatrix: boolean;
}

export function shouldUseVirtualPyramid(params: VirtualPyramidEligibilityParams): boolean {
    if (params.hasOverviews) return false;
    if (params.hasRotationMatrix) return false;
    if (params.photometric !== null && UNSUPPORTED_PHOTOMETRIC.has(params.photometric)) return false;
    if (
        !Number.isFinite(params.width) ||
        !Number.isFinite(params.height) ||
        params.width <= 0 ||
        params.height <= 0 ||
        params.width * params.height > MAX_VIRTUAL_PYRAMID_PIXELS
    ) {
        return false;
    }
    if (params.bandCount < 1) return false;
    if (params.bandCount > 4 && params.alphaBandIndex !== null && params.alphaBandIndex > 4) {
        return false;
    }
    const nativeTw = Math.max(1, params.tileWidth);
    const nativeTh = Math.max(1, params.tileHeight);
    const totalNativeTiles = Math.ceil(params.width / nativeTw) * Math.ceil(params.height / nativeTh);
    return totalNativeTiles > MIN_NATIVE_TILES_FOR_PYRAMID;
}

export interface VirtualPyramidPlanParams {
    width: number;
    height: number;
    rawTileWidth: number;
    rawTileHeight: number;
    maxOverviewPixels: number;
}

export interface VirtualPyramidPlan {
    tileW: number;
    tileH: number;
    /** 降采样倍率（降序，如 [16, 8, 4, 2, 1]，对应 OL zoom 0..N） */
    scales: number[];
    /** 内存驻留的最细概览层级倍率（>= 2） */
    baseOverviewScale: number;
}

export function computeVirtualPyramidPlan(params: VirtualPyramidPlanParams): VirtualPyramidPlan {
    const isSquare = params.rawTileWidth === params.rawTileHeight && params.rawTileWidth > 0;
    const tileW = Math.min(512, Math.max(256, isSquare ? params.rawTileWidth : 256));
    const tileH = Math.min(512, Math.max(256, isSquare ? params.rawTileHeight : 256));

    let topScale = 2;
    while (
        topScale < 64 &&
        Math.ceil(params.width / topScale / tileW) * Math.ceil(params.height / topScale / tileH) > 4
    ) {
        topScale *= 2;
    }

    const scales: number[] = [];
    for (let s = topScale; s >= 1; s /= 2) {
        scales.push(s);
    }

    const maxPx = Math.max(65_536, params.maxOverviewPixels);
    let baseOverviewScale = topScale;
    for (let s = 2; s <= topScale; s *= 2) {
        const lw = Math.max(1, Math.ceil(params.width / s));
        const lh = Math.max(1, Math.ceil(params.height / s));
        if (lw * lh <= maxPx) {
            baseOverviewScale = s;
            break;
        }
    }

    return { tileW, tileH, scales, baseOverviewScale };
}

export interface MipLevel {
    bands: Float32Array[];
    width: number;
    height: number;
}

/**
 * 2x 降采样单个金字塔层级：
 * - 跳过 NaN 与 NoData 像元（仅检查数据波段，忽略 alpha 波段），避免边缘晕边；
 * - continuous（uint8/float）且含 alpha 时对数据波段做 alpha 预乘加权均值，消除透明黑边晕边；
 * - 离散整型优先选取首个 alpha > 0 的有效像元以保持原始类别 ID。
 */
export function downsampleMipLevel(
    srcBands: Float32Array[],
    srcW: number,
    srcH: number,
    nodataValue: number | null,
    continuous: boolean,
    alphaBandIndex: number | null = null,
): MipLevel {
    const bandCount = srcBands.length;
    const dstW = Math.max(1, Math.ceil(srcW / 2));
    const dstH = Math.max(1, Math.ceil(srcH / 2));
    const dstBands = Array.from({ length: bandCount }, () => new Float32Array(dstW * dstH));
    const hasNodata = nodataValue !== null && Number.isFinite(nodataValue);
    const fillOut = hasNodata ? (nodataValue as number) : 0;
    const alphaIdx =
        alphaBandIndex !== null && alphaBandIndex >= 1 && alphaBandIndex <= bandCount
            ? alphaBandIndex - 1
            : -1;
    const dataBandCount = alphaIdx >= 0 ? bandCount - 1 : bandCount;

    for (let dy = 0; dy < dstH; dy += 1) {
        const sy0 = dy * 2;
        const sy1 = Math.min(srcH, sy0 + 2);
        for (let dx = 0; dx < dstW; dx += 1) {
            const sx0 = dx * 2;
            const sx1 = Math.min(srcW, sx0 + 2);
            const dstIdx = dy * dstW + dx;

            let validCount = 0;
            let firstValidSrcIdx = -1;
            let firstOpaqueSrcIdx = -1;
            let alphaWeightSum = 0;
            const sums = continuous ? new Float64Array(bandCount) : null;

            for (let sy = sy0; sy < sy1; sy += 1) {
                const rowOffset = sy * srcW;
                for (let sx = sx0; sx < sx1; sx += 1) {
                    const srcIdx = rowOffset + sx;
                    let hasNaN = false;
                    let allMatchNodata = hasNodata && dataBandCount > 0;
                    for (let b = 0; b < bandCount; b += 1) {
                        const v = srcBands[b]![srcIdx]!;
                        if (Number.isNaN(v)) {
                            hasNaN = true;
                            break;
                        }
                        if (b !== alphaIdx && allMatchNodata && v !== nodataValue) {
                            allMatchNodata = false;
                        }
                    }
                    if (hasNaN || allMatchNodata) continue;
                    if (firstValidSrcIdx < 0) firstValidSrcIdx = srcIdx;
                    validCount += 1;
                    if (alphaIdx >= 0) {
                        const rawAlpha = srcBands[alphaIdx]![srcIdx]!;
                        if (sums) {
                            const alphaWeight = Number.isFinite(rawAlpha) && rawAlpha > 0 ? rawAlpha : 0;
                            alphaWeightSum += alphaWeight;
                            if (alphaWeight > 0) {
                                for (let b = 0; b < bandCount; b += 1) {
                                    if (b !== alphaIdx) {
                                        sums[b]! += srcBands[b]![srcIdx]! * alphaWeight;
                                    }
                                }
                            }
                        } else if (firstOpaqueSrcIdx < 0 && rawAlpha > 0) {
                            firstOpaqueSrcIdx = srcIdx;
                        }
                    } else if (sums) {
                        for (let b = 0; b < bandCount; b += 1) {
                            sums[b]! += srcBands[b]![srcIdx]!;
                        }
                    }
                }
            }

            if (validCount === 0) {
                for (let b = 0; b < bandCount; b += 1) {
                    dstBands[b]![dstIdx] = b === alphaIdx ? 0 : fillOut;
                }
            } else if (alphaIdx >= 0 && sums) {
                dstBands[alphaIdx]![dstIdx] = alphaWeightSum / validCount;
                if (alphaWeightSum > 0) {
                    for (let b = 0; b < bandCount; b += 1) {
                        if (b !== alphaIdx) {
                            dstBands[b]![dstIdx] = sums[b]! / alphaWeightSum;
                        }
                    }
                } else {
                    for (let b = 0; b < bandCount; b += 1) {
                        if (b !== alphaIdx) {
                            dstBands[b]![dstIdx] = fillOut;
                        }
                    }
                }
            } else if (sums) {
                for (let b = 0; b < bandCount; b += 1) {
                    dstBands[b]![dstIdx] = sums[b]! / validCount;
                }
            } else {
                const pickIdx =
                    alphaIdx >= 0 && firstOpaqueSrcIdx >= 0 ? firstOpaqueSrcIdx : firstValidSrcIdx;
                for (let b = 0; b < bandCount; b += 1) {
                    dstBands[b]![dstIdx] = srcBands[b]![pickIdx]!;
                }
            }
        }
    }

    return { bands: dstBands, width: dstW, height: dstH };
}

function isContinuousDtype(image: any): boolean {
    try {
        const formats = image?.getSampleFormat?.();
        const fmt = Array.isArray(formats) ? Number(formats[0]) : Number(formats ?? 1);
        if (fmt === 3) return true; // IEEE float
        const bitsRaw = image?.getBitsPerSample?.();
        const bits = Array.isArray(bitsRaw) ? Number(bitsRaw[0]) : Number(bitsRaw ?? 8);
        return fmt !== 2 && bits === 8;
    } catch {
        return true;
    }
}

export interface CreateVirtualPyramidSourceParams {
    image: any;
    extent: number[];
    projection: string;
    sampleBandCount: number;
    alphaBandIndex?: number | null;
    nodataValue: number | null;
    maxOverviewPixels: number;
    pool?: any;
    importContext?: ImportContext;
    sourceBytes?: number;
}

export interface VirtualPyramidSourceResult {
    source: DataTileSource;
    extent: number[];
    totalTopLevelTiles: number;
    effectiveBandCount: number;
    disposeOverview: () => void;
}

function interleaveBandsIntoTile(
    bands: ArrayLike<number>[],
    bandCount: number,
    tileW: number,
    tileH: number,
    fillVal: number,
): Float32Array {
    const out = new Float32Array(tileW * tileH * bandCount);
    if (fillVal !== 0) out.fill(fillVal);
    const pxCount = tileW * tileH;
    for (let i = 0; i < pxCount; i += 1) {
        const dst = i * bandCount;
        for (let b = 0; b < bandCount; b += 1) {
            out[dst + b] = Number(bands[b]![i]);
        }
    }
    return out;
}

export async function createVirtualPyramidDataTileSource(
    params: CreateVirtualPyramidSourceParams,
): Promise<VirtualPyramidSourceResult> {
    const {
        image,
        extent,
        projection,
        sampleBandCount,
        alphaBandIndex = null,
        nodataValue,
        maxOverviewPixels,
        pool = null,
        importContext,
        sourceBytes,
    } = params;

    const width = Number(image.getWidth());
    const height = Number(image.getHeight());
    const rawTileWidth = Number(image.getTileWidth?.() || 256);
    const rawTileHeight = Number(image.getTileHeight?.() || 256);
    const effectiveBandCount = Math.min(4, Math.max(1, sampleBandCount));
    const samples = Array.from({ length: effectiveBandCount }, (_, i) => i);
    const fillVal = nodataValue !== null && Number.isFinite(nodataValue) ? nodataValue : 0;
    const resolvedAlphaIdx =
        alphaBandIndex !== null && alphaBandIndex >= 1 && alphaBandIndex <= effectiveBandCount
            ? alphaBandIndex - 1
            : -1;
    const effectiveAlphaBand = resolvedAlphaIdx >= 0 ? resolvedAlphaIdx + 1 : null;
    const createEmptyTile = (): Float32Array => {
        const out = new Float32Array(tileW * tileH * effectiveBandCount);
        if (fillVal !== 0) {
            out.fill(fillVal);
            if (resolvedAlphaIdx >= 0) {
                for (let i = resolvedAlphaIdx; i < out.length; i += effectiveBandCount) {
                    out[i] = 0;
                }
            }
        }
        return out;
    };

    const plan = computeVirtualPyramidPlan({
        width,
        height,
        rawTileWidth,
        rawTileHeight,
        maxOverviewPixels,
    });
    const { tileW, tileH, scales, baseOverviewScale } = plan;

    const baseW = Math.max(1, Math.ceil(width / baseOverviewScale));
    const baseH = Math.max(1, Math.ceil(height / baseOverviewScale));
    const rawPreview = await readRasterPreview(
        image,
        { ...(pool ? { pool } : {}), samples },
        baseW,
        baseH,
        importContext,
        false,
        sourceBytes,
    );
    const rawArray = Array.isArray(rawPreview) ? rawPreview : [rawPreview];
    const baseBands = rawArray
        .slice(0, effectiveBandCount)
        .map((band: ArrayLike<number>) =>
            band instanceof Float32Array ? band : Float32Array.from(band),
        );

    const continuous = isContinuousDtype(image);
    const mipmap = new Map<number, MipLevel>();
    let current: MipLevel = { bands: baseBands, width: baseW, height: baseH };
    mipmap.set(baseOverviewScale, current);
    const topScale = scales[0]!;
    for (let s = baseOverviewScale * 2; s <= topScale; s *= 2) {
        current = downsampleMipLevel(
            current.bands,
            current.width,
            current.height,
            nodataValue,
            continuous,
            effectiveAlphaBand,
        );
        mipmap.set(s, current);
    }

    const resX = (extent[2]! - extent[0]!) / width;
    const resY = (extent[3]! - extent[1]!) / height;
    const aspectRatio = resY > 0 ? resX / resY : 1;
    const renderTileH = Math.abs(aspectRatio - 1) < 1e-6 ? tileH : tileH / aspectRatio;
    const resolutions = scales.map((s) => resX * s);

    const tileGrid = new TileGrid({
        extent,
        origin: [extent[0]!, extent[3]!],
        resolutions,
        tileSize: [tileW, renderTileH],
    });

    const totalTopLevelTiles =
        Math.ceil(width / topScale / tileW) * Math.ceil(height / topScale / tileH);

    const source = new DataTileSource({
        projection,
        tileGrid,
        tileSize: [tileW, tileH],
        bandCount: effectiveBandCount,
        hasAlpha: false,
        wrapX: false,
        interpolate: true,
        transition: 0,
        loader: async (z, x, y, options) => {
            const scale = scales[z] ?? 1;
            const cachedLevel = mipmap.get(scale);
            if (cachedLevel) {
                const out = createEmptyTile();
                const startX = x * tileW;
                const startY = y * tileH;
                for (let row = 0; row < tileH; row += 1) {
                    const sy = startY + row;
                    if (sy < 0 || sy >= cachedLevel.height) continue;
                    const srcRowOffset = sy * cachedLevel.width;
                    for (let col = 0; col < tileW; col += 1) {
                        const sx = startX + col;
                        if (sx < 0 || sx >= cachedLevel.width) continue;
                        const srcIdx = srcRowOffset + sx;
                        const dst = (row * tileW + col) * effectiveBandCount;
                        for (let b = 0; b < effectiveBandCount; b += 1) {
                            out[dst + b] = cachedLevel.bands[b]![srcIdx]!;
                        }
                    }
                }
                return out;
            }

            const winX0 = x * tileW * scale;
            const winY0 = y * tileH * scale;
            const winX1 = (x + 1) * tileW * scale;
            const winY1 = (y + 1) * tileH * scale;
            if (winX0 >= width || winY0 >= height || winX1 <= 0 || winY1 <= 0) {
                return createEmptyTile();
            }
            const readFillValue =
                resolvedAlphaIdx >= 0
                    ? samples.map((_, idx) => (idx === resolvedAlphaIdx ? 0 : fillVal))
                    : fillVal;
            const raw = await image.readRasters({
                window: [winX0, winY0, winX1, winY1],
                width: tileW,
                height: tileH,
                samples,
                fillValue: readFillValue,
                ...(pool ? { pool } : {}),
                interleave: false,
                signal: options?.signal,
            });
            const bandArrays = (Array.isArray(raw) ? raw : [raw]).slice(0, effectiveBandCount);
            return interleaveBandsIntoTile(bandArrays, effectiveBandCount, tileW, tileH, fillVal);
        },
    });

    return {
        source,
        extent,
        totalTopLevelTiles,
        effectiveBandCount,
        disposeOverview: () => mipmap.clear(),
    };
}
