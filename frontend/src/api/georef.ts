/**
 * 功能名称：GeoTIFF ↔ PNG 坐标往返 API
 * 说    明：对应后端 /api/georef/{estimate,export,restore}；默认走主后端同源路径，
 *           复用登录态。导出/还原均不消耗下载配额（2026-12-11 用户确认）。
 */
import type { AxiosResponse } from 'axios';
import backendAPI from './backend';
import { BACKEND_REQUEST_TIMEOUT_MS, DOWNLOAD_REQUEST_TIMEOUT_MS } from '../config/publicRuntime';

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
export async function apiGeorefExport(payload: {
    tile_url_template: string;
    bbox: number[];
    bbox_crs?: string;
    max_edge?: number;
    max_zoom?: number;
    basemap_name?: string;
}): Promise<GeorefExportResult> {
    return backendAPI.post('/api/georef/export', payload, {
        timeout: DOWNLOAD_REQUEST_TIMEOUT_MS,
    });
}

/**
 * 把编辑后的 PNG/JPEG 回注为 GeoTIFF。
 * @returns 完整响应对象（需读取 Content-Disposition 与宽高比警告头）
 */
export async function apiGeorefRestore(formData: FormData): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/restore', formData, {
        responseType: 'blob',
        timeout: BACKEND_REQUEST_TIMEOUT_MS,
        // backendAPI 默认带 Content-Type: application/json；axios 1.20 会把 FormData
        // 整体 JSON.stringify 成字符串，导致后端收不到 image 文件而返回 422。
        // 置 null 让 axios 删除该头，由浏览器自动生成 multipart boundary。
        headers: { 'Content-Type': null } as any,
    });
}
