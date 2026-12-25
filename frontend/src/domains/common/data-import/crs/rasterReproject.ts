/**
 * rasterReproject.ts — 非原生坐标系 GeoTIFF 前端/后端双模重投影公共工具
 *
 * 约束：零 @ol / @cesium-domain 依赖，供 OpenLayers 2D 与 Cesium 3D 共用。
 */

// 深导入轻量 client：`@/api/backend` 聚合桶会连带全部 API 模块进入 chunk
import backendAPI from '@/api/backend/client';
import { rasterPreviewSize } from '../rasterPreview';
import { yieldSlice } from '../yieldUi';

export type RasterReprojectMode = 'frontend' | 'backend';
export type RasterReprojectReason = 'mobile' | 'large-file' | 'desktop-small';

/** 桌面端推荐走前端在线解析的体积阈值（25 MB，减少对不稳定 HF 后端的依赖） */
export const DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES = 25 * 1024 * 1024;
/** 移动端后端失败后允许自动回退有界前端预览的文件体积上限（25 MB） */
export const MOBILE_FRONTEND_FALLBACK_MAX_BYTES = 25 * 1024 * 1024;
/** 桌面端 OL 2D 后端重投影输出像素上限（8M 像元，兼顾清晰度、金字塔与响应速度） */
export const DESKTOP_BACKEND_OL_MAX_PIXELS = 8 * 1024 * 1024;
/** 桌面端 Cesium 3D 后端重投影输出像素上限（匹配 SingleTileImageryProvider 预览上限） */
export const DESKTOP_BACKEND_CESIUM_MAX_PIXELS = 2048 * 2048;
/** 移动端 OL 2D 后端重投影输出像素上限（4M 像元，兼顾清晰度与移动端解码内存） */
export const MOBILE_BACKEND_MAX_PIXELS = 2048 * 2048;
/** 移动端 Cesium 3D 后端重投影输出像素上限（2.25M 像元，避免移动端解码 OOM） */
export const MOBILE_BACKEND_CESIUM_MAX_PIXELS = 1536 * 1536;
/** 后端重投影请求默认超时（45s，避免 HF 节点拥塞时长时间无响应） */
export const BACKEND_REPROJECT_TIMEOUT_MS = 45_000;

export const MOBILE_PREVIEW_LIMITS = { maxSide: 2048, maxPixels: 1536 * 1536 } as const;
export const DESKTOP_PREVIEW_LIMITS = { maxSide: 4096, maxPixels: 3072 * 3072 } as const;

export interface RasterPreviewLimits {
    maxSide: number;
    maxPixels: number;
}

export interface RasterReprojectRecommendation {
    recommended: RasterReprojectMode;
    isMobile: boolean;
    reason: RasterReprojectReason;
}

export interface GeoBbox {
    west: number;
    south: number;
    east: number;
    north: number;
}

/** 识别触控窄屏或移动端/微信 UA（无 window 环境下返回 false） */
export function isMobileLikeDevice(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const coarseNarrow =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(pointer: coarse)').matches &&
            window.innerWidth <= 820;
        if (coarseNarrow) return true;
    } catch {
        /* matchMedia 不可用时继续检查 UA */
    }
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
    return /Android|iPhone|iPad|iPod|Mobile|MicroMessenger/i.test(ua);
}

/** 按设备类型返回栅格预览像素上限 */
export function getRasterPreviewLimits(isMobile = isMobileLikeDevice()): RasterPreviewLimits {
    return isMobile ? { ...MOBILE_PREVIEW_LIMITS } : { ...DESKTOP_PREVIEW_LIMITS };
}

/** 智能默认推荐：移动端或桌面大文件（>25 MB）推荐后端，其余推荐前端在线解析 */
export function recommendRasterReprojectMode(params: {
    fileSizeBytes?: number;
    isMobile?: boolean;
}): RasterReprojectRecommendation {
    const isMobile = params.isMobile ?? isMobileLikeDevice();
    if (isMobile) {
        return { recommended: 'backend', isMobile: true, reason: 'mobile' };
    }
    const size = Number(params.fileSizeBytes);
    if (Number.isFinite(size) && size > DESKTOP_FRONTEND_RECOMMEND_MAX_BYTES) {
        return { recommended: 'backend', isMobile: false, reason: 'large-file' };
    }
    return { recommended: 'frontend', isMobile: false, reason: 'desktop-small' };
}

/** 后端栅格重投影成功结果 */
export interface BackendReprojectSuccess {
    file: File;
    sourceCrs: string;
    datumWarning: string;
    error?: undefined;
}

/** 后端重投影分阶段进度上报 */
export interface BackendReprojectProgress {
    phase: 'uploading' | 'processing' | 'downloading';
    loaded?: number;
    total?: number;
    elapsedSec?: number;
}

/** 后端栅格重投影失败结果（带原因，供调用方决定近似/回退提示） */
export interface BackendReprojectFailure {
    file: null;
    /** 面向用户的失败原因（后端 400 的 detail 或网络错误） */
    error: string;
    /** HTTP 状态码；无响应时为 0 */
    status: number;
    /** 请求被调用方取消（导入中止） */
    aborted?: boolean;
    /** 请求超时（如 HF 节点排队或响应过慢） */
    timedOut?: boolean;
    /** 临时性故障，可稍后重试 */
    retryable?: boolean;
}

export type BackendReprojectResult = BackendReprojectSuccess | BackendReprojectFailure;

/** 将后端重投影失败结构格式化为用户可读的回退原因 */
export function formatBackendFallbackReason(failure: BackendReprojectFailure): string {
    if (failure.timedOut) {
        return '后端重投影超时（HF 节点响应过慢）';
    }
    const cleaned = String(failure.error || '').trim().replace(/[。.;；]+$/, '');
    return cleaned || '后端重投影暂不可用';
}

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
 * 调用后端 rasterio.warp 将非 EPSG:4326/3857 GeoTIFF 重投影为规范的 EPSG:4326 或 EPSG:3857 GeoTIFF，
 * 消除旋转/大范围投影直接按矩形贴图造成的几何畸变。
 *
 * 注意：
 * - backendAPI 默认 `Content-Type: application/json`，axios 会把 FormData 整体 JSON 序列化，
 *   后端收不到文件直接 422；必须置 `headers: { 'Content-Type': null }` 让浏览器生成 multipart boundary；
 * - 拦截器对 `arraybuffer` 响应返回完整 AxiosResponse，数据在 `response.data`、元信息在 `response.headers`；
 * - 后台请求带 `silent: true`，失败由调用方按原因决定回退或提示，不弹全局错误 toast。
 */
export async function reprojectGeoTiffViaBackend(
    file: File,
    sourceCrs = '',
    targetCrs: 'EPSG:4326' | 'EPSG:3857' = 'EPSG:4326',
    options: {
        signal?: AbortSignal;
        maxPixels?: number;
        includeOverviews?: boolean;
        timeoutMs?: number;
        onProgress?: (progress: BackendReprojectProgress) => void;
    } = {},
): Promise<BackendReprojectResult> {
    const startedAt = Date.now();
    let uploadDone = false;
    let downloadStarted = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    if (options.onProgress) {
        heartbeatTimer = setInterval(() => {
            if (uploadDone && !downloadStarted && !options.signal?.aborted) {
                options.onProgress?.({
                    phase: 'processing',
                    elapsedSec: Math.max(1, Math.floor((Date.now() - startedAt) / 1000)),
                });
            }
        }, 1000);
    }

    try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('target_crs', targetCrs);
        if (sourceCrs.trim()) formData.append('source_crs', sourceCrs.trim());
        if (options.maxPixels !== undefined && Number.isFinite(options.maxPixels) && options.maxPixels > 0) {
            formData.append('max_pixels', String(Math.round(options.maxPixels)));
        }
        if (options.includeOverviews === false) {
            formData.append('include_overviews', 'false');
        }

        const response = (await backendAPI.post('/api/geo/raster/reproject', formData, {
            responseType: 'arraybuffer',
            timeout: options.timeoutMs ?? BACKEND_REPROJECT_TIMEOUT_MS,
            silent: true,
            headers: { 'Content-Type': null } as any,
            signal: options.signal,
            onUploadProgress: options.onProgress
                ? (event: any) => {
                      const loaded = Number(event?.loaded) || 0;
                      const total = Number(event?.total) || file.size || 0;
                      if (total > 0 && loaded >= total) {
                          uploadDone = true;
                          options.onProgress?.({
                              phase: 'processing',
                              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
                          });
                      } else {
                          options.onProgress?.({ phase: 'uploading', loaded, total });
                      }
                  }
                : undefined,
            onDownloadProgress: options.onProgress
                ? (event: any) => {
                      downloadStarted = true;
                      const loaded = Number(event?.loaded) || 0;
                      const total = Number(event?.total) || 0;
                      options.onProgress?.({ phase: 'downloading', loaded, total });
                  }
                : undefined,
        })) as any;

        const data = response?.data;
        if (!(data instanceof ArrayBuffer) || data.byteLength === 0) {
            return {
                file: null,
                error: '后端未返回重投影结果',
                status: Number(response?.status) || 0,
                retryable: true,
            };
        }

        const outFile = new File([data], file.name, { type: 'image/tiff' });
        return {
            file: outFile,
            sourceCrs: decodeHeaderText(readResponseHeader(response?.headers, 'x-source-crs')) || sourceCrs || '',
            datumWarning: decodeHeaderText(readResponseHeader(response?.headers, 'x-datum-warning')),
        };
    } catch (error: any) {
        if (error?.code === 'ERR_CANCELED' || options.signal?.aborted) {
            return { file: null, error: '已取消', status: 0, aborted: true };
        }
        const status = Number(error?.status) || 0;
        const msg = String(error?.message || error || '重投影请求失败');
        const timedOut =
            status === 408 ||
            error?.code === 'ECONNABORTED' ||
            /timeout|超时/i.test(msg);
        const retryable = timedOut || status === 0 || status >= 500 || status === 429;
        return {
            file: null,
            error: msg,
            status,
            timedOut,
            retryable,
        };
    } finally {
        if (heartbeatTimer !== null) {
            clearInterval(heartbeatTimer);
        }
    }
}

export interface Proj4Converter {
    forward: (coord: [number, number]) => [number, number];
    inverse: (coord: [number, number]) => [number, number];
}

export type Proj4Like = (from: string, to: string) => Proj4Converter;

export interface WarpImageBufferParams {
    sourceRgba: Uint8ClampedArray;
    sourceWidth: number;
    sourceHeight: number;
    sourceBbox: GeoBbox;
    sourceCrs: string;
    proj4Fn: Proj4Like;
    singleBandRaster?: ArrayLike<number> | null;
    maxSide?: number;
    maxPixels?: number;
    signal?: AbortSignal;
    yieldFn?: () => Promise<void>;
}

export interface WarpImageBufferResult {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    bbox: GeoBbox;
    singleBandRaster: Float32Array | null;
}

const BBOX_SAMPLE_GRID = 16; // 17×17 sampling points
const CONTROL_GRID = 32; // 32×32 inverse control cells (33×33 vertices)
const MAX_MERCATOR_LAT = 85.05112878;

/**
 * 纯函数：将源投影 RGBA 图像缓冲区（及可选单波段原始值数组）在前端重采样至 EPSG:4326。
 * - 包围盒通过 17×17 正投影采样获得并钳制至 [-180, 180] × [-85.05112878, 85.05112878]；
 * - 逆投影采用 32×32 控制网双线性插值（控制格角点非有限值时回退精确 inverse）；
 * - 源范围外像元输出透明 (0,0,0,0)，单波段输出 NaN；
 * - RGBA 采用 alpha 加权双线性重采样，避免透明边缘黑边；单波段采用最近邻避免混入 NoData 哨兵值。
 */
export async function warpImageBufferTo4326(
    params: WarpImageBufferParams,
): Promise<WarpImageBufferResult> {
    const {
        sourceRgba,
        sourceWidth,
        sourceHeight,
        sourceBbox,
        sourceCrs,
        proj4Fn,
        singleBandRaster = null,
        maxSide,
        maxPixels,
        signal,
        yieldFn,
    } = params;

    signal?.throwIfAborted();
    if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1) {
        throw new Error('GeoTIFF 源影像尺寸无效');
    }
    const srcWGeo = sourceBbox.east - sourceBbox.west;
    const srcHGeo = sourceBbox.north - sourceBbox.south;
    if (!Number.isFinite(srcWGeo) || !Number.isFinite(srcHGeo) || srcWGeo <= 0 || srcHGeo <= 0) {
        throw new Error('GeoTIFF 源包围盒无效');
    }

    const converter = proj4Fn(sourceCrs, 'EPSG:4326');
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (let j = 0; j <= BBOX_SAMPLE_GRID; j += 1) {
        const sy = sourceBbox.south + (j / BBOX_SAMPLE_GRID) * srcHGeo;
        for (let i = 0; i <= BBOX_SAMPLE_GRID; i += 1) {
            const sx = sourceBbox.west + (i / BBOX_SAMPLE_GRID) * srcWGeo;
            let lon: number;
            let lat: number;
            try {
                [lon, lat] = converter.forward([sx, sy]);
            } catch {
                continue;
            }
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
            if (lon < west) west = lon;
            if (lon > east) east = lon;
            if (lat < south) south = lat;
            if (lat > north) north = lat;
        }
    }
    if (!Number.isFinite(west) || !Number.isFinite(east) || !Number.isFinite(south) || !Number.isFinite(north)) {
        throw new Error(`GeoTIFF 坐标正投影（${sourceCrs} → EPSG:4326）未产生有效地理范围`);
    }

    west = Math.max(-180, west);
    east = Math.min(180, east);
    south = Math.max(-MAX_MERCATOR_LAT, south);
    north = Math.min(MAX_MERCATOR_LAT, north);
    if (west >= east || south >= north) {
        throw new Error(`GeoTIFF 投影至 EPSG:4326 后范围无效（${sourceCrs}）`);
    }

    const lonSpan = east - west;
    const latSpan = north - south;
    const centerLatRad = ((south + north) / 2) * (Math.PI / 180);
    const cosLat = Math.max(0.05, Math.cos(centerLatRad));
    const rawAspect = (lonSpan * cosLat) / latSpan;
    const geoAspect = Number.isFinite(rawAspect) ? Math.min(100, Math.max(0.01, rawAspect)) : 1;

    const baseW = Math.max(sourceWidth, Math.round(sourceHeight * geoAspect));
    const baseH = Math.max(1, Math.round(baseW / geoAspect));
    const { width: outWidth, height: outHeight } = rasterPreviewSize(baseW, baseH, {
        ...(maxSide !== undefined ? { maxSide } : {}),
        ...(maxPixels !== undefined ? { maxPixels } : {}),
    });

    const nodeStride = CONTROL_GRID + 1;
    const gridX = new Float64Array(nodeStride * nodeStride);
    const gridY = new Float64Array(nodeStride * nodeStride);
    for (let gj = 0; gj <= CONTROL_GRID; gj += 1) {
        const lat = north - (gj / CONTROL_GRID) * latSpan;
        for (let gi = 0; gi <= CONTROL_GRID; gi += 1) {
            const lon = west + (gi / CONTROL_GRID) * lonSpan;
            const idx = gj * nodeStride + gi;
            try {
                const [mx, my] = converter.inverse([lon, lat]);
                if (Number.isFinite(mx) && Number.isFinite(my)) {
                    gridX[idx] = mx;
                    gridY[idx] = my;
                } else {
                    gridX[idx] = NaN;
                    gridY[idx] = NaN;
                }
            } catch {
                gridX[idx] = NaN;
                gridY[idx] = NaN;
            }
        }
    }

    const outRgba = new Uint8ClampedArray(outWidth * outHeight * 4);
    const outSingle = singleBandRaster ? new Float32Array(outWidth * outHeight) : null;
    if (outSingle) outSingle.fill(NaN);

    const maxSrcX = sourceWidth - 1;
    const maxSrcY = sourceHeight - 1;

    for (let oy = 0; oy < outHeight; oy += 1) {
        if (oy > 0 && oy % 64 === 0) {
            signal?.throwIfAborted();
            if (yieldFn) await yieldFn();
            else await yieldSlice();
        }
        const vNorm = (oy + 0.5) / outHeight;
        const fy = vNorm * CONTROL_GRID;
        const cy = Math.min(CONTROL_GRID - 1, Math.floor(fy));
        const ty = fy - cy;
        const row0 = cy * nodeStride;
        const row1 = (cy + 1) * nodeStride;
        const lat = north - vNorm * latSpan;

        for (let ox = 0; ox < outWidth; ox += 1) {
            const uNorm = (ox + 0.5) / outWidth;
            const fx = uNorm * CONTROL_GRID;
            const cx = Math.min(CONTROL_GRID - 1, Math.floor(fx));
            const tx = fx - cx;

            const i00 = row0 + cx;
            const i10 = i00 + 1;
            const i01 = row1 + cx;
            const i11 = i01 + 1;

            const x00 = gridX[i00]!;
            const x10 = gridX[i10]!;
            const x01 = gridX[i01]!;
            const x11 = gridX[i11]!;
            const y00 = gridY[i00]!;
            const y10 = gridY[i10]!;
            const y01 = gridY[i01]!;
            const y11 = gridY[i11]!;

            let mx: number;
            let my: number;
            if (
                Number.isFinite(x00) && Number.isFinite(x10) && Number.isFinite(x01) && Number.isFinite(x11) &&
                Number.isFinite(y00) && Number.isFinite(y10) && Number.isFinite(y01) && Number.isFinite(y11)
            ) {
                const topX = x00 + (x10 - x00) * tx;
                const botX = x01 + (x11 - x01) * tx;
                const topY = y00 + (y10 - y00) * tx;
                const botY = y01 + (y11 - y01) * tx;
                mx = topX + (botX - topX) * ty;
                my = topY + (botY - topY) * ty;
            } else {
                const lon = west + uNorm * lonSpan;
                try {
                    [mx, my] = converter.inverse([lon, lat]);
                } catch {
                    continue;
                }
            }

            if (
                !Number.isFinite(mx) || !Number.isFinite(my) ||
                mx < sourceBbox.west || mx > sourceBbox.east ||
                my < sourceBbox.south || my > sourceBbox.north
            ) {
                continue;
            }

            const sxFloat = ((mx - sourceBbox.west) / srcWGeo) * sourceWidth - 0.5;
            const syFloat = ((sourceBbox.north - my) / srcHGeo) * sourceHeight - 0.5;
            const clampedX = Math.min(maxSrcX, Math.max(0, sxFloat));
            const clampedY = Math.min(maxSrcY, Math.max(0, syFloat));

            const sx0 = Math.floor(clampedX);
            const sy0 = Math.floor(clampedY);
            const sx1 = Math.min(maxSrcX, sx0 + 1);
            const sy1 = Math.min(maxSrcY, sy0 + 1);
            const wx = clampedX - sx0;
            const wy = clampedY - sy0;

            const p00 = (sy0 * sourceWidth + sx0) * 4;
            const p10 = (sy0 * sourceWidth + sx1) * 4;
            const p01 = (sy1 * sourceWidth + sx0) * 4;
            const p11 = (sy1 * sourceWidth + sx1) * 4;

            const w00 = (1 - wx) * (1 - wy);
            const w10 = wx * (1 - wy);
            const w01 = (1 - wx) * wy;
            const w11 = wx * wy;

            const a00 = sourceRgba[p00 + 3]! / 255;
            const a10 = sourceRgba[p10 + 3]! / 255;
            const a01 = sourceRgba[p01 + 3]! / 255;
            const a11 = sourceRgba[p11 + 3]! / 255;

            const alphaSum = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
            const dstIdx = oy * outWidth + ox;
            const dstRgba = dstIdx * 4;
            if (alphaSum > 0) {
                const rPremul =
                    sourceRgba[p00]! * a00 * w00 +
                    sourceRgba[p10]! * a10 * w10 +
                    sourceRgba[p01]! * a01 * w01 +
                    sourceRgba[p11]! * a11 * w11;
                const gPremul =
                    sourceRgba[p00 + 1]! * a00 * w00 +
                    sourceRgba[p10 + 1]! * a10 * w10 +
                    sourceRgba[p01 + 1]! * a01 * w01 +
                    sourceRgba[p11 + 1]! * a11 * w11;
                const bPremul =
                    sourceRgba[p00 + 2]! * a00 * w00 +
                    sourceRgba[p10 + 2]! * a10 * w10 +
                    sourceRgba[p01 + 2]! * a01 * w01 +
                    sourceRgba[p11 + 2]! * a11 * w11;
                outRgba[dstRgba] = Math.round(rPremul / alphaSum);
                outRgba[dstRgba + 1] = Math.round(gPremul / alphaSum);
                outRgba[dstRgba + 2] = Math.round(bPremul / alphaSum);
                outRgba[dstRgba + 3] = Math.round(Math.min(1, alphaSum) * 255);
            }

            if (outSingle && singleBandRaster) {
                const nx = Math.min(maxSrcX, Math.max(0, Math.round(sxFloat)));
                const ny = Math.min(maxSrcY, Math.max(0, Math.round(syFloat)));
                outSingle[dstIdx] = Number(singleBandRaster[ny * sourceWidth + nx]);
            }
        }
    }

    return {
        rgba: outRgba,
        width: outWidth,
        height: outHeight,
        bbox: { west, south, east, north },
        singleBandRaster: outSingle,
    };
}

export interface WarpCanvasTo4326Params {
    canvas: HTMLCanvasElement;
    sourceBbox: GeoBbox;
    sourceCrs: string;
    singleBandRaster?: ArrayLike<number> | null;
    maxSide?: number;
    maxPixels?: number;
    signal?: AbortSignal;
    yieldFn?: () => Promise<void>;
}

/** DOM 封装：懒加载 proj4 并将 Canvas 影像重投影为 EPSG:4326 Canvas */
export async function warpCanvasTo4326(params: WarpCanvasTo4326Params): Promise<{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    bbox: GeoBbox;
    singleBandRaster: Float32Array | null;
}> {
    const srcCtx = params.canvas.getContext('2d');
    if (!srcCtx) throw new Error('无法读取源 Canvas 像素数据');
    const sourceWidth = params.canvas.width;
    const sourceHeight = params.canvas.height;
    const srcImage = srcCtx.getImageData(0, 0, sourceWidth, sourceHeight);

    const proj4Mod = await import('proj4');
    const proj4Fn = ((proj4Mod as any).default ?? proj4Mod) as Proj4Like;

    const warped = await warpImageBufferTo4326({
        sourceRgba: srcImage.data,
        sourceWidth,
        sourceHeight,
        sourceBbox: params.sourceBbox,
        sourceCrs: params.sourceCrs,
        proj4Fn,
        singleBandRaster: params.singleBandRaster,
        maxSide: params.maxSide,
        maxPixels: params.maxPixels,
        signal: params.signal,
        yieldFn: params.yieldFn,
    });

    const outCanvas = document.createElement('canvas');
    outCanvas.width = warped.width;
    outCanvas.height = warped.height;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) throw new Error('无法创建重投影目标 Canvas 上下文');
    outCtx.putImageData(
        new ImageData(
            new Uint8ClampedArray(
                warped.rgba.buffer as ArrayBuffer,
                warped.rgba.byteOffset,
                warped.rgba.byteLength,
            ),
            warped.width,
            warped.height,
        ),
        0,
        0,
    );

    return {
        canvas: outCanvas,
        width: warped.width,
        height: warped.height,
        bbox: warped.bbox,
        singleBandRaster: warped.singleBandRaster,
    };
}
