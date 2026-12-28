/**
 * ESRI Wayback 日期匹配纯函数（迁移自 GEHi `select_wayback_release`）。
 *
 * 零引擎依赖，供时间轴、快照筛选及自动化测试复用。
 */
import type { WaybackCatalogLayer } from '@/api/backend/historicalImagery';

export type WaybackDateMatchPolicy = 'exact' | 'on_or_before' | 'on_or_after' | 'closest';

export interface WaybackDateMatchOptions {
    /** 目标日期 YYYY-MM-DD；为空时返回最新一期。 */
    targetDate?: string | null;
    /** 匹配策略，默认 on_or_before。 */
    policy?: WaybackDateMatchPolicy;
    /** 最大允许日期偏差（天）；为空时不限。 */
    maxDiffDays?: number | null;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 解析 YYYY-MM-DD 为 UTC 午夜天数，避免夏令时/本地时区偏差。 */
export function parseIsoDateDays(dateStr: string | null | undefined): number | null {
    const text = String(dateStr || '').trim();
    const match = ISO_DATE_RE.exec(text);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const ms = Date.UTC(year, month - 1, day);
    const check = new Date(ms);
    if (
        check.getUTCFullYear() !== year
        || check.getUTCMonth() !== month - 1
        || check.getUTCDate() !== day
    ) {
        return null;
    }
    return Math.floor(ms / 86_400_000);
}

/** 解析 release_num（layer_id）为整数用于平局决胜。 */
function releaseNumOf(layer: WaybackCatalogLayer): number {
    const num = Number(layer.layer_id);
    return Number.isFinite(num) ? num : 0;
}

/**
 * 在 Wayback 快照列表中按日期策略选择最匹配的一项。
 *
 * - `closest` 等距平局时优先较早或同日版本，再取较大 `layer_id`（与 GEHi 一致）。
 * - 列表可为任意顺序；无有效匹配时返回 null。
 */
export function selectWaybackRelease(
    layers: readonly WaybackCatalogLayer[],
    options: WaybackDateMatchOptions = {},
): WaybackCatalogLayer | null {
    if (!layers.length) return null;

    const valid = layers
        .map((layer) => ({
            layer,
            days: parseIsoDateDays(layer.date),
            releaseNum: releaseNumOf(layer),
        }))
        .filter((item): item is { layer: WaybackCatalogLayer; days: number; releaseNum: number } =>
            item.days !== null,
        );
    if (!valid.length) return null;

    const targetRaw = options.targetDate ? String(options.targetDate).trim() : '';
    if (!targetRaw) {
        valid.sort((a, b) => b.days - a.days || b.releaseNum - a.releaseNum);
        return valid[0].layer;
    }

    const targetDays = parseIsoDateDays(targetRaw);
    if (targetDays === null) return null;

    const policy: WaybackDateMatchPolicy = options.policy || 'on_or_before';
    const maxDiff =
        typeof options.maxDiffDays === 'number' && Number.isFinite(options.maxDiffDays) && options.maxDiffDays >= 0
            ? options.maxDiffDays
            : null;
    const withinDiff = (days: number) => maxDiff === null || Math.abs(days - targetDays) <= maxDiff;

    let candidates: typeof valid;
    if (policy === 'exact') {
        candidates = valid.filter((item) => item.days === targetDays);
        candidates.sort((a, b) => b.releaseNum - a.releaseNum);
    } else if (policy === 'on_or_before') {
        candidates = valid.filter((item) => item.days <= targetDays && withinDiff(item.days));
        candidates.sort((a, b) => b.days - a.days || b.releaseNum - a.releaseNum);
    } else if (policy === 'on_or_after') {
        candidates = valid.filter((item) => item.days >= targetDays && withinDiff(item.days));
        candidates.sort((a, b) => a.days - b.days || b.releaseNum - a.releaseNum);
    } else {
        candidates = valid.filter((item) => withinDiff(item.days));
        candidates.sort((a, b) => {
            const absA = Math.abs(a.days - targetDays);
            const absB = Math.abs(b.days - targetDays);
            if (absA !== absB) return absA - absB;
            const afterA = a.days > targetDays ? 1 : 0;
            const afterB = b.days > targetDays ? 1 : 0;
            if (afterA !== afterB) return afterA - afterB;
            return b.releaseNum - a.releaseNum;
        });
    }

    return candidates[0]?.layer ?? null;
}
