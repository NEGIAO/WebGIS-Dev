/**
 * 功能名称：五级行政区划数据客户端
 * 日    期：2026/11/30
 *
 * 职责：唯一访问 CF Worker `/api/district/*` 的入口。
 *       上游源站无 CORS，任何业务代码不得直连 map.ruiduobao.com。
 *       本文件属 common 域，禁止 import ol / cesium。
 */

import { DISTRICT_FIVE_LEVEL_BASE_URL } from '@/config/publicRuntime';
import {
    DEFAULT_DISTRICT_YEAR,
    DISTRICT_TREE_LEVELS,
    isPlaceholderCountyName,
} from './fiveLevelDistrictTypes';
import type {
    DistrictEnvelope,
    DistrictFeatureCollection,
    DistrictGeoJsonEnvelope,
    DistrictGeoJsonMeta,
    DistrictLevel,
    DistrictPointResult,
    DistrictSearchItem,
    DistrictTreeQuery,
    DistrictTreeNode,
} from './fiveLevelDistrictTypes';

const DEFAULT_TIMEOUT_MS = 20000;
const GEOJSON_TIMEOUT_MS = 30000;

/**
 * 统一 GET + 信封校验
 * @param path Worker 路由路径
 * @param params 查询参数（空值自动省略）
 * @param timeoutMs 超时毫秒
 * @returns 已校验的响应信封（可由调用方指定更具体的信封子类型）
 */
async function getEnvelope<T, E extends DistrictEnvelope<T> = DistrictEnvelope<T>>(
    path: string,
    params: Record<string, string | number | undefined>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
): Promise<E> {
    // 基址允许是绝对地址（生产）或站内相对路径（本地反代）；相对路径需 origin 兜底
    const url = new URL(`${DISTRICT_FIVE_LEVEL_BASE_URL}${path}`, window.location.origin);
    Object.entries(params).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        url.searchParams.set(key, String(value));
    });

    const response = await fetch(url.toString(), {
        signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
        referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
        throw new Error(`五级行政区接口请求失败（${path}，HTTP ${response.status}）`);
    }

    let payload: E;
    try {
        payload = (await response.json()) as E;
    } catch {
        // 上游异常页 / 网关错误页返回 HTML 时，给出可定位的路径与状态码，而不是裸 SyntaxError
        throw new Error(`五级行政区接口返回非 JSON 内容（${path}，HTTP ${response.status}）`);
    }
    if (!payload || payload.ok !== true) {
        throw new Error(`五级行政区接口返回异常（${path}）：${payload?.detail || '未知错误'}`);
    }
    return payload;
}

/**
 * 按 adcode 判定层级：6 位为省市县，12 位为乡镇村
 * @param code 行政区代码
 * @returns 层级；非法编码返回 null
 */
export function districtLevelOf(code: string): DistrictLevel | null {
    const value = String(code || '').trim();
    if (!/^\d{6}(\d{6})?$/.test(value)) return null;
    if (value.length === 12) return /^\d{9}000$/.test(value) ? 'town' : 'village';
    if (/^\d{2}0000$/.test(value)) return 'province';
    if (/^\d{4}00$/.test(value)) return 'city';
    return 'county';
}

/**
 * 逐级查询五级行政区树
 * @param query level 与已选父级名称
 * @returns 规范化树节点数组
 */
export async function fetchDistrictTree(query: DistrictTreeQuery): Promise<DistrictTreeNode[]> {
    if (!DISTRICT_TREE_LEVELS.includes(query?.level)) throw new Error('无效的行政区层级');
    const payload = await getEnvelope<DistrictTreeNode[]>('/tree', {
        level: query.level,
        year: query.year || DEFAULT_DISTRICT_YEAR,
        province: query.province,
        city: query.city,
        county: query.county,
        town: query.town,
    });
    return (Array.isArray(payload.data) ? payload.data : [])
        .filter((item) => item && typeof item.code === 'string' && typeof item.name === 'string')
        // 上游把「市辖区」当县级条目返回：无边界文件、无下级乡镇，直接剔除
        .filter((item) => !isPlaceholderCountyName(item.name))
        .map((item) => ({ name: item.name, code: item.code, level: query.level }));
}

/**
 * 按 code 获取行政区矢量（Worker 已剥离 WKB geom 冗余属性）
 * @param code 6 或 12 位行政区代码
 * @param year 年份，默认取 DEFAULT_DISTRICT_YEAR
 * @returns GeoJSON 与元信息
 */
export async function fetchDistrictGeoJson(
    code: string,
    year = DEFAULT_DISTRICT_YEAR,
): Promise<{ geojson: DistrictFeatureCollection; meta: DistrictGeoJsonMeta; fetchedAt: string }> {
    if (!/^\d{6}(\d{6})?$/.test(String(code || '').trim())) {
        throw new Error('行政区代码必须是 6 位或 12 位数字');
    }
    const payload = await getEnvelope<DistrictFeatureCollection, DistrictGeoJsonEnvelope>(
        '/geojson',
        { code: String(code).trim(), year },
        GEOJSON_TIMEOUT_MS,
    );
    return {
        geojson: payload.data,
        meta: {
            code: String(code).trim(),
            year,
            featureCount: Number(payload.featureCount) || 0,
            geometryType: String(payload.geometryType || ''),
            geometryTypes: Array.isArray(payload.geometryTypes)
                ? payload.geometryTypes.map(String)
                : [],
        },
        fetchedAt: payload.fetchedAt,
    };
}

/**
 * 跨层级名称搜索
 * @param keyword 地名或编码
 * @returns 搜索结果（最多 100 条）
 */
export async function searchDistricts(keyword: string, signal?: AbortSignal): Promise<DistrictSearchItem[]> {
    const value = String(keyword || '').trim();
    if (!value) return [];
    const payload = await getEnvelope<DistrictSearchItem[]>('/search', { keyword: value }, DEFAULT_TIMEOUT_MS, signal);
    return Array.isArray(payload.data) ? payload.data : [];
}

/**
 * 坐标落区查询（输入为 WGS-84，源站接受经纬度即可）
 * @param lng 经度
 * @param lat 纬度
 * @param year 年份
 * @returns 落区结果
 */
export async function queryDistrictByPoint(
    lng: number,
    lat: number,
    year = DEFAULT_DISTRICT_YEAR,
    signal?: AbortSignal,
): Promise<DistrictPointResult> {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw new Error('坐标必须是有效数字');
    const payload = await getEnvelope<DistrictPointResult>('/point', { lng, lat, year }, DEFAULT_TIMEOUT_MS, signal);
    return payload.data;
}
