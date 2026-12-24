/**
 * 地理编码与逆地理编码模块
 *
 * ===== 坐标系统契约 =====
 * 本模块所有公开函数遵循统一约定：
 *   - 输入：WGS-84 坐标（OpenLayers toLonLat 产出的标准）
 *   - 输出：WGS-84 坐标
 *   - 内部：调用高德 API 前自动 wgs84ToGcj02，收到结果后自动 gcj02ToWgs84
 *   - 上层调用方（组件/Composable/Store）无需感知 GCJ-02 的存在
 *
 * 天地图（reverseGeocodeTianditu）天然接受 WGS-84，无需转换。
 * =========================
 */

import axios from 'axios';
import backendAPI from './backend';
import { gcj02ToWgs84, wgs84ToGcj02 } from '@common/data-import/crs/coordTransform';
import { getAmapErrorMessage } from './httpStatusMap';
import { getRuntimeMapTokensSync } from '@common/services/runtimeMapTokens';
import { TIANDITU_API_BASE_URL } from '@/config/publicRuntime';

const AMAP_SUCCESS_STATUS = '1';
const AMAP_SUCCESS_INFOCODE = '10000';

const tiandituClient = axios.create({
    // 按天地图接口文档使用 geocoder 端点。
    // 若页面为 https 且遇到混合内容限制，可改为 https://api.tianditu.gov.cn
    baseURL: TIANDITU_API_BASE_URL,
    timeout: 8000,
});

function normalizeAmapCity(cityValue: any) {
    if (Array.isArray(cityValue)) {
        const first = cityValue.find((item) => typeof item === 'string' && item.trim());
        return first ? first.trim() : '';
    }
    if (typeof cityValue === 'string') {
        const normalized = cityValue.trim();
        return normalized === '[]' ? '' : normalized;
    }
    return '';
}

function parseLngLatText(locationText: any) {
    const parts = String(locationText || '').split(',');
    if (parts.length < 2) return null;
    const lng = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng, lat };
}

function normalizeTiandituAddressComponent(addressComponent: any = {}) {
    const province = String(addressComponent?.province || '').trim();
    const city = String(addressComponent?.city || addressComponent?.citycode || '').trim();
    const district = String(addressComponent?.county || addressComponent?.district || '').trim();
    const township = String(addressComponent?.town || addressComponent?.township || '').trim();
    const adcode = String(addressComponent?.adcode || addressComponent?.adCode || '').trim();

    return {
        province,
        city: city || province,
        district,
        township,
        adcode,
        businessAreas: [],
    };
}

function resolveTiandituToken(preferredToken = '') {
    const preferred = String(preferredToken || '').trim();
    if (preferred) return preferred;

    const runtimeToken = String(getRuntimeMapTokensSync().tiandituTk || '').trim();
    if (runtimeToken) return runtimeToken;

    return '';
}

/**
 * 天地图逆地理编码请求参数。
 * 除 lon / lat / tk 外均为可选项（JS 调用方允许省略 signal / ver / type / timeout）。
 */
export interface TiandituReverseGeocodeParams {
    /** 经度（WGS-84），示例 113.264385 */
    lon: string | number;
    /** 纬度（WGS-84），示例 23.129112 */
    lat: string | number;
    /** 天地图 token */
    tk: string;
    /** 接口版本，默认 '1' */
    ver?: string | number;
    /** 查询类型，默认 'geocode' */
    type?: string;
    /** 超时时间（毫秒），默认 8000 */
    timeout?: number;
    /** 可选取消信号 */
    signal?: AbortSignal;
}

/**
 * @typedef {Object} TiandituReverseGeocodeResult
 * @property {string} formattedAddress 格式化地址（result.formatted_address）
 * @property {Object} addressComponent 地址组件（result.addressComponent）
 * @property {Object} raw 原始返回数据
 */

/**
 * 天地图逆地理编码（Vue3 可直接 await 调用）
 *
 * API:
 * - Endpoint: https://api.tianditu.gov.cn/geocoder
 * - Method: GET
 * - Query: tk, type=geocode, postStr(JSON字符串)
 * - 约束: status === '0' 才视为成功
 *
 * @param {TiandituReverseGeocodeParams} params
 * @returns {Promise<TiandituReverseGeocodeResult>}
 * @throws {Error} status 非 0、参数缺失或网络异常时抛错
 */
export async function reverseGeocodeTianditu({
    lon,
    lat,
    tk,
    ver = '1',
    type = 'geocode',
    timeout = 8000,
    signal,
}: TiandituReverseGeocodeParams) {
    if (lon === undefined || lon === null || lon === '') {
        throw new Error('天地图逆地理编码缺少必填参数: lon');
    }
    if (lat === undefined || lat === null || lat === '') {
        throw new Error('天地图逆地理编码缺少必填参数: lat');
    }
    if (!tk || !String(tk).trim()) {
        throw new Error('天地图逆地理编码缺少必填参数: tk');
    }

    const postStrObject = {
        lon: String(lon),
        lat: String(lat),
        ver: String(ver),
    };

    const response = await tiandituClient.get('/geocoder', {
        params: {
            tk: String(tk).trim(),
            type,
            ver: String(ver),
            postStr: JSON.stringify(postStrObject),
        },
        timeout,
        signal,
    });

    const data = response?.data || {};
    const status = String(data?.status ?? '');

    if (status !== '0') {
        const msg = data?.msg || data?.message || '天地图逆地理编码失败';
        throw new Error(`${msg} (status=${status || 'unknown'})`);
    }

    const result = data?.result || {};

    return {
        formattedAddress: result?.formatted_address || '',
        addressComponent: result?.addressComponent || {},
        raw: data,
    };
}

/**
 * 高德地理编码：地址 -> 坐标（输出为 WGS-84）
 * @param {string} address
 * @param {string} [city='']
 * @param {{ silent?: boolean }} [options={}]
 * @returns {Promise<{lng:number,lat:number,adcode:string,level:string,formattedAddress:string}>}
 */
export async function addressToLocation(address: any, city = '', options: any = {}) {
    const normalizedAddress = String(address || '').trim();
    const silent = !!options?.silent;

    if (!normalizedAddress) {
        const error = new Error('地理编码缺少 address 参数');
        if (!silent) {
            console.warn(error.message);
        }
        throw error;
    }

    try {
        const config: Record<string, any> = {
            params: {
                address: normalizedAddress,
                city: String(city || '').trim(),
            },
            // silent 同时作用于 axios 拦截器：本函数常作为「先试一次」的前置探测
            // （如搜索链路的 Amap 优先策略），失败会由调用方降级到其它引擎，
            // 若仍弹全局红色提示，用户会看到一条与最终结果矛盾的报错。
            silent,
        };
        // [Fix] 支持 AbortSignal 超时控制
        if (options?.signal) {
            config.signal = options.signal;
        }
        const response = await backendAPI.get('/api/proxy/amap/geocode/geo', config);

        const data: any = response || {};
        const status = String(data?.status ?? '0');
        const infocode = String(data?.infocode ?? '');
        const isSuccess =
            status === AMAP_SUCCESS_STATUS && (!infocode || infocode === AMAP_SUCCESS_INFOCODE);

        if (!isSuccess) {
            const reason = getAmapErrorMessage(infocode).includes('未知')
                ? data?.info || data?.message || '高德地理编码失败'
                : getAmapErrorMessage(infocode);
            if (!silent) {
                console.warn(`地理编码失败：${reason}`);
            }
            const notifiedError = new Error(
                `${reason} (status=${status}, infocode=${infocode || 'unknown'})`,
            );
            (notifiedError as any).__notified = !silent;
            throw notifiedError;
        }

        const geocodes = Array.isArray(data?.geocodes) ? data.geocodes : [];
        const best = geocodes[0] || null;
        const gcjCoord = parseLngLatText(best?.location);
        if (!best || !gcjCoord) {
            const reason = '未找到有效的地址坐标结果';
            if (!silent) {
                console.warn(`地理编码失败：${reason}`);
            }
            const notifiedError = new Error(reason);
            (notifiedError as any).__notified = !silent;
            throw notifiedError;
        }

        const [wgsLng, wgsLat] = gcj02ToWgs84(gcjCoord.lng, gcjCoord.lat);
        if (!Number.isFinite(wgsLng) || !Number.isFinite(wgsLat)) {
            throw new Error('坐标转换失败（GCJ-02 -> WGS-84）');
        }

        return {
            lng: wgsLng,
            lat: wgsLat,
            adcode: String(best?.adcode || ''),
            level: String(best?.level || ''),
            formattedAddress: String(best?.formatted_address || normalizedAddress),
        };
    } catch (error: unknown) {
        const apiErr = (typeof error === 'object' && error !== null ? error : null) as {
            isQuotaExceeded?: boolean;
            status?: string | number;
            __notified?: boolean;
        } | null;
        if (apiErr?.isQuotaExceeded) {
            // 配额用完：仅记录日志
            console.warn('地理编码：API 调用额度已用完');
        } else {
            const detail = error instanceof Error ? error.message : '网络异常';
            const statusTag = apiErr?.status ? ` [${apiErr.status} ${getAmapErrorMessage(apiErr.status) || ''}]` : '';
            if (!apiErr?.__notified && !silent) {
                console.warn(`地理编码请求异常：${detail}${statusTag}`);
            }
        }
        throw error instanceof Error ? error : new Error('地理编码失败');
    }
}

/**
 * 高德逆地理编码：坐标 -> 地址
 * 输入坐标为 WGS-84，内部自动转换为 GCJ-02 请求。
 * @param {number} lng WGS-84 经度
 * @param {number} lat WGS-84 纬度
 * @param {'base'|'all'} [extensions='base']
 * @param {{ silent?: boolean }} [options={}]
 * @returns {Promise<{formattedAddress:string,province:string,city:string,district:string,township:string,adcode:string,businessAreas:Array<{name:string,id?:string,location?:string}>,provider?:string}>}
 */
export async function locationToAddress(lng: number | string, lat: number | string, extensions = 'base', options: any = {}) {
    const wgsLng = Number(lng);
    const wgsLat = Number(lat);
    const silent = !!options?.silent;

    if (!Number.isFinite(wgsLng) || !Number.isFinite(wgsLat)) {
        const error = new Error('逆地理编码缺少有效坐标参数');
        if (!silent) {
            console.warn(error.message);
        }
        throw error;
    }

    const [gcjLng, gcjLat] = wgs84ToGcj02(wgsLng, wgsLat);
    if (!Number.isFinite(gcjLng) || !Number.isFinite(gcjLat)) {
        throw new Error('坐标转换失败（WGS-84 -> GCJ-02）');
    }

    try {
        const response = await backendAPI.get('/api/proxy/amap/geocode/regeo', {
            params: {
                location: `${gcjLng},${gcjLat}`,
                extensions,
                radius: 1000,
                batch: false,
            },
            signal: options?.signal,
            silent,
        });

        const data: any = response || {};
        const status = String(data?.status ?? '0');
        const infocode = String(data?.infocode ?? '');
        const isSuccess =
            status === AMAP_SUCCESS_STATUS && (!infocode || infocode === AMAP_SUCCESS_INFOCODE);

        if (!isSuccess) {
            const reason = getAmapErrorMessage(infocode).includes('未知')
                ? data?.info || data?.message || '高德逆地理编码失败'
                : getAmapErrorMessage(infocode);
            if (!silent) {
                console.warn(`逆地理编码失败：${reason}`);
            }
            const notifiedError = new Error(
                `${reason} (status=${status}, infocode=${infocode || 'unknown'})`,
            );
            (notifiedError as any).__notified = !silent;
            throw notifiedError;
        }

        const regeocode: any = data?.regeocode || {};
        const ac = regeocode?.addressComponent || {};
        const province = String(ac?.province || '').trim();
        const city = normalizeAmapCity(ac?.city) || province;
        const district = String(ac?.district || '').trim();
        const township = String(ac?.township || '').trim();
        const adcode = String(ac?.adcode || '').trim();
        const businessAreasRaw = Array.isArray(ac?.businessAreas) ? ac.businessAreas : [];

        return {
            formattedAddress: String(regeocode?.formatted_address || '').trim(),
            province,
            city,
            district,
            township,
            adcode,
            businessAreas: businessAreasRaw
                .map((item: any) => ({
                    name: String(item?.name || '').trim(),
                    id: String(item?.id || '').trim(),
                    location: String(item?.location || '').trim(),
                }))
                .filter((item: any) => item.name),
            provider: 'amap',
        };
    } catch (error: unknown) {
        const apiErr = (typeof error === 'object' && error !== null ? error : null) as {
            isQuotaExceeded?: boolean;
            status?: string | number;
            __notified?: boolean;
        } | null;
        if (apiErr?.isQuotaExceeded) {
            // 配额用完：仅记录日志
            console.warn('逆地理编码：API 调用额度已用完');
        } else {
            const detail = error instanceof Error ? error.message : '网络异常';
            const statusTag = apiErr?.status ? ` [${apiErr.status} ${getAmapErrorMessage(apiErr.status) || ''}]` : '';
            if (!apiErr?.__notified && !silent) {
                console.warn(`逆地理编码请求异常：${detail}${statusTag}`);
            }
        }
        throw error instanceof Error ? error : new Error('逆地理编码失败');
    }
}

/**
 * 统一逆地理编码（高德优先，天地图兜底）
 * @param {number|string} lng WGS-84 经度
 * @param {number|string} lat WGS-84 纬度
 * @param {{
 *   extensions?: 'base'|'all',
 *   tiandituTk?: string,
 *   tiandituTimeout?: number,
 *   silent?: boolean
 * }} [options={}]
 * @returns {Promise<{formattedAddress:string,province:string,city:string,district:string,township:string,adcode:string,businessAreas:Array<{name:string,id?:string,location?:string}>,provider:string}>}
 */
export async function reverseGeocodeByPriority(lng: number | string, lat: number | string, options: any = {}) {
    const {
        extensions = 'base',
        tiandituTk = '',
        tiandituTimeout = 8000,
        silent = false,
    } = options || {};

    const wgsLng = Number(lng);
    const wgsLat = Number(lat);
    if (!Number.isFinite(wgsLng) || !Number.isFinite(wgsLat)) {
        throw new Error('逆地理编码缺少有效坐标参数');
    }

    try {
        return await locationToAddress(wgsLng, wgsLat, extensions, { silent });
    } catch (amapError) {
        const tk = resolveTiandituToken(tiandituTk);
        if (!tk) {
            throw amapError;
        }

        const tianditu = await reverseGeocodeTianditu({
            lon: wgsLng,
            lat: wgsLat,
            tk,
            timeout: Number(tiandituTimeout) > 0 ? Number(tiandituTimeout) : 8000,
        });

        const normalized = normalizeTiandituAddressComponent(tianditu?.addressComponent || {});
        return {
            formattedAddress: String(tianditu?.formattedAddress || '').trim(),
            ...normalized,
            provider: 'tianditu',
        };
    }
}
