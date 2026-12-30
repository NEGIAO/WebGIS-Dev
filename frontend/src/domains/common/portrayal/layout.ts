import type { LabelCandidate, LegendEntry, StyleDocument } from './types';
import { resolvePresentation } from './resolve';

/** 使用空间网格做稳定优先级避让，复杂度受可见候选和显示预算约束。 */
export function layoutLabels(candidates: readonly LabelCandidate[], options: { maxLabels?: number; padding?: number; declutter?: boolean; cellSize?: number } = {}): LabelCandidate[] {
    const limit = Math.max(0, Math.min(10000, Math.floor(options.maxLabels ?? 500)));
    const padding = Math.max(0, options.padding ?? 2); const cellSize = Math.max(16, options.cellSize ?? 64);
    const accepted: LabelCandidate[] = []; const grid = new Map<string, LabelCandidate[]>();
    const sorted = candidates.filter((item) => !item.occluded && [item.x, item.y, item.width, item.height, item.priority].every(Number.isFinite) && item.width >= 0 && item.height >= 0)
        .slice(0, 100000).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    const cells = (item: LabelCandidate): string[] => {
        const keys: string[] = [];
        const left = Math.floor((item.x - item.width / 2 - padding) / cellSize); const right = Math.floor((item.x + item.width / 2 + padding) / cellSize);
        const top = Math.floor((item.y - item.height / 2 - padding) / cellSize); const bottom = Math.floor((item.y + item.height / 2 + padding) / cellSize);
        // 异常巨型标签不允许分配无界网格。
        if ((right - left + 1) * (bottom - top + 1) > 4096) return [];
        for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) keys.push(`${x}:${y}`);
        return keys;
    };
    for (const item of sorted) {
        if (accepted.length >= limit) break;
        const keys = cells(item);
        if (!keys.length) continue;
        let collision = false;
        if (options.declutter !== false) for (const key of keys) {
            if ((grid.get(key) ?? []).some((other) => Math.abs(item.x - other.x) < (item.width + other.width) / 2 + padding && Math.abs(item.y - other.y) < (item.height + other.height) / 2 + padding)) { collision = true; break; }
        }
        if (collision) continue;
        accepted.push(item);
        for (const key of keys) { const list = grid.get(key) ?? []; list.push(item); grid.set(key, list); }
    }
    return accepted;
}

/** 图例与真实地图共享解析器，不维护另一份默认颜色。 */
export function buildLegend(document: StyleDocument): LegendEntry[] {
    const renderer = document.renderer;
    const base = resolvePresentation(document).symbol;
    if (renderer.type === 'single') return [{ id: 'single', title: '默认', symbol: base }];
    const entries: LegendEntry[] = [];
    const singleDoc: StyleDocument = { ...document, renderer: { type: 'single' } };
    const symbolFor = (symbol: unknown) => resolvePresentation({
        ...singleDoc,
        symbolOverrides: {
            ...((symbol && typeof symbol === 'object') ? symbol : {}),
            ...document.symbolOverrides,
        },
    }).symbol;
    if (renderer.type === 'unique') renderer.values.forEach((entry, index) => entries.push({ id: String(index), title: entry.title ?? String(entry.value ?? '空值'), symbol: symbolFor(entry.symbol) }));
    if (renderer.type === 'class-breaks') renderer.breaks.forEach((entry, index) => entries.push({ id: String(index), title: entry.title ?? `${entry.min} – ${entry.max}`, symbol: symbolFor(entry.symbol) }));
    if (renderer.type === 'rules') renderer.rules.forEach((entry) => entries.push({ id: entry.id, title: entry.title ?? entry.id, symbol: symbolFor(entry.symbol) }));
    entries.push({ id: 'default', title: '其它 / 无值', symbol: symbolFor(renderer.defaultSymbol) });
    return entries;
}
