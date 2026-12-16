/**
 * 高德矢量图层字典（五层全要素：poi / road / region / building / transit）。
 *
 * 功能：为全量矢量抓取提供「层码 → 中文含义 → 几何/关键属性 → 数据变体」的唯一映射，
 *   以及多选归一化与面板选项（与 `tdtVectorLayers.ts` 同形状，面板复用同一套 UI）。
 * 参数：无（纯常量 + 归一化 helper）。
 * 返回：ALL_AMAP_VECTOR_LAYERS / AMAP_VECTOR_LAYER_META / normalizeAmapLayerSelection /
 *   amapVariantsForLayers / amapVectorLayerOptions。
 * 核心逻辑：层码与数据变体来自参考脚本 `amap_vector_fetch.mjs` 实测结论——
 *   type=1 包 = road(1) + region(2) + building(3) + transit(4)；
 *   type=2 包 = poi(0) + transit(4)；故 poi 走 type=2，其余走 type=1。
 */

/** 五个顶层图层码（顺序与参考脚本 `--layers all` 一致） */
export const ALL_AMAP_VECTOR_LAYERS = ['poi', 'road', 'region', 'building', 'transit'] as const;

/** 单层元数据：中文含义 / 几何类型 / 关键属性 / 补充说明 */
export interface AmapVectorLayerMeta {
    label: string;
    geom: string;
    keys: string[];
    desc: string;
}

export const AMAP_VECTOR_LAYER_META: Record<string, AmapVectorLayerMeta> = {
    poi: {
        label: 'POI 兴趣点',
        geom: 'point',
        keys: ['mainKey', 'subKey', 'poi_class', 'name', 'uid'],
        desc: '兴趣点/单位点位（需 type=2 变体）；poi_class 按官方样式表 (mainKey|subKey) 联合分类',
    },
    road: {
        label: '道路线',
        geom: 'polyline',
        keys: ['mainKey', 'subKey', 'name', 'shield', 'style_class'],
        desc: '道路中心线（含路名/路牌/等级样式字段），type=1 变体',
    },
    region: {
        label: '区域/地块面线',
        geom: 'polygon/polyline',
        keys: ['mainKey', 'subKey', 'region_class', 'region_class2', 'name'],
        desc: '地块/水面/绿地等面要素与区域线；region_class 按官方填色细分为 water/green/parcel/top/line 等',
    },
    building: {
        label: '建筑面',
        geom: 'polygon',
        keys: ['mainKey', 'subKey', 'height_m', 'name', 'uid'],
        desc: '建筑轮廓 + 楼高（height_m 米，另有 mainBuildingHeight 原始字段），type=1 变体',
    },
    transit: {
        label: '交通设施',
        geom: 'point/line/polygon',
        keys: ['mainKey', 'subKey', 'name', 'uid'],
        desc: '轨道交通/站点等交通要素（点/线/面混合）；两个数据变体均可能下发，按变体去重',
    },
};

/**
 * 归一化用户多选（多选勾选 + 全选语义）。
 * @param {string[]|string} input 层码数组或逗号字符串，空/all/缺省 → 全量五层
 * @returns {string[]} 去重小写后的有效层码（非法码丢弃；全空回退全量防误操作）
 */
export function normalizeAmapLayerSelection(input: any): string[] {
    if (!input) return [...ALL_AMAP_VECTOR_LAYERS];
    const list = Array.isArray(input) ? input : String(input).split(',');
    const cleaned = [
        ...new Set(
            list
                .map((s) => String(s).trim().toLowerCase())
                .filter(Boolean),
        ),
    ];
    if (!cleaned.length || cleaned.includes('all')) return [...ALL_AMAP_VECTOR_LAYERS];
    const valid = cleaned.filter((c) => (ALL_AMAP_VECTOR_LAYERS as readonly string[]).includes(c));
    return valid.length ? valid : [...ALL_AMAP_VECTOR_LAYERS];
}

/**
 * 按选中图层推导需要抓取的数据变体（固定映射，见文件头）。
 * @param {string[]} layers 已归一化的层码数组
 * @returns {number[]} 变体号数组（poi→2；road/region/building/transit→1）
 */
export function amapVariantsForLayers(layers: string[]): number[] {
    const variants: number[] = [];
    if (layers.some((l) => l === 'poi')) variants.push(2);
    if (layers.some((l) => l !== 'poi')) variants.push(1);
    return variants;
}

/**
 * 下拉/勾选框选项（含 all 全选入口，由面板过滤后渲染）。
 * @returns {{value:string,label:string,desc:string}[]}
 */
export function amapVectorLayerOptions() {
    return [
        {
            value: 'all',
            label: `全部图层（${ALL_AMAP_VECTOR_LAYERS.length} 层）`,
            desc: '一次抓取全部五层矢量要素，分层入库',
        },
        ...ALL_AMAP_VECTOR_LAYERS.map((code) => ({
            value: code,
            label: `${code} · ${AMAP_VECTOR_LAYER_META[code].label}`,
            desc: AMAP_VECTOR_LAYER_META[code].desc,
        })),
    ];
}
