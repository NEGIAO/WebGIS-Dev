/**
 * 瓦片源工厂 — 服务类型自动检测与创建编排器
 *
 * 从 xyzSource.ts 拆出，打破 wmtsSource.ts ↔ xyzSource.ts 循环依赖：
 *   wmtsSource → xyzSource（单向）
 *   autoTileSource → wmsSource / wmtsSource / xyzSource（编排层）
 */

import XYZ from 'ol/source/XYZ';
import {
    type CustomTileSourceKind,
    type AutoTileSourceResult,
    type NonStandardXYZAdapter,
    type AutoDetectOptions,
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
import { detectWmsByUrl, createWmsSourceStrict } from './wmsSource';
import { matchArcgisRestServiceUrl } from '@common/basemap/wmsService';
import { detectWmtsByUrl, createWmtsSourceStrict } from './wmtsSource';
import {
    DEFAULT_NON_STANDARD_XYZ_ADAPTERS,
    detectNonStandardXYZ,
    createVectorTileSourceFromUrl,
    resolveVectorTileUrl,
} from './xyzSource';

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
