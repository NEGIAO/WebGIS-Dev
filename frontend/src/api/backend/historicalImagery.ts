import backendAPI from './client';

/** ESRI Wayback 单个快照条目（后端适配后的元数据）。 */
export interface WaybackCatalogLayer {
    id: string;
    provider?: string;
    date?: string;
    year?: number;
    layer_id?: string;
    code?: string;
    name?: string;
    /** 规范瓦片模板，占位符顺序为 {z}/{y}/{x}（TileMatrix/TileRow/TileCol）。 */
    tile_url_template?: string;
    /** 占位符顺序标记，当前恒为 'zyx'。 */
    tile_scheme?: string;
    /** @deprecated 兼容旧消费方的同值别名，优先读 tile_url_template。 */
    xyz_url?: string;
    /** 是否具备上游 metadataLayerUrl（支持真实拍摄日期与传感器查询）。 */
    has_metadata?: boolean;
}

/** Wayback 元数据同步状态。 */
export interface WaybackCatalogSyncState {
    status: string;
    last_attempt_at?: string | null;
    last_success_at?: string | null;
    error?: string;
}

/** 后端缓存的 ESRI Wayback 目录响应。 */
export interface WaybackCatalogResponse {
    provider?: { id: string; name: string };
    /** ESRI 官方 WMTS 1.0.0 Capabilities，对外共享 / ArcGIS Pro / QGIS 直接使用。 */
    wmts_capabilities_url?: string;
    total?: number;
    updated_at?: string | null;
    sync?: WaybackCatalogSyncState;
    layers: WaybackCatalogLayer[];
}

/** 真实卫星拍摄元数据（来源于 Esri metadataLayerUrl）。 */
export interface WaybackPointMetadata {
    /** 真实拍摄日期 YYYY-MM-DD（SRC_DATE / SRC_DATE2）。 */
    capture_date?: string | null;
    /** 供应商 / 传感器描述（NICE_DESC / NICE_NAME / SRC_DESC）。 */
    provider?: string | null;
    /** 地面分辨率（米，SRC_RES）。 */
    resolution_m?: number | null;
    /** 水平定位精度（米，SRC_ACC）。 */
    accuracy_m?: number | null;
}

/** 单瓦片上线版本与真实拍摄元数据响应。 */
export interface WaybackTileInfoResponse {
    release: string;
    canonical_release: string | null;
    exists: boolean;
    status: number;
    release_date?: string | null;
    canonical_date?: string | null;
    canonical_code?: string | null;
    changed_in_release?: boolean | null;
    tile: { z: number; x: number; y: number; lon: number; lat: number };
    metadata: WaybackPointMetadata | null;
    source: string;
}

/** 单点或视口变更期数条目。 */
export interface WaybackChangeEntry {
    id: string;
    layer_id: string;
    release_num: number;
    date: string;
    code?: string;
    name?: string;
    tile_url_template: string;
    tile_scheme: string;
    has_metadata?: boolean;
    /** 视口探测时返回：该期实际发生更新的瓦片数。 */
    changed_tiles?: number;
    /** 视口探测时返回：总采样瓦片数。 */
    sampled_tiles?: number;
    /** 视口探测时返回：变更覆盖比例（0..1）。 */
    coverage_ratio?: number;
}

/** 单点/单瓦片真实更新期数响应。 */
export interface WaybackChangesResponse {
    tile: { z: number; x: number; y: number; lon: number; lat: number };
    total_releases: number;
    changed_count: number;
    probe_requests?: number;
    cached?: boolean;
    changes: WaybackChangeEntry[];
}

/** 视口范围变更期数与覆盖率响应。 */
export interface WaybackViewportChangesResponse {
    z: number;
    total_tiles: number;
    sampled_tiles: number;
    total_releases: number;
    changed_count: number;
    mode: 'block' | 'sample' | 'empty';
    changes: WaybackChangeEntry[];
}

/** 取快照的规范瓦片模板（优先 tile_url_template，回退旧 xyz_url）。 */
export function resolveWaybackTileUrl(layer: WaybackCatalogLayer | null | undefined): string {
    return String(layer?.tile_url_template || layer?.xyz_url || '').trim();
}

/** 获取后端缓存的 ESRI Wayback 历史影像目录。 */
export function apiGetHistoricalImageryLayers(): Promise<WaybackCatalogResponse> {
    return backendAPI.get('/api/historical-imagery/esri-wayback/layers');
}

/** 查询单瓦片 canonical release 与真实拍摄元数据（silent：失败时由调用方回退）。 */
export function apiGetWaybackTileInfo(
    params: { release: string | number; z: number; x: number; y: number },
    options?: { silent?: boolean; timeout?: number; signal?: AbortSignal },
): Promise<WaybackTileInfoResponse> {
    return backendAPI.get('/api/historical-imagery/esri-wayback/tile-info', {
        params,
        silent: options?.silent ?? true,
        timeout: options?.timeout ?? 8000,
        signal: options?.signal,
    });
}

/** 查询单点/单瓦片真正发生影像更新的 Wayback 期数。 */
export function apiGetWaybackTileChanges(
    params: { z: number; x?: number; y?: number; lon?: number; lat?: number },
    options?: { silent?: boolean; timeout?: number; signal?: AbortSignal },
): Promise<WaybackChangesResponse> {
    return backendAPI.get('/api/historical-imagery/esri-wayback/changes', {
        params,
        silent: options?.silent ?? true,
        timeout: options?.timeout ?? 12000,
        signal: options?.signal,
    });
}

/** 查询视口范围各变更期数与瓦片覆盖率（优先 2D 块探测）。 */
export function apiGetWaybackViewportChanges(
    params: { bbox: string; z: number },
    options?: { silent?: boolean; timeout?: number; signal?: AbortSignal },
): Promise<WaybackViewportChangesResponse> {
    return backendAPI.get('/api/historical-imagery/esri-wayback/viewport-changes', {
        params,
        silent: options?.silent ?? true,
        timeout: options?.timeout ?? 15000,
        signal: options?.signal,
    });
}
