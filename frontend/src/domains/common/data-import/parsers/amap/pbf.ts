/**
 * 高德矢量瓦片 protobuf 底层读取（bundle pbf 语义，浏览器版）。
 *
 * 功能：提供 varint / zigzag / 字符串 / 字节读取与 schema 驱动解码 `decodeMsg`；
 *   未知字段按 wire type 兜底捕获为 `fN`，保证「只解码 wire 上真实存在的字段、全量不丢」。
 * 参数：见各函数注释。
 * 返回：解码结果 `Record<string, any>`。
 * 核心逻辑：逐行移植自 Pages/Note/resources/amap-full-reverse/amap_vector_fetch.mjs；
 *   与 `tdt/pbf.ts` 同为零第三方依赖的轻量 reader。
 */

/** 字段值类型：u32 变长整数 / str 字符串 / lang 多语言消息 / msg 嵌套消息 / bytes 字节 / pz zigzag 数组 / pv varint 数组 / skip 线级跳过 */
export type FieldType = 'u32' | 'str' | 'lang' | 'msg' | 'bytes' | 'pz' | 'pv' | 'skip';

/** 单字段解码规格（k 输出键、rep 是否数组、spec 嵌套消息 spec） */
export interface FieldSpec {
    t: FieldType;
    k?: string;
    rep?: boolean;
    spec?: Spec;
}

/** 消息 schema：字段号 → 解码规格 */
export type Spec = Record<number, FieldSpec>;

const UTF8 = new TextDecoder('utf-8');

/** UTF-8 字节解码（共享 TextDecoder，避免每字段新建） */
export function decodeUtf8(bytes: Uint8Array): string {
    return UTF8.decode(bytes);
}

/** 字节转小写十六进制串（未知字段原样保留用） */
export function toHex(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
    return out;
}

/** 可打印判定（未知 wt=2 字段按文本或 hex 兜底） */
function isPrintable(bytes: Uint8Array): boolean {
    let n = 0;
    for (const c of bytes) {
        if (c === 0x09 || c === 0x0a || (c >= 0x20 && c !== 0x7f)) n += 1;
    }
    return bytes.length > 0 && n === bytes.length;
}

/** 最小 protobuf reader（对齐 mjs 的 R 类） */
export class PbfReader {
    b: Uint8Array;
    pos: number;
    len: number;

    constructor(buf: Uint8Array) {
        this.b = buf;
        this.pos = 0;
        this.len = buf.length;
    }

    /** 读取无符号 varint（越界返回 0，避免损坏瓦片死循环） */
    u32(): number {
        let s = 0;
        let sh = 0;
        while (this.pos < this.len) {
            const c = this.b[this.pos++];
            s |= (c & 0x7f) << sh;
            if (!(c & 0x80)) break;
            sh += 7;
            if (sh >= 35) break;
        }
        return s >>> 0;
    }

    /** 读取 zigzag 编码的有符号整数 */
    zig(): number {
        const t = this.u32();
        return t % 2 === 1 ? -(t + 1) / 2 : t / 2;
    }

    /** 读取长度前缀字符串 */
    str(): string {
        const n = this.u32();
        const s = decodeUtf8(this.b.subarray(this.pos, this.pos + n));
        this.pos += n;
        return s;
    }

    /** 读取长度前缀字节块（视图切片，零拷贝） */
    bytes(): Uint8Array {
        const n = this.u32();
        const s = this.b.subarray(this.pos, this.pos + n);
        this.pos += n;
        return s;
    }

    /** 跳过指定 wire type 字段（仅兜底路径使用；不支持的 wiretype 抛错，避免静默不推进） */
    skip(wt: number): void {
        if (wt === 0) this.u32();
        else if (wt === 1) this.pos += 8;
        else if (wt === 2) {
            const n = this.u32();
            this.pos += n;
        } else if (wt === 5) this.pos += 4;
        else throw new Error(`不支持的 wiretype ${wt}`);
    }

    /** 顺序消费消息字段，回调未消费时按 wire type 兜底跳过；强制每字段至少推进 1 字节防死循环 */
    msg(fn: (f: number, wt: number, r: PbfReader) => void, end?: number): void {
        const stop = end === undefined ? this.len : end;
        while (this.pos < stop) {
            const tag = this.u32();
            const f = tag >>> 3;
            const wt = tag & 7;
            const mark = this.pos;
            fn(f, wt, this);
            if (this.pos === mark) this.skip(wt);
            if (this.pos <= mark) throw new Error(`protobuf 字段未推进 f=${f} wt=${wt}`);
            if (this.pos > stop) break;
        }
    }
}

/** 读取一个 varint（供 packed 数组流式消费，越界返回 null 终止） */
function readVarintAt(b: Uint8Array, state: { pos: number }): number | null {
    let v = 0;
    let sh = 0;
    while (state.pos < b.length) {
        const c = b[state.pos++];
        v |= (c & 0x7f) << sh;
        if (!(c & 0x80)) return v >>> 0;
        sh += 7;
        if (sh >= 35) return v >>> 0;
    }
    return null;
}

/** 解包 packed zigzag 数组（bundle readPackedEnd：wt2 外层长度即边界，其后直接是值流） */
export function packedZig(b: Uint8Array, arr: number[]): void {
    const state = { pos: 0 };
    while (state.pos < b.length) {
        const v = readVarintAt(b, state);
        if (v === null) break;
        arr.push(v % 2 === 1 ? -(v + 1) / 2 : v / 2);
    }
}

/** 解包 packed varint 数组（无内层长度前缀） */
export function packedVarint(b: Uint8Array, arr: number[]): void {
    const state = { pos: 0 };
    while (state.pos < b.length) {
        const v = readVarintAt(b, state);
        if (v === null) break;
        arr.push(v);
    }
}

/** 多语言条目（f1 name / f2 lang） */
const S_LANG: Spec = {
    1: { t: 'str', k: 'name' },
    2: { t: 'str', k: 'lang' },
};

/**
 * schema 驱动解码：已知字段按语义名输出，未知字段按 wire type 兜底捕获为 fN。
 * 原则：只解码 wire 上真实存在的字段，禁止用 defaults 伪造缺失值。
 */
export function decodeMsg(b: Uint8Array, spec: Spec): Record<string, any> {
    const o: Record<string, any> = {};
    const put = (k: string, v: any, rep?: boolean) => {
        if (rep) {
            (o[k] = o[k] || []).push(v);
        } else {
            o[k] = v;
        }
    };
    new PbfReader(b).msg((f, wt, r) => {
        const s = spec[f];
        if (!s) {
            // 未知字段：按 wire type 全捕获（数值 / hex / 可打印文本）
            if (wt === 0) put(`f${f}`, r.u32(), true);
            else if (wt === 1) {
                put(`f${f}`, toHex(r.b.subarray(r.pos, r.pos + 8)), true);
                r.pos += 8;
            } else if (wt === 5) {
                put(`f${f}`, toHex(r.b.subarray(r.pos, r.pos + 4)), true);
                r.pos += 4;
            } else if (wt === 2) {
                const bb = r.bytes();
                put(`f${f}`, isPrintable(bb) ? decodeUtf8(bb) : toHex(bb), true);
            }
            return;
        }
        if (s.t === 'skip') {
            r.skip(wt);
            return;
        }
        const k = s.k || `f${f}`;
        if (s.t === 'u32') put(k, r.u32(), s.rep);
        else if (s.t === 'str') put(k, r.str(), s.rep);
        else if (s.t === 'lang') put(k, decodeMsg(r.bytes(), S_LANG), true);
        else if (s.t === 'msg') put(k, decodeMsg(r.bytes(), s.spec || {}), s.rep !== false);
        else if (s.t === 'bytes') put(k, r.bytes(), s.rep);
        else if (s.t === 'pz') {
            const a: number[] = [];
            packedZig(r.bytes(), a);
            put(k, a, false);
        } else if (s.t === 'pv') {
            const a: number[] = [];
            packedVarint(r.bytes(), a);
            put(k, a, false);
        }
    });
    return o;
}
