/**
 * 高德矢量瓦片解码与五层统一 GeoJSON 出口（浏览器版）。
 *
 * 功能：帧解包（4 字节大端帧长 + gzip + protobuf）→ 按层 schema 解码 → 五层（poi/road/region/building/transit）
 *   统一提取为 WGS-84 GeoJSON 要素（含全字段属性、键补全标记、样式派生字段、区域子类）。
 * 参数：瓦片二进制（`decodeAmapTile` / `parseAmapTile`）与解析结果 + 层名（`layerFeatures`）。
 * 返回：见各导出函数签名。
 * 核心逻辑：逐函数对齐参考脚本 `amap_vector_fetch.mjs` 的 `decodeTile` / `parseTile` / `layerFeatures` /
 *   `resolveKeys` / `regionClassOf` / `propsOf` / `itemsOf`；GCJ-02→WGS-84 复用 `crs/coordTransform`。
 */

import { gcj02ToWgs84 } from '../../crs/coordTransform';
import { path2Coords } from './coords';
import { decodeMsg, toHex, type Spec } from './pbf';
import { getAmapStyleMap, type AmapStyleRegionSeg } from './styleMap';

/* ================= 五层 schema（字段号与参考脚本严格一致） ================= */

/** SameStyle 组：mainKey / subKey / resolution 均可能被编码端省略（缺失保持 undefined，由 resolveKeys 语义补全） */
const same = (itemSpec: Spec): Spec => ({
    1: { t: 'u32', k: 'mainKey' },
    2: { t: 'u32', k: 'subKey' },
    3: { t: 'u32', k: 'resolution' },
    4: { t: 'msg', k: 'items', spec: itemSpec },
});

/** 点要素（poi / transit.points）：PointFeatureMulti -> PointFeature */
const S_POINT: Spec = {
    1: { t: 'lang', k: 'nameLoc' },
    2: { t: 'u32', k: 'drawOrder' },
    3: { t: 'str', k: 'rti' },
    4: { t: 'pv', k: 'pos' },
    5: { t: 'lang', k: 'nameEng' },
    6: { t: 'u32', k: 'uid' },
    7: { t: 'lang', k: 'nameMulti' },
    8: { t: 'lang', k: 'nameZh' },
};
const S_POINT_M: Spec = {
    1: { t: 'u32', k: 'minZoom' },
    2: { t: 'u32', k: 'maxZoom' },
    3: { t: 'u32', k: 'rank' },
    4: { t: 'msg', k: 'points', spec: S_POINT },
};

/** 道路线：RoadLineMulti -> RoadLine */
const S_ROADLINE: Spec = {
    1: { t: 'lang', k: 'nameLoc' },
    2: { t: 'u32', k: 'rank' },
    3: { t: 'str', k: 'shield' },
    4: { t: 'u32', k: 'shieldType' },
    5: { t: 'pz', k: 'line' },
    6: { t: 'lang', k: 'nameEng' },
    7: { t: 'u32', k: 'uid' },
    8: { t: 'lang', k: 'nameMulti' },
    9: { t: 'lang', k: 'nameZh' },
};
const S_ROADLINE_M: Spec = {
    1: { t: 'u32', k: 'minZoom' },
    2: { t: 'u32', k: 'maxZoom' },
    3: { t: 'u32', k: 'drawOrder' },
    4: { t: 'msg', k: 'roadLines', spec: S_ROADLINE },
};

/** 通用线要素（road/transit.lines/region.lines）：LineFeatureMulti -> LineFeature */
const S_LINEF: Spec = {
    1: { t: 'lang', k: 'nameLoc' },
    2: { t: 'u32', k: 'rank' },
    3: { t: 'pz', k: 'line' },
    4: { t: 'lang', k: 'nameEng' },
    5: { t: 'u32', k: 'uid' },
    6: { t: 'lang', k: 'nameMulti' },
    7: { t: 'lang', k: 'nameZh' },
};
const S_LINEF_M: Spec = {
    1: { t: 'u32', k: 'minZoom' },
    2: { t: 'u32', k: 'maxZoom' },
    3: { t: 'u32', k: 'drawOrder' },
    4: { t: 'msg', k: 'lineFeatures', spec: S_LINEF },
};

/** 建筑面：ShapeFeatureMulti -> ShapeFeature */
const S_SHAPE: Spec = {
    1: { t: 'lang', k: 'nameLoc' },
    2: { t: 'u32', k: 'rank' },
    3: { t: 'pz', k: 'polygon' },
    4: { t: 'u32', k: 'uid' },
    5: { t: 'u32', k: 'mainBuildingHeight' },
    6: { t: 'str', k: 'bz' },
    7: { t: 'lang', k: 'nameEng' },
    8: { t: 'lang', k: 'nameMulti' },
    9: { t: 'lang', k: 'nameZh' },
};
const S_SHAPE_M: Spec = {
    1: { t: 'u32', k: 'minZoom' },
    2: { t: 'u32', k: 'maxZoom' },
    3: { t: 'u32', k: 'drawOrder' },
    4: { t: 'msg', k: 'shapeFeatures', spec: S_SHAPE },
};

/** 通用面要素（region/transit.polygons）：PolygonFeature 自带 minZoom/maxZoom/drawOrder/rank + GeometryPolygon */
const S_GEOMPOLY: Spec = { 1: { t: 'pz', k: 'polygon' } };
const S_POLYF: Spec = {
    1: { t: 'u32', k: 'minZoom' },
    2: { t: 'u32', k: 'maxZoom' },
    3: { t: 'lang', k: 'nameLoc' },
    4: { t: 'u32', k: 'drawOrder' },
    5: { t: 'u32', k: 'rank' },
    6: { t: 'msg', k: 'polygons', spec: S_GEOMPOLY },
    7: { t: 'lang', k: 'nameEng' },
    8: { t: 'u32', k: 'uid' },
};

/** 五层顶层容器（Pii / tile_region 为层级元数据，未知字段自动 fN） */
const S_POI: Spec = {
    1: { t: 'msg', k: 'points', spec: same(S_POINT_M) },
    2: { t: 'str', k: 'Pii' },
    3: { t: 'str', k: 'tile_region' },
};
const S_ROAD: Spec = {
    1: { t: 'msg', k: 'roadLines', spec: same(S_ROADLINE_M) },
    2: { t: 'str', k: 'Pii' },
    3: { t: 'str', k: 'tile_region' },
};
const S_REGION: Spec = {
    1: { t: 'msg', k: 'polygons', spec: same(S_POLYF) },
    2: { t: 'msg', k: 'lines', spec: same(S_LINEF_M) },
    3: { t: 'str', k: 'Pii' },
    4: { t: 'str', k: 'tile_region' },
};
const S_BUILDING: Spec = {
    1: { t: 'msg', k: 'buildings', spec: same(S_SHAPE_M) },
    2: { t: 'str', k: 'Pii' },
    3: { t: 'str', k: 'tile_region' },
};
const S_TRANSIT: Spec = {
    1: { t: 'msg', k: 'lines', spec: same(S_LINEF_M) },
    2: { t: 'msg', k: 'points', spec: same(S_POINT_M) },
    3: { t: 'msg', k: 'polygons', spec: same(S_POLYF) },
    4: { t: 'str', k: 'Pii' },
    5: { t: 'str', k: 'tile_region' },
};

/** 层 type 码 → 解码 spec（0=poi, 1=road, 2=region, 3=building, 4=transit） */
export const LAYER_SPECS: Record<number, Spec> = {
    0: S_POI,
    1: S_ROAD,
    2: S_REGION,
    3: S_BUILDING,
    4: S_TRANSIT,
};

/** 层 type 码 → 层名 */
export const LAYER_NAMES: Record<number, string> = {
    0: 'poi',
    1: 'road',
    2: 'region',
    3: 'building',
    4: 'transit',
};

/** 帧外壳：Result{f1 tiles, f2 version, f3 status} -> Tile{f1 z,f2 x,f3 y,f4 layers} -> Layer{f1 z,f2 x,f3 y,f4 type,f5 d} */
const S_LAYER: Spec = {
    1: { t: 'u32', k: 'z' },
    2: { t: 'u32', k: 'x' },
    3: { t: 'u32', k: 'y' },
    4: { t: 'u32', k: 'type' },
    5: { t: 'bytes', k: 'd' },
};
const S_TILE: Spec = {
    1: { t: 'u32', k: 'z' },
    2: { t: 'u32', k: 'x' },
    3: { t: 'u32', k: 'y' },
    4: { t: 'msg', k: 'layers', spec: S_LAYER },
};
// Result.f2 实测为 11 字节版本串（非 varint，原 u32 规格会误读并污染后续字段），故不设规格走未知兜底
const S_RESULT: Spec = {
    1: { t: 'msg', k: 'tiles', spec: S_TILE },
};

/* ================= 帧解包：4 字节大端帧长 + gzip + protobuf ================= */

export interface AmapRawTile {
    z: number;
    x: number;
    y: number;
    layers: Array<Record<string, any>>;
    result: Record<string, any>;
}

export interface AmapParsedLayer {
    type: number;
    name: string;
    x: number;
    y: number;
    z: number;
    load?: Record<string, any>;
    error?: string;
    raw_hex?: string;
}

export interface AmapParsedTile {
    tile: string;
    z: number;
    x: number;
    y: number;
    layers: AmapParsedLayer[];
    result?: Record<string, any>;
}

/**
 * 浏览器原生 gzip 解包（DecompressionStream）。
 *
 * 注意：不能写成 `await writer.write(packet); await writer.close();` 再读 readable——
 *   TransformStream 可读侧 HWM 为 0，解压输出超过约 64KB 时 writer.write 会因背压永久挂起
 *   （实机瓦片解压后数百 KB，表现为进度停在 0/0 且取消无法中断）。必须用 pipeThrough
 *   让读取与写入并发流动，或像老 amapBuildingFetcher 那样不 await write/close。
 */
async function gunzipPacket(packet: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([packet as unknown as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 解包高德 pbf 瓦片帧序列（每帧 = 4 字节大端帧长 + 可选 gzip + protobuf Result）。
 * 未知字段/版本串全部保留在 `result`，不丢弃。
 */
export async function decodeAmapTile(buf: Uint8Array): Promise<AmapRawTile> {
    const out: AmapRawTile = { z: 0, x: 0, y: 0, layers: [], result: {} };
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
    let off = 0;
    while (off + 4 <= buf.length) {
        const len = dv.getUint32(off, false);
        off += 4;
        if (len <= 0 || len > buf.length - off) break;
        const raw = buf.subarray(off, off + len);
        off += len;
        const un = raw[0] === 0x1f && raw[1] === 0x8b ? await gunzipPacket(raw) : raw;
        const res = decodeMsg(un, S_RESULT);
        for (const [k, v] of Object.entries(res)) if (k !== 'tiles') out.result[k] = v;
        for (const t of res.tiles || []) {
            out.z = t.z ?? 0;
            out.x = t.x ?? 0;
            out.y = t.y ?? 0;
            for (const l of t.layers || []) out.layers.push(l);
            for (const [k, v] of Object.entries(t)) {
                if (!['z', 'x', 'y', 'layers'].includes(k)) out.result[`tile_${k}`] = v;
            }
        }
    }
    return out;
}

/** 解析瓦片：按层 type 解出五层容器，未知层类型保留 raw_hex 截断 */
export async function parseAmapTile(buf: Uint8Array): Promise<AmapParsedTile> {
    const tile = await decodeAmapTile(buf);
    const res: AmapParsedTile = {
        tile: `${tile.z}_${tile.x}_${tile.y}`,
        z: tile.z,
        x: tile.x,
        y: tile.y,
        layers: [],
    };
    if (Object.keys(tile.result).length) res.result = tile.result;
    for (const l of tile.layers) {
        const spec = LAYER_SPECS[l.type];
        const entry: AmapParsedLayer = {
            type: l.type,
            name: LAYER_NAMES[l.type] ?? `type${l.type}`,
            x: l.x ?? tile.x,
            y: l.y ?? tile.y,
            z: l.z ?? tile.z,
        };
        if (l.d && spec) {
            try {
                entry.load = decodeMsg(l.d, spec);
            } catch (e: unknown) {
                entry.error = String((e as Error)?.message ?? e).slice(0, 120);
            }
        } else if (l.d && !spec) {
            entry.raw_hex = toHex(l.d).slice(0, 500);
        }
        res.layers.push(entry);
    }
    return res;
}

/* ================= 五层统一出口：SameStyle 组 -> GeoJSON features（WGS-84） ================= */

/** 输出要素（WGS-84 GeoJSON） */
export interface AmapVectorFeature {
    type: 'Feature';
    properties: Record<string, any>;
    geometry: {
        type: 'Point' | 'LineString' | 'Polygon';
        coordinates: any;
    };
}

/** region 子类（按 item 级 drawOrder + mainKey/subKey + 官方填色实证归类） */
export const REGION_CLASSES = [
    'water',
    'green',
    'parcel',
    'harbor',
    'airport',
    'top',
    'other',
    'line',
];

/**
 * 缺失键语义补全（逆向结论，证据见参考脚本注释与 amap_style_analysis.md §2.5）：
 *   · subKey 缺失 → 1（样式表中不存在 subKey=0）；
 *   · mainKey 缺失 → 该层默认组：region=30001 / building=55001 / poi=12024；
 *   · road 层缺 mainKey 的少数特殊线保持 null 并打标（无法归组）。
 */
const LAYER_DEFAULT_MK: Record<string, number> = { poi: 12024, region: 30001, building: 55001 };

export interface ResolvedKeys {
    mk: number | null;
    sk: number;
    mkSrc: 'wire' | 'absent';
    skSrc: 'wire' | 'default';
}

/** 补全 SameStyle 组的 mainKey / subKey，并记录来源（wire / absent / default） */
export function resolveKeys(
    layerName: string,
    mainKey?: number | null,
    subKey?: number | null,
): ResolvedKeys {
    let mk: number | null = mainKey ?? null;
    let sk: number | null = subKey ?? null;
    const mkSrc = mk != null ? 'wire' : 'absent';
    const skSrc = sk != null ? 'wire' : 'default';
    if (sk == null) sk = 1;
    if (mk == null && LAYER_DEFAULT_MK[layerName] != null) mk = LAYER_DEFAULT_MK[layerName];
    return { mk, sk, mkSrc, skSrc };
}

/**
 * region 面/线子类判定：优先官方样式填充色（水面/绿地），几何规则兜底。
 * 顺序：line → water → green → top(drawOrder>=80) → airport(30004) → harbor(30002|6) → parcel → other。
 */
export function regionClassOf(
    mainKey: number | null,
    subKey: number | null,
    drawOrder: number | null | undefined,
    isLine: boolean,
    styleCls?: string | null,
): string {
    if (isLine) return 'line';
    if (styleCls === '水面') return 'water';
    if (styleCls === '绿地') return 'green';
    if ((drawOrder ?? 0) >= 80) return 'top';
    if (mainKey === 30004) return 'airport';
    if (mainKey === 30002 && subKey === 6) return 'harbor';
    if (mainKey != null || subKey != null) return 'parcel';
    return 'other';
}

/** Multi 包装 / 直挂 feature 统一展平（meta 取 item 级 minZoom/maxZoom/drawOrder/rank，缺席填 null） */
const META_KEYS = ['minZoom', 'maxZoom', 'drawOrder', 'rank'];
function itemsOf(group: any): Array<{ meta: Record<string, any>; feats: any[] }> {
    const out: Array<{ meta: Record<string, any>; feats: any[] }> = [];
    for (const it of group.items || []) {
        const inner = it.shapeFeatures || it.roadLines || it.lineFeatures || it.points || null;
        const meta: Record<string, any> = {};
        for (const k of META_KEYS) meta[k] = it[k] !== undefined ? it[k] : null;
        out.push({ meta, feats: inner || [it] });
    }
    return out;
}

/** 全字段属性提取：除几何流外全部进 properties（含未知字段 fN），不丢任何属性 */
const GEO_KEYS = new Set(['pos', 'polygon', 'line', 'polygons']);
const STRUCT_KEYS = new Set(['uid', 'rank']);
function propsOf(f: any): Record<string, any> {
    const p: Record<string, any> = {};
    for (const [k, v] of Object.entries(f)) {
        if (GEO_KEYS.has(k)) continue;
        if (Array.isArray(v)) {
            if (v.length) p[k] = v.length === 1 ? v[0] : v;
        } else if (v !== '' && v !== null && v !== undefined) {
            p[k] = v;
        }
    }
    for (const k of STRUCT_KEYS) if (!(k in p)) p[k] = null;
    const nm =
        (f.nameZh && f.nameZh[0] && f.nameZh[0].name) ||
        (f.nameLoc && f.nameLoc[0] && f.nameLoc[0].name) ||
        '';
    if (nm) p.name = nm;
    if (f.mainBuildingHeight !== undefined) p.height_m = f.mainBuildingHeight; // 语义别名
    return p;
}

const toWgs = (pts: [number, number][]): [number, number][] =>
    pts.map(([lo, la]) => gcj02ToWgs84(lo, la) as [number, number]);

const closeRing = (ring: [number, number][]): [number, number][] => {
    const r = ring.slice();
    if (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1])) r.push(r[0]);
    return r;
};

/**
 * 从单个 parsed tile 提取某类图层的 features（WGS-84）。
 * @param {AmapParsedTile} parsed 已解析瓦片
 * @param {string} layerName poi / road / building / transit / region（全部子类）/ region_<class>（单子类）
 * @returns {AmapVectorFeature[]} 该层要素数组
 */
export function layerFeatures(parsed: AmapParsedTile, layerName: string): AmapVectorFeature[] {
    const feats: AmapVectorFeature[] = [];
    const wantClass = layerName.startsWith('region_') ? layerName.slice(7) : null;
    for (const l of parsed.layers) {
        if (wantClass ? l.name !== 'region' : l.name !== layerName) continue;
        if (!l.load) continue;
        // region 有两组容器（polygons 面 + lines 线），transit 有三组，其余层一组
        const groupSets: Array<[string | null, any[]]> = l.type === 2
            ? [
                ['polygons', l.load.polygons || []],
                ['lines', l.load.lines || []],
            ]
            : l.type === 4
                ? [
                    ['lines', l.load.lines || []],
                    ['points', l.load.points || []],
                    ['polygons', l.load.polygons || []],
                ]
                : [[
                    null,
                    l.load.points ||
                        l.load.roadLines ||
                        l.load.buildings ||
                        l.load.polygons ||
                        l.load.lines ||
                        [],
                ]];
        for (const [cont, gs] of groupSets) {
            for (const g of gs || []) {
                // resolution wire 缺失时回退 12（bundle `|| 12` 同款先例）但必须打标，不静默
                const res = g.resolution ?? 12;
                const resAssumed = g.resolution == null;
                for (const { meta, feats: its } of itemsOf(g)) {
                    const isLine = l.type === 2 && cont === 'lines';
                    const rk = resolveKeys(l.name, g.mainKey, g.subKey);
                    const sm = getAmapStyleMap();
                    // region 面：按补全后的 (mainKey|subKey) 取官方填充色（同键不同 zoom 段颜色不同）
                    let styleSeg: AmapStyleRegionSeg | null = null;
                    if (l.type === 2 && !isLine) {
                        const segs = sm.regionSub[`${rk.mk}|${rk.sk}`] || [];
                        const z0 = parsed.z;
                        styleSeg =
                            segs.find((x) => x.z[0] <= z0 && z0 <= x.z[1]) ||
                            segs
                                .slice()
                                .sort(
                                    (a, b) =>
                                        Math.abs(a.z[0] - z0) - Math.abs(b.z[0] - z0),
                                )[0] ||
                            null;
                    }
                    const regionClass = l.type === 2
                        ? regionClassOf(
                            rk.mk,
                            rk.sk,
                            meta.drawOrder,
                            isLine,
                            styleSeg ? styleSeg.cls : null,
                        )
                        : null;
                    if (wantClass && regionClass !== wantClass) continue;
                    for (const f of its) {
                        if (!f || typeof f !== 'object') continue;
                        const rec: Record<string, any> = {
                            layer: l.name,
                            sub: l.type === 2 ? (isLine ? 'line' : 'poly') : cont,
                            mainKey: rk.mk,
                            subKey: rk.sk,
                            resolution: res,
                            tile: `${parsed.z}_${parsed.x}_${parsed.y}`,
                            layer_tile: `${l.z}_${l.x}_${l.y}`,
                        };
                        if (resAssumed) rec._resAssumed = true;
                        if (rk.mkSrc !== 'wire' || rk.skSrc !== 'wire') {
                            rec.keySrc = `${rk.mkSrc}/${rk.skSrc}`;
                        }
                        if (rk.mkSrc !== 'wire') rec.mainKeyWire = g.mainKey ?? null;
                        if (rk.skSrc !== 'wire') rec.subKeyWire = g.subKey ?? null;
                        if (regionClass) rec.region_class = regionClass;
                        // 样式派生字段（官方样式表对照）
                        const mkInfo = rk.mk != null ? sm.mainKey[String(rk.mk)] : null;
                        if (mkInfo) {
                            rec.style_kind = mkInfo.kind;
                            rec.style_class = mkInfo.class;
                            if (mkInfo.conf) rec.style_conf = mkInfo.conf;
                            if (mkInfo.color) rec.style_color = mkInfo.color;
                            if (mkInfo.zoom) rec.style_zoom = `${mkInfo.zoom[0]}-${mkInfo.zoom[1]}`;
                        }
                        // POI：subKey 必须与 mainKey 联合查（同一 subKey 在不同组含义完全不同）
                        if (l.name === 'poi') {
                            const pk = sm.poiKey && sm.poiKey[`${rk.mk}|${rk.sk}`];
                            const pc =
                                pk ||
                                (rk.mk === 12024 && sm.poiSubKey
                                    ? sm.poiSubKey[String(rk.sk)]
                                    : null);
                            if (pc) {
                                rec.poi_class = pc.class;
                                if (pc.conf) rec.poi_conf = pc.conf;
                                if (pc.source) rec.poi_source = pc.source;
                            }
                        }
                        // region：写入该要素的官方填充色与按色相细分的面类
                        if (styleSeg) {
                            rec.style_color = styleSeg.color;
                            rec.region_class2 = styleSeg.cls;
                        }
                        Object.assign(rec, propsOf(f)); // 要素级全部字段（含未知 fN）
                        if (
                            (l.type === 0 || (l.type === 4 && cont === 'points')) &&
                            f.pos &&
                            f.pos.length >= 2
                        ) {
                            const p = path2Coords(f.pos, l.x, l.y, l.z, res)[0];
                            feats.push({
                                type: 'Feature',
                                properties: rec,
                                geometry: {
                                    type: 'Point',
                                    coordinates: gcj02ToWgs84(p[0], p[1]),
                                },
                            });
                        } else if (f.polygons) {
                            for (const gp of f.polygons) {
                                if (!gp.polygon || gp.polygon.length < 6) continue;
                                feats.push({
                                    type: 'Feature',
                                    properties: { ...rec, geom: 'poly' },
                                    geometry: {
                                        type: 'Polygon',
                                        coordinates: [
                                            closeRing(
                                                toWgs(
                                                    path2Coords(
                                                        gp.polygon,
                                                        l.x,
                                                        l.y,
                                                        l.z,
                                                        res,
                                                    ),
                                                ),
                                            ),
                                        ],
                                    },
                                });
                            }
                        } else if (f.polygon) {
                            if (f.polygon.length < 6) continue;
                            feats.push({
                                type: 'Feature',
                                properties: { ...rec, geom: 'poly' },
                                geometry: {
                                    type: 'Polygon',
                                    coordinates: [
                                        closeRing(
                                            toWgs(
                                                path2Coords(
                                                    f.polygon,
                                                    l.x,
                                                    l.y,
                                                    l.z,
                                                    res,
                                                ),
                                            ),
                                        ),
                                    ],
                                },
                            });
                        } else if (f.line) {
                            if (f.line.length < 4) continue;
                            feats.push({
                                type: 'Feature',
                                properties: { ...rec, geom: 'line' },
                                geometry: {
                                    type: 'LineString',
                                    coordinates: toWgs(
                                        path2Coords(f.line, l.x, l.y, l.z, res),
                                    ),
                                },
                            });
                        }
                    }
                }
            }
        }
    }
    return feats;
}
