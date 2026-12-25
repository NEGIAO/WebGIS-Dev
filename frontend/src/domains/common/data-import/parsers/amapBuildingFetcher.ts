/**
 * 高德建筑白模矢量抓取（浏览器直跑版）
 *
 * 数据来源：高德 JS API 2.0 同款楼块矢量接口（lbs.amap.com 3D 演示页同款请求），
 * 返回建筑底面轮廓 + 楼高（米，另有部分楼栋带名称），输出 WGS-84 GeoJSON。
 *
 * 链路（与 Node 版一致）：web/init 取 tileVersion
 *   → POST web_map/get_tile 换 tile_urls（带新鲜 auth_key）
 *   → GET pbf（帧+gzip+protobuf，type=3 即楼层）→ polygon + mainBuildingHeight。
 *
 * - 纯前端 ESM，无 Node 依赖，可直接被 Vue 组件 import；
 * - 输入输出统一 WGS-84（数据瓦片按火星坐标编号，内部自动换算）；
 * - 坐标转换复用 ../crs/coordTransform；
 * - 高德格网注意：x 同标准 slippy，y 为等距纬度行（y = (90-lat)*2^z/180），不是墨卡托行号；
 * - 鉴权注意：必须传入自己申请的高德 key（白名单含本应用域名），
 *   或经同源后端 /proxy 中转（见 proxyBase）。原演示 key 已实测无数据并删除。
 *   某省瓦片偶发 OVERSEA_FORBIDDEN 时会自动切 access_oversea=1 重试。
 *
 * 逆向全过程见学习笔记：Pages/Note/md/tencent-building-reverse.md（第 12 节高德篇）
 * Node 版（同逻辑，带文件落盘）：Pages/Note/resources/amap-building-reverse/amap_building_to_geojson.mjs
 */

import { wgs84ToGcj02 } from '../crs/coordTransform';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { path2GlobalInt, tileBoundsInt } from './amap/coords';
import {
    emitAmapGeoJsonFeature,
    processAmapLayerInt,
    type AmapIntPolygonFeature,
} from './amap/topology';
import {
    AREA_EPS,
    GEOM_EPS,
    closeRing,
    nestRingsToPolygons,
} from './topology/planarRing';
import { cleanRingToPolygons } from './topology/planarBoolean';

const AMAP_UTF8_DECODER = new TextDecoder('utf-8');

export const AMAP_TILE_SIZE = 256;

/** 输出要素：底面面（WGS-84，RFC 7946 单次闭合）+ 楼高（米） */
export interface AmapBuildingFeature {
    type: 'Feature';
    properties: {
        height_m: number;
        tile: string;
        name?: string;
        _seam_merged?: number;
        _fused_from?: number;
        _topo_review?: number;
        _topo_overlap?: number;
        _sanitized?: number;
    };
    geometry:
        | { type: 'Polygon'; coordinates: number[][][] }
        | { type: 'MultiPolygon'; coordinates: number[][][][] };
}

/** 输出集合：兼容旧 `'WGS84'` 标记与标准 CRS84 对象 */
export interface AmapFeatureCollection {
    type: 'FeatureCollection';
    crs: 'WGS84' | { type: 'name'; properties: { name: string } };
    features: AmapBuildingFeature[];
}

/* ---------------- 最小 protobuf reader（按高德 bundle 内 pbf 语义） ---------------- */

/** 解析出的 protobuf 消息：字段号 → 值（标量 / 数组 / 嵌套消息） */
type PbfMessage = Record<string, any>;

/** 逐字段读取回调（msg 层，仅带 reader） */
type PbfReadHandler = (f: number, wt: number, r: PbfReader) => void;

/** 字段分派回调（readFields 层，额外带目标消息） */
type PbfFieldHandler = (f: number, wt: number, r: PbfReader, o: PbfMessage) => void;

class PbfReader {


    b: Uint8Array;
    pos: number;
    len: number;

    constructor(buf: Uint8Array) {
        this.b = buf;
        this.pos = 0;
        this.len = buf.length;
    }
    u32(): number {
        let s = 0;
        let sh = 0;
        while (true) {
            const c = this.b[this.pos++];
            s |= (c & 127) << sh;
            if (!(c & 128)) break;
            sh += 7;
        }
        return s >>> 0;
    }
    zig(): number {
        const t = this.u32();
        return t % 2 === 1 ? -(t + 1) / 2 : t / 2;
    }
    str(): string {
        const n = this.u32();
        const s = AMAP_UTF8_DECODER.decode(this.b.subarray(this.pos, this.pos + n));
        this.pos += n;
        return s;
    }
    bytes(): Uint8Array {
        const n = this.u32();
        const s = this.b.slice(this.pos, this.pos + n);
        this.pos += n;
        return s;
    }
    skip(wt: number): void {
        if (wt === 0) this.u32();
        else if (wt === 1) this.pos += 8;
        else if (wt === 2) this.pos += this.u32();
        else if (wt === 5) this.pos += 4;
        else throw new Error(`不支持的 wiretype ${wt}`);
    }
    msg(fn: PbfReadHandler, end?: number): void {
        const stop = end === undefined ? this.len : end;
        while (this.pos < stop) {
            const tag = this.u32();
            const f = tag >>> 3;
            const wt = tag & 7;
            const mark = this.pos;
            fn(f, wt, this);
            if (this.pos === mark) this.skip(wt);
        }
    }
}

function readFields(buf: Uint8Array, packedArrays: number[], one: PbfFieldHandler): PbfMessage {
    const r = new PbfReader(buf);
    const o: PbfMessage = {};
    r.msg((f, wt, rr) => {
        if (wt === 2 && packedArrays.includes(f)) {
            const n = rr.u32();
            const end = rr.pos + n;
            const arr = (o[f] = o[f] || []);
            while (rr.pos < end) arr.push(rr.zig());
        } else {
            one(f, wt, rr, o);
        }
    });
    return o;
}

function readLanguage(buf: any) {
    return readFields(buf, [], (f, wt, r, o) => {
        if (f === 1 && wt === 2) o.name = r.str();
        else if (f === 2 && wt === 2) o.lang = r.str();
    });
}

function readShapeFeature(buf: any) {
    const o = readFields(
        buf,
        [3],
        (f, wt, r, o) => {
            if (f === 1 && wt === 2) (o.nameLoc = o.nameLoc || []).push(readLanguage(r.bytes()));
            else if (f === 2 && wt === 0) o.rank = r.u32();
            else if (f === 4 && wt === 0) o.uid = r.u32();
            else if (f === 5 && wt === 0) o.mainBuildingHeight = r.u32();
            else if (f === 6 && wt === 2) o.bz = r.str();
            else if ((f === 7 || f === 8 || f === 9) && wt === 2) {
                const k = f === 9 ? 'nameZh' : f === 7 ? 'nameEng' : 'nameMulti';
                (o[k] = o[k] || []).push(readLanguage(r.bytes()));
            }
        },
    );
    o.polygon = o[3] || [];
    return o;
}

const readShapeFeatureMulti = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1) o.minZoom = r.u32();
        else if (f === 2) o.maxZoom = r.u32();
        else if (f === 3) o.drawOrder = r.u32();
        else if (f === 4 && wt === 2)
            (o.shapeFeatures = o.shapeFeatures || []).push(readShapeFeature(r.bytes()));
    });

const readBuildingSameStyle = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1) o.mainKey = r.u32();
        else if (f === 2) o.subKey = r.u32();
        else if (f === 3) o.resolution = r.u32();
        else if (f === 4 && wt === 2)
            (o.items = o.items || []).push(readShapeFeatureMulti(r.bytes()));
    });

const readBuildingLayer = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1 && wt === 2)
            (o.buildings = o.buildings || []).push(readBuildingSameStyle(r.bytes()));
        else if (f === 2 && wt === 2) o.Pii = r.str();
        else if (f === 3 && wt === 2) o.tile_region = r.str();
    });

const readLayer = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1) o.z = r.u32();
        else if (f === 2) o.x = r.u32();
        else if (f === 3) o.y = r.u32();
        else if (f === 4) o.type = r.u32();
        else if (f === 5 && wt === 2) o.d = r.bytes();
    });

const readTile = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1) o.z = r.u32();
        else if (f === 2) o.x = r.u32();
        else if (f === 3) o.y = r.u32();
        else if (f === 4 && wt === 2) (o.layers = o.layers || []).push(readLayer(r.bytes()));
    });

const readResult = (buf: any) =>
    readFields(buf, [], (f, wt, r, o) => {
        if (f === 1 && wt === 2) (o.tiles = o.tiles || []).push(readTile(r.bytes()));
        else if (f === 2 && wt === 2) o.version = r.str();
    });

/* ---------------- 坐标（bundle 内 tileInnerCoord2LngLat 原样移植） ---------------- */

const NDS_COORD = 2147483648;
const DEG_MAX = 180;
const degree2Coord = (d: any) => Math.floor((d * NDS_COORD) / DEG_MAX + 0.5);
const coord2Degree = (c: any) => (c * DEG_MAX) / NDS_COORD;

function wgsGridSize(t: any) {
    const r = 33 - t;
    let e = degree2Coord(180) / (1 << r);
    let q = degree2Coord(90) / (1 << r);
    e = e > 0 ? Math.floor(0.5 + e) : Math.floor(e - 0.5);
    q = q > 0 ? Math.floor(0.5 + q) : Math.floor(q - 0.5);
    return [2 * e, 2 * q];
}

function tileSWCoord(x: number, y: number, z: number, res: number) {
    const [wx, wh] = wgsGridSize(z + res);
    const n = 1 << z;
    return [-wx / 2 + (x * wx) / n, wh / 2 - ((y + 1) * wh) / n];
}

/**
 * 瓦片内坐标转经纬度（GCJ-02）。
 * @param {number} x/y/z - 数据瓦片号（x 同 slippy，y 为等距纬度行）
 * @param {number} ix/iy - 瓦片内整数坐标
 * @param {number} res - 该组数据的 resolution（tile 内自带，缺省 12）
 */
export function amapInnerToLngLat(x: number, y: number, z: number, ix: number, iy: number, res = 12) {
    const sw = tileSWCoord(x, y, z, res);
    const shift = 33 - res - z;
    const R = (ix + sw[0]) * 2 ** shift;
    const N = (iy + sw[1]) * 2 ** shift;
    return [coord2Degree(sw[0] > 0 && R < 0 ? NDS_COORD - 1 : R), coord2Degree(N)];
}

/** 高德数据瓦片号：x 同标准 slippy，y 为等距纬度行。 */
export function amapLngLatToXyz(lng: number, lat: number, z: number) {
    const n = Math.pow(2, z);
    return [Math.floor(((lng + 180) / 360) * n), Math.floor(((90 - lat) * n) / 180)];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException('已取消', 'AbortError'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('已取消', 'AbortError'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** 抓取范围输入：bbox 与 center/delta 二选一，均为 WGS-84 */
export interface AmapBboxInput {
    /** [左, 下, 右, 上] */
    bbox?: [number, number, number, number];
    /** [经, 纬] */
    center?: [number, number];
    /** center 模式下向四周扩展的度数，默认 0.008 */
    delta?: number;
}

/** 归一化后的 WGS-84 包围盒 */
export interface AmapBounds {
    minLng: number;
    minLat: number;
    maxLng: number;
    maxLat: number;
}

/** fetchAmapBuildings 可选参数 */
export interface AmapFetchOptions {
    /** 数据瓦片级别（非显示级别；实测仅 14 含楼栋层），默认 14 */
    zoom?: number;
    /** 高德 key（必填） */
    key?: string;
    /** 同源中转基址前缀，非空时须以 '/' 结尾，如 '/proxy/' */
    proxyBase?: string;
    /** 每次 auth 的瓦片数，默认 8 */
    batchSize?: number;
    /** 批次间延时（毫秒），默认 400 */
    batchDelay?: number;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number, count: number) => void;
}

function normalizeBboxInput(input: AmapBboxInput = {}): AmapBounds {
    if (input.bbox) {
        const [minLng, minLat, maxLng, maxLat] = input.bbox;
        return { minLng, minLat, maxLng, maxLat };
    }
    if (input.center) {
        const [cLng, cLat] = input.center;
        const delta = input.delta || 0.008;
        return { minLng: cLng - delta, minLat: cLat - delta, maxLng: cLng + delta, maxLat: cLat + delta };
    }
    throw new Error('请传入 bbox [左,下,右,上] 或 center [经,纬]（均为 WGS-84）');
}

/**
 * 按 WGS-84 范围抓取高德建筑，返回 WGS-84 GeoJSON。
 *
 * key 说明：必须传入自己申请的高德 key（白名单含调用方域名），演示 key 已删除；
 * Node/代理环境同样需要自备 key。
 *
 * @param {object} input - { bbox } 或 { center, delta }（WGS-84）
 * @param {object} [options]
 * @param {number} [options.zoom=14] - 数据瓦片级别（非显示级别；实测仅 14 含楼栋层）
 * @param {string} options.key - 高德 key（必填）
 * @param {string} [options.proxyBase=''] - 同源中转基址前缀，默认 '' 走直连；
 *   非空时须以 '/' 结尾（如 '/proxy/'），与 URL 直接拼接（`${proxyBase}https://…`）
 * @param {number} [options.batchSize=8] - 每次 auth 的瓦片数
 * @param {number} [options.batchDelay=400]
 * @param {AbortSignal} [options.signal]
 * @param {(done: number, total: number, count: number) => void} [options.onProgress]
 */
export async function fetchAmapBuildings(
    input: AmapBboxInput,
    options: AmapFetchOptions = {},
): Promise<AmapFeatureCollection> {
    const {
        zoom = 14,
        key = '',
        proxyBase = '',
        batchSize = 8,
        batchDelay = 400,
        signal,
        onProgress,
    } = options;
    if (!String(key || '').trim()) throw new Error('请传入高德 key（演示 key 已删除，不可用）');
    const wgs = normalizeBboxInput(input);
    const corners = [
        [wgs.minLng, wgs.minLat],
        [wgs.minLng, wgs.maxLat],
        [wgs.maxLng, wgs.minLat],
        [wgs.maxLng, wgs.maxLat],
    ].map(([lo, la]) => wgs84ToGcj02(lo, la));
    const minLng = Math.min(...corners.map((c) => c[0]));
    const maxLng = Math.max(...corners.map((c) => c[0]));
    const minLat = Math.min(...corners.map((c) => c[1]));
    const maxLat = Math.max(...corners.map((c) => c[1]));
    const [x0, y1] = amapLngLatToXyz(minLng, minLat, zoom);
    const [x1, y0] = amapLngLatToXyz(maxLng, maxLat, zoom);
    const tiles: [number, number][] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push([x, y]);

    const initResp = await fetch(`${proxyBase}https://jsapi.amap.com/web/init?key=${key}`, { signal });
    if (!initResp.ok) throw new Error(`web/init 失败 HTTP ${initResp.status}`);
    const tileVersion = JSON.parse((await initResp.json()).tile).v;

    const authOneBatch = async (group: [number, number][], oversea: string): Promise<any> => {
        const resp = await fetch(`${proxyBase}https://jsapi.amap.com/web_map/get_tile?key=${key}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                version: tileVersion,
                pbf_version: 'v2',
                access_oversea: oversea,
                data_source: '1',
                multi_lang: '0',
                tiles: JSON.stringify(group.map(([x, y]) => ({ id: `${x}_${y}_${zoom}`, type: 1, contain_range: 2 }))),
            }).toString(),
            signal,
        });
        if (!resp.ok) throw new Error(`get_tile 失败 HTTP ${resp.status}`);
        return resp.json();
    };

    const gunzipPacket = async (packet: Uint8Array): Promise<Uint8Array> => {
        const stream = new Blob([packet as unknown as BlobPart])
            .stream()
            .pipeThrough(new DecompressionStream('gzip'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    };

    const decodePbfTileInt = async (
        arrayBuffer: ArrayBuffer,
        tileTag: string,
    ): Promise<AmapIntPolygonFeature[]> => {
        const buf = new Uint8Array(arrayBuffer);
        const view = new DataView(buf.buffer, buf.byteOffset, buf.length);
        const out: AmapIntPolygonFeature[] = [];
        let off = 0;
        while (off + 4 <= buf.length) {
            const len = view.getUint32(off, false);
            off += 4;
            if (len <= 0 || len > buf.length - off) break;
            const packet = buf.subarray(off, off + len);
            off += len;
            if (packet.length < 2 || packet[0] !== 0x1f || packet[1] !== 0x8b) continue;
            const raw = await gunzipPacket(packet);
            const res = readResult(raw);
            for (const t of res.tiles || []) {
                for (const l of t.layers || []) {
                    if (l.type !== 3 || !l.d) continue;
                    const bl = readBuildingLayer(l.d);
                    const lx = l.x ?? t.x;
                    const ly = l.y ?? t.y;
                    const lz = l.z ?? t.z;
                    for (const g of bl.buildings || []) {
                        const res2 = g.resolution || 12;
                        const bounds = tileBoundsInt(lx, ly, lz, res2);
                        for (const it of g.items || []) {
                            for (const sf of it.shapeFeatures || []) {
                                if (!sf.polygon || sf.polygon.length < 6) continue;
                                const intPts = path2GlobalInt(sf.polygon, lx, ly, lz, res2);
                                const closedLen = closeRing(intPts, GEOM_EPS).length;
                                const cp = cleanRingToPolygons(intPts, GEOM_EPS, AREA_EPS);
                                const sanitized =
                                    cp.length !== 1 ||
                                    cp[0].length !== 1 ||
                                    cp[0][0].length !== closedLen;
                                const polys = nestRingsToPolygons(
                                    cp.flatMap((p) => p),
                                    GEOM_EPS,
                                    AREA_EPS,
                                );
                                if (!polys.length) continue;
                                const name =
                                    (sf.nameZh && sf.nameZh[0] && sf.nameZh[0].name) || '';
                                const height = sf.mainBuildingHeight ?? 6;
                                out.push({
                                    kind: 'polygon',
                                    polys,
                                    bounds,
                                    properties: {
                                        layer: 'building',
                                        mainKey: g.mainKey ?? 55001,
                                        subKey: g.subKey ?? 1,
                                        height_m: height,
                                        tile: tileTag,
                                        layer_tile: `${lz}_${lx}_${ly}`,
                                        ...(sf.bz ? { bz: sf.bz } : {}),
                                        ...(sf.uid != null ? { uid: sf.uid } : {}),
                                        ...(name ? { name } : {}),
                                        ...(sanitized ? { _sanitized: 1 } : {}),
                                    },
                                });
                            }
                        }
                    }
                }
            }
        }
        return out;
    };

    const rawInt: AmapIntPolygonFeature[] = [];
    let oversea = '0';
    for (let i = 0; i < tiles.length; i += batchSize) {
        const group = tiles.slice(i, i + batchSize);
        let urls: any = null;
        for (let attempt = 0; attempt < 4; attempt++) {
            if (signal && signal.aborted) throw new DOMException('已取消', 'AbortError');
            try {
                const js = await authOneBatch(group, oversea);
                if (js.status !== '1' || !js.tile_urls) {
                    if ((js.infocode == 11000 || js.info === 'TILE_ACCESS_OVERSEA_FORBIDDEN') && oversea === '0') {
                        oversea = '1';
                        continue;
                    }
                    throw new Error(js.info || 'auth 失败');
                }
                urls = js.tile_urls;
                break;
            } catch (err) {
                if (signal && signal.aborted) throw err;
                if (attempt === 3) break;
                await sleep(1500, signal);
            }
        }
        if (!urls) continue;
        for (const u of urls) {
            const r = await fetch(`${proxyBase}${u}`, { signal });
            if (!r.ok) continue;
            try {
                const m = /\/pbf\/\d+\/(\d+)_(\d+)_(\d+)/.exec(u);
                const tileTag = m ? `${m[3]}_${m[1]}_${m[2]}` : `${zoom}_?_?`;
                const items = await decodePbfTileInt(await r.arrayBuffer(), tileTag);
                rawInt.push(...items);
            } catch {
                // 单块失败跳过
            }
            await sleep(300, signal);
        }
        if (onProgress) onProgress(Math.min(i + batchSize, tiles.length), tiles.length, rawInt.length);
        await sleep(batchDelay, signal);
    }

    const topo = processAmapLayerInt('building', rawInt);
    const features = topo.features
        .map(emitAmapGeoJsonFeature)
        .filter((f): f is AmapBuildingFeature => !!f);
    return {
        type: 'FeatureCollection',
        crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
        features,
    };
}

/**
 * 把 GeoJSON 存成文件（浏览器下载）。
 */
export function downloadGeoJSON(
    featureCollection: AmapFeatureCollection | Record<string, any>,
    filename = 'buildings_amap.geojson',
): void {
    const blob = new Blob([JSON.stringify(featureCollection, null, 1)], { type: 'application/geo+json' });
    triggerBrowserDownload(blob, filename);
}
