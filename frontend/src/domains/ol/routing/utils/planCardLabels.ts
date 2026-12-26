/**
 * 候选方案卡片标签消歧工具（纯函数，无 Vue / OL / Cesium 依赖）。
 *
 * 背景：
 * - 高德 `/v3/direction/driving` 多方案族（strategy 10~20）对同一请求返回的多条 `route.paths[]`
 *   经常携带相同的 `path.strategy` 文案（如三条全为「速度最快」或「费用最低」）；
 * - 天地图公交同一 `lineType` 组内的多条线路也共享相同的 `tiandituLineType`（如五条全为「较快捷」）。
 *
 * 本模块仅在候选方案基础标签出现重复时才做集合级消歧；单方案或原本互异的标签原样保留。
 */

import type { RoutePlan } from '../model/routePlan';

type TranslateFn = (key: string, params?: Record<string, any>) => string;

const NOISE_ROAD_PATTERN = /^(无名道路|内部道路|无名路|未知道路|匝道|人行道|辅路)$/;
const TIME_LABEL_PATTERN = /最快|时间最短|耗时最少|速度优先/i;
const COST_LABEL_PATTERN = /费用最低|费用优先|避免收费|少收费|最省钱/i;
const DISTANCE_LABEL_PATTERN = /距离最短|路程最短|距离优先/i;

type LabelCategory = 'time' | 'cost' | 'distance' | 'other';

function classifyLabel(label: string): LabelCategory {
    if (TIME_LABEL_PATTERN.test(label)) return 'time';
    if (COST_LABEL_PATTERN.test(label)) return 'cost';
    if (DISTANCE_LABEL_PATTERN.test(label)) return 'distance';
    return 'other';
}

function formatTiandituLineType(lineType: number | undefined, t: TranslateFn): string {
    const bits = Number(lineType);
    if (!Number.isFinite(bits) || bits <= 0) return '';
    const parts: string[] = [];
    if (bits & 1) parts.push(t('routing.tdtLineType.quick'));
    if (bits & 2) parts.push(t('routing.tdtLineType.lessTransfer'));
    if (bits & 4) parts.push(t('routing.tdtLineType.lessWalk'));
    if (bits & 8) parts.push(t('routing.tdtLineType.noSubway'));
    return parts.join(' · ');
}

function getBaseLabel(plan: RoutePlan, t: TranslateFn): string {
    const upstream = String(plan.label || '').trim();
    if (upstream) return upstream;
    const tdt = formatTiandituLineType(plan.tiandituLineType, t);
    if (tdt) return tdt;
    return String(plan.summary || '').trim() || t(`routing.leg.${plan.mode}`);
}

function effectiveCost(plan: RoutePlan): number {
    const raw = plan.mode === 'drive' ? plan.tolls : plan.cost;
    return raw != null && Number.isFinite(raw) ? raw : Number.POSITIVE_INFINITY;
}

/** 找出严格唯一的最小值索引；存在并列或数据不完整则返回 -1 */
function findUniqueMinIndex(
    plans: readonly RoutePlan[],
    getter: (plan: RoutePlan) => number | null,
    requirePositive: boolean,
): { index: number; min: number; max: number } {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let index = -1;
    let tied = false;

    for (let i = 0; i < plans.length; i++) {
        const value = getter(plans[i]);
        if (value == null || !Number.isFinite(value) || (requirePositive ? value <= 0 : value < 0)) {
            return { index: -1, min: Number.NaN, max: Number.NaN };
        }
        if (value > max) max = value;
        if (value < min) {
            min = value;
            index = i;
            tied = false;
        } else if (value === min) {
            tied = true;
        }
    }

    return { index: tied ? -1 : index, min, max };
}

function pickGroupWinner(
    plans: readonly RoutePlan[],
    groupIndices: number[],
    category: LabelCategory,
): number {
    if (category === 'other') return groupIndices[0];
    return [...groupIndices].sort((a, b) => {
        const pa = plans[a];
        const pb = plans[b];
        if (category === 'time') {
            return pa.duration - pb.duration || pa.distance - pb.distance || a - b;
        }
        if (category === 'cost') {
            return (
                effectiveCost(pa) - effectiveCost(pb) ||
                pa.duration - pb.duration ||
                a - b
            );
        }
        return pa.distance - pb.distance || pa.duration - pb.duration || a - b;
    })[0];
}

/**
 * 为每条候选方案提取一条最具区分度且不与前面方案重复的主要道路名。
 * 优先选择仅当前方案经过的独有主干路，跳过所有方案共有的干线与无意义占位名。
 */
export function extractDistinctiveRoads(plans: readonly RoutePlan[]): string[] {
    if (!plans.length) return [];

    const roadScoresByPlan = plans.map((plan) => {
        const distMap = new Map<string, number>();
        const countMap = new Map<string, number>();
        let hasPositiveDist = false;

        for (const step of plan.steps || []) {
            const road = String(step?.road || '').trim();
            if (!road || NOISE_ROAD_PATTERN.test(road)) continue;
            const dist = Math.max(0, Number(step?.distance) || 0);
            if (dist > 0) hasPositiveDist = true;
            distMap.set(road, (distMap.get(road) || 0) + dist);
            countMap.set(road, (countMap.get(road) || 0) + 1);
        }

        const scoreMap = hasPositiveDist ? distMap : countMap;
        const ranked = Array.from(scoreMap.entries()).sort(
            (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
        );
        return { ranked, hasPositiveDist };
    });

    const docFreq = new Map<string, number>();
    for (const entry of roadScoresByPlan) {
        const seen = new Set(entry.ranked.map(([road]) => road));
        for (const road of seen) {
            docFreq.set(road, (docFreq.get(road) || 0) + 1);
        }
    }

    const used = new Set<string>();
    return roadScoresByPlan.map(({ ranked, hasPositiveDist }) => {
        const available = ranked.filter(([road]) => !used.has(road));
        if (!available.length) return '';

        const topScore = ranked[0]?.[1] || 0;
        const uniqueCandidates = available.filter(([road]) => docFreq.get(road) === 1);

        let chosen: string;
        if (uniqueCandidates.length) {
            const significant = uniqueCandidates.find(([, score]) =>
                hasPositiveDist ? score >= 1000 || score >= 0.08 * topScore : score > 0,
            );
            chosen = significant ? significant[0] : uniqueCandidates[0][0];
        } else {
            const partial = available.find(([road]) => (docFreq.get(road) || 0) < plans.length);
            chosen = partial ? partial[0] : available[0][0];
        }

        if (chosen) used.add(chosen);
        return chosen;
    });
}

/**
 * 为候选方案数组生成互不重复、符合语义的展示名称。
 */
export function buildPlanCardNames(plans: readonly RoutePlan[], t: TranslateFn): string[] {
    if (!plans.length) return [];

    const baseLabels = plans.map((plan) => getBaseLabel(plan, t));
    if (plans.length === 1) return baseLabels;

    const groups = new Map<string, number[]>();
    baseLabels.forEach((label, idx) => {
        const list = groups.get(label);
        if (list) list.push(idx);
        else groups.set(label, [idx]);
    });

    const result = [...baseLabels];
    const allSameLabel = groups.size === 1;
    const hasDuplicateNonTransit = Array.from(groups.values()).some(
        (indices) => indices.length > 1 && indices.some((idx) => plans[idx].mode !== 'transit'),
    );

    const distinctiveRoads = hasDuplicateNonTransit ? extractDistinctiveRoads(plans) : [];
    const globalFastest = hasDuplicateNonTransit
        ? findUniqueMinIndex(plans, (p) => p.duration, true)
        : { index: -1, min: Number.NaN, max: Number.NaN };
    const globalShortest = hasDuplicateNonTransit
        ? findUniqueMinIndex(plans, (p) => p.distance, true)
        : { index: -1, min: Number.NaN, max: Number.NaN };
    const allDrive = plans.every((p) => p.mode === 'drive');
    const globalCheapest =
        hasDuplicateNonTransit && allDrive
            ? findUniqueMinIndex(plans, (p) => p.tolls, false)
            : { index: -1, min: Number.NaN, max: Number.NaN };
    const globalFewestLights =
        hasDuplicateNonTransit && allDrive
            ? findUniqueMinIndex(plans, (p) => p.trafficLights, false)
            : { index: -1, min: Number.NaN, max: Number.NaN };

    const isTollFree = globalCheapest.index >= 0 && globalCheapest.min === 0 && globalCheapest.max > 0;
    const hasMeaningfulLightGap =
        globalFewestLights.index >= 0 &&
        (globalFewestLights.max - globalFewestLights.min >= 5 ||
            (globalFewestLights.max - globalFewestLights.min >= 3 &&
                plans[globalFewestLights.index].distance < 100000));

    for (const [baseLabel, groupIndices] of groups.entries()) {
        if (groupIndices.length <= 1) continue;

        const isTransitGroup = groupIndices.every((idx) => plans[idx].mode === 'transit');
        if (isTransitGroup) {
            for (const idx of groupIndices) {
                const summary = String(plans[idx].summary || '').trim();
                if (!summary) continue;
                result[idx] = allSameLabel ? summary : `${baseLabel} · ${summary}`;
            }
            continue;
        }

        const category = classifyLabel(baseLabel);
        const winnerIdx = pickGroupWinner(plans, groupIndices, category);
        const usedTags = new Set<string>();

        for (const idx of groupIndices) {
            const road = distinctiveRoads[idx] || '';
            const viaText = road ? t('routing.planViaRoad', { road }) : '';

            if (idx === winnerIdx) {
                result[idx] = viaText ? `${baseLabel} · ${viaText}` : baseLabel;
                continue;
            }

            let tag = '';
            if (category !== 'time' && idx === globalFastest.index && !usedTags.has('time')) {
                tag = t('routing.planTag.fastest');
                usedTags.add('time');
            } else if (category !== 'cost' && idx === globalCheapest.index && !usedTags.has('cost')) {
                tag = t(isTollFree ? 'routing.planTag.tollFree' : 'routing.planTag.cheapest');
                usedTags.add('cost');
            } else if (
                category !== 'distance' &&
                idx === globalShortest.index &&
                !usedTags.has('distance')
            ) {
                tag = t('routing.planTag.shortest');
                usedTags.add('distance');
            } else if (
                hasMeaningfulLightGap &&
                idx === globalFewestLights.index &&
                !usedTags.has('lights')
            ) {
                tag = t('routing.planTag.fewerLights');
                usedTags.add('lights');
            }

            if (tag && viaText) result[idx] = `${tag} · ${viaText}`;
            else if (tag) result[idx] = tag;
            else if (viaText) result[idx] = viaText;
            else result[idx] = t('routing.planAltIndex', { n: idx + 1 });
        }
    }

    // 最终唯一性兜底：确保任何极端重复（如两条公交方案线路名完全一致）也不重名
    const finalCounts = new Map<string, number>();
    for (const label of result) {
        finalCounts.set(label, (finalCounts.get(label) || 0) + 1);
    }
    return result.map((label, idx) =>
        (finalCounts.get(label) || 0) > 1
            ? `${label} · ${t('routing.planIndex', { n: idx + 1 })}`
            : label,
    );
}
