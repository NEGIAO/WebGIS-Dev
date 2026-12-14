/** 绘制载荷快照：Cartesian3使用显式标记往返，测量数值/单位保留原业务语义。 */
import type * as Cesium from 'cesium';

/** 只编码JSON和Cartesian3，限制深度，拒绝引擎句柄进入项目。 */
export function encodeDrawPayload(C: typeof Cesium, value: unknown, depth = 0): unknown {
    if (depth > 32) throw new Error('DRAW_SNAPSHOT_DEPTH');
    if (value instanceof C.Cartesian3) return { cartesian3: [value.x, value.y, value.z] };
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('DRAW_SNAPSHOT_NUMBER'); return value; }
    if (Array.isArray(value)) return value.map((item) => encodeDrawPayload(C, item, depth + 1));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => {
            if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('DRAW_SNAPSHOT_KEY');
            return [key, encodeDrawPayload(C, item, depth + 1)];
        }));
    throw new Error('DRAW_SNAPSHOT_VALUE');
}

/** 解码只有明确标记的空间点，不把普通x/y/z属性误作几何。 */
export function decodeDrawPayload(C: typeof Cesium, value: unknown, depth = 0): unknown {
    if (depth > 32) throw new Error('DRAW_SNAPSHOT_DEPTH');
    if (Array.isArray(value)) return value.map((item) => decodeDrawPayload(C, item, depth + 1));
    if (value && typeof value === 'object') {
        const item = value as Record<string, unknown>;
        if (Array.isArray(item.cartesian3) && Object.keys(item).length === 1) {
            if (item.cartesian3.length !== 3 || !item.cartesian3.every((part) => typeof part === 'number' && Number.isFinite(part))) throw new Error('DRAW_SNAPSHOT_COORDINATE');
            return new C.Cartesian3(...item.cartesian3 as [number, number, number]);
        }
        return Object.fromEntries(Object.entries(item).map(([key, part]) => {
            if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('DRAW_SNAPSHOT_KEY');
            return [key, decodeDrawPayload(C, part, depth + 1)];
        }));
    }
    if (typeof value === 'number' && !Number.isFinite(value) || typeof value === 'function') throw new Error('DRAW_SNAPSHOT_VALUE');
    return value;
}
