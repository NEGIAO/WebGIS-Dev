/**
 * 功能名称：五级行政区划数据契约与常量
 * 日    期：2026/11/30
 *
 * 职责：定义省级→市级→县级→乡镇→村级的数据契约，以及层级顺序 / 年份等
 *       跨模块共用的常量（树懒加载、矢量加载、面板下拉的唯一真相源）。
 *       与 Worker `/api/district/*` 的响应信封一一对应，禁止在调用方临时拼形状。
 */

/** 五级层级（单数形式，用于树节点与 UI） */
export type DistrictLevel = 'province' | 'city' | 'county' | 'town' | 'village';

/** Worker tree 路由的 level 参数（复数形式，与源站一致） */
export type DistrictTreeLevel = 'provinces' | 'cities' | 'counties' | 'towns' | 'villages';

/** 五级顺序（唯一真相源）：client 参数校验与 store 懒加载都据此推算下一级 */
export const DISTRICT_TREE_LEVELS: readonly DistrictTreeLevel[] = [
    'provinces',
    'cities',
    'counties',
    'towns',
    'villages',
];

/** 层级单数 → 复数映射（树节点 level 转 tree 查询参数） */
export const DISTRICT_LEVEL_TO_TREE: Record<DistrictLevel, DistrictTreeLevel> = {
    province: 'provinces',
    city: 'cities',
    county: 'counties',
    town: 'towns',
    village: 'villages',
};

/** 默认年份：树 / 矢量 / 落区共用，避免各调用点各写一个字面量 */
export const DEFAULT_DISTRICT_YEAR = '2023';

/** 面板可选年份（与上游 `/get-years` 实测返回一致，改这里即改下拉） */
export const DISTRICT_YEAR_OPTIONS: readonly string[] = ['2023', '2021', '2018', '2017', '2010'];

/** 虚拟聚合节点：有编码但没有独立边界文件（阿里云 DataV 实测 404），只能作分组 */
export const VIRTUAL_DISTRICT_NAMES: readonly string[] = [
    '市辖区',
    '省直辖县级行政区划',
    '自治区直辖县级行政区划',
];

/**
 * 县级占位节点判定
 *
 * 上游把「市辖区」（如 410201）当作县级条目返回，但它既没有 DataV 边界，
 * 也没有下级乡镇（`level=towns&county=市辖区` 实测为空），必须整条剔除，
 * 否则用户点选必然 404。
 * @param name 行政区名称
 * @returns 是否为县级占位节点
 */
export function isPlaceholderCountyName(name: string): boolean {
    return String(name || '').trim() === '市辖区';
}

/**
 * 虚拟聚合节点判定
 *
 * 「省直辖县级行政区划」「自治区直辖县级行政区划」有真实下级（如 659000 → 12 个县级市），
 * 但自身没有边界文件：应保留为可展开分组，禁止当作行政区加载。
 * @param name 行政区名称
 * @returns 是否为虚拟聚合节点
 */
export function isVirtualDistrictName(name: string): boolean {
    return VIRTUAL_DISTRICT_NAMES.includes(String(name || '').trim());
}

/** 统一响应信封 */
export interface DistrictEnvelope<T> {
    ok: boolean;
    schemaVersion: number;
    source: string;
    fetchedAt: string;
    cacheTtl: number;
    detail?: string;
    data: T;
}

/** 树节点：code 为 6 位（省市县）或 12 位（乡镇村） */
export interface DistrictTreeNode {
    name: string;
    code: string;
    level: DistrictTreeLevel;
}

/** GeoJSON 要素集合（只约定结构，不引入 OL / Cesium 类型） */
export interface DistrictFeatureCollection {
    type: 'FeatureCollection';
    features: Array<{
        type: 'Feature';
        geometry: any;
        properties: Record<string, unknown>;
    }>;
}

/** 矢量查询额外元信息 */
export interface DistrictGeoJsonMeta {
    code: string;
    year: string;
    featureCount: number;
    /** 兼容字段：首个要素的几何类型 */
    geometryType: string;
    /** 实际几何类型集合：乡镇/村都可能混含点与面，禁止按层级推断 */
    geometryTypes: string[];
}

/**
 * 矢量查询信封：Worker 把要素统计放在**顶层**（与 data 同级），
 * 因此必须单独声明，禁止在客户端用 `as any` 临时读取。
 */
export interface DistrictGeoJsonEnvelope extends DistrictEnvelope<DistrictFeatureCollection> {
    featureCount?: number;
    geometryType?: string;
    geometryTypes?: string[];
}

/** 名称搜索结果 */
export interface DistrictSearchItem {
    name: string;
    code: string;
    level: string;
    provinceName: string;
    cityName: string;
    countyName: string;
    townName: string;
}

/** 坐标落区结果 */
export interface DistrictPointResult {
    code: string;
    name: string;
    year: number;
    shengCode: string;
    shiCode: string;
    filepath: string;
}

/** 树查询参数：逐级累加，缺失的低级参数由上游忽略 */
export interface DistrictTreeQuery {
    level: DistrictTreeLevel;
    year?: string;
    province?: string;
    city?: string;
    county?: string;
    town?: string;
}
