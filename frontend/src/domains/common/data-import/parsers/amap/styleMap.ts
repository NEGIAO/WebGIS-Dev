/**
 * 高德官方样式映射（amapStyleClassMap.json，版本 2.0.2.45）。
 *
 * 功能：把瓦片里的 mainKey / subKey 映射为类别组（road 等级 / region 面 / poi 组）、
 *   POI 图标类（(mainKey|subKey) 联合查表）、region 子类填充色（按 zoom 段）。
 * 参数：无（纯数据访问）。
 * 返回：`getAmapStyleMap()` 返回样式映射对象（模块级缓存）。
 * 核心逻辑：数据与参考脚本 `amap-full-reverse/amap_style_class_map.json` 完全一致，
 *   来源 https://o4.amap.com/style/2.0.2.45/v1/json/1_0_s_migrate；随 BuildingFetchPanel
 *   懒加载 chunk 引入，不影响首屏包体。
 */

import rawStyleMap from './amapStyleClassMap.json';

export interface AmapStyleMainKey {
    kind: string;
    class: string;
    conf?: string;
    color?: string;
    zoom?: [number, number];
    entries?: number;
}

export interface AmapStyleRegionSeg {
    z: [number, number];
    color: string;
    cls: string;
}

export interface AmapPoiClass {
    class: string;
    conf?: string;
    source?: string;
}

export interface AmapStyleMap {
    mainKey: Record<string, AmapStyleMainKey>;
    regionSub: Record<string, AmapStyleRegionSeg[]>;
    poiKey?: Record<string, AmapPoiClass>;
    poiSubKey?: Record<string, AmapPoiClass>;
}

let cached: AmapStyleMap | null = null;

/** 获取样式映射（首次调用时从 JSON 模块解析，之后复用缓存） */
export function getAmapStyleMap(): AmapStyleMap {
    if (!cached) cached = rawStyleMap as unknown as AmapStyleMap;
    return cached;
}
