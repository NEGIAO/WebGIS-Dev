import { clipRingToRectMulti } from '../../tdtBuildingTopology';
import { CLIP_HI, CLIP_LO, samePoint } from './geometry';

export function validLabel(value: any) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes('\ufffd')) return null;
    return trimmed;
}

/** respt 挂名（对齐 mjs labelFromProps：lzh/name/label/title/Z5 优先级）。 */
export function labelFromProps(props: any) {
    for (const k of ['lzh', 'name', 'label', 'title', 'Z5']) {
        const v = validLabel(props[k]);
        if (v) return v;
    }
    return null;
}

/**
 * 天地图各图层导出时唯一保留的核心属性映射（CE 建筑统一输出 `height_m`）。
 * 其余原始字段与全部拓扑/瓦片辅助字段（`_layer`/`_tile`/`_geom_partial`/`_seam_merged`/`_fused_from`/`_topo_review` 等）
 * 均不写入最终 GeoJSON `properties`。
 */
export const TDT_PRIMARY_PROP_KEY: Record<string, string> = {
    BI: 'Z5',
    BV: 'Z5',
    CE: 'height_m',
    CK: 'S8',
    BM: 'S8',
    BK: 'Z5',
    AA: 'Z5',
    AB: 'X3',
    AP: 'objectid',
    AD: 'Z5',
    AM: 'Z5',
    respt: 'lzh',
    BA: 'Z5',
    AN: 'S8',
    AR: 'S8',
    AW: 'S8',
    AF: 'B7',
    CA: 'Z5',
    BN: 'B7',
    AX: 'Z5',
};

/** 按图层提取最多 1 个关键导出属性（CE 仅在正高度时保留 `height_m`；`objectid` 转为数值）。 */
export function slimTdtProperties(layer: string, props: Record<string, any> | undefined): Record<string, any> {
    if (!props) return {};
    if (layer === 'CE') {
        const h = typeof props.h === 'number' ? props.h : props.height_m;
        return typeof h === 'number' && Number.isFinite(h) && h > 0 ? { height_m: h } : {};
    }
    const key = TDT_PRIMARY_PROP_KEY[layer];
    if (!key) return {};
    const val = props[key];
    if (val === null || val === undefined || val === '') return {};
    if (key === 'objectid') {
        const num = Number(val);
        return { objectid: Number.isFinite(num) ? num : val };
    }
    return { [key]: val };
}

/** 属性稳定键（对齐 mjs stableProps：key 排序 + 对象序列化）。 */
export function stableProps(props: any) {
    const o: Record<string, any> = {};
    for (const k of Object.keys(props || {}).sort()) {
        const v = props[k];
        o[k] = (v && typeof v === 'object') ? JSON.stringify(v) : v;
    }
    return JSON.stringify(o);
}

/**
 * 把源属性补到目标：按输入顺序保留首个非 null/undefined 值，0/false/空串仍有效。
 * @param target 累积属性（原地补齐）
 * @param source 当前片的原始属性；只处理自身可枚举键，不改变输入对象或目标原型。
 */
export function mergeRawProperties(target: Record<string, any>, source: Record<string, any> | null | undefined): void {
    for (const [key, value] of Object.entries(source || {})) {
        if (!Object.prototype.hasOwnProperty.call(target, key) || target[key] == null) {
            Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
        }
    }
}

/** record.paths → 闭合环组（≥3 点自动闭合；对齐 mjs CE/AP 环预处理）。 */
export function closedRingsOf(record: any) {
    const rings: any[] = [];
    for (const p of record.paths || []) {
        if (!p || p.points.length < 3) continue;
        const ring = p.points.slice();
        if (!samePoint(ring[0], ring[ring.length - 1])) ring.push(ring[0]);
        rings.push(ring);
    }
    return rings;
}

/**
 * CE/AP 入围裁剪：环先裁到 buffer 盒 [-82,4178]（对齐 mjs 分支预处理），
 * 全越界环才弃（替代整要素丢弃，bbox 边缘不断楼）；随后 mergeIdPolygons 再裁到瓦片核心。
 */
export function bufferClippedRingsOf(record: any) {
    const rings: any[] = [];
    for (const ring of closedRingsOf(record)) {
        for (const c of clipRingToRectMulti(ring, CLIP_LO, CLIP_LO, CLIP_HI, CLIP_HI)) {
            if (c.length >= 4) rings.push(c);
        }
    }
    return rings;
}

/** 点层：buffer 亦保留 + 同 id 去重（对齐 mjs 点拓扑；无 id 按 1e-7 度坐标兜底）。 */
