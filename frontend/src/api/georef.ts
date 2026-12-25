/**
 * 功能名称：AI 影像地理重建与矢量化 API
 * 说    明：对应后端 /api/georef/{estimate,export,restore,restore-vector,restore-3d,vectorize/inspect,vectorize}；
 *           默认走主后端同源路径，复用登录态。导出/还原/矢量化均不消耗下载配额（2026-12-11 用户确认）。
 */
import type { AxiosResponse } from 'axios';
import backendAPI from './backend';
import { DOWNLOAD_REQUEST_TIMEOUT_MS, UPLOAD_REQUEST_TIMEOUT_MS } from '../config/publicRuntime';

/** 后端 estimate 响应 */
export interface GeorefEstimateResult {
    status: string;
    zoom: number;
    tile_count: number;
    out_w: number;
    out_h: number;
    resolution_m: number;
    ground_width_m: number;
    ground_height_m: number;
    clipped: boolean;
}

/** 与后端 metadata.py 的 v1 契约一致 */
export interface GeorefMetadata {
    version: number;
    crs: string;
    crs_wkt: string;
    x0: number;
    y0: number;
    width_m: number;
    height_m: number;
    out_w: number;
    out_h: number;
    bbox_4326: number[];
    basemap_name: string;
    exported_at: string;
}

/** 后端 export 响应：PNG base64 + 元数据 + 派生信息 */
export interface GeorefExportResult {
    image_base64: string;
    image_filename: string;
    metadata_filename: string;
    metadata: GeorefMetadata;
    info: {
        zoom: number;
        planned_zoom?: number;
        tile_count: number;
        downloaded_tiles: number;
        out_w: number;
        out_h: number;
        native_w: number;
        native_h: number;
        resolution_m: number;
        resampled: boolean;
    };
}

/**
 * 预览框选范围对应的瓦片层级与输出尺寸（不请求瓦片）。
 * @param bbox [minLon, minLat, maxLon, maxLat]
 * @param maxEdge PNG 长边上限
 * @param maxZoom 可选底图最大有效缩放层级
 */
export async function apiGeorefEstimate(
    bbox: number[],
    maxEdge: number,
    maxZoom?: number,
): Promise<GeorefEstimateResult> {
    const params: Record<string, string | number> = {
        bbox: bbox.join(','),
        max_edge: maxEdge,
    };
    if (typeof maxZoom === 'number' && Number.isFinite(maxZoom) && maxZoom >= 1 && maxZoom <= 22) {
        params.max_zoom = Math.floor(maxZoom);
    }
    return backendAPI.get('/api/georef/estimate', { params });
}

/**
 * 导出带内嵌坐标元数据的 PNG。
 * 瓦片抓取可能超过默认 20s，单独使用下载服务超时窗口。
 */
export async function apiGeorefExport(
    payload: {
        tile_url_template: string;
        bbox: number[];
        bbox_crs?: string;
        max_edge?: number;
        max_zoom?: number;
        basemap_name?: string;
    },
    onProgress?: (detail: { loaded: number; total?: number }) => void,
): Promise<GeorefExportResult> {
    return backendAPI.post('/api/georef/export', payload, {
        timeout: DOWNLOAD_REQUEST_TIMEOUT_MS,
        ...(onProgress
            ? {
                  onDownloadProgress: (event: any) => {
                      const loaded = Number(event?.loaded);
                      if (!Number.isFinite(loaded)) return;
                      const total = Number(event?.total);
                      onProgress({
                          loaded,
                          ...(Number.isFinite(total) && total > 0 ? { total } : {}),
                      });
                  },
              }
            : {}),
    });
}

/** 坐标回注的传输阶段：先上传原图，再下载服务端生成的 GeoTIFF */
export interface GeorefRestoreProgress {
    phase: 'upload' | 'download';
    loaded: number;
    total?: number;
}

/**
 * 生成上传/下载字节进度回调（restore / restore-vector / restore-3d 共用）。
 * 浏览器未提供 total 时不写入该键，由调用方决定是否用本地文件大小兜底。
 */
function createRestoreProgressHandlers(onProgress?: (detail: GeorefRestoreProgress) => void) {
    const report = (phase: 'upload' | 'download') => (event: any) => {
        if (!onProgress) return;
        const loaded = Number(event?.loaded);
        if (!Number.isFinite(loaded)) return;
        const total = Number(event?.total);
        onProgress({
            phase,
            loaded,
            ...(Number.isFinite(total) && total > 0 ? { total } : {}),
        });
    };
    return onProgress
        ? { onUploadProgress: report('upload'), onDownloadProgress: report('download') }
        : {};
}

/**
 * 把编辑后的 PNG/JPEG 回注为 GeoTIFF。
 *
 * 超时不能沿用全局 20s（BACKEND_REQUEST_TIMEOUT_MS）：该请求包含「上传图片 +
 * 服务端解码并写 GeoTIFF + 下载结果」全过程，线上 3MB 图片在慢上行链路上
 * 会稳定触发 20s 超时并被浏览器标记为 canceled（DevTools 约 19.7s 处中止）。
 * @returns 完整响应对象（需读取 Content-Disposition 与宽高比警告头）
 */
export async function apiGeorefRestore(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/restore', formData, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        // backendAPI 默认带 Content-Type: application/json；axios 1.20 会把 FormData
        // 整体 JSON.stringify 成字符串，导致后端收不到 image 文件而返回 422。
        // 置 null 让 axios 删除该头，由浏览器自动生成 multipart boundary。
        headers: { 'Content-Type': null } as any,
        ...createRestoreProgressHandlers(onProgress),
    });
}

/**
 * 矢量坐标回注：局部 GeoJSON + 必需 sidecar → RFC 7946 GeoJSON blob。
 * 与 restore 一致使用长超时与 multipart（Content-Type: null）。
 */
export async function apiGeorefRestoreVector(
    formData: FormData,
    params: {
        coord_space?: 'pixel' | 'normalized_1' | 'normalized_1000';
        source_w?: number;
        source_h?: number;
    } = {},
    onProgress?: (detail: GeorefRestoreProgress) => void,
): Promise<AxiosResponse<Blob>> {
    const query: Record<string, string | number> = {};
    if (params.coord_space) query.coord_space = params.coord_space;
    if (Number.isFinite(params.source_w)) query.source_w = Number(params.source_w);
    if (Number.isFinite(params.source_h)) query.source_h = Number(params.source_h);
    return backendAPI.post('/api/georef/restore-vector', formData, {
        params: query,
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...createRestoreProgressHandlers(onProgress),
    });
}

/**
 * 3D 模型锚定：局部 GLB + 必需 sidecar → 3D Tiles 1.1 zip blob。
 */
export async function apiGeorefRestoreModel3d(
    formData: FormData,
    params: {
        scale_mode?: 'metric_enu' | 'canvas_fit';
        altitude_m?: number;
        heading_deg?: number;
    } = {},
    onProgress?: (detail: GeorefRestoreProgress) => void,
): Promise<AxiosResponse<Blob>> {
    const query: Record<string, string | number> = {};
    if (params.scale_mode) query.scale_mode = params.scale_mode;
    if (Number.isFinite(params.altitude_m)) query.altitude_m = Number(params.altitude_m);
    if (Number.isFinite(params.heading_deg)) query.heading_deg = Number(params.heading_deg);
    return backendAPI.post('/api/georef/restore-3d', formData, {
        params: query,
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...createRestoreProgressHandlers(onProgress),
    });
}

/** 矢量化预检主色色卡项 */
export interface GeorefVectorizePaletteItem {
    hex: string;
    rgb: [number, number, number];
    ratio: number;
    pixel_count: number;
}

/** 矢量化预检响应 */
export interface GeorefVectorizeInspectResult {
    status?: string;
    width: number;
    height: number;
    source_format: 'geotiff' | 'png' | 'jpeg' | 'webp';
    has_georef: boolean;
    georef_source: 'geotiff' | 'sidecar' | 'embedded_png' | 'none';
    crs: string;
    bbox_4326: number[];
    pixel_size_m: [number, number] | number[];
    has_alpha: boolean;
    transparent_ratio: number;
    suggested_mode: 'alpha' | 'color_classes';
    palette: GeorefVectorizePaletteItem[];
}

/** 多色板分类请求中的单个语义类别（支持多色合并） */
export interface GeorefVectorizeClassGroupPayload {
    class_id: string;
    class_cn: string;
    colors: string[];
    display_color?: string;
}

/** 矢量化执行配置（与后端 VectorizeConfig Pydantic 模型一致） */
export interface GeorefVectorizeConfig {
    mode: 'alpha' | 'color_classes';
    alpha_threshold?: number;
    alpha_class_id?: string;
    alpha_class_cn?: string;
    alpha_color?: string;
    classes?: GeorefVectorizeClassGroupPayload[];
    background_colors?: string[];
    color_tolerance?: number;
    morph_clean?: boolean;
    smooth_contour?: boolean;
    keep_holes?: boolean;
    min_area_m2?: number;
    simplify_px?: number;
    connectivity?: 4 | 8;
}

/** 矢量化响应头中的单类统计摘要 */
export interface GeorefVectorizeClassStat {
    class: string;
    class_cn: string;
    color: string;
    count: number;
    area_m2: number;
}

/**
 * 矢量化预检：检测 GeoTIFF 内置坐标 / 透明通道并聚类主色色板。
 */
export async function apiGeorefVectorizeInspect(
    formData: FormData,
    params: { max_colors?: number } = {},
    signal?: AbortSignal,
): Promise<GeorefVectorizeInspectResult> {
    const query: Record<string, number> = {};
    if (Number.isFinite(params.max_colors)) {
        query.max_colors = Math.max(2, Math.min(24, Math.floor(Number(params.max_colors))));
    }
    return backendAPI.post('/api/georef/vectorize/inspect', formData, {
        params: query,
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
    });
}

/**
 * 执行影像矢量化：GeoTIFF 或 PNG+sidecar → RFC 7946 (WGS84) GeoJSON blob。
 */
export async function apiGeorefVectorize(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/vectorize', formData, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...createRestoreProgressHandlers(onProgress),
        ...(signal ? { signal } : {}),
    });
}
