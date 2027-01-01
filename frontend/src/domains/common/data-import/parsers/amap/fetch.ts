/**
 * 高德全量矢量抓取（浏览器版，五层分层输出）。
 *
 * 功能：web/init 取 tileVersion → POST web_map/get_tile 换 tile_urls（按需选择 type=1/2 双数据变体）
 *   → GET pbf 瓦片 → 解码五层要素（WGS-84 纠偏）→ WGS-84 bbox 精确裁剪 → 跨瓦几何去重
 *   → 每层独立 FeatureCollection + 统计 + 失败记录。
 * 参数：见 `FetchAmapVectorOptions`。
 * 返回：`{ layers, stats, tiles, failures }`。
 * 核心逻辑：抓取链与限速逐项对齐参考脚本 `amap_vector_fetch.mjs`（批次 8 瓦片、批次间隔 400ms 禁调小、
 *   瓦片间隔 300ms、auth 失败 4 次重试、OVERSEA_FORBIDDEN 自动切 access_oversea=1 并跨变体保持）。
 */

import { wgs84ToGcj02 } from '../../crs/coordTransform';
import { amapLngLatToXyz } from './coords';
import { clipFeatureToBbox, type Bbox } from './clip';
import { extractAmapTileFeaturesInt, parseAmapTile, type AmapParsedTile, type AmapVectorFeature } from './decode';
import {
    emitAmapGeoJsonFeature,
    processAmapLayerInt,
    type AmapIntFeature,
    type AmapLayerTopoStats,
} from './topology';
import { canonicalPolyKey, type PolygonRings } from '../topology/planarRing';
import { amapVariantsForLayers, normalizeAmapLayerSelection } from '../amapVectorLayers';
import { triggerBrowserDownload } from '@common/utils/browserDownload';

/** 高德 pbf 接口基址（浏览器直连，与既有建筑抓取一致） */
const JSAPI_BASE = 'https://jsapi.amap.com';
const VALID_AMAP_ZOOMS = new Set([3, 6, 8, 10, 12, 14]);

export interface FetchAmapVectorOptions {
    /** 抓取范围 [minLng, minLat, maxLng, maxLat]（WGS-84） */
    bbox: [number, number, number, number];
    /** 数据级别（有效供数级别 3/6/8/10/12/14；14 含建筑与全量五层），默认 14 */
    zoom?: number;
    /** 高德 key（必填） */
    key: string;
    /** 层选择：'all' 或层码数组（poi/road/region/building/transit） */
    layers?: string[] | string;
    /** 是否按输入 bbox 精确裁剪点/线/面（默认 true） */
    clip?: boolean;
    /** 每次 auth 的瓦片数，默认 8 */
    batchSize?: number;
    /** 批次间隔（毫秒），默认 400，禁止调小 */
    batchDelay?: number;
    signal?: AbortSignal;
    /** 进度回调：已处理瓦片数 / 总瓦片数（含变体）/ 已收集要素数 */
    onProgress?: (done: number, total: number, collected: number) => void;
}

export interface AmapVectorFetchResult {
    /** 层码 → GeoJSON FeatureCollection（顶层 crs 为本模块非标准标记，入库前剥离） */
    layers: Record<string, any>;
    /** 层码 → 拓扑统计 */
    stats: Record<string, AmapLayerTopoStats>;
    /** 实际请求的瓦片总数（格网瓦片数 × 变体数） */
    tiles: number;
    /** 失败记录（auth 批次 / 瓦片 HTTP / 解码 / 单层提取） */
    failures: Array<Record<string, any>>;
}

/** 可中断等待（取消抓取时立即拒绝，不拖到定时器到期） */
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

/** 取消检查：已取消时抛 AbortError（composable 识别后回到 idle） */
function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
}

/** 单批 auth：把一组瓦片换成带临时 auth_key 的 pbf 下载 URL */
async function authBatch(
    group: Array<[number, number]>,
    zoom: number,
    variant: number,
    key: string,
    tileVersion: string,
    oversea: string,
    signal?: AbortSignal,
): Promise<any> {
    const resp = await fetch(`${JSAPI_BASE}/web_map/get_tile?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            version: tileVersion,
            pbf_version: 'v2',
            access_oversea: oversea,
            data_source: '1',
            multi_lang: '0',
            tiles: JSON.stringify(
                group.map(([x, y]) => ({
                    id: `${x}_${y}_${zoom}`,
                    type: variant,
                    contain_range: 2,
                })),
            ),
        }).toString(),
        signal,
    });
    if (!resp.ok) throw new Error(`get_tile 失败 HTTP ${resp.status}`);
    return resp.json();
}

/** 单要素几何去重键（点/线 7 位小数；面走起点与绕向无关的规范化指纹）。 */
function geometryKey(feature: AmapVectorFeature): string {
    const g: any = feature.geometry;
    const lineKey = (line: number[][]) =>
        line.map((p) => p.map((v) => v.toFixed(7)).join(',')).join(';');
    if (g.type === 'Point') return `${g.coordinates}`;
    if (g.type === 'LineString') return lineKey(g.coordinates);
    if (g.type === 'MultiLineString') return g.coordinates.map(lineKey).join('|');
    const polys: PolygonRings[] =
        g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
    return polys
        .map((poly) => canonicalPolyKey(poly, 1e-9, 1e7))
        .filter(Boolean)
        .sort()
        .join('#');
}

/**
 * 跨瓦同键几何去重（参考脚本同款：按几何键去重，保留首次出现）。
 * @param {AmapVectorFeature[]} features 同层全部要素
 * @returns {AmapVectorFeature[]} 去重后的要素
 */
export function dedupeAmapFeatures(features: AmapVectorFeature[]): AmapVectorFeature[] {
    const seen = new Set<string>();
    const out: AmapVectorFeature[] = [];
    for (const f of features) {
        const k = geometryKey(f);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(f);
    }
    return out;
}

/**
 * 全量矢量抓取主入口（分层输出）。
 * @param {FetchAmapVectorOptions} opts 见接口注释
 * @returns {Promise<AmapVectorFetchResult>} 每层独立 FeatureCollection + 统计 + 失败记录
 */
export async function fetchAmapVectorLayers({
    bbox,
    zoom = 14,
    key,
    layers = 'all',
    clip = true,
    batchSize = 8,
    batchDelay = 400,
    signal,
    onProgress,
}: FetchAmapVectorOptions): Promise<AmapVectorFetchResult> {
    if (!String(key || '').trim()) throw new Error('请传入高德 key');
    if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some((v) => !Number.isFinite(v))) {
        throw new Error('bbox 必须为 [minLng, minLat, maxLng, maxLat] 的有限数值');
    }
    if (!VALID_AMAP_ZOOMS.has(zoom)) {
        throw new Error(`zoom 仅支持 3 / 6 / 8 / 10 / 12 / 14（收到 ${zoom}）`);
    }
    const wanted = normalizeAmapLayerSelection(layers);
    const variants = amapVariantsForLayers(wanted);
    const [minLng, minLat, maxLng, maxLat] = bbox;
    // bbox(WGS84) -> GCJ02 角点 -> 高德瓦片号（等距纬度行 y）
    const corners = [
        [minLng, minLat],
        [minLng, maxLat],
        [maxLng, minLat],
        [maxLng, maxLat],
    ].map(([lo, la]) => wgs84ToGcj02(lo, la));
    const x0 = Math.min(...corners.map((c) => amapLngLatToXyz(c[0], c[1], zoom)[0]));
    const x1 = Math.max(...corners.map((c) => amapLngLatToXyz(c[0], c[1], zoom)[0]));
    const y0 = Math.min(...corners.map((c) => amapLngLatToXyz(c[0], c[1], zoom)[1]));
    const y1 = Math.max(...corners.map((c) => amapLngLatToXyz(c[0], c[1], zoom)[1]));
    const tiles: Array<[number, number]> = [];
    for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) tiles.push([x, y]);
    }
    const totalTiles = tiles.length * variants.length;
    onProgress?.(0, totalTiles, 0); // 先报总量，避免首轮完成前面板停在 0/0
    const clipBbox: Bbox | null = clip ? [minLng, minLat, maxLng, maxLat] : null;
    const perLayerInt = new Map<string, AmapIntFeature[]>(
        wanted.map((l): [string, AmapIntFeature[]] => [l, []]),
    );
    const rawCounts = new Map<string, number>(wanted.map((l): [string, number] => [l, 0]));
    const failures: Array<Record<string, any>> = [];
    let collected = 0;
    let doneTiles = 0;

    // 取 tileVersion（web/init），失败直接抛出由调用方展示
    const initResp = await fetch(
        `${JSAPI_BASE}/web/init?key=${encodeURIComponent(key)}`,
        { signal },
    );
    if (!initResp.ok) throw new Error(`web/init 失败 HTTP ${initResp.status}`);
    const tileVersion = JSON.parse((await initResp.json()).tile).v;
    // 某省瓦片偶发 OVERSEA_FORBIDDEN 时切 access_oversea=1，跨批次/跨变体保持
    const oversea = { v: '0' };

    for (const variant of variants) {
        for (let i = 0; i < tiles.length; i += batchSize) {
            throwIfAborted(signal);
            const group = tiles.slice(i, i + batchSize);
            let urls: string[] | null = null;
            let lastAuthError = '';
            for (let retry = 0; retry < 4; retry += 1) {
                throwIfAborted(signal);
                try {
                    const js: any = await authBatch(
                        group,
                        zoom,
                        variant,
                        key,
                        tileVersion,
                        oversea.v,
                        signal,
                    );
                    if (js.status !== '1' || !js.tile_urls) {
                        if (
                            (js.infocode == 11000 || js.info === 'TILE_ACCESS_OVERSEA_FORBIDDEN') &&
                            oversea.v === '0'
                        ) {
                            oversea.v = '1';
                            continue;
                        }
                        throw new Error(
                            String(js.info || 'auth fail') + JSON.stringify(js).slice(0, 120),
                        );
                    }
                    urls = js.tile_urls;
                    break;
                } catch (e: unknown) {
                    if (signal?.aborted || (e as Error)?.name === 'AbortError') throw e;
                    lastAuthError = String((e as Error)?.message ?? e).slice(0, 120);
                    if (retry < 3) await sleep(1500, signal);
                }
            }
            if (!urls) {
                failures.push({
                    tag: `batch_${variant}_${i / batchSize + 1}`,
                    variant,
                    reason: lastAuthError || 'auth-failed',
                });
            } else {
                for (const u of urls) {
                    throwIfAborted(signal);
                    const m = /\/pbf\/\d+\/(\d+)_(\d+)_(\d+)/.exec(u);
                    const tag = m ? `${m[3]}_${m[1]}_${m[2]}` : `z${zoom}_?`;
                    try {
                        let arr: Uint8Array | null = null;
                        let lastErr: unknown = null;
                        for (let attempt = 0; attempt < 3; attempt += 1) {
                            throwIfAborted(signal);
                            try {
                                const r = await fetch(u, { signal });
                                if (!r.ok) {
                                    lastErr = new Error(`HTTP ${r.status}`);
                                    if ((r.status >= 500 || r.status === 429) && attempt < 2) {
                                        await sleep(250 * (attempt + 1), signal);
                                        continue;
                                    }
                                    break;
                                }
                                arr = new Uint8Array(await r.arrayBuffer());
                                break;
                            } catch (e: unknown) {
                                if (signal?.aborted || (e as Error)?.name === 'AbortError') throw e;
                                lastErr = e;
                                if (attempt < 2) await sleep(250 * (attempt + 1), signal);
                            }
                        }
                        if (!arr) throw lastErr || new Error('tile fetch failed');
                        if (arr.length < 100) {
                            failures.push({ tag, variant, reason: 'empty-shell' });
                        } else {
                            let parsed: AmapParsedTile | null = null;
                            try {
                                parsed = await parseAmapTile(arr);
                            } catch (e: unknown) {
                                failures.push({
                                    tag,
                                    variant,
                                    reason: String((e as Error)?.message ?? e).slice(0, 100),
                                });
                            }
                            if (parsed) {
                                for (const w of wanted) {
                                    try {
                                        const intFeats = extractAmapTileFeaturesInt(parsed, w);
                                        rawCounts.set(w, (rawCounts.get(w) || 0) + intFeats.length);
                                        const bucket = perLayerInt.get(w);
                                        if (bucket) bucket.push(...intFeats);
                                        collected += intFeats.length;
                                    } catch (e: unknown) {
                                        failures.push({
                                            tag,
                                            variant,
                                            layer: w,
                                            reason: String((e as Error)?.message ?? e).slice(0, 100),
                                        });
                                    }
                                }
                            }
                        }
                    } catch (e: unknown) {
                        if (signal?.aborted || (e as Error)?.name === 'AbortError') throw e;
                        failures.push({
                            tag,
                            variant,
                            reason: String((e as Error)?.message ?? e).slice(0, 100),
                        });
                    }
                    await sleep(Math.max(300, batchDelay), signal);
                }
            }
            doneTiles += group.length;
            onProgress?.(doneTiles, totalTiles, collected);
            await sleep(Math.max(400, batchDelay), signal);
        }
    }

    // 阶段 2：先在全局精确整数格网 (R, N) 完成去重 / 接缝缝合 / LOD 去重 / 重叠审计，再一次性投影与安全裁剪
    const layersOut: Record<string, any> = {};
    const stats: Record<string, AmapLayerTopoStats> = {};
    for (const w of wanted) {
        const rawInt = perLayerInt.get(w) || [];
        const topo = processAmapLayerInt(w, rawInt);
        const wgsFeats = topo.features
            .map(emitAmapGeoJsonFeature)
            .filter((f): f is AmapVectorFeature => !!f);
        const finalFeatures = clipBbox
            ? wgsFeats
                .map((f) => clipFeatureToBbox(f, clipBbox))
                .filter((f): f is AmapVectorFeature => !!f)
            : wgsFeats;
        layersOut[w] = {
            type: 'FeatureCollection',
            crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
            features: finalFeatures,
        };
        stats[w] = { ...topo.stats, in: rawCounts.get(w) || 0, out: finalFeatures.length };
    }
    return { layers: layersOut, stats, tiles: totalTiles, failures };
}

/** 把 GeoJSON 存成文件（浏览器下载，文件名与参考脚本一致带层码） */
export function downloadVectorGeoJSON(featureCollection: any, filename = 'amap_vector.geojson'): void {
    const blob = new Blob([JSON.stringify(featureCollection, null, 1)], {
        type: 'application/geo+json',
    });
    triggerBrowserDownload(blob, filename);
}
