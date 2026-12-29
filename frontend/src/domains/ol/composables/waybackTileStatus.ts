/**
 * ESRI Wayback 瓦片版本与真实拍摄元数据探测。
 *
 * 优先调用主后端公开元数据端点 `/api/historical-imagery/esri-wayback/tile-info`
 * （官方 tilemap canonical release + metadataLayerUrl 真实拍摄日期/传感器/分辨率/精度）；
 * 后端不可达时平滑回退到 CF Worker `negiao-api` `/api/wayback/resolve`（HEAD 追 301）。
 */
import {
    apiGetWaybackTileChanges,
    apiGetWaybackTileInfo,
    type WaybackCatalogLayer,
    type WaybackPointMetadata,
} from '@/api/backend/historicalImagery';
import { WAYBACK_RESOLVE_URL } from '@/config/publicRuntime';
import { tileCenterLonLat } from './tileGridMath';

export interface WaybackTileCoords {
    release: string;
    z: number;
    y: number;
    x: number;
}

export interface WaybackTileStatus {
    /** 上游是否返回可用瓦片（404 时为 false，但 transport 正常） */
    ok: boolean;
    /** 上游 HTTP 状态码；transport 失败时为 null */
    status: number | null;
    /** 跳转后最终 release（瓦片实际「上线版本」） */
    release: string | null;
    /** 跳转后的最终瓦片 URL */
    finalUrl: string | null;
    /** Worker 回源时间（ISO 8601，带 +08:00 偏移） */
    fetchedAt: string | null;
}

export interface WaybackTileInsight {
    ok: boolean;
    status: number | null;
    release: string | null;
    metadata: WaybackPointMetadata | null;
    source: 'backend-tilemap' | 'worker-head';
}

const WAYBACK_TILE_COORDS_RE =
    /maptiles\.arcgis\.com\/arcgis\/rest\/services\/world_imagery\/wmts\/[^/]+\/[^/]+\/mapserver\/tile\/(\d+)\/(\d+)\/(\d+)\/(\d+)/i;

/** 从已实例化的 Wayback 瓦片 URL 提取 `{ release, z, y, x }`。 */
export function parseWaybackTileCoords(tileUrl: string): WaybackTileCoords | null {
    const match = WAYBACK_TILE_COORDS_RE.exec(String(tileUrl || ''));
    if (!match) return null;
    const z = Number(match[2]);
    const y = Number(match[3]);
    const x = Number(match[4]);
    if (![z, y, x].every(Number.isInteger)) return null;
    return { release: match[1], z, y, x };
}

/**
 * 查询瓦片实际生效的 release（CF Worker 兜底实现）。
 * @param tileUrl 已实例化的 Wayback 瓦片 URL（含 release/z/y/x）
 * @param endpoint Worker 探测接口，默认取公开运行时配置
 * @param timeoutMs 前端兜底超时；Worker 自身 6s 回源超时
 * @returns 结构化状态；网络/超时/响应异常统一返回 null，由调用方降级展示
 */
export async function resolveWaybackTileStatus(
    tileUrl: string,
    endpoint: string = WAYBACK_RESOLVE_URL,
    timeoutMs = 8000,
): Promise<WaybackTileStatus | null> {
    if (!tileUrl) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(`${endpoint}?tile=${encodeURIComponent(tileUrl)}`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        });
        if (!response.ok) return null;
        const data: any = await response.json();
        if (!data || typeof data.ok !== 'boolean') return null;
        const rawStatus = data.status;
        const status = rawStatus === null || rawStatus === undefined || rawStatus === ''
            ? NaN
            : Number(rawStatus);
        return {
            ok: data.ok,
            status: Number.isFinite(status) ? status : null,
            release: typeof data.release === 'string' ? data.release : null,
            finalUrl: typeof data.finalUrl === 'string' ? data.finalUrl : null,
            fetchedAt: typeof data.fetchedAt === 'string' ? data.fetchedAt : null,
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 优先经主后端 `tile-info` 获取 canonical release 与真实拍摄元数据；
 * 失败或 URL 无法解析坐标时回退到 CF Worker `/api/wayback/resolve`。
 */
export async function fetchWaybackTileInsight(
    tileUrl: string,
    options?: {
        workerEndpoint?: string;
        tileInfoLoader?: typeof apiGetWaybackTileInfo;
    },
): Promise<WaybackTileInsight | null> {
    if (!tileUrl) return null;
    const coords = parseWaybackTileCoords(tileUrl);
    if (coords) {
        const loader = options?.tileInfoLoader ?? apiGetWaybackTileInfo;
        try {
            const info = await loader({
                release: coords.release,
                z: coords.z,
                x: coords.x,
                y: coords.y,
            });
            if (info && typeof info.exists === 'boolean') {
                return {
                    ok: info.exists,
                    status: typeof info.status === 'number' ? info.status : info.exists ? 200 : 404,
                    release: info.canonical_release ?? null,
                    metadata: info.metadata ?? null,
                    source: 'backend-tilemap',
                };
            }
        } catch {
            // 后端不可达/尚未重启时平滑回退到 CF Worker
        }
    }

    const fallback = await resolveWaybackTileStatus(tileUrl, options?.workerEndpoint);
    if (!fallback) return null;
    return {
        ok: fallback.ok,
        status: fallback.status,
        release: fallback.release,
        metadata: null,
        source: 'worker-head',
    };
}

export interface TileGridField {
    key: string;
    label: string;
    value: string;
    kind: 'text' | 'url';
}

/**
 * 组装 Wayback 瓦片网格点击查询的扩展字段：
 * 优先走主后端 `tile-info`（canonical release + 真实拍摄日期/来源/分辨率/精度）与 `changes`；
 * 后端不可用时平滑回退到 CF Worker `/api/wayback/resolve`。
 */
export async function buildWaybackTileGridExtraFields(
    tileUrl: string,
    release: string,
    tileIdText: string,
    catalog: Record<string, WaybackCatalogLayer>,
): Promise<TileGridField[]> {
    const snapshot = catalog[release];
    const tileId = String(tileIdText || '').split('/').map(Number);
    const hasValidTileId = tileId.length === 3 && tileId.every((n) => Number.isInteger(n));

    const [probe, changesData] = await Promise.all([
        fetchWaybackTileInsight(tileUrl),
        hasValidTileId
            ? apiGetWaybackTileChanges({ z: tileId[0], x: tileId[1], y: tileId[2] }).catch(() => null)
            : Promise.resolve(null),
    ]);
    const canonicalRelease: string | null = !probe || !probe.ok
        ? null
        : probe.release
            ? probe.release
            : probe.source === 'worker-head'
                ? release
                : null;
    const live = canonicalRelease ? catalog[canonicalRelease] : null;
    const meta = probe?.metadata ?? null;

    let officialUrl = 'https://livingatlas.arcgis.com/wayback/';
    if (hasValidTileId) {
        const [z, x, y] = tileId as [number, number, number];
        const [lon, lat] = tileCenterLonLat(z, x, y);
        officialUrl =
            `https://livingatlas.arcgis.com/wayback/#mapCenter=${lon.toFixed(5)}%2C${lat.toFixed(5)}%2C${z}` +
            `&mode=explore&active=${release}`;
    }

    const extra: TileGridField[] = [
        {
            key: '快照日期',
            label: '快照日期',
            value: snapshot?.date ? `${snapshot.date}（整版发布日期）` : '查询不到',
            kind: 'text',
        },
        {
            key: '上线日期',
            label: '上线日期',
            value: !probe
                ? '查询不到（探测暂不可用，请稍后重试）'
                : canonicalRelease
                    ? live?.date
                        ? `${live.date}（${live.code || canonicalRelease}）`
                        : `查询不到（版本 ${canonicalRelease} 未在目录中）`
                    : '查询不到（官方未返回可用瓦片信息）',
            kind: 'text',
        },
        {
            key: '更新状态',
            label: '更新状态',
            value: canonicalRelease === release ? '本次更新' : canonicalRelease ? '沿用更早版本' : '查询不到',
            kind: 'text',
        },
    ];

    if (meta?.capture_date) {
        extra.push({ key: '实际拍摄日期', label: '实际拍摄日期', value: meta.capture_date, kind: 'text' });
    }
    if (meta?.provider) {
        extra.push({ key: '影像来源', label: '影像来源', value: meta.provider, kind: 'text' });
    }
    if (typeof meta?.resolution_m === 'number') {
        extra.push({ key: '影像分辨率', label: '影像分辨率', value: `${meta.resolution_m} m`, kind: 'text' });
    }
    if (typeof meta?.accuracy_m === 'number') {
        extra.push({ key: '定位精度', label: '定位精度', value: `±${meta.accuracy_m} m`, kind: 'text' });
    }
    if (changesData && Array.isArray(changesData.changes)) {
        const recentDates = changesData.changes.slice(0, 5).map((item) => item.date).filter(Boolean);
        const suffix = recentDates.length
            ? `（最近：${recentDates.join('、')}${changesData.changed_count > recentDates.length ? '…' : ''}）`
            : '';
        extra.push({
            key: '本位置变更期数',
            label: '本位置变更期数',
            value: `${changesData.changed_count} / ${changesData.total_releases} 期${suffix}`,
            kind: 'text',
        });
    }

    extra.push({ key: '官方查询网址', label: '官方查询网址', value: officialUrl, kind: 'url' });

    if (!meta?.capture_date) {
        extra.push({
            key: '说明',
            label: '说明',
            value: probe?.source === 'worker-head'
                ? '当前走边缘版本探测回退，未获取到真实拍摄日期；可前往官方 Wayback 页面查看详情。'
                : '官方 metadataLayerUrl 暂未返回该位置的拍摄日期；若快照日期与上线日期不一致，说明该瓦片在本快照中沿用更早版本。',
            kind: 'text',
        });
    }
    return extra;
}
