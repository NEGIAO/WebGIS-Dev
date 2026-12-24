/**
 * 瓦片源工厂 — XYZ 源创建 + 自动检测编排器
 *
 * 从 useTileSourceFactory.ts 拆分。
 */

import XYZ from 'ol/source/XYZ';
import VectorTileSource from 'ol/source/VectorTile';
import MVT from 'ol/format/MVT';
import { createFromTemplates } from 'ol/tileurlfunction';
import TileGrid from 'ol/tilegrid/TileGrid';
import {
    type TileYNormalizeMode,
    type CustomTileSourceKind,
    type TileSourceLike,
    type AutoTileSourceResult,
    type NonStandardXYZAdapter,
    type ConfiguredTileServiceDefinition,
    type AutoDetectOptions,
    DEFAULT_WMS_VERSION,
} from './types';
import {
    normalizeCustomServiceUrl,
    normalizeTemplateTokens,
    parseUrlSafe,
    looksLikeXYZTemplate,
    looksLikeVectorTileUrl,
    toErrorMessage,
} from './urlUtils';
import { prioritizeTileSourceRequest } from './tileLifecycle';
import { detectWmsByUrl, createTileWmsSource, createWmsSourceStrict, toOlProjection } from './wmsSource';
import { matchArcgisRestServiceUrl } from '@common/basemap/wmsService';
import { detectWmtsByUrl, createWmtsSourceStrict } from './wmtsSource';
import { toBaiduTileXY } from './tileSourceAdapters';

// ==================== Y 轴归一化 ====================

export function normalizeTileY(z: number, rawY: number, mode: TileYNormalizeMode = 'auto'): number {
    if (mode === 'direct') return rawY;
    if (mode === 'invert-tms') return (1 << z) - 1 - rawY;
    if (mode === 'ol-negative') return -rawY - 1;
    return rawY;
}

export function toQuadKey(x: number, y: number, z: number): string {
    let key = '';
    for (let i = z; i > 0; i--) {
        let digit = 0;
        const mask = 1 << (i - 1);
        if (x & mask) digit += 1;
        if (y & mask) digit += 2;
        key += digit.toString();
    }
    return key;
}

export function buildMapsForFreeAdapter(
    layerName: string,
    displayName: string,
    ext: string = 'gif',
): NonStandardXYZAdapter {
    return {
        pattern: new RegExp(`maps-for-free\\.com.*${layerName}`, 'i'),
        name: displayName,
        urlFunction: (tileCoord: number[]) => {
            const z = tileCoord[0];
            const x = tileCoord[1];
            const y = normalizeTileY(z, tileCoord[2], 'auto');
            return `https://maps-for-free.com/layer/${layerName}/z${z}/row${y}/${z}_${x}-${y}.${ext}`;
        },
    };
}

/**
 * Bing VirtualEarth QuadKey 适配器工厂（V3.7.16）。
 * Bing 瓦片不使用 z/x/y 模板，而是把 z/x/y 编码为单个 quadkey 嵌入 URL；
 * pattern 匹配定义中的 `{q}` 占位模板，urlFunction 在请求期将 xyz 编码为 quadkey。
 * @param imagetype 'a'=卫星 'r'=道路 'h'=混合
 * @param subdomain CDN 子域（t0~t7，默认 t3/t0 与常见用法一致）
 */
export function buildBingQuadKeyAdapter(
    imagetype: 'a' | 'r' | 'h',
    ext: string,
    displayName: string,
    subdomain: string = 't3',
): NonStandardXYZAdapter {
    return {
        pattern: new RegExp(`virtualearth\\.net/tiles/${imagetype}\\{q\\}`, 'i'),
        name: displayName,
        urlFunction: (tileCoord: number[]) => {
            const z = tileCoord[0];
            const x = tileCoord[1];
            const y = normalizeTileY(z, tileCoord[2], 'auto');
            const qk = toQuadKey(x, y, z);
            return `https://ecn.${subdomain}.tiles.virtualearth.net/tiles/${imagetype}${qk}.${ext}?g=1`;
        },
    };
}

/**
 * 百度特有切片适配器：百度使用自有网格（x 减半区偏移 + y 反转），
 * 不能套标准 XYZ 模板。仅改写坐标，不做代理或纠偏。
 * @param displayName 适配器展示名
 */
export function buildBaiduTileAdapter(displayName: string): NonStandardXYZAdapter {
    return {
        pattern: /bdimg\.com\/tile\/.*qt=vtile/i,
        name: displayName,
        urlFunction: (tileCoord: number[]) => {
            const z = tileCoord[0];
            const x = tileCoord[1];
            const y = normalizeTileY(z, tileCoord[2], 'auto');
            const bd = toBaiduTileXY(x, y, z);
            return `https://maponline0.bdimg.com/tile/?qt=vtile&x=${bd.x}&y=${bd.y}&z=${z}&styles=pl&scaler=1&from=jsapi2_0`;
        },
    };
}

export const DEFAULT_NON_STANDARD_XYZ_ADAPTERS: Record<string, NonStandardXYZAdapter> = {};

export function detectNonStandardXYZ(
    url: string,
    adapters: Record<string, NonStandardXYZAdapter>,
): { name: string; urlFunction: (tc: number[]) => string } | null {
    for (const adapter of Object.values(adapters || {})) {
        if (adapter.pattern.test(url)) {
            return { name: adapter.name, urlFunction: adapter.urlFunction };
        }
    }
    return null;
}

// ==================== XYZ 源创建 ====================

export function createXYZSourceFromUrl(
    rawUrl: string,
    options: {
        adapters?: Record<string, NonStandardXYZAdapter>;
        tilePixelRatio?: number;
        maxZoom?: number;
        subdomains?: string[];
    } = {},
): XYZ {
    const url = normalizeTemplateTokens(normalizeCustomServiceUrl(rawUrl));
    const adapters = options.adapters || DEFAULT_NON_STANDARD_XYZ_ADAPTERS;
    const xyzOptions: ConstructorParameters<typeof XYZ>[0] = {};

    // HD/@2x 瓦片实际 512×512 叠在 256 网格上，需告知 OL 渲染器按 256 网格缩放还原
    if (typeof options.tilePixelRatio === 'number' && options.tilePixelRatio > 0) {
        xyzOptions.tilePixelRatio = options.tilePixelRatio;
    }
    if (typeof options.maxZoom === 'number' && options.maxZoom >= 0) {
        xyzOptions.maxZoom = options.maxZoom;
    }

    // OGC/XYZ 事实标准：{s}/{a-c} 子域展开；OL 自身不展开 {s}。
    const subdomains = Array.isArray(options.subdomains) && options.subdomains.length
        ? options.subdomains
        : undefined;
    const hasSubdomainToken = /\{s\}/i.test(url) || /\{[a-z]-[a-z]\}/i.test(url);
    if (hasSubdomainToken && subdomains?.length) {
        const templates = subdomains.map((sub) =>
            url.replace(/\{s\}/gi, sub).replace(/\{[a-z]-[a-z]\}/i, sub),
        );
        const grid = new TileGrid({
            extent: [-20037508.342789244, -20037508.342789244, 20037508.342789244, 20037508.342789244],
            origin: [-20037508.342789244, 20037508.342789244],
            resolutions: Array.from({ length: 23 }, (_, z) => 156543.03392804097 / 2 ** z),
        });
        return new XYZ({ tileUrlFunction: createFromTemplates(templates, grid), ...xyzOptions });
    }

    const nonStandard = detectNonStandardXYZ(url, adapters);
    if (nonStandard) {
        return new XYZ({
            tileUrlFunction: nonStandard.urlFunction,
            tilePixelRatio: xyzOptions.tilePixelRatio ?? 1,
            // 非标准适配器（Bing/ maps-for-free 等）此前丢失 maxZoom，
            // OL 默认 maxZoom=42 会请求远超服务实际层级的瓦片并产生大量 404
            ...(typeof xyzOptions.maxZoom === 'number' ? { maxZoom: xyzOptions.maxZoom } : {}),
        });
    }

    return new XYZ({ url, ...xyzOptions });
}

export function createVectorTileSourceFromUrl(rawUrl: string): VectorTileSource {
    const cleanUrl = normalizeTemplateTokens(normalizeCustomServiceUrl(rawUrl));
    return new VectorTileSource({
        url: cleanUrl,
        format: new MVT(),
    });
}

/**
 * 规范化矢量瓦片 URL 到「真正能取到数据」的模板。
 *
 * OpenFreeMap 的 `.../planet/{z}/{x}/{y}.pbf`（无版本段）虽然返回 200 但瓦片体为空；
 * 官方提供稳定别名 `.../planet/latest/{z}/{x}/{y}.pbf`，自动指向最新版本（实测多级别均返回真实数据）。
 * 因此这里把无版本戳的 planet 模板直接改写为 `/latest/` 别名——纯字符串替换，无需拉取 TileJSON，
 * 也避免写死版本戳（`.../planet/<version>/{z}/...`）随数据更新过期。
 *
 * 已是 `/latest/`、带版本戳、或其它矢量源原样返回，不影响既有行为。
 * 保留 async 签名以兼容调用方的 await/.then（无 IO，实际同步返回）。
 */
const tileJsonUrlCache = new Map<string, Promise<string>>();

async function fetchTileJsonTemplate(url: string): Promise<string | null> {
    if (!/tiles\.json($|\?)/i.test(url)) return null;
    let pending = tileJsonUrlCache.get(url);
    if (!pending) {
        pending = (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 10000);
            try {
                const resp = await fetch(url, { signal: controller.signal, credentials: 'omit' });
                if (!resp.ok) throw new Error(`TileJSON HTTP ${resp.status}`);
                const json = await resp.json();
                const template = Array.isArray(json?.tiles) ? String(json.tiles[0] || '') : '';
                if (!/\{z\}/i.test(template) || !/\{x\}/i.test(template) || !/\{y\}/i.test(template)) {
                    throw new Error('TileJSON 未提供合法 {z}/{x}/{y} 瓦片模板');
                }
                return template;
            } catch (error) {
                tileJsonUrlCache.delete(url);
                throw error;
            } finally {
                clearTimeout(timer);
            }
        })();
        tileJsonUrlCache.set(url, pending);
    }
    return pending;
}

export async function resolveVectorTileUrl(rawUrl: string): Promise<string> {
    const url = normalizeTemplateTokens(normalizeCustomServiceUrl(rawUrl));
    // OGC API – Tiles / TileJSON：由元数据解析真实瓦片模板，避免手写 URL 与 style 漂移。
    const fromTileJson = await fetchTileJsonTemplate(url);
    if (fromTileJson) return fromTileJson;
    // 仅官方 OpenFreeMap 主机支持 /planet/latest/；其它自托管 planet 服务保持原 URL
    const ofmPlanet = /^(https?:\/\/tiles\.openfreemap\.org\/planet)\/\{z\}\/\{x\}\/\{y\}\.pbf(\?.*)?$/i.exec(url);
    if (!ofmPlanet) return url;
    const query = ofmPlanet[2] || '';
    return `${ofmPlanet[1]}/latest/{z}/{x}/{y}.pbf${query}`;
}

// ==================== 配置化服务源创建 ====================

export function createConfiguredServiceSource(
    definition: ConfiguredTileServiceDefinition,
    options: { adapters?: Record<string, NonStandardXYZAdapter> } = {},
): TileSourceLike {
    const url = normalizeTemplateTokens(normalizeCustomServiceUrl(definition.url));
    const serviceType = definition.serviceType;

    if (serviceType === 'xyz') {
        return createXYZSourceFromUrl(url, { adapters: options.adapters });
    }

    if (serviceType === 'wmts') {
        return createXYZSourceFromUrl(url, { adapters: options.adapters });
    }

    if (serviceType === 'vector-tile') {
        return createVectorTileSourceFromUrl(url);
    }

    const parsed = parseUrlSafe(url);
    const endpoint = parsed ? `${parsed.origin}${parsed.pathname}` : url;
    const version = definition.wms?.version || DEFAULT_WMS_VERSION;

    const dimensionParams = Object.fromEntries(
        Object.entries(definition.wms?.dimensions || {}).map(([key, value]) => [key.toUpperCase(), String(value)]),
    );
    const params: Record<string, string> = {
        LAYERS: String(definition.wms?.layers || ''),
        STYLES: String(definition.wms?.styles || ''),
        FORMAT: String(definition.wms?.format || 'image/png'),
        TRANSPARENT: definition.wms?.transparent === false ? 'false' : 'true',
        VERSION: version,
        ...dimensionParams,
    };

    if (!params.LAYERS) {
        throw new Error(`WMS 图层 ${definition.id} 缺少 layers 配置`);
    }

    if (version === '1.3.0') {
        params.CRS = String(definition.wms?.crs || definition.wms?.srs || 'EPSG:3857');
    } else {
        params.SRS = String(definition.wms?.srs || definition.wms?.crs || 'EPSG:3857');
    }

    return createTileWmsSource({
        url: endpoint,
        params,
        projection: toOlProjection(params.CRS || params.SRS),
    });
}

// ==================== 服务类型检测 ====================

export function detectCustomTileServiceKind(
    rawUrl: string,
    adapters: Record<string, NonStandardXYZAdapter> = DEFAULT_NON_STANDARD_XYZ_ADAPTERS,
): { kind: CustomTileSourceKind; name: string } {
    const normalizedUrl = normalizeTemplateTokens(normalizeCustomServiceUrl(rawUrl));
    if (!normalizedUrl) {
        return { kind: 'unknown', name: '未知格式' };
    }

    if (looksLikeVectorTileUrl(normalizedUrl)) {
        return { kind: 'vector-tile', name: '矢量切片 (MVT/PBF)' };
    }

    const nonStandard = detectNonStandardXYZ(normalizedUrl, adapters);
    if (nonStandard) {
        return { kind: 'non-standard-xyz', name: `${nonStandard.name}（非标准XYZ）` };
    }

    if (looksLikeXYZTemplate(normalizedUrl)) {
        return { kind: 'xyz', name: '标准XYZ' };
    }

    const parsed = parseUrlSafe(normalizedUrl);
    if (!parsed) {
        return { kind: 'unknown', name: '未知格式' };
    }

    // ArcGIS REST 服务端点（…/MapServer）：原生协议动态出图，可回退 WMS
    if (matchArcgisRestServiceUrl(normalizedUrl)) {
        return { kind: 'wms', name: 'ArcGIS 地图服务' };
    }

    if (detectWmsByUrl(parsed)) {
        return { kind: 'wms', name: 'WMS 服务' };
    }

    if (detectWmtsByUrl(parsed)) {
        return { kind: 'wmts', name: 'WMTS 服务' };
    }

    return { kind: 'unknown', name: '未知格式' };
}

// ==================== 自动检测编排器 ====================

async function createVectorTileSourceStrict(
    url: string,
    forceVectorTile = false,
): Promise<AutoTileSourceResult> {
    if (!forceVectorTile && !looksLikeVectorTileUrl(url)) {
        throw new Error('未识别为矢量切片服务');
    }
    if (!looksLikeXYZTemplate(url)) {
        throw new Error('矢量切片 URL 缺少 {…} 模板占位符');
    }
    // 解析到真实瓦片 URL（如 OpenFreeMap planet 无版本模板 → TileJSON 里的带版本戳 URL）
    const resolvedUrl = await resolveVectorTileUrl(url);
    return {
        source: createVectorTileSourceFromUrl(resolvedUrl),
        kind: 'vector-tile',
        detail: 'MVT/PBF',
    };
}

function createXyzSourceStrict(
    url: string,
    adapters: Record<string, NonStandardXYZAdapter>,
): AutoTileSourceResult {
    const nonStandard = detectNonStandardXYZ(url, adapters);

    if (nonStandard) {
        return {
            source: prioritizeTileSourceRequest(
                new XYZ({ tileUrlFunction: nonStandard.urlFunction, tilePixelRatio: 1 }),
            ),
            kind: 'non-standard-xyz',
            detail: nonStandard.name,
        };
    }

    if (!looksLikeXYZTemplate(url)) {
        throw new Error('URL 中未检测到 {…} 模板占位符');
    }

    return {
        source: prioritizeTileSourceRequest(new XYZ({ url })),
        kind: 'xyz',
        detail: '标准 XYZ',
    };
}

export async function createAutoTileSourceFromUrl(
    rawUrl: string,
    options: AutoDetectOptions = {},
): Promise<AutoTileSourceResult> {
    const normalizedUrl = normalizeTemplateTokens(normalizeCustomServiceUrl(rawUrl));
    if (!normalizedUrl) {
        throw new Error('URL 为空，请输入有效服务地址');
    }

    const adapters = options.adapters || DEFAULT_NON_STANDARD_XYZ_ADAPTERS;
    const errors: string[] = [];
    const forced = options.forcedKind;

    if (!forced || forced === 'vector-tile') {
        try {
            return await createVectorTileSourceStrict(normalizedUrl, options.forceVectorTile === true);
        } catch (error) {
            errors.push(`VectorTile: ${toErrorMessage(error)}`);
        }
    }

    if (!forced || forced === 'xyz') {
        try {
            // createXyzSourceStrict 内部已 prioritize，避免二次包装
            return createXyzSourceStrict(normalizedUrl, adapters);
        } catch (error) {
            errors.push(`XYZ: ${toErrorMessage(error)}`);
        }
    }

    if (!forced || forced === 'wms') {
        try {
            const wmsResult = await createWmsSourceStrict(normalizedUrl, {
                preferredLayers: options.preferredLayers,
            });
            // 部分 WMS 路径内部不套生命周期；prioritize 现已幂等，安全兜底
            return { ...wmsResult, source: prioritizeTileSourceRequest(wmsResult.source) };
        } catch (error) {
            errors.push(`WMS: ${toErrorMessage(error)}`);
        }
    }

    if (!forced || forced === 'wmts') {
        try {
            const wmtsResult = await createWmtsSourceStrict(
                normalizedUrl,
                adapters,
                options.preferredLayers,
            );
            // WMTS GetTile/模板路径可能未套生命周期；prioritize 幂等，安全兜底
            return { ...wmtsResult, source: prioritizeTileSourceRequest(wmtsResult.source) };
        } catch (error) {
            errors.push(`WMTS: ${toErrorMessage(error)}`);
        }
    }

    const attempted = forced ? String(forced) : 'XYZ -> WMS -> WMTS';
    throw new Error(`无法解析该图源，已尝试 ${attempted}。${errors.join(' | ')}`);
}
