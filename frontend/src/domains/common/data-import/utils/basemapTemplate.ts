/**
 * 功能名称：可下载底图预设的模板解析（下载面板与坐标往返面板共用）
 * 说    明：从图层配置的 source 中提取 {z}/{x}/{y} 模板；含 {-y} 的不可用。
 */
import { BASEMAP_OPTIONS, resolvePresetLayerIds } from '@/constants';

/** 可被后端瓦片抓取使用的预设描述 */
export interface DownloadablePreset {
    id: string;
    label: string;
    template: string;
    maxZoom?: number;
    downloadable: boolean;
    isCustom: boolean;
}

/**
 * 从 OL source 提取瓦片 URL 模板。
 * @param source OL source 实例（需有 getUrl / getUrls）
 * @returns 可用模板；{-y}、缺少占位符或鉴权参数为空时返回空串
 *
 * 核心逻辑：`resolveContextPlaceholders` 把缺失的 token 替换成空串，得到
 * `...&tk=` 这类「看起来有模板、实际必然 403/418」的 URL。这类源必须判为不可用，
 * 否则下载面板会把它们列为可下载，用户点了才发现全部瓦片抓取失败。
 */
export function extractTileTemplate(source: any): string {
    if (!source) return '';
    const directUrl = typeof source.getUrl === 'function' ? source.getUrl() : '';
    const urls = typeof source.getUrls === 'function' ? source.getUrls() : null;
    const candidate = directUrl || (Array.isArray(urls) ? urls[0] : '');
    if (!candidate) return '';
    if (candidate.includes('{-y}')) return '';
    // 鉴权参数为空（&tk= / ?key= 结尾或紧跟 &）说明当前运行时缺该源的 token
    if (/[?&](?:tk|key|token|access_token)=&?(?:&|$)/i.test(candidate)) return '';
    if (candidate.includes('{z}') && candidate.includes('{x}') && candidate.includes('{y}')) {
        return candidate;
    }
    return '';
}

/**
 * 按预设 id 解析出可下载的瓦片模板与最大有效缩放层级。
 * @param presetId 底图预设 id
 * @param layerConfigMap 图层配置索引（id → 配置）
 */
export function resolvePresetSourceInfo(
    presetId: string,
    layerConfigMap: Map<string, any>,
): { template: string; maxZoom?: number } {
    for (const layerId of resolvePresetLayerIds(presetId)) {
        const config = layerConfigMap.get(layerId);
        if (!config || config.zBand === 'label') continue;
        try {
            const source = config.createSource?.();
            const template = extractTileTemplate(source);
            if (template) {
                const rawMaxZoom = typeof config.maxZoom === 'number'
                    ? config.maxZoom
                    : source?.getTileGrid?.()?.getMaxZoom?.();
                const maxZoom = typeof rawMaxZoom === 'number' && Number.isFinite(rawMaxZoom) && rawMaxZoom >= 1 && rawMaxZoom <= 22
                    ? Math.floor(rawMaxZoom)
                    : undefined;
                return { template, maxZoom };
            }
        } catch {
            continue;
        }
    }
    return { template: '' };
}

/**
 * 按预设 id 解析出可下载的瓦片模板。
 * @param presetId 底图预设 id
 * @param layerConfigMap 图层配置索引（id → 配置）
 */
export function resolvePresetTemplate(presetId: string, layerConfigMap: Map<string, any>): string {
    return resolvePresetSourceInfo(presetId, layerConfigMap).template;
}

/**
 * 列出所有可下载底图预设（保留自定义 URL 项）。
 * @param layerConfigMap 图层配置索引
 */
export function listDownloadablePresets(layerConfigMap: Map<string, any>): DownloadablePreset[] {
    return (BASEMAP_OPTIONS as any[])
        .map((option) => {
            const isCustom = option.value === 'custom';
            const { template, maxZoom } = isCustom
                ? { template: '', maxZoom: undefined }
                : resolvePresetSourceInfo(option.value, layerConfigMap);
            return {
                id: String(option.value),
                label: String(option.label),
                template,
                ...(maxZoom !== undefined ? { maxZoom } : {}),
                downloadable: isCustom || Boolean(template),
                isCustom,
            };
        })
        .filter((preset) => preset.downloadable && preset.id !== 'local_tiles_preset');
}
