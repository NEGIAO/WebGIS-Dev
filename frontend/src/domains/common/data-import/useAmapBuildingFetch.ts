/**
 * 高德抓取编排（composable）：建筑白模单层 + 五层全量矢量（poi/road/region/building/transit）。
 *
 * 功能：范围校验 → 量估算 → fetchAmapVectorLayers / fetchAmapBuildings → 包 File 入库 / 分层下载。
 * 参数：startFetch(bbox, zoom, inputKey) 建筑单层；startVectorFetch(bbox, zoom, inputKey, layers) 全量分层。
 * 返回：状态（status/progress/error/result）+ 抓取/取消/入库/下载方法 + 矢量多选与分层结果。
 * 核心逻辑：key 取管理端 L2 配置（amap_key，经 runtimeMapTokens，与地质/天气等模块同通道）；
 *   全量走 `amapVectorFetcher`（双变体抓取 + GCJ-02→WGS-84 纠偏 + 框选精确裁剪 + 分层输出），
 *   老 `startFetch` 建筑链路保持原样零回归；打包同样剥离非标准顶层 crs（复用 toSpecGeoJSON）。
 */
import { computed, ref, shallowRef } from 'vue';
import {
    amapLngLatToXyz,
    downloadGeoJSON as saveGeoJSONFile,
    fetchAmapBuildings,
} from './parsers/amapBuildingFetcher';
import { amapVariantsForLayers, normalizeAmapLayerSelection } from './parsers/amapVectorLayers';
import {
    downloadVectorGeoJSON as saveVectorGeoJSONFile,
    fetchAmapVectorLayers,
} from './parsers/amapVectorFetcher';
import { toSpecGeoJSON } from './useTencentBuildingFetch';
import { wgs84ToGcj02 } from './crs/coordTransform';
import { getRuntimeMapTokensSync, loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';

/** 默认抓取级别：14（含三维建筑与全量 5 类图层；可选 12 抓中比例尺路网/区域/POI/交通） */
export const AMAP_DEFAULT_ZOOM = 14;
export const AMAP_ZOOM_OPTIONS = [12, 14] as const;
/** 范围边长上限（度）：z14 瓦片大，0.2° 约 190 块/24 批可接受；腾讯 z18 仍须 0.05 */
export const AMAP_MAX_EDGE_DEG = 0.2;
/** 批间隔毫秒：与抓取器建议一致，禁止调小 */
const AMAP_BATCH_DELAY = 400;
/** 单瓦片抓取间隔（抓取器内部 sleep 300，估算用） */
const AMAP_PER_TILE_MS = 500;
/** 每批 auth 瓦片数（与抓取器 batchSize 默认一致） */
const AMAP_BATCH_SIZE = 8;

/** 高德全量分层结果：层码 → GeoJSON FeatureCollection */
export interface AmapVectorLayerMap {
    [layerCode: string]: any;
}

/** startVectorFetch 的全量分层产出（含每层导出文件名） */
export interface AmapVectorResult {
    layers: AmapVectorLayerMap;
    stats: Record<string, any>;
    fileNames: Record<string, string>;
    tiles?: number;
    failures?: any[];
}

/**
 * 估算瓦片数/批次数/耗时（高德格网：x 同 slippy，y 为等距纬度行）。
 * 全量抓取按选中图层推导数据变体数（poi→type2，其余→type1），多变体时瓦片/批次翻倍。
 * @param {{minLng:number,minLat:number,maxLng:number,maxLat:number}} bbox WGS-84
 * @param {number} zoom 抓取级别
 * @param {string[]} [layers] 选中图层（缺省按单变体估算，兼容老建筑单层口径）
 * @returns {{tiles:number,batches:number,seconds:number}}
 */
export function estimateAmapTiles(bbox: any, zoom: number, layers?: string[]) {
    const corners = [
        [bbox.minLng, bbox.minLat],
        [bbox.minLng, bbox.maxLat],
        [bbox.maxLng, bbox.minLat],
        [bbox.maxLng, bbox.maxLat],
    ].map(([lo, la]) => wgs84ToGcj02(lo, la));
    const xs = corners.map(([lo, la]) => amapLngLatToXyz(lo, la, zoom)[0]);
    const ys = corners.map(([lo, la]) => amapLngLatToXyz(lo, la, zoom)[1]);
    const gridTiles = (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1);
    const variantCount = layers && layers.length ? Math.max(1, amapVariantsForLayers(layers).length) : 1;
    const tiles = gridTiles * variantCount;
    const batches = Math.ceil(gridTiles / AMAP_BATCH_SIZE) * variantCount;
    return {
        tiles,
        batches,
        seconds: Math.round(batches * (AMAP_BATCH_DELAY / 1000) + tiles * (AMAP_PER_TILE_MS / 1000)),
    };
}

/**
 * 按请求框选裁剪要素（整瓦片外扩导致框外楼混入，z14 瓦片大尤其明显）。
 * 保留环上任一顶点落框内的要素（跨边楼保留），框外整体丢弃。
 * @param {Array} features GeoJSON features
 * @param {{minLng,minLat,maxLng,maxLat}} bbox 请求框选
 * @returns {Array} 框内要素
 */
export function clipFeaturesToBbox(features: any[], bbox: any, eps = 1e-9) {
    if (!Array.isArray(features) || !bbox) return [];
    const inBox = (p: any) =>
        Array.isArray(p) &&
        p[0] >= bbox.minLng - eps &&
        p[0] <= bbox.maxLng + eps &&
        p[1] >= bbox.minLat - eps &&
        p[1] <= bbox.maxLat + eps;
    return features.filter((f) => {
        const geom = f?.geometry;
        if (!geom || !Array.isArray(geom.coordinates)) return false;
        const rings =
            geom.type === 'MultiPolygon'
                ? geom.coordinates.flat()
                : geom.type === 'Polygon'
                    ? geom.coordinates
                    : [];
        return rings.some((ring: any) => Array.isArray(ring) && ring.some(inBox));
    });
}

/**
 * 校验范围输入（与腾讯侧同规则）。
 * @returns {string|null} 错误原因，无错误返回 null
 */
export function validateAmapBbox(bbox: any) {
    if (!bbox) return 'empty';
    const { minLng, minLat, maxLng, maxLat } = bbox;
    const vals = [minLng, minLat, maxLng, maxLat];
    if (vals.some((v) => !Number.isFinite(v))) return 'nan';
    if (minLng >= maxLng || minLat >= maxLat) return 'order';
    if (Math.abs(minLng) > 180 || Math.abs(maxLng) > 180) return 'range';
    if (Math.abs(minLat) > 90 || Math.abs(maxLat) > 90) return 'range';
    if (maxLng - minLng > AMAP_MAX_EDGE_DEG || maxLat - minLat > AMAP_MAX_EDGE_DEG) return 'oversize';
    return null;
}

export function useAmapBuildingFetch() {
    /** idle | fetching | done | error */
    const status = ref('idle');
    const progress = ref({ done: 0, total: 0, count: 0 });
    const error = ref('');
    const result = ref<any>(null);
    const featureCollection = shallowRef<any>(null);
    const fileName = ref('');
    /** 全量分层结果：{ layers: Record<层码, FC>, stats: Record<层码, stats>, fileNames: Record<层码, string> } */
    const vectorResult = shallowRef<AmapVectorResult | null>(null);
    /** 用户多选层码（默认仅建筑 building；面板勾选/全选切换写入） */
    const selectedLayers = ref<string[]>(['building']);
    let aborter: any = null;

    const isFetching = computed(() => status.value === 'fetching');

    /** 取消抓取 */
    function cancel() {
        aborter?.abort();
    }

    /**
     * 开始抓取（默认 key 取管理端 L2 配置的 amap_key）。
     * @param {{minLng:number,minLat:number,maxLng:number,maxLat:number}} bbox WGS-84 范围
     * @param {number} zoom 抓取级别
     * @param {string} [inputKey] 面板临时 key（优先，不保存；面板侧已做 24~64 位字母数字闸门）
     * @returns {Promise<object|null>} GeoJSON，取消/失败返回 null
     */
    async function startFetch(bbox: any, zoom = AMAP_DEFAULT_ZOOM, inputKey = '') {
        const bad = validateAmapBbox(bbox);
        if (bad) {
            status.value = 'error';
            error.value = bad;
            return null;
        }
        // 管理端 L2 密钥（API 密钥管理 → amap_key）为默认来源，与地质/天气等模块同通道；
        // inputKey 仅承载面板显式输入（面板凭证框已弃用 type="password"，不再被浏览器
        // 密码管理器自动填充，且提交前做格式闸门，见 V3.6.32 泄露修复）。
        aborter?.abort();
        const controller = new AbortController();
        aborter = controller;
        await loadRuntimeMapTokens().catch(() => {});
        if (controller.signal.aborted || aborter !== controller) return null;
        const key = String(inputKey || getRuntimeMapTokensSync().amapKey || '').trim();
        if (!key) {
            status.value = 'error';
            error.value = 'key_required';
            return null;
        }
        status.value = 'fetching';
        error.value = '';
        result.value = null;
        featureCollection.value = null;
        progress.value = { done: 0, total: 0, count: 0 };
        const t0 = Date.now();
        try {
            const fc = await fetchAmapBuildings(
                { bbox: [bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat] },
                {
                    zoom,
                    key,
                    batchDelay: AMAP_BATCH_DELAY,
                    signal: controller.signal,
                    onProgress: (done, total, count) => {
                        if (aborter === controller) progress.value = { done, total, count };
                    },
                },
            );
            if (controller.signal.aborted || aborter !== controller) return null;
            const centerLng = ((bbox.minLng + bbox.maxLng) / 2).toFixed(4);
            const centerLat = ((bbox.minLat + bbox.maxLat) / 2).toFixed(4);
            fileName.value = `高德建筑白模_z${zoom}_${centerLng}_${centerLat}.geojson`;
            const clipped = clipFeaturesToBbox(fc.features, bbox);
            const clippedFc: Record<string, any> = { ...fc, features: clipped };
            featureCollection.value = clippedFc;
            result.value = {
                featureCount: clipped.length,
                elapsedMs: Date.now() - t0,
            };
            status.value = 'done';
            return clippedFc;
        } catch (err: unknown) {
            const e = err as { name?: string; message?: string };
            if (controller.signal.aborted || aborter !== controller || e?.name === 'AbortError') {
                if (aborter === controller) {
                    status.value = 'idle';
                    error.value = '';
                }
                return null;
            }
            status.value = 'error';
            error.value = String(e?.message || err);
            return null;
        }
    }

    /**
     * 把本次结果包成 File（供 upload-data 通道入库，两引擎通用；同剥离 crs）。
     * @returns {File|null}
     */
    function buildImportFile() {
        if (!featureCollection.value) return null;
        const spec = toSpecGeoJSON(featureCollection.value);
        return new File([JSON.stringify(spec)], fileName.value || '高德建筑白模.geojson', {
            type: 'application/geo+json',
        });
    }

    /** 下载本次结果到本地（同剥离 crs） */
    function downloadResult() {
        if (!featureCollection.value) return;
        saveGeoJSONFile(toSpecGeoJSON(featureCollection.value), fileName.value || 'buildings_amap.geojson');
    }

    /**
     * 全量矢量抓取（五层分层输出；老 startFetch 建筑链路不受影响）。
     * @param {{minLng:number,minLat:number,maxLng:number,maxLat:number}} bbox WGS-84 范围
     * @param {number} zoom 抓取级别（固定 14）
     * @param {string} [inputKey] 面板临时 key（优先，不保存；面板侧已做 24~64 位字母数字闸门）
     * @param {string[]|null} [layers] 多选层码（缺省用 selectedLayers）
     * @returns {Promise<AmapVectorResult|null>} { layers, stats, fileNames }，取消/失败返回 null
     */
    async function startVectorFetch(
        bbox: any,
        zoom = AMAP_DEFAULT_ZOOM,
        inputKey = '',
        layers: string[] | null = null,
    ) {
        const bad = validateAmapBbox(bbox);
        if (bad) {
            status.value = 'error';
            error.value = bad;
            return null;
        }
        await loadRuntimeMapTokens().catch(() => {});
        const key = String(inputKey || getRuntimeMapTokensSync().amapKey || '').trim();
        if (!key) {
            status.value = 'error';
            error.value = 'key_required';
            return null;
        }
        /** 空选集显式报错（不再回退全量，避免「全不选却抓全部」的误导） */
        const picked = layers || selectedLayers.value;
        if (!Array.isArray(picked) || !picked.length) {
            status.value = 'error';
            error.value = 'layers_required';
            return null;
        }
        const wanted = normalizeAmapLayerSelection(picked);
        selectedLayers.value = wanted;
        aborter?.abort();
        const controller = new AbortController();
        aborter = controller;
        status.value = 'fetching';
        error.value = '';
        result.value = null;
        vectorResult.value = null;
        progress.value = { done: 0, total: 0, count: 0 };
        const started = Date.now();
        try {
            const out = await fetchAmapVectorLayers({
                bbox: [bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat],
                zoom,
                key,
                layers: wanted,
                clip: true,
                batchDelay: AMAP_BATCH_DELAY,
                signal: controller.signal,
                onProgress: (done, total, count) => {
                    if (controller.signal.aborted || aborter !== controller) return;
                    progress.value = { done, total, count };
                },
            });
            if (controller.signal.aborted || aborter !== controller) {
                return null;
            }
            const lng = ((bbox.minLng + bbox.maxLng) / 2).toFixed(4);
            const lat = ((bbox.minLat + bbox.maxLat) / 2).toFixed(4);
            const fileNames: Record<string, string> = {};
            let total = 0;
            for (const code of Object.keys(out.layers)) {
                fileNames[code] = `高德矢量_${code}_z${zoom}_${lng}_${lat}.geojson`;
                total += out.layers[code]?.features?.length || 0;
            }
            vectorResult.value = { ...out, fileNames };
            result.value = {
                featureCount: total,
                elapsedMs: Date.now() - started,
                vector: true,
                layerStats: out.stats,
            };
            status.value = 'done';
            return vectorResult.value;
        } catch (err: unknown) {
            const e = err as { name?: string; message?: string };
            if (controller.signal.aborted || aborter !== controller || e?.name === 'AbortError') {
                if (aborter === controller) {
                    status.value = 'idle';
                    error.value = '';
                }
                return null;
            }
            status.value = 'error';
            error.value = String(e?.message || err);
            return null;
        }
    }

    /** 分层打包（每层独立 File，走既有 upload-data 多资源入库） */
    function buildVectorImportFiles() {
        const vr = vectorResult.value;
        if (!vr) return [];
        return Object.entries(vr.layers)
            .filter(([, fc]: [string, any]) => fc?.features?.length)
            .map(
                ([code, fc]: [string, any]) =>
                    new File([JSON.stringify(toSpecGeoJSON(fc))], vr.fileNames[code] || `高德矢量_${code}.geojson`, {
                        type: 'application/geo+json',
                    }),
            );
    }

    /** 分层下载（逐层触发浏览器下载） */
    function downloadVectorResult() {
        if (!vectorResult.value) return;
        for (const [code, fc] of Object.entries(vectorResult.value.layers)) {
            if (!fc?.features?.length) continue;
            saveVectorGeoJSONFile(
                toSpecGeoJSON(fc),
                vectorResult.value.fileNames[code] || `高德矢量_${code}.geojson`,
            );
        }
    }

    return {
        status,
        isFetching,
        progress,
        error,
        result,
        fileName,
        startFetch,
        cancel,
        buildImportFile,
        downloadResult,
        selectedLayers,
        vectorResult,
        startVectorFetch,
        buildVectorImportFiles,
        downloadVectorResult,
    };
}
