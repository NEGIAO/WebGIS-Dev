/**
 * 腾讯建筑白模矢量抓取（浏览器直跑版）
 *
 * 数据来源：腾讯 WebGL 地图批量矢量接口（与 lbs.qq.com/getPoint 同款请求），
 * 返回建筑底面轮廓 + 楼高，输出 WGS-84 CRS84 GeoJSON，可直接叠加到 Cesium/OL 底图。
 *
 * 处理顺序（与参考脚本 `tencent_vector_fetch.mjs` 一致）：
 * - 解码全部瓦片至全局整数像素格网 `(tx*256 + lx, ty*256 + ly)`；
 * - 逐面清洗 180° 折返毛刺与 T 型自相交尖点，并执行孔洞嵌套；
 * - 执行起点/绕向无关的规范化整数指纹去重；
 * - 执行跨瓦片同高高 IoU (≥0.75) 近重复建筑去重（保留顶点数更丰富的版本）；
 * - 非破坏性严格重叠审计（同高标 `_topo_review=1`，异高裙楼+塔楼标 `_topo_overlap=1`）；
 * - 最后一次性转 GCJ-02 → WGS-84 并执行 RFC 7946 绕向与单次闭合规范化。
 */

import { gcj02ToWgs84, wgs84ToGcj02 } from '../crs/coordTransform';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import {
    AREA_EPS,
    GEOM_EPS,
    bboxHit,
    canonicalPolyKey,
    closeRing,
    nestRingsToPolygons,
    normalizeWgsPolygons,
    polyVertexCount,
    polysBBox,
    polysNetArea,
    polygonsStrictlyOverlap,
    type Point2D,
    type PolygonRings,
    type Ring,
} from './topology/planarRing';
import { cleanRingToPolygons, intersectPolygons } from './topology/planarBoolean';

/** 接口当前版本号（过期时重查 https://confinfo.map.qq.com/confinfo） */
export const TX_TILE_VERSION = 2271;
/** gljs 写死的楼块图层 id（et） */
export const TX_BUILDING_ID = 196619;
export const TX_TILE_SIZE = 256;
/** 四个子域轮询，和浏览器行为一致 */
const TX_HOSTS = ['rt0', 'rt1', 'rt2', 'rt3'];

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

function stripBase64Pad(text: string): string {
    return BASE64_ALPHABET.indexOf(text.charAt(text.length - 1)) === 64
        ? text.substring(0, text.length - 1)
        : text;
}

/** gljs 55722 模块的 rotate 混淆原语 */
function rotByte(value: number, bits: number): number {
    return ((value >> (8 - bits)) & 255) | ((value << bits) & 255);
}

/**
 * 解开单个 tile 的 data 字段（base64 + rotate/xor 混淆 + UTF-8）。
 */
export function txDecode(data: unknown): string {
    const text = stripBase64Pad(stripBase64Pad(String(data || '')));
    const outLen = Math.floor((text.length / 4) * 3);
    const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
    const raw: number[] = [];
    let cursor = 0;
    for (let done = 0; done < outLen; done += 3) {
        const a = BASE64_ALPHABET.indexOf(clean.charAt(cursor++));
        const b = BASE64_ALPHABET.indexOf(clean.charAt(cursor++));
        const c = BASE64_ALPHABET.indexOf(clean.charAt(cursor++));
        const d = BASE64_ALPHABET.indexOf(clean.charAt(cursor++));
        raw.push((a << 2) | (b >> 4));
        if (c !== 64) raw.push(((15 & b) << 4) | (c >> 2));
        if (d !== 64) raw.push(((3 & c) << 6) | d);
    }
    const mixed: number[] = [];
    for (let n = 0; n < raw.length; n += 2) {
        let o = raw[n];
        let r = n + 1 < raw.length ? raw[n + 1] : 0;
        for (let round = 0; round < 3; round += 1) {
            const f = rotByte(r, 2) ^ (rotByte(r, 1) & rotByte(r, 3));
            const nextO = r;
            const nextR = (o ^ f) & 255;
            o = nextO;
            r = nextR;
        }
        mixed.push(o, r);
    }
    let str = '';
    for (let i = 0; i < mixed.length; ) {
        const byte = mixed[i];
        if (byte < 128) {
            str += String.fromCharCode(byte);
            i += 1;
        } else if (byte > 191 && byte < 224) {
            str += String.fromCharCode(((31 & byte) << 6) | (63 & mixed[i + 1]));
            i += 2;
        } else {
            str += String.fromCharCode(
                ((15 & byte) << 12) | ((63 & mixed[i + 1]) << 6) | (63 & mixed[i + 2]),
            );
            i += 3;
        }
    }
    return str.substring(0, str.lastIndexOf('}') + 1);
}

/**
 * WGS-84 经纬度转标准 XYZ 瓦片号（注意：发给腾讯前 y 还要翻成 TMS）。
 */
export function lngLatToXyz(lng: number, lat: number, z: number): [number, number] {
    const n = Math.pow(2, z);
    const x = Math.floor(((lng + 180) / 360) * n);
    const rad = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
    return [x, y];
}

/** 全局像素转经纬度（GCJ-02，腾讯系）。 */
export function xyzToLngLatPx(globalPx: number, globalPy: number, z: number): [number, number] {
    const n = Math.pow(2, z) * TX_TILE_SIZE;
    const lng = (globalPx / n) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * globalPy) / n))) * 180) / Math.PI;
    return [lng, lat];
}

/** 差分坐标累加：首对绝对，之后逐对累加。 */
export function deltaDecode(arr: number[]): Point2D[] {
    const pts: Point2D[] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i + 1 < arr.length; i += 2) {
        if (i === 0) {
            x = arr[0];
            y = arr[1];
        } else {
            x += arr[i];
            y += arr[i + 1];
        }
        pts.push([x, y]);
    }
    return pts;
}

/** 全局整数像素空间内的单个腾讯楼块记录。 */
export interface TxIntBuilding {
    polys: PolygonRings[];
    height: number;
    tile: string;
    sanitized?: boolean;
}

export interface TxTopoStats {
    in: number;
    out: number;
    dedup: number;
    near_dedup: number;
    sanitized: number;
    review: number;
    overlap: number;
}

/**
 * 解析单个 tile 的 payload 到全局整数像素空间（保留完整清洗与孔洞嵌套）。
 */
export function parseTxTileBuildingsInt(
    payload: unknown,
    tileX: number,
    tileY: number,
    z: number,
): TxIntBuilding[] {
    const obj = typeof payload === 'string' ? JSON.parse(payload) : (payload as Record<string, any>);
    if (!obj || obj.ret !== 0 || !Array.isArray(obj.features)) return [];
    const out: TxIntBuilding[] = [];
    const tile = `${z}_${tileX}_${tileY}`;
    for (const feature of obj.features) {
        const id = Array.isArray(feature[0]) ? feature[0][0] : feature[0];
        if (id !== TX_BUILDING_ID) continue;
        const rawHeight = Number(feature[2]);
        const height = Number.isFinite(rawHeight) ? rawHeight : 0;
        if (!Array.isArray(feature[1]) || feature[1].length < 6) continue;
        const rawRing: Ring = deltaDecode(feature[1]).map(
            ([lx, ly]): Point2D => [tileX * TX_TILE_SIZE + lx, tileY * TX_TILE_SIZE + ly],
        );
        const closedRaw = closeRing(rawRing, GEOM_EPS);
        const cleaned = cleanRingToPolygons(rawRing, GEOM_EPS, AREA_EPS);
        const sanitized =
            cleaned.length !== 1 ||
            cleaned[0].length !== 1 ||
            cleaned[0][0].length !== closedRaw.length;
        const polys = nestRingsToPolygons(
            cleaned.flatMap((p) => p),
            GEOM_EPS,
            AREA_EPS,
        );
        if (!polys.length) continue;
        out.push({ polys, height, tile, ...(sanitized ? { sanitized: true } : {}) });
    }
    return out;
}

/**
 * 解析单个 tile 的 payload，抽出楼块（GCJ-02 环 + 米制高度，单次闭合，兼容旧调用）。
 */
export function parseTxTileBuildings(
    payload: unknown,
    tileX: number,
    tileY: number,
    z: number,
): Array<{ ring: number[][]; height: number; tile: string }> {
    const obj = typeof payload === 'string' ? JSON.parse(payload) : (payload as Record<string, any>);
    if (!obj || obj.ret !== 0 || !Array.isArray(obj.features)) return [];
    const out: Array<{ ring: number[][]; height: number; tile: string }> = [];
    for (const feature of obj.features) {
        const id = Array.isArray(feature[0]) ? feature[0][0] : feature[0];
        if (id !== TX_BUILDING_ID) continue;
        const rawHeight = Number(feature[2]);
        const height = Number.isFinite(rawHeight) ? rawHeight : 0;
        if (!Array.isArray(feature[1]) || feature[1].length < 6) continue;
        const gcj = deltaDecode(feature[1]).map(
            ([lx, ly]): Point2D => xyzToLngLatPx(tileX * TX_TILE_SIZE + lx, tileY * TX_TILE_SIZE + ly, z),
        );
        const ring = closeRing(gcj, 1e-11);
        if (ring.length < 4) continue;
        out.push({ ring, height, tile: `${z}_${tileX}_${tileY}` });
    }
    return out;
}

/**
 * 在全局整数像素空间完成规范化去重、跨瓦片近重复去重、重叠审计与 RFC 7946 输出。
 */
export function processTxBuildingIntRecords(records: TxIntBuilding[], zoom: number) {
    const stats: TxTopoStats = {
        in: records.length,
        out: 0,
        dedup: 0,
        near_dedup: 0,
        sanitized: 0,
        review: 0,
        overlap: 0,
    };

    // 1. 起点与绕向无关的全局整数规范指纹去重
    const seen = new Set<string>();
    const deduped: TxIntBuilding[] = [];
    for (const rec of records) {
        const gKey = rec.polys
            .map((p) => canonicalPolyKey(p, GEOM_EPS, 1))
            .filter(Boolean)
            .sort()
            .join('#');
        if (!gKey) continue;
        const key = `${gKey}|${rec.height}`;
        if (seen.has(key)) {
            stats.dedup += 1;
            continue;
        }
        seen.add(key);
        deduped.push(rec);
    }

    // 2. 跨瓦片同高高 IoU (≥0.75) 近重复去重，保留顶点数更多的轮廓
    const areas = deduped.map((r) => polysNetArea(r.polys));
    const verts = deduped.map((r) => polyVertexCount(r.polys));
    const bbs = deduped.map((r) => polysBBox(r.polys));
    const dropped = new Set<number>();
    const byHeight = new Map<number, number[]>();
    deduped.forEach((r, idx) => {
        let bucket = byHeight.get(r.height);
        if (!bucket) {
            bucket = [];
            byHeight.set(r.height, bucket);
        }
        bucket.push(idx);
    });

    for (const idxs of byHeight.values()) {
        if (idxs.length <= 1) continue;
        const sorted = idxs.slice().sort((a, b) => bbs[a][0] - bbs[b][0]);
        for (let a = 0; a < sorted.length; a += 1) {
            const i = sorted[a];
            if (dropped.has(i)) continue;
            for (let b = a + 1; b < sorted.length; b += 1) {
                const j = sorted[b];
                if (bbs[j][0] > bbs[i][2]) break;
                if (dropped.has(j)) continue;
                if (deduped[i].tile === deduped[j].tile) continue;
                if (!bboxHit(bbs[i], bbs[j], 0)) continue;
                const ox0 = Math.max(bbs[i][0], bbs[j][0]);
                const ox1 = Math.min(bbs[i][2], bbs[j][2]);
                const oy0 = Math.max(bbs[i][1], bbs[j][1]);
                const oy1 = Math.min(bbs[i][3], bbs[j][3]);
                const bbOv = Math.max(0, ox1 - ox0) * Math.max(0, oy1 - oy0);
                if (bbOv <= 0) continue;
                const uLow = areas[i] + areas[j] - bbOv;
                if (uLow > 0 && bbOv / uLow < 0.75) continue;
                const interArea = polysNetArea(
                    intersectPolygons(deduped[i].polys, deduped[j].polys, GEOM_EPS, AREA_EPS),
                );
                if (interArea <= 0) continue;
                const unionArea = areas[i] + areas[j] - interArea;
                if (unionArea <= 0 || interArea / unionArea < 0.75) continue;
                const dropJ =
                    verts[i] > verts[j] ||
                    (verts[i] === verts[j] && areas[i] >= areas[j]);
                if (dropJ) {
                    dropped.add(j);
                } else {
                    dropped.add(i);
                    break;
                }
            }
        }
    }

    stats.near_dedup = dropped.size;
    const kept = deduped.filter((_, idx) => !dropped.has(idx));

    // 3. 非破坏性严格重叠审计：同高标 _topo_review，异高标 _topo_overlap（裙楼+塔楼合法叠加）
    const reviewSet = new Set<number>();
    const overlapSet = new Set<number>();
    const keptBbs = kept.map((r) => polysBBox(r.polys));
    const keptOrder = kept.map((_, idx) => idx).sort((a, b) => keptBbs[a][0] - keptBbs[b][0]);
    for (let a = 0; a < keptOrder.length; a += 1) {
        const i = keptOrder[a];
        for (let b = a + 1; b < keptOrder.length; b += 1) {
            const j = keptOrder[b];
            if (keptBbs[j][0] > keptBbs[i][2]) break;
            if (!bboxHit(keptBbs[i], keptBbs[j], 0)) continue;
            let hit = false;
            for (const pa of kept[i].polys) {
                for (const pb of kept[j].polys) {
                    if (polygonsStrictlyOverlap(pa, pb, GEOM_EPS)) {
                        hit = true;
                        break;
                    }
                }
                if (hit) break;
            }
            if (!hit) continue;
            if (kept[i].height === kept[j].height) {
                reviewSet.add(i);
                reviewSet.add(j);
            } else {
                overlapSet.add(i);
                overlapSet.add(j);
            }
        }
    }

    // 4. 一次性转 GCJ-02 → WGS-84 并执行 RFC 7946 绕向与单次闭合规范化
    const features: any[] = [];
    kept.forEach((rec, idx) => {
        const wgsPolys = normalizeWgsPolygons(
            rec.polys.map((poly) =>
                poly.map((ring) =>
                    ring.map(([gx, gy]): Point2D => {
                        const [lo, la] = xyzToLngLatPx(gx, gy, zoom);
                        return gcj02ToWgs84(lo, la) as Point2D;
                    }),
                ),
            ),
        );
        if (!wgsPolys.length) return;
        const properties: Record<string, any> = { height_m: rec.height, tile: rec.tile };
        if (rec.sanitized) {
            properties._sanitized = 1;
            stats.sanitized += 1;
        }
        if (reviewSet.has(idx)) {
            properties._topo_review = 1;
            stats.review += 1;
        } else if (overlapSet.has(idx)) {
            properties._topo_overlap = 1;
            stats.overlap += 1;
        }
        features.push({
            type: 'Feature',
            properties,
            geometry:
                wgsPolys.length > 1
                    ? { type: 'MultiPolygon', coordinates: wgsPolys }
                    : { type: 'Polygon', coordinates: wgsPolys[0] },
        });
    });

    stats.out = features.length;
    return {
        type: 'FeatureCollection' as const,
        crs: { type: 'name' as const, properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
        features,
        stats,
    };
}

/**
 * 请求一批（最多 4 块，2×2）矢量瓦片。
 */
export async function fetchTxBatch(tmsTiles: number[][], options: Record<string, any> = {}) {
    const { z = 18, signal, proxyBase = '' } = options;
    const tilesParam = tmsTiles.map(([x, y]) => `${z}_${x}_${y}`).join(',');
    const host = TX_HOSTS[Math.floor(Math.random() * TX_HOSTS.length)];
    const url =
        `${proxyBase}https://${host}.map.gtimg.com/tile` +
        `?styleid=0&tiles=${tilesParam}&version=${TX_TILE_VERSION}&building=1&style=100&compress=1&mapType=hybrid`;
    const resp = await fetch(url, { signal });
    if (!resp.ok) throw new Error(`腾讯瓦片请求失败 HTTP ${resp.status}`);
    return resp.json();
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

function normalizeBboxInput(input: Record<string, any> = {}) {
    if (input.bbox) {
        const [minLng, minLat, maxLng, maxLat] = input.bbox;
        return { minLng, minLat, maxLng, maxLat };
    }
    if (input.center) {
        const [cLng, cLat] = input.center;
        const delta = input.delta || 0.009;
        return { minLng: cLng - delta, minLat: cLat - delta, maxLng: cLng + delta, maxLat: cLat + delta };
    }
    throw new Error('请传入 bbox [左,下,右,上] 或 center [经,纬]（均为 WGS-84）');
}

/**
 * 按 WGS-84 范围抓取建筑，返回 WGS-84 CRS84 GeoJSON。
 */
export async function fetchTxBuildings(input: Record<string, any>, options: Record<string, any> = {}) {
    const {
        zoom = 18,
        batchDelay = 400,
        retries = 3,
        proxyBase = '',
        signal,
        onProgress,
    } = options;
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

    const n = Math.pow(2, zoom);
    const [x0, y0] = lngLatToXyz(minLng, maxLat, zoom);
    const [x1, y1] = lngLatToXyz(maxLng, minLat, zoom);
    const jobs: Array<Array<{ xyz: [number, number]; tms: [number, number] }>> = [];
    for (let y = y0; y <= y1; y += 2) {
        for (let x = x0; x <= x1; x += 2) {
            const group: Array<{ xyz: [number, number]; tms: [number, number] }> = [];
            for (let dy = 0; dy < 2; dy += 1) {
                for (let dx = 0; dx < 2; dx += 1) {
                    const xx = x + dx;
                    const yy = y + dy;
                    if (xx > x1 || yy > y1) continue;
                    group.push({ xyz: [xx, yy], tms: [xx, n - 1 - yy] });
                }
            }
            jobs.push(group);
        }
    }

    const rawInt: TxIntBuilding[] = [];
    let batchIndex = 0;
    for (const group of jobs) {
        batchIndex += 1;
        let json: any = null;
        for (let attempt = 0; attempt < retries; attempt += 1) {
            try {
                json = await fetchTxBatch(
                    group.map((g) => g.tms),
                    { z: zoom, signal, proxyBase },
                );
                break;
            } catch (err) {
                if (signal && signal.aborted) throw err;
                if (attempt === retries - 1) break;
                await sleep(1500, signal);
            }
        }
        if (json && Array.isArray(json.datas)) {
            json.datas.forEach((d: any, di: number) => {
                if (!d || !d.data || di >= group.length) return;
                try {
                    const {
                        xyz: [tx, ty],
                    } = group[di];
                    rawInt.push(...parseTxTileBuildingsInt(txDecode(d.data), tx, ty, zoom));
                } catch {
                    // 单块解析失败就跳过，不影响整批
                }
            });
        }
        if (onProgress) onProgress(batchIndex, jobs.length, rawInt.length);
        await sleep(batchDelay, signal);
    }

    return processTxBuildingIntRecords(rawInt, zoom);
}

/**
 * 把 GeoJSON 存成文件（浏览器下载）。
 */
export function downloadGeoJSON(featureCollection: unknown, filename = 'buildings.geojson') {
    const blob = new Blob([JSON.stringify(featureCollection, null, 1)], { type: 'application/geo+json' });
    triggerBrowserDownload(blob, filename);
}
