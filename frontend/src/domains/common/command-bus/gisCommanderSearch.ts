/**
 * GISCommander 地理编码、周边意图识别与分级检索逻辑（从 GISCommander.ts 拆分）。
 */
import { apiAddressGeocode, apiReverseGeocodeWithFallback } from '@/api/index';
import {
    fetchLocationResultsByService,
    searchWithAmapAround,
    searchWithNominatim,
} from '@/api/locationSearch';
import { DEFAULT_SEARCH_ZOOM, MAX_SEARCH_ZOOM } from '@common/utils/mapDefaults';

const NEARBY_INTENT_PATTERN = /(附近|周边|周围|最近的)/;
const NEARBY_STRIP_PATTERN = /(附近|周边|周围|最近的|搜索|查找|查询|寻找|看看|显示|一下|找|的)/g;

/** 去掉「附近/周边」等意图词与动词，留下可检索的类目词（「搜索附近的餐馆」→「餐馆」） */
export function stripNearbyWords(query: unknown): string {
    return String(query || '').replace(NEARBY_STRIP_PATTERN, '').trim();
}

/** 判断查询是否属于周边检索意图 */
export function isNearbyIntent(query: unknown): boolean {
    return NEARBY_INTENT_PATTERN.test(String(query || ''));
}

function getErrMsg(error: unknown, fallback = 'unknown'): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error) {
        const msg = (error as { message?: unknown }).message;
        if (typeof msg === 'string' && msg) return msg;
    }
    return fallback;
}

/** 通过 Nominatim（OpenStreetMap）地理编码：国际地名或 Amap 未命中时的降级路径 */
export async function geocodeWithNominatim(query: unknown): Promise<{
    lng: number;
    lat: number;
    formattedAddress: string;
} | null> {
    const { items } = await searchWithNominatim({ keywords: String(query || ''), pageSize: 1 });
    const best = Array.isArray(items) && items[0];
    if (!best) return null;
    const lng = Number(best.lon);
    const lat = Number(best.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng, lat, formattedAddress: best.display_name || best.name || String(query || '') };
}

export function createSearchAndZoomHandler(deps: {
    getMapContext?: () => any;
    execute: (command: string, params?: Record<string, any>) => Promise<any>;
    addSearchResultLayer: (params: { name: string; lng: number; lat: number; address: string }) => Promise<any>;
}) {
    const { getMapContext, execute, addSearchResultLayer } = deps;
    let cityCache = { key: '', value: '' };

    function readCurrentCenter(): { lng: number; lat: number } | null {
        const context = typeof getMapContext === 'function' ? getMapContext() : null;
        const lng = Number(context?.center?.lng);
        const lat = Number(context?.center?.lat);
        return Number.isFinite(lng) && Number.isFinite(lat) ? { lng, lat } : null;
    }

    async function resolveCurrentCity(): Promise<string> {
        const center = readCurrentCenter();
        if (!center) return '';
        const key = `${center.lng.toFixed(2)},${center.lat.toFixed(2)}`;
        if (cityCache.key === key) return cityCache.value;

        let cityName = '';
        try {
            const { data } = await apiReverseGeocodeWithFallback(center.lng, center.lat, { silent: true });
            cityName = String(data?.city || data?.province || data?.adcode || '').trim();
        } catch (error: unknown) {
            console.warn(`[GISCommander] 解析当前城市失败：${getErrMsg(error)}`);
        }
        cityCache = { key, value: cityName };
        return cityName;
    }

    async function searchAmapAround(query: string) {
        const center = readCurrentCenter();
        if (!center) return null;
        const keyword = stripNearbyWords(query);
        if (!keyword) return null;
        for (const radius of [5000, 50000]) {
            try {
                const { items } = await searchWithAmapAround({
                    keywords: keyword,
                    lng: center.lng,
                    lat: center.lat,
                    radius,
                    pageSize: 1,
                });
                const hit = (items || [])[0];
                if (hit) {
                    return {
                        lng: hit.lon,
                        lat: hit.lat,
                        address: hit.display_name || hit.name,
                        provider: 'amap-around',
                    };
                }
            } catch (error: unknown) {
                console.warn(`[GISCommander] 高德周边检索失败「${query}」(r=${radius})：${getErrMsg(error)}`);
            }
        }
        return null;
    }

    async function searchAmapGeocode(query: string, cityName = '') {
        try {
            const geocodeResult = await apiAddressGeocode(query, cityName, { silent: true });
            const result = geocodeResult?.data;
            if (result && Number.isFinite(result.lng) && Number.isFinite(result.lat)) {
                return {
                    lng: result.lng,
                    lat: result.lat,
                    address: result.formattedAddress || query,
                    provider: 'amap',
                };
            }
        } catch (error: unknown) {
            console.warn(`[GISCommander] 高德地理编码未命中「${query}」：${getErrMsg(error)}`);
        }
        return null;
    }

    async function searchAmapPoiText(query: string, cityName = '') {
        try {
            const { items } = await fetchLocationResultsByService({
                service: 'amap',
                keywords: query,
                city: cityName,
                pageSize: 5,
            });
            const hit = (items || []).find(
                (item: any) => Number.isFinite(item.lon) && Number.isFinite(item.lat),
            );
            if (hit) {
                return {
                    lng: hit.lon,
                    lat: hit.lat,
                    address: hit.display_name || hit.name,
                    provider: cityName ? 'amap-poi-city' : 'amap-poi',
                };
            }
        } catch (error: unknown) {
            console.warn(`[GISCommander] 高德 POI 检索未命中「${query}」：${getErrMsg(error)}`);
        }
        return null;
    }

    return async function searchAndZoom({
        query,
        city = '',
        zoom = DEFAULT_SEARCH_ZOOM,
        engine = 'auto',
    }: { query?: string; city?: string; zoom?: number; engine?: string } = {}) {
        const normalizedQuery = String(query || '').trim();
        if (!normalizedQuery) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'Search query cannot be empty' };
        }
        const targetZoom = Math.min(Math.max(Number(zoom) || DEFAULT_SEARCH_ZOOM, 0), MAX_SEARCH_ZOOM);

        async function locate(lng: number, lat: number, address: string, provider: string) {
            const commandResult = await execute('setViewCenter', { lng, lat, zoom: targetZoom });
            if (!commandResult.success) return commandResult;
            let layerName;
            try {
                const layerResult = await addSearchResultLayer({ name: address, lng, lat, address });
                if (layerResult?.success) layerName = layerResult.layerName;
            } catch (error: unknown) {
                console.warn(`[GISCommander] 搜索结果落图失败：${getErrMsg(error)}`);
            }
            return {
                ...commandResult,
                message: `Located "${address}" at (${lng.toFixed(6)}, ${lat.toFixed(6)}) [${provider}]${
                    layerName ? `; layer added to TOC: ${layerName}` : ''
                }`,
                location: { lng, lat, address, provider },
                ...(layerName ? { layerName } : {}),
            };
        }

        try {
            if (engine === 'auto' || engine === 'amap') {
                const poiQuery = isNearbyIntent(normalizedQuery)
                    ? (stripNearbyWords(normalizedQuery) || normalizedQuery)
                    : normalizedQuery;
                const amapAttempts = [
                    () => searchAmapGeocode(normalizedQuery, city),
                    () => searchAmapAround(poiQuery),
                    async () => {
                        const cityName = await resolveCurrentCity();
                        return cityName ? searchAmapPoiText(poiQuery, cityName) : null;
                    },
                    () => searchAmapPoiText(poiQuery),
                ];
                for (const attempt of amapAttempts) {
                    const hit = await attempt();
                    if (hit) return await locate(hit.lng, hit.lat, hit.address, hit.provider);
                }
                if (engine === 'amap') {
                    return {
                        success: false,
                        code: 'GEOCODE_FAILED',
                        message: `Amap found no match for "${normalizedQuery}" (tried around / geocode / POI text search)`,
                    };
                }
                console.warn(`[GISCommander] Amap 三级检索均未命中 "${normalizedQuery}"，降级到 Nominatim`);
            }

            if (engine === 'auto' || engine === 'nominatim') {
                const nominatimResult = await geocodeWithNominatim(normalizedQuery);
                if (nominatimResult) {
                    return await locate(
                        nominatimResult.lng,
                        nominatimResult.lat,
                        nominatimResult.formattedAddress,
                        'nominatim',
                    );
                }
            }

            return {
                success: false,
                code: 'GEOCODE_NOT_FOUND',
                message: `No match found for "${normalizedQuery}" across available geocoding services; try a more specific query`,
            };
        } catch (error: unknown) {
            return {
                success: false,
                code: 'GEOCODE_FAILED',
                message: `Search failed for "${normalizedQuery}": ${getErrMsg(error, 'network or service error')}`,
            };
        }
    };
}
