/**
 * 大范围 AI 影像分幅切割导出、ZIP 批处理与多子图融合合并 API。
 * 对应后端 /api/georef/{export-grid,from-geotiff-grid,restore-grid}。
 */
import type { AxiosResponse } from 'axios';
import backendAPI from './backend';
import { UPLOAD_REQUEST_TIMEOUT_MS } from '../config/publicRuntime';
import type { GeorefMetadata, GeorefRestoreProgress, GeorefStagedRestoreResult } from './georef';

export type GeorefGridPresetId = '1x1' | '2x2' | '3x3' | '4x4';
export type GeorefBlendMode = 'auto' | 'feather' | 'center_crop';

export interface GeorefGridTileSpec {
    tile_id: string;
    row: number;
    col: number;
    stem: string;
    image_filename: string;
    metadata_filename: string;
    core_extent: [number, number, number, number];
    metadata: GeorefMetadata;
}

export interface GeorefGridManifest {
    version: 1;
    grid_cols: number;
    grid_rows: number;
    overlap_ratio: number;
    parent_metadata: GeorefMetadata;
    mosaic_w: number;
    mosaic_h: number;
    tiles: GeorefGridTileSpec[];
}

export type GeorefPipelineTileStatus = 'pending' | 'running' | 'done' | 'error';

export interface GeorefPipelineTileItem {
    id: string;
    row: number;
    col: number;
    status: GeorefPipelineTileStatus;
    error: string;
    width: number;
    height: number;
}

export interface GeorefPipelineTileGrid {
    cols: number;
    rows: number;
    total: number;
    overlap_ratio: number;
    blend_mode: GeorefBlendMode;
    completed: number;
    failed: number;
    running: number;
    tiles: GeorefPipelineTileItem[];
}

export interface GeorefGridRestoreResult extends GeorefStagedRestoreResult {
    matched_tiles: number;
    total_tiles: number;
    missing_tiles: string[];
    blend_mode_used: 'feather' | 'center_crop';
    preview_data_url?: string;
    warning?: string;
}

function progressHandlers(onProgress?: (detail: GeorefRestoreProgress) => void) {
    if (!onProgress) return {};
    const report = (phase: 'upload' | 'download') => (event: any) => {
        const loaded = Number(event?.loaded);
        if (!Number.isFinite(loaded)) return;
        const total = Number(event?.total);
        onProgress({ phase, loaded, ...(Number.isFinite(total) && total > 0 ? { total } : {}) });
    };
    return { onUploadProgress: report('upload'), onDownloadProgress: report('download') };
}

/** 在线底图分幅切割并导出标准 ZIP 包。 */
export async function apiGeorefExportGrid(
    payload: {
        tile_url_template: string;
        bbox: number[];
        bbox_crs?: string;
        max_edge?: number;
        max_zoom?: number;
        aspect_ratio?: string;
        basemap_name?: string;
        grid_cols: number;
        grid_rows: number;
        overlap_ratio?: number;
        output_name?: string;
    },
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/export-grid', payload, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        silent: true,
        ...(signal ? { signal } : {}),
        ...progressHandlers(onProgress),
    });
}

/** 自有 GeoTIFF 分幅切割并导出标准 ZIP 包。 */
export async function apiGeorefFromGeoTiffGrid(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<AxiosResponse<Blob>> {
    return backendAPI.post('/api/georef/from-geotiff-grid', formData, {
        responseType: 'blob',
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...progressHandlers(onProgress),
    });
}

/** 上传多张编辑图（或 ZIP）+ 可选清单融合合并为一张暂存 GeoTIFF。 */
export async function apiGeorefRestoreGrid(
    formData: FormData,
    onProgress?: (detail: GeorefRestoreProgress) => void,
    signal?: AbortSignal,
): Promise<GeorefGridRestoreResult> {
    return backendAPI.post('/api/georef/restore-grid', formData, {
        params: { defer_download: true },
        timeout: UPLOAD_REQUEST_TIMEOUT_MS,
        headers: { 'Content-Type': null } as any,
        ...(signal ? { signal } : {}),
        ...progressHandlers(onProgress),
    });
}
