/**
 * 高德精简渲染分类映射（amapRenderClassMap.json，由官方样式 2.0.2.45 + iconClass 预编译）。
 *
 * 功能：仅提供 O(1) 的 `render_cls`（矢量瓦片符号/渲染分类）查表、面类 (`water`/`green`/`airport`/`harbor`)
 *   查询与 `label_only` 注记引导线判定，替代原 539 KB 的全量编译表与语义映射表。
 */

import rawMap from './amapRenderClassMap.json';

interface RenderClassTable {
    cls: string[];
    poi12024: Record<string, number>;
    poi: Record<string, number>;
    region: Record<string, number>;
    regionRc: Record<string, 'w' | 'g' | 'a' | 'h'>;
    labelLines: string[];
}

const table = rawMap as unknown as RenderClassTable;
const labelLineSet = new Set<string>(table.labelLines || []);

const RC_DECODE: Record<string, 'water' | 'green' | 'airport' | 'harbor'> = {
    w: 'water',
    g: 'green',
    a: 'airport',
    h: 'harbor',
};

export const ROAD_MAIN_CLASS: Record<number, string> = {
    20001: '高速路',
    20002: '国道',
    20003: '主干道',
    20004: '省道',
    20007: '次干道',
    20008: '支路',
    20009: '巷道/内部道路',
    20010: '铁路',
    20011: '水系线/海岸线',
    20012: '小区内部路',
    20013: '园区内部路',
    20014: '水系/河流线',
    20015: '轨道交通线',
    20016: '步行街/特殊路',
    20017: '桥梁/隧道/场地线',
    20018: '在建道路',
    20020: '绿道',
    20023: '铁路干线',
    20024: '景区道路',
    20030: '铁路/灰色干线',
    20038: '国界/省界线',
    20040: '山脉注记线',
};

/** 查面基础类型（仅非 parcel 类存入 JSON，O(1)） */
export function lookupRegionClass(
    mk: number | null,
    sk: number,
): 'water' | 'green' | 'airport' | 'harbor' | null {
    const code = table.regionRc[`${mk ?? 30001}|${sk}`];
    return code ? RC_DECODE[code] ?? null : null;
}

/** 判定是否为无实线宽的注记引导样条线（如 20014|2 宽河注记线、20040|* 山脉注记线） */
export function isLabelOnlyLine(mk: number | null, sk: number): boolean {
    if (mk == null) return false;
    if ((mk === 20014 && sk === 2) || mk === 20040) return true;
    return labelLineSet.has(`${mk}|${sk}`);
}

/** 面渲染分类（统一输出中文土地利用/地物渲染类别） */
export function resolveRegionRenderClass(
    mk: number | null,
    sk: number,
    drawOrder: number | null | undefined,
    regionClass: string,
): string {
    if (regionClass === 'water') return '水面';
    if (regionClass === 'airport') return '机场';
    if (regionClass === 'harbor') return '港口码头';
    if (regionClass === 'top' || (drawOrder ?? 0) >= 80) return '广场/顶层设施';
    const idx = table.region[`${mk ?? 30001}|${sk}`];
    if (idx !== undefined && table.cls[idx]) return table.cls[idx];
    if (regionClass === 'green') return '绿地';
    if (mk === 30003) return '专题/场站功能面';
    if (regionClass === 'parcel') return `其他地块(${mk ?? 30001}|${sk})`;
    return '其他面';
}

/** 区域线渲染分类 */
export function resolveRegionLineRenderClass(mk: number | null, sk: number): string {
    if (mk === 20014 && sk === 2) return '宽河注记线(无实线)';
    if (mk === 20040) return '山脉注记线(无实线)';
    if (mk === 20014 && sk === 1) return '窄河/水系线';
    if (mk === 20011) return '海岸线/水系边线';
    if (mk === 20038) return '国界/省界线';
    if (mk === 20010 || mk === 20023 || mk === 20030) return '铁路线';
    if (mk === 20017) return '场地/设施线';
    if (mk != null && ROAD_MAIN_CLASS[mk]) return ROAD_MAIN_CLASS[mk];
    return `区域线(${mk ?? ''}|${sk})`;
}

/** 道路等级渲染分类 */
export function resolveRoadRenderClass(mk: number | null): string {
    if (mk != null && ROAD_MAIN_CLASS[mk]) return ROAD_MAIN_CLASS[mk];
    return mk != null ? `道路(${mk})` : '未定级道路';
}

/** POI 渲染分类（已预融合 iconClass / poiKey / 文字主色） */
export function resolvePoiRenderClass(mk: number | null, sk: number): string {
    const m = mk ?? 12024;
    if (m === 12024) {
        const idx = table.poi12024[String(sk)];
        if (idx !== undefined && table.cls[idx]) return table.cls[idx];
        return `注记:12024|${sk}`;
    }
    const idx = table.poi[`${m}|${sk}`];
    if (idx !== undefined && table.cls[idx]) return table.cls[idx];
    if (m === 10002) return '水系名称';
    if (m === 10007) return '地标/景点注记';
    if (m === 10031) return '广场注记';
    if (m === 10005) return '轨道/公交注记';
    if (m === 10001) return '公共交通注记';
    return `注记:${m}|${sk}`;
}

/** 交通设施渲染分类 */
export function resolveTransitRenderClass(
    cont: 'lines' | 'points' | 'polygons',
    mk: number | null,
    sk: number,
): string {
    if (cont === 'lines') return '轨道交通线';
    if (cont === 'points') {
        if (mk === 10005 && sk === 54) return '地铁站';
        if (mk === 10005 && sk === 41) return '公交线路编号';
        const cls = resolvePoiRenderClass(mk, sk);
        return cls.startsWith('注记:') || cls.startsWith('图标:') ? '交通站点' : cls;
    }
    return '轨道交通场站';
}
