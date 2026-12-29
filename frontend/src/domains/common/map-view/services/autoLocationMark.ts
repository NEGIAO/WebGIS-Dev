/**
 * IP 定位候选构造 + 进入系统自动定位标记（V3.7.13）。
 *
 * 本文件是 IP 定位请求的**单一事实来源**：
 * - `fetchIpLocationCandidate` 供 `useUserLocation.buildIpCandidate` 与入口自动标记共用；
 * - `markIpLocationFromBackend` 负责进入系统时非阻塞调用，成功即写 loc=ip。
 *
 * 用户进入系统后的定位只有三种结果：
 * 1. 用户授权 GPS 成功 → loc=gps（由现有 zoomToUser 流程写入，带 p 编码）
 * 2. 后端 IP 定位成功 → loc=ip（本模块负责，无 p 编码）
 * 3. 都失败 → 不写 loc（不留占位值）
 *
 * 兼容后端两种返回：
 * - 旧版：extent 四元数组，需取中心并做 GCJ-02→WGS-84 转换；
 * - 新版：直接 latitude/longitude（WGS-84），extent 为 null。
 */
import { apiLocationIpLocate } from '@/api/backend/location';
import { gcj02ToWgs84 } from '@common/data-import/crs/coordTransform';
import {
    estimateExtentAccuracyMeters,
    getExtentCenter,
    markLocationSuccessFlagInUrl,
} from '@common/map-view/userLocationMath';
import { setGlobalUserLocationContext } from '@common/map-view/services/userLocationContext';

/** 与 useUserLocation 的 LocationCandidate 同形（避免循环引用，不直接 import 类型） */
export interface IpLocationCandidate {
    source: 'ip';
    lon: number;
    lat: number;
    accuracyMeters: number;
    ipResult: any;
}

const IP_LOCATION_CACHE_TTL_MS = 60 * 1000;
let autoMarkPromise: Promise<boolean> | null = null;
const ipLocationInFlight = new Map<string, Promise<IpLocationCandidate | null>>();
const ipLocationCache = new Map<string, { value: IpLocationCandidate; expiresAt: number }>();

/** 清理 IP 定位候选缓存、在途映射与自动标记一次性 Promise（供单元测试使用）。 */
export function clearIpLocationCandidateCache(): void {
    autoMarkPromise = null;
    ipLocationInFlight.clear();
    ipLocationCache.clear();
}

/**
 * 将 IP 定位返回的城市范围统一归一化到 WGS-84（[minLon, minLat, maxLon, maxLat]）。
 * 仅在 coordSystem 显式为 'gcj02' 时执行 GCJ-02 → WGS-84 转换，避免对 WGS-84 范围二次纠偏。
 */
export function normalizeIpExtentToWgs84(
    extent: number[],
    coordSystem?: string | null,
): [number, number, number, number] {
    const minLon = Math.min(Number(extent[0]), Number(extent[2]));
    const minLat = Math.min(Number(extent[1]), Number(extent[3]));
    const maxLon = Math.max(Number(extent[0]), Number(extent[2]));
    const maxLat = Math.max(Number(extent[1]), Number(extent[3]));
    if (String(coordSystem || '').toLowerCase() === 'gcj02') {
        const [wgsMinLon, wgsMinLat] = gcj02ToWgs84(minLon, minLat);
        const [wgsMaxLon, wgsMaxLat] = gcj02ToWgs84(maxLon, maxLat);
        return [wgsMinLon, wgsMinLat, wgsMaxLon, wgsMaxLat];
    }
    return [minLon, minLat, maxLon, maxLat];
}

/**
 * 调用后端 ip-locate 并构造定位候选（纯请求，无 URL/上下文副作用）。
 *
 * @param ip 指定 IP（空串表示用请求方公网 IP）
 * @param preferFreeService 是否优先免费服务（跳过高德，兼容旧 zoomToUserCityByIp 开关）
 * @returns IP 定位候选；失败时由 axios Interceptor 抛错（配额异常由调用方按需上抛）
 */
export async function fetchIpLocationCandidate(
    ip = '',
    preferFreeService = false,
): Promise<IpLocationCandidate | null> {
    const normalizedIp = String(ip || '').trim();
    const cacheKey = `${normalizedIp}|${preferFreeService ? '1' : '0'}`;
    const now = Date.now();
    const cached = ipLocationCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
        return cached.value;
    }
    if (cached) {
        ipLocationCache.delete(cacheKey);
    }

    const inFlight = ipLocationInFlight.get(cacheKey);
    if (inFlight) {
        return inFlight;
    }

    const request = (async (): Promise<IpLocationCandidate | null> => {
        const result: any = await apiLocationIpLocate(normalizedIp, {
            preferFreeService,
            silent: true,
        });
        if (!result?.ok) return null;

        const rawExtent = Array.isArray(result.extent) && result.extent.length >= 4 ? result.extent : null;
        const coordSystem = result.coordSystem ?? (result.source === 'amap' ? 'gcj02' : null);
        const extent = rawExtent ? normalizeIpExtentToWgs84(rawExtent, coordSystem) : null;
        const center = extent && extent.every(Number.isFinite) ? getExtentCenter(extent) : null;

        let lon: number;
        let lat: number;
        let accuracyMeters: number;

        if (center && extent) {
            // 旧版：范围按 coordSystem 归一化为 WGS-84 后取中心与精度估算
            lon = center.lon;
            lat = center.lat;
            accuracyMeters = estimateExtentAccuracyMeters(extent);
        } else {
            // 新版：后端直接返回经纬度（WGS-84），无 extent 不阻断定位成功。
            // 修复：后端可能返回 null（如高德未给经纬度），Number(null)=0 会被误判为
            // 有效坐标 (0,0) 并把地图定位到几内亚湾——必须先校验原始值是有限数。
            const rawLng = result.longitude;
            const rawLat = result.latitude;
            if (!Number.isFinite(rawLng) || !Number.isFinite(rawLat)) return null;
            lon = Number(rawLng);
            lat = Number(rawLat);
            accuracyMeters = 50000;
        }

        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
        const candidate: IpLocationCandidate = { source: 'ip', lon, lat, accuracyMeters, ipResult: result };
        ipLocationCache.set(cacheKey, {
            value: candidate,
            expiresAt: Date.now() + IP_LOCATION_CACHE_TTL_MS,
        });
        return candidate;
    })().finally(() => {
        if (ipLocationInFlight.get(cacheKey) === request) {
            ipLocationInFlight.delete(cacheKey);
        }
    });

    ipLocationInFlight.set(cacheKey, request);
    return request;
}

/**
 * 进入系统自动 IP 定位并标记 loc=ip（整页只执行一次，失败静默）。
 *
 * @param routePath 当前路由路径（由调用方传入，避免依赖 location.hash 的写入时序；
 *                  省略时从 location.hash 推断）
 * @returns 是否成功标记（失败/已有 GPS/已执行过均返回 false）
 */
export function markIpLocationFromBackend(routePath?: string): Promise<boolean> {
    // 仅地图主页 /home 标记：根路径 / 是落地页、/register 等页面不需要定位信息。
    // 在占用一次性 Promise 之前判断，确保后续进入 /home 仍可触发。
    let path = String(routePath || '').trim();
    if (!path) {
        const hashText = typeof window === 'undefined' ? '' : String(window.location.hash || '');
        path = (hashText.startsWith('#') ? hashText.slice(1) : hashText).split('?')[0] || '/';
    }
    if (path !== '/home') return Promise.resolve(false);

    if (autoMarkPromise) return autoMarkPromise;

    autoMarkPromise = (async (): Promise<boolean> => {
        try {
            // 已有 GPS 标记时不覆盖：GPS 优先级最高（沿用 userLocationMath 的判定口径）
            const hash = String(window.location.hash || '');
            const queryIndex = hash.indexOf('?');
            const params = new URLSearchParams(queryIndex >= 0 ? hash.slice(queryIndex + 1) : '');
            if (params.get('loc') === 'gps') return false;

            const candidate = await fetchIpLocationCandidate('');
            if (!candidate) return false;

            const result = candidate.ipResult;
            const context = setGlobalUserLocationContext({
                lon: candidate.lon,
                lat: candidate.lat,
                accuracy: candidate.accuracyMeters,
                accuracyMeters: candidate.accuracyMeters,
                source: 'ip',
                timestamp: Date.now(),
                encodedLocation: {
                    formattedAddress: `${result.province || ''}${result.city || ''}`.trim(),
                    province: String(result.province || ''),
                    city: String(result.city || ''),
                    district: '',
                    township: '',
                    adcode: String(result.adcode || ''),
                    businessAreas: [],
                },
            });
            if (!context) return false;

            markLocationSuccessFlagInUrl('ip');
            return true;
        } catch {
            // 定位失败静默：按用户语义不写任何 loc 参数
            return false;
        }
    })();

    return autoMarkPromise;
}
