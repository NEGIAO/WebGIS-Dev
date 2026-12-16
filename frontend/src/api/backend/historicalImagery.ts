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

/** 取快照的规范瓦片模板（优先 tile_url_template，回退旧 xyz_url）。 */
export function resolveWaybackTileUrl(layer: WaybackCatalogLayer | null | undefined): string {
    return String(layer?.tile_url_template || layer?.xyz_url || '').trim();
}

/** 获取后端缓存的 ESRI Wayback 历史影像目录。 */
export function apiGetHistoricalImageryLayers(): Promise<WaybackCatalogResponse> {
    return backendAPI.get('/api/historical-imagery/esri-wayback/layers');
}
