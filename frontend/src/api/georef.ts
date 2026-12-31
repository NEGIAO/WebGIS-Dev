/**
 * 功能名称：AI 影像地理重建与矢量化 API
 * 说    明：对应后端 /api/georef/{estimate,export,restore,staged/{id}/download,restore-3d,vectorize/inspect,vectorize}；
 *           默认走主后端同源路径，复用登录态。导出/还原/矢量化均不消耗下载配额（2026-12-11 用户确认）。
 */
import type { AxiosResponse } from 'axios';
import backendAPI from './backend';
import {
    BACKEND_REQUEST_TIMEOUT_MS,
    DOWNLOAD_REQUEST_TIMEOUT_MS,
    GEOREF_AI_REQUEST_TIMEOUT_MS,
    UPLOAD_REQUEST_TIMEOUT_MS,
} from '../config/publicRuntime';

import type { GeorefPipelineTileGrid } from './georefGrid';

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
    grid_cols?: number;
    grid_rows?: number;
    sub_count?: number;
    mosaic_w?: number;
    mosaic_h?: number;
    overlap_ratio?: number;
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

/** 后端 from-geotiff 响应（仅 JSON 时 image_base64 为空串） */
export interface GeorefFromTiffResult {
    status: string;
    image_base64: string;
    image_filename: string;
    metadata_filename: string;
    metadata: GeorefMetadata;
    info: {
        native_w: number;
        native_h: number;
        out_w: number;
        out_h: number;
        band_count: number;
        has_alpha: boolean;
        crs: string;
        bbox_4326: number[];
        resolution_m: number;
        ground_width_m: number;
        ground_height_m: number;
        resampled: boolean;
        north_up_warped: boolean;
    };
}

/** 步骤 3 `defer_download=true` 暂存 GeoTIFF 的轻量响应 */
export interface GeorefStagedRestoreResult {
    status: string;
    raster_id: string;
    filename: string;
    size_bytes: number;
    width: number;
    height: number;
    band_count: number;
    alpha_preserved: boolean;
    aspect_warning: boolean;
    downscaled: boolean;
    expires_in_sec: number;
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
    aspectRatio?: string,
    grid?: { cols: number; rows: number; overlapRatio?: number },
): Promise<GeorefEstimateResult> {
    const params: Record<string, string | number> = {
        bbox: bbox.join(','),
        max_edge: maxEdge,
    };
    if (typeof maxZoom === 'number' && Number.isFinite(maxZoom) && maxZoom >= 1 && maxZoom <= 22) {
        params.max_zoom = Math.floor(maxZoom);
    }
    if (aspectRatio) params.aspect_ratio = aspectRatio;
    if (grid && grid.cols * grid.rows > 1) {
        params.grid_cols = grid.cols;
        params.grid_rows = grid.rows;
        if (Number.isFinite(grid.overlapRatio)) params.overlap_ratio = Number(grid.overlapRatio);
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
        aspect_ratio?: string;
        basemap_name?: string;
    },
    onProgress?: (detail: { loaded: number; total?: number }) => void,
    signal?: AbortSignal,
): Promise<GeorefExportResult> {
    return backendAPI.post('/api/georef/export', payload, {
        timeout: DOWNLOAD_REQUEST_TIMEOUT_MS,
        // 由调用方按 detailCode 统一展示精准提示，避免拦截器与业务层双弹 toast
        silent: true,
        ...(signal ? { signal } : {}),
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
 * 生成上传/下载字节进度回调（restore / restore-3d / vectorize 共用）。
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
 * 把编辑后的 PNG/JPEG 回注为 GeoTIFF（默认直接返回 TIFF Blob，保持既有契约）。
 */
export async function apiGeorefRestore(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/restore', formData, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...createRestoreProgressHandlers(onProgress),
    });
}

/**
 * 上传自有 GeoTIFF，提取 `.georef.json` 或导出带内嵌坐标的 PNG。
 */
export async function apiGeorefFromGeoTiff(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<GeorefFromTiffResult> {
    return backendAPI.post('/api/georef/from-geotiff', formData, {
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...createRestoreProgressHandlers(onProgress),
    });
}

/**
 * 步骤 3 坐标重建（暂存模式）：后端写回 GeoTIFF 后暂存于当前用户隔离缓存，
 * 仅返回轻量 JSON 与 `raster_id`，避免紧接步骤 4 矢量化时重复上传/下载大文件。
 */
export async function apiGeorefRestoreStaged(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<GeorefStagedRestoreResult> {
    return backendAPI.post('/api/georef/restore', formData, {
        params: { defer_download: true },
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...(onProgress
            ? {
                  onUploadProgress: (event: any) => {
                      const loaded = Number(event?.loaded);
                      if (!Number.isFinite(loaded)) return;
                      const total = Number(event?.total);
                      onProgress({
                          phase: 'upload',
                          loaded,
                          ...(Number.isFinite(total) && total > 0 ? { total } : {}),
                      });
                  },
              }
            : {}),
    });
}

/**
 * 按需下载步骤 3 暂存在后端的 GeoTIFF Blob。
 */
export async function apiGeorefDownloadStaged(
    rasterId: string,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.get(`/api/georef/staged/${encodeURIComponent(rasterId)}/download`, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
        ...(onProgress
            ? {
                  onDownloadProgress: (event: any) => {
                      const loaded = Number(event?.loaded);
                      if (!Number.isFinite(loaded)) return;
                      const total = Number(event?.total);
                      onProgress({
                          phase: 'download',
                          loaded,
                          ...(Number.isFinite(total) && total > 0 ? { total } : {}),
                      });
                  },
              }
            : {}),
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
    signal?: AbortSignal,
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
        ...(signal ? { signal } : {}),
        ...createRestoreProgressHandlers(onProgress),
    });
}

/** 矢量化提取模式 */
export type GeorefVectorizeMode = 'alpha' | 'color_classes' | 'rgb_direct' | 'parcel_instances';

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
    parcel_candidate_ratio?: number;
    suggested_mode: GeorefVectorizeMode;
    palette: GeorefVectorizePaletteItem[];
}

/** 多色板/直提 RGB 请求中的单个语义类别（支持多色合并） */
export interface GeorefVectorizeClassGroupPayload {
    class_id: string;
    class_cn: string;
    colors: string[];
    display_color?: string;
}

/** 矢量化执行配置（与后端 VectorizeConfig Pydantic 模型一致） */
export interface GeorefVectorizeConfig {
    mode: GeorefVectorizeMode;
    alpha_threshold?: number;
    alpha_class_id?: string;
    alpha_class_cn?: string;
    alpha_color?: string;
    classes?: GeorefVectorizeClassGroupPayload[];
    background_colors?: string[];
    color_tolerance?: number;
    parcel_class_id?: string;
    parcel_class_cn?: string;
    parcel_min_saturation?: number;
    parcel_flat_tol?: number;
    parcel_border_max_v?: number;
    parcel_border_expand_px?: number;
    morph_clean?: boolean;
    smooth_contour?: boolean;
    keep_holes?: boolean;
    seamless?: boolean;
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
 * 矢量化预检：检测 GeoTIFF 内置坐标 / 透明通道并聚类主色色板（支持 raster_id 零上传复用）。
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
 * 执行影像矢量化：GeoTIFF / PNG+sidecar / 缓存 raster_id → RFC 7946 (WGS84) GeoJSON blob。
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

/** 通用 AI 生图 API 协议类型 */
export type GeorefAiProtocol =
    | 'auto'
    | 'openai_edits'
    | 'openai_chat'
    | 'openai_generations'
    | 'gemini'
    | 'generic_multipart';

/** 步骤 3 栅格模式三通道 */
export type GeorefAiChannel = 'platform' | 'custom' | 'manual';

/** 公开态平台生图 API 状态（不含密钥与完整 URL） */
export interface GeorefPlatformAiConfig {
    is_configured: boolean;
    model: string;
    protocol: GeorefAiProtocol;
    api_host: string;
    quota_cost?: number;
}

/** 管理员态平台生图 API 配置 */
export interface GeorefAdminAiConfig {
    api_url: string;
    api_key: string;
    model: string;
    protocol: GeorefAiProtocol;
    extra_body: Record<string, any>;
    quota_cost?: number;
    is_configured: boolean;
}

/** /api/georef/ai-generate 响应 */
export interface GeorefAiGenerateResult {
    status: string;
    restored: boolean;
    protocol_used: GeorefAiProtocol;
    quota?: Record<string, any> | null;
    quota_cost?: number;
    generated: {
        width: number;
        height: number;
        mime_type: string;
        size_bytes: number;
        preview_data_url: string;
        text_note: string;
        image_base64?: string;
    };
    staged: (GeorefStagedRestoreResult & { has_source_image?: boolean }) | null;
}

/**
 * 读取平台生图 API 公开状态（不含 API Key 与完整路径）。
 */
export async function apiGeorefAiConfig(): Promise<{ status: string; data: GeorefPlatformAiConfig }> {
    return backendAPI.get('/api/georef/ai-config', { silent: true } as any);
}

/**
 * 调用平台或自定义生图 API，并在存在坐标元数据时一次往返自动回注暂存 GeoTIFF。
 */
export async function apiGeorefAiGenerate(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<GeorefAiGenerateResult> {
    return backendAPI.post('/api/georef/ai-generate', formData, {
        timeout: GEOREF_AI_REQUEST_TIMEOUT_MS,
        silent: true,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...(onProgress
            ? {
                  onUploadProgress: (event: any) => {
                      const loaded = Number(event?.loaded);
                      if (!Number.isFinite(loaded)) return;
                      const total = Number(event?.total);
                      onProgress({
                          phase: 'upload',
                          loaded,
                          ...(Number.isFinite(total) && total > 0 ? { total } : {}),
                      });
                  },
              }
            : {}),
    });
}

/**
 * 按需下载与暂存 GeoTIFF 关联的 AI 原始生成图。
 */
export async function apiGeorefDownloadStagedSourceImage(
    rasterId: string,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.get(`/api/georef/staged/${encodeURIComponent(rasterId)}/source-image`, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
    });
}

/**
 * 管理员：读取平台生图 API 配置（含 api_key 完整值）。
 */
export async function apiAdminGetGeorefAiConfig(): Promise<{ status: string; data: GeorefAdminAiConfig }> {
    return backendAPI.get('/api/admin/georef/ai-config');
}

/**
 * 管理员：更新平台生图 API 配置。
 */
export async function apiAdminUpdateGeorefAiConfig(payload: {
    api_url?: string;
    api_key?: string;
    model?: string;
    protocol?: GeorefAiProtocol;
    extra_body?: Record<string, any> | string;
    quota_cost?: number;
    clear_api_key?: boolean;
}): Promise<{ status: string; message?: string; data: Omit<GeorefAdminAiConfig, 'api_key'> }> {
    return backendAPI.post('/api/admin/georef/ai-config', payload);
}

/** 一键流水线阶段 ID */
export type GeorefPipelineStageId = 'prepare' | 'generate' | 'restore' | 'vectorize';
export type GeorefPipelineStageStatus = 'pending' | 'running' | 'done' | 'skipped' | 'error' | 'cancelled';

export interface GeorefPipelineStage {
    id: GeorefPipelineStageId;
    status: GeorefPipelineStageStatus;
    detail: string;
    elapsed_ms: number;
}

export interface GeorefPipelineVectorSummary {
    filename: string;
    size_bytes: number;
    feature_count: number;
    repaired_count: number;
    total_area_m2: number;
    mode: string;
    classes: GeorefVectorizeClassStat[];
}

export interface GeorefPipelineResult {
    protocol_used: GeorefAiProtocol;
    text_note: string;
    metadata: GeorefMetadata;
    staged: GeorefStagedRestoreResult & {
        has_source_image?: boolean;
        has_vector?: boolean;
    };
    vector: GeorefPipelineVectorSummary | null;
}

export interface GeorefPipelineSnapshot {
    status?: string;
    job_id: string;
    state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
    current_stage: GeorefPipelineStageId;
    auto_vectorize: boolean;
    elapsed_ms: number;
    stages: GeorefPipelineStage[];
    ref_preview_data_url: string;
    ai_preview_data_url: string;
    warning: string;
    error: string;
    error_code: string;
    quota: Record<string, any> | null;
    quota_cost: number;
    resumable?: boolean;
    resume_from_stage?: GeorefPipelineStageId | null;
    resume_expires_in_sec?: number;
    resumed_from_job_id?: string;
    tile_grid?: GeorefPipelineTileGrid | null;
    result: GeorefPipelineResult | null;
}

/**
 * 启动一键后台异步流水线（准备影像 → AI 生图 → 回注 GeoTIFF → 可选矢量化）。
 */
export async function apiGeorefPipelineStart(
    formData: FormData,
    signal?: AbortSignal,
): Promise<GeorefPipelineSnapshot> {
    return backendAPI.post('/api/georef/pipeline/start', formData, {
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        silent: true,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
    });
}

/**
 * 从已完成检查点续跑一键流水线（避免重复抓图或重复生图扣费）。
 */
export async function apiGeorefPipelineResume(
    jobId: string,
    formData?: FormData,
    signal?: AbortSignal,
): Promise<GeorefPipelineSnapshot> {
    return backendAPI.post(`/api/georef/pipeline/${encodeURIComponent(jobId)}/resume`, formData ?? new FormData(), {
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        silent: true,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
    });
}

/**
 * 轻量轮询一键流水线进度与预览图。
 */
export async function apiGeorefPipelineStatus(
    jobId: string,
    signal?: AbortSignal,
): Promise<GeorefPipelineSnapshot> {
    return backendAPI.get(`/api/georef/pipeline/${encodeURIComponent(jobId)}`, {
        timeout: Math.max(BACKEND_REQUEST_TIMEOUT_MS, 40000),
        silent: true,
        ...(signal ? { signal } : {}),
    } as any);
}

/**
 * 取消运行中的一键流水线任务。
 */
export async function apiGeorefPipelineCancel(
    jobId: string,
): Promise<GeorefPipelineSnapshot> {
    return backendAPI.post(`/api/georef/pipeline/${encodeURIComponent(jobId)}/cancel`, null, {
        timeout: Math.max(BACKEND_REQUEST_TIMEOUT_MS, 40000),
        silent: true,
    } as any);
}

/**
 * 按需下载暂存条目关联的矢量化 GeoJSON。
 */
export async function apiGeorefDownloadStagedVector(
    rasterId: string,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.get(`/api/georef/staged/${encodeURIComponent(rasterId)}/vector`, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
    });
}
