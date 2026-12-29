/**
 * 瓦片源工厂 — WMTS 源创建
 *
 * 从 useTileSourceFactory.ts 拆分。
 */

import WMTS, { optionsFromCapabilities } from 'ol/source/WMTS';
import WMTSGrid from 'ol/tilegrid/WMTS';
import { DEFAULT_WMTS_VERSION, type AutoTileSourceResult, type NonStandardXYZAdapter, type TileSourceLike } from './types';
import {
    parseUrlSafe,
    getSearchParamCaseInsensitive,
    setSearchParamCaseInsensitive,
    createCapabilitiesUrl,
    fetchTextWithTimeout,
} from './urlUtils';
import { prioritizeTileSourceRequest, buildRequestProxyUrl } from './tileLifecycle';
import { createXYZSourceFromUrl } from './xyzSource';
import type { TileLayerDefinition } from '@common/basemap/definitions/types';

export function detectWmtsByUrl(urlObj: URL): boolean {
    const service = getSearchParamCaseInsensitive(urlObj, 'SERVICE').toUpperCase();
    const request = getSearchParamCaseInsensitive(urlObj, 'REQUEST').toUpperCase();
    if (service === 'WMTS') return true;
    if (service && service !== 'WMTS') return false;
    if (request === 'GETTILE' || request === 'GETCAPABILITIES') return true;
    if (/wmts/i.test(urlObj.pathname)) return true;
    return false;
}

export function normalizeWmtsResourceTemplate(url: string): string {
    return String(url || '')
        .replace(/\{TileMatrix\}/gi, '{z}')
        .replace(/\{TileRow\}/gi, '{y}')
        .replace(/\{TileCol\}/gi, '{x}')
        .replace(/\{tilematrix\}/gi, '{z}')
        .replace(/\{tilerow\}/gi, '{y}')
        .replace(/\{tilecol\}/gi, '{x}');
}

function normalizeWmtsUrlProtocol(url: string, protocol: string): string {
    if (protocol === 'https:' && /^http:\/\//i.test(url)) {
        return url.replace(/^http:\/\//i, 'https://');
    }
    return url;
}

/** Capabilities 内的 http:// KVP/ResourceURL 端点随输入协议升级，避免 HTTPS 页面混合内容拦截 */
export function normalizeWmtsOptionsProtocol(options: any, protocol: string): any {
    if (!options || protocol !== 'https:') return options;
    return {
        ...options,
        url: options.url ? normalizeWmtsUrlProtocol(options.url, protocol) : options.url,
        urls: Array.isArray(options.urls)
            ? options.urls.map((url: string) => normalizeWmtsUrlProtocol(url, protocol))
            : options.urls,
    };
}

function pickWmtsMatrixSet(layer: any, capabilities: any): string {
    const sets = Array.isArray(layer?.TileMatrixSetLink) ? layer.TileMatrixSetLink : [];
    const linkedIds = sets.map((item: any) => String(item?.TileMatrixSet || '')).filter(Boolean);
    const definitions = Array.isArray(capabilities?.Contents?.TileMatrixSet)
        ? capabilities.Contents.TileMatrixSet
        : [];
    const compatible = linkedIds.filter((id: string) => {
        const definition = definitions.find((item: any) => item?.Identifier === id);
        return /3857|900913|googlemapscompatible/i.test(
            `${id} ${definition?.SupportedCRS || ''}`,
        );
    });
    return compatible.find((id: string) => /googlemapscompatible/i.test(id))
        || compatible[0]
        || linkedIds[0]
        || '';
}

export function buildWmtsGetTileTemplateUrl(urlObj: URL): string {
    const templateUrl = `${urlObj.origin}${urlObj.pathname}`;
    const parsed = new URL(templateUrl);

    for (const [k, v] of urlObj.searchParams.entries()) {
        const upper = k.toUpperCase();
        if (upper !== 'REQUEST' && upper !== 'SERVICE') {
            parsed.searchParams.set(k, v);
        }
    }

    const tileMatrix = getSearchParamCaseInsensitive(urlObj, 'TILEMATRIX');
    const tileRow = getSearchParamCaseInsensitive(urlObj, 'TILEROW');
    const tileCol = getSearchParamCaseInsensitive(urlObj, 'TILECOL');

    if (tileMatrix) setSearchParamCaseInsensitive(parsed, 'TILEMATRIX', '{z}');
    if (tileRow) setSearchParamCaseInsensitive(parsed, 'TILEROW', '{y}');
    if (tileCol) setSearchParamCaseInsensitive(parsed, 'TILECOL', '{x}');

    return parsed.toString();
}

export async function createWmtsSourceStrict(
    rawUrl: string,
    adapters: Record<string, NonStandardXYZAdapter>,
    preferredLayer = '',
): Promise<AutoTileSourceResult> {
    const parsed = parseUrlSafe(rawUrl);
    if (!parsed || !detectWmtsByUrl(parsed)) {
        throw new Error('未识别为 WMTS 服务');
    }

    const request = getSearchParamCaseInsensitive(parsed, 'REQUEST').toUpperCase();
    if (request === 'GETTILE') {
        const templateUrl = buildWmtsGetTileTemplateUrl(parsed);
        return {
            source: createXYZSourceFromUrl(templateUrl, { adapters }),
            kind: 'wmts',
            detail: 'WMTS GetTile 模板',
        };
    }

    if (/\{\s*tilematrix\s*\}/i.test(rawUrl)) {
        const normalizedTemplate = normalizeWmtsResourceTemplate(rawUrl);
        return {
            source: createXYZSourceFromUrl(normalizedTemplate, { adapters }),
            kind: 'wmts',
            detail: 'WMTS 模板',
        };
    }

    const capabilitiesUrl = createCapabilitiesUrl(rawUrl, 'WMTS', DEFAULT_WMTS_VERSION);
    let xmlText: string;
    try {
        xmlText = await fetchTextWithTimeout(capabilitiesUrl);
    } catch (directError) {
        // 直连失败（自签证书/CORS）→ 后端代理兜底重试一次
        const proxiedUrl = buildRequestProxyUrl(capabilitiesUrl);
        if (!proxiedUrl || proxiedUrl === capabilitiesUrl) throw directError;
        xmlText = await fetchTextWithTimeout(proxiedUrl);
    }
    const { default: WMTSCapabilities } = await import('ol/format/WMTSCapabilities');
    const parser = new WMTSCapabilities();
    const capabilities = parser.read(xmlText);

    const layers = Array.isArray(capabilities?.Contents?.Layer)
        ? capabilities.Contents.Layer
        : capabilities?.Contents?.Layer
          ? [capabilities.Contents.Layer]
          : [];

    const layer = preferredLayer
        ? layers.find((item: any) => String(item?.Identifier || '') === preferredLayer)
        : layers.find((item: any) => item?.Identifier) || layers[0];
    const layerId = String(layer?.Identifier || '').trim();
    if (!layerId) {
        throw new Error(
            preferredLayer
                ? `WMTS Capabilities 未找到指定图层: ${preferredLayer}`
                : 'WMTS Capabilities 未找到可用图层',
        );
    }

    const matrixSet = pickWmtsMatrixSet(layer, capabilities);
    const wmtsOptions = optionsFromCapabilities(capabilities, {
        layer: layerId,
        matrixSet: matrixSet || undefined,
    });

    if (wmtsOptions) {
        const normalizedOptions = normalizeWmtsOptionsProtocol(wmtsOptions, parsed.protocol);
        return {
            source: prioritizeTileSourceRequest(
                new WMTS({ ...normalizedOptions, zDirection: -1 }),
            ),
            kind: 'wmts',
            detail: `WMTS 图层: ${layerId}`,
        };
    }

    const resourceUrls = Array.isArray(layer?.ResourceURL)
        ? layer.ResourceURL
        : layer?.ResourceURL
          ? [layer.ResourceURL]
          : [];
    const tileTemplate = resourceUrls.find(
        (item: any) => String(item?.resourceType || '').toLowerCase() === 'tile',
    )?.template;
    if (!tileTemplate) {
        throw new Error('WMTS Capabilities 解析失败：缺少可用的 ResourceURL 模板');
    }

    const normalizedTemplate = normalizeWmtsResourceTemplate(
        normalizeWmtsUrlProtocol(tileTemplate, parsed.protocol),
    );
    const templateWithMatrixSet =
        matrixSet && normalizedTemplate.includes('{tilematrixset}')
            ? normalizedTemplate.replace(/\{tilematrixset\}/gi, matrixSet)
            : normalizedTemplate;

    return {
        source: createXYZSourceFromUrl(templateWithMatrixSet, { adapters }),
        kind: 'wmts',
        detail: `WMTS 模板: ${layerId}`,
    };
}

/**
 * 由定义层 wmts 元数据构造真正的 ol/source/WMTS（不再把 WMTS 压成 XYZ）。
 *
 * - 标准矩阵集：GoogleMapsCompatible/EPSG:3857、EPSG:4326 直接生成 tileGrid。
 * - 非标准矩阵集：定义中显式提供 tileMatrixSet（resolutions/matrixIds/origin）时按之构造。
 * - URL 模板：{z}/{y}/{x} 归一化为 WMTS 的 {TileMatrix}/{TileRow}/{TileCol}。
 */
export function createWmtsSourceFromDefinition(
    rawUrl: string,
    wmts: NonNullable<TileLayerDefinition['wmts']>,
    maxZoom = 20,
): TileSourceLike {
    const explicit = wmts.tileMatrixSet;
    const is3857 = /3857|900913|googlemapscompatible/i.test(`${wmts.matrixSet} ${explicit?.crs || ''}`);
    const is4326 = /4326/i.test(`${wmts.matrixSet} ${explicit?.crs || ''}`);
    const levelCount = explicit ? explicit.resolutions.length : Math.max(1, Math.min(maxZoom, 22) + 1);

    let matrixIds: string[];
    let resolutions: number[];
    let origin: [number, number];
    let tileSize: [number, number];

    if (explicit) {
        matrixIds = explicit.matrixIds;
        resolutions = explicit.resolutions;
        origin = explicit.origin;
        tileSize = explicit.tileSize || [256, 256];
    } else if (is3857) {
        matrixIds = Array.from({ length: levelCount }, (_, z) => String(z));
        resolutions = Array.from({ length: levelCount }, (_, z) => 156543.03392804097 / 2 ** z);
        origin = [-20037508.342789244, 20037508.342789244];
        tileSize = [256, 256];
    } else if (is4326) {
        matrixIds = Array.from({ length: levelCount }, (_, z) => String(z));
        // OGC EPSG:4326 WMTS：z=0 为 180°/256px = 0.703125°/px，原点为西北角 [-180, 90]
        resolutions = Array.from({ length: levelCount }, (_, z) => 0.703125 / 2 ** z);
        origin = [-180, 90];
        tileSize = [256, 256];
    } else {
        // 未知矩阵集不猜测 scale，退化为标准 3857 网格，但保留原 matrixSet id。
        console.warn(`[WMTS] 未知矩阵集 ${wmts.matrixSet}；按标准 3857 网格近似，建议补 tileMatrixSet 元数据。`);
        matrixIds = Array.from({ length: levelCount }, (_, z) => String(z));
        resolutions = Array.from({ length: levelCount }, (_, z) => 156543.03392804097 / 2 ** z);
        origin = [-20037508.342789244, 20037508.342789244];
        tileSize = [256, 256];
    }

    const sourceUrl = String(rawUrl || '');
    // V3.7.17：KVP 端点由 ol/source/WMTS 追加 GetTile 参数，URL 里不能残留
    // {TileMatrix}/{TileRow}/{TileCol} 字面量；REST 端点才需要保留模板占位符。
    const isKvp = /SERVICE\s*=\s*WMTS|REQUEST\s*=\s*GetTile/i.test(sourceUrl);
    let template: string;
    if (isKvp) {
        const [base, query = ''] = sourceUrl.split('?');
        const kept = new URLSearchParams(query);
        ['SERVICE', 'REQUEST', 'VERSION', 'LAYER', 'STYLE', 'TILEMATRIXSET', 'FORMAT',
            'TILEMATRIX', 'TILEROW', 'TILECOL'].forEach((key) => kept.delete(key));
        template = kept.toString() ? `${base}?${kept.toString()}` : base;
    } else {
        template = sourceUrl
            .replace(/\{z\}/gi, '{TileMatrix}')
            .replace(/\{y\}/gi, '{TileRow}')
            .replace(/\{x\}/gi, '{TileCol}');
    }

    const projection = is4326 ? 'EPSG:4326' : 'EPSG:3857';
    const source = new WMTS({
        url: template,
        requestEncoding: isKvp ? 'KVP' : 'REST',
        layer: wmts.layer,
        style: wmts.style,
        matrixSet: wmts.matrixSet,
        format: wmts.format,
        version: wmts.version || DEFAULT_WMTS_VERSION,
        projection,
        tileGrid: new WMTSGrid({ origin, resolutions, matrixIds, tileSize }),
        zDirection: -1,
        ...(wmts.dimensions ? { dimensions: wmts.dimensions } : {}),
    });
    return prioritizeTileSourceRequest(source);
}
