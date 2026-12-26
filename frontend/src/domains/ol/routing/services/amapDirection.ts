/**
 * 高德路径规划服务（首选数据源）。
 *
 * 请求走后端代理 `/api/proxy/amap/direction/*`（服务端持 key、计配额、密钥池轮换），
 * 前端不直连高德。入参 WGS-84 → GCJ-02，出参 GCJ-02 → WGS-84，
 * 上层（面板 / 渲染）只接触 WGS-84 的 `RoutePlan`。
 *
 * 端点与返回（developer.amap.com/api/webservice/guide/api/direction）：
 * - 驾车 `/v3/direction/driving` → `route.paths[].{distance,duration,tolls,traffic_lights,steps[].{instruction,road,action,distance,duration,polyline,tmcs[]}}`
 * - 步行 `/v3/direction/walking` → `route.paths[].{distance,duration,steps[]}`
 * - 骑行 `/v4/direction/bicycling` → `data.paths[].{distance,duration,steps[]}`（v4 顶层是 `data`）
 * - 公交 `/v3/direction/transit/integrated` → `route.transits[].{cost,distance,duration,segments[].{walking,bus,railway,taxi}}`
 */

import backendAPI from '@/api/backend/client';
import { gcj02ToWgs84, wgs84ToGcj02 } from '@common/data-import/crs/coordTransform';
import {
    concatLegCoords,
    dedupeRouteCoords,
    orientRouteCoords,
    snapRouteEndpoints,
    summarizeLegs,
    type RouteCoord,
    type RouteLeg,
    type RouteLegKind,
    type RoutePlan,
    type RoutePlanRequest,
    type RouteStep,
    type RouteStop,
    type RouteTrafficLevel,
    type RouteTrafficSegment,
} from '../model/routePlan';

const AMAP_DIRECTION_ENDPOINT: Record<RoutePlanRequest['mode'], string> = {
    drive: '/api/proxy/amap/direction/driving',
    transit: '/api/proxy/amap/direction/transit',
    walk: '/api/proxy/amap/direction/walking',
    ride: '/api/proxy/amap/direction/riding',
};

/** 高德 tmcs.status → 路况等级 */
const TRAFFIC_LEVEL_BY_STATUS: Record<string, RouteTrafficLevel> = {
    '0': 'unknown',
    '1': 'smooth',
    '2': 'slow',
    '3': 'congested',
    '4': 'severe',
};

const SUBWAY_PATTERN = /地铁|轨道交通|轻轨|有轨电车|磁悬浮|市域|城际/;

function toNumber(value: unknown): number {
    if (Array.isArray(value)) return toNumber(value[0]);
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
}

function toText(value: unknown): string {
    if (Array.isArray(value)) return toText(value[0]);
    return String(value ?? '').trim();
}

/** WGS-84 坐标 → 高德 location 串 */
export function toAmapLocation(coord: RouteCoord): string {
    const [gcjLng, gcjLat] = wgs84ToGcj02(coord[0], coord[1]);
    return `${gcjLng.toFixed(6)},${gcjLat.toFixed(6)}`;
}

/** 高德 `lng,lat` → WGS-84 坐标 */
export function parseAmapLocation(raw: unknown): RouteCoord | null {
    const text = toText(raw);
    if (!text) return null;
    const [lngText, latText] = text.split(',');
    const lng = Number(lngText);
    const lat = Number(latText);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    const [wgsLng, wgsLat] = gcj02ToWgs84(lng, lat);
    return [wgsLng, wgsLat];
}

/** 高德 `lng,lat;lng,lat;...` → WGS-84 坐标串 */
export function parseAmapPolyline(raw: unknown): RouteCoord[] {
    const text = toText(raw);
    if (!text) return [];
    const coords: RouteCoord[] = [];
    for (const chunk of text.split(';')) {
        const coord = parseAmapLocation(chunk);
        if (coord) coords.push(coord);
    }
    return dedupeRouteCoords(coords);
}

function parseAmapStop(raw: any): RouteStop | null {
    if (!raw || typeof raw !== 'object') return null;
    const coord = parseAmapLocation(raw.location);
    if (!coord) return null;
    return { name: toText(raw.name), coord };
}

/** 线路展示名：去掉高德线路名尾部的「(起讫站)」括号段 */
function normalizeLineName(raw: unknown): string {
    return toText(raw).replace(/[(（][^)）]*[)）]\s*$/, '').trim();
}

function createEmptyStep(legIndex: number, kind: RouteLegKind): RouteStep {
    return {
        index: 0,
        legIndex,
        kind,
        instruction: '',
        road: '',
        action: '',
        distance: 0,
        duration: 0,
        coords: [],
        lineName: '',
        fromName: '',
        toName: '',
        stopCount: 0,
        approximate: false,
    };
}

function createLeg(index: number, kind: RouteLegKind, name: string): RouteLeg {
    return {
        index,
        kind,
        name,
        lineName: '',
        distance: 0,
        duration: 0,
        coords: [],
        from: null,
        to: null,
        stops: [],
        approximate: false,
    };
}

/** 统一收尾：给步骤/腿编号、拼全线坐标、生成摘要 */
function finalizePlan(plan: RoutePlan, legs: RouteLeg[], steps: RouteStep[]): RoutePlan {
    const legIndexMap = new Map<number, number>();
    legs.forEach((leg, index) => {
        legIndexMap.set(leg.index, index);
        leg.index = index;
        leg.coords = dedupeRouteCoords(leg.coords);
    });

    steps.forEach((step, index) => {
        step.index = index;
        step.legIndex = legIndexMap.get(step.legIndex) ?? 0;
    });

    plan.legs = legs;
    plan.steps = steps;
    plan.coords = concatLegCoords(legs);
    plan.summary = summarizeLegs(legs);
    return plan;
}

/** 驾车 / 步行 / 骑行：paths[].steps[] → 单腿 + 逐步 */
function parseAmapPathPlan(
    path: any,
    mode: 'drive' | 'walk' | 'ride',
    providerPlanId: string,
    start: RouteCoord,
    end: RouteCoord,
): RoutePlan {
    const leg = createLeg(0, mode, '');
    const steps: RouteStep[] = [];
    const traffic: RouteTrafficSegment[] = [];

    const rawSteps = Array.isArray(path?.steps) ? path.steps : [];
    for (const rawStep of rawSteps) {
        const step = createEmptyStep(0, mode);
        step.instruction = toText(rawStep?.instruction);
        step.road = toText(rawStep?.road);
        step.action = toText(rawStep?.action);
        step.distance = toNumber(rawStep?.distance);
        step.duration = toNumber(rawStep?.duration);
        step.coords = parseAmapPolyline(rawStep?.polyline);
        steps.push(step);

        leg.coords.push(...step.coords);
        leg.distance += step.distance;
        leg.duration += step.duration;

        if (mode !== 'drive') continue;
        const tmcs = Array.isArray(rawStep?.tmcs) ? rawStep.tmcs : [];
        for (const tmc of tmcs) {
            const coords = parseAmapPolyline(tmc?.polyline);
            if (coords.length < 2) continue;
            traffic.push({
                level: TRAFFIC_LEVEL_BY_STATUS[toText(tmc?.status)] || 'unknown',
                distance: toNumber(tmc?.distance),
                coords,
            });
        }
    }

    const plan: RoutePlan = {
        id: providerPlanId,
        mode,
        provider: 'amap',
        distance: toNumber(path?.distance) || leg.distance,
        duration: toNumber(path?.duration) || leg.duration,
        summary: '',
        cost: mode === 'drive' ? toNumber(path?.tolls) : null,
        tolls: mode === 'drive' ? toNumber(path?.tolls) : null,
        trafficLights: mode === 'drive' ? toNumber(path?.traffic_lights) : null,
        taxiCost: null,
        legs: [],
        steps: [],
        traffic,
        coords: [],
        start: { name: '', coord: start },
        end: { name: '', coord: end },
    };

    // 起终点坐标以请求点为准，避免上游抽稀后首尾与选点不重合；先保证方向为 start → end
    if (leg.coords.length >= 2) {
        leg.coords = snapRouteEndpoints(orientRouteCoords(leg.coords, start, end), start, end);
    } else {
        leg.coords = [
            [start[0], start[1]],
            [end[0], end[1]],
        ];
        leg.approximate = true;
    }

    return finalizePlan(plan, [leg], steps);
}

/** 公交：transits[].segments[] → 多腿（步行 / 公交 / 地铁 / 铁路） */
function parseAmapTransitPlan(
    transit: any,
    providerPlanId: string,
    start: RouteCoord,
    end: RouteCoord,
    taxiCost: number | null,
): RoutePlan {
    const legs: RouteLeg[] = [];
    const steps: RouteStep[] = [];
    const segments = Array.isArray(transit?.segments) ? transit.segments : [];

    const pushLeg = (leg: RouteLeg) => {
        leg.index = legs.length;
        legs.push(leg);
        return leg;
    };

    for (const segment of segments) {
        const walking = segment?.walking;
        if (walking && toNumber(walking?.distance) > 0) {
            const leg = pushLeg(createLeg(legs.length, 'walk', ''));
            leg.distance = toNumber(walking?.distance);
            leg.duration = toNumber(walking?.duration);
            const walkSteps = Array.isArray(walking?.steps) ? walking.steps : [];
            for (const rawStep of walkSteps) {
                const step = createEmptyStep(leg.index, 'walk');
                step.instruction = toText(rawStep?.instruction);
                step.road = toText(rawStep?.road);
                step.action = toText(rawStep?.action);
                step.distance = toNumber(rawStep?.distance);
                step.duration = toNumber(rawStep?.duration);
                step.coords = parseAmapPolyline(rawStep?.polyline);
                steps.push(step);
                leg.coords.push(...step.coords);
            }
            if (!leg.coords.length) {
                const origin = parseAmapLocation(walking?.origin);
                const destination = parseAmapLocation(walking?.destination);
                if (origin && destination) {
                    leg.coords = [origin, destination];
                    leg.approximate = true;
                }
            }
        }

        const busLines = Array.isArray(segment?.bus?.buslines) ? segment.bus.buslines : [];
        const busLine = busLines[0];
        if (busLine) {
            const lineName = normalizeLineName(busLine?.name);
            const kind: RouteLegKind = SUBWAY_PATTERN.test(`${toText(busLine?.type)} ${lineName}`)
                ? 'subway'
                : 'bus';
            const leg = pushLeg(createLeg(legs.length, kind, lineName));
            leg.lineName = lineName;
            leg.distance = toNumber(busLine?.distance);
            leg.duration = toNumber(busLine?.duration);
            leg.coords = parseAmapPolyline(busLine?.polyline);
            leg.from = parseAmapStop(busLine?.departure_stop);
            leg.to = parseAmapStop(busLine?.arrival_stop);
            if (leg.coords.length >= 2 && leg.from && leg.to) {
                leg.coords = orientRouteCoords(leg.coords, leg.from.coord, leg.to.coord);
            }

            const viaStops = (Array.isArray(busLine?.via_stops) ? busLine.via_stops : [])
                .map((stop: any) => parseAmapStop(stop))
                .filter((stop: RouteStop | null): stop is RouteStop => stop !== null);
            leg.stops = [leg.from, ...viaStops, leg.to].filter(
                (stop): stop is RouteStop => stop !== null,
            );

            if (!leg.coords.length && leg.from && leg.to) {
                leg.coords = [leg.from.coord, leg.to.coord];
                leg.approximate = true;
            }

            const step = createEmptyStep(leg.index, kind);
            step.lineName = lineName;
            step.distance = leg.distance;
            step.duration = leg.duration;
            step.coords = leg.coords;
            step.fromName = leg.from?.name || '';
            step.toName = leg.to?.name || '';
            step.stopCount = viaStops.length;
            step.approximate = leg.approximate;
            steps.push(step);
        }

        const viaStops = Array.isArray(segment?.railway?.via_stops)
            ? segment.railway.via_stops
            : [];
        if (viaStops.length >= 2) {
            const from = parseAmapStop(viaStops[0]);
            const to = parseAmapStop(viaStops[viaStops.length - 1]);
            const leg = pushLeg(createLeg(legs.length, 'railway', ''));
            leg.from = from;
            leg.to = to;
            leg.stops = viaStops
                .map((stop: any) => parseAmapStop(stop))
                .filter((stop: RouteStop | null): stop is RouteStop => stop !== null);
            // 高德 v3 铁路段不带线路几何：只画起讫站间示意线，步骤文案注明
            leg.approximate = true;
            if (from && to) leg.coords = [from.coord, to.coord];

            const step = createEmptyStep(leg.index, 'railway');
            step.fromName = from?.name || '';
            step.toName = to?.name || '';
            step.stopCount = Math.max(0, leg.stops.length - 2);
            step.coords = leg.coords;
            step.approximate = true;
            steps.push(step);
        }
    }

    // 去掉既无坐标也无站点的空腿（如纯打车段）
    const usableLegs = legs.filter((leg) => leg.coords.length >= 2);
    const usableLegIndices = new Set(usableLegs.map((leg) => leg.index));
    const usableSteps = steps.filter((step) => usableLegIndices.has(step.legIndex));

    const plan: RoutePlan = {
        id: providerPlanId,
        mode: 'transit',
        provider: 'amap',
        distance: toNumber(transit?.distance),
        duration: toNumber(transit?.duration),
        summary: '',
        cost: transit?.cost == null ? null : toNumber(transit?.cost),
        tolls: null,
        trafficLights: null,
        taxiCost,
        legs: [],
        steps: [],
        traffic: [],
        coords: [],
        start: { name: '', coord: start },
        end: { name: '', coord: end },
    };

    if (usableLegs.length) {
        const first = usableLegs[0];
        const last = usableLegs[usableLegs.length - 1];
        if (first.coords.length) {
            first.coords = snapRouteEndpoints(
                orientRouteCoords(first.coords, start, first.coords[first.coords.length - 1]),
                start,
                first.coords[first.coords.length - 1],
            );
        }
        if (last.coords.length) {
            last.coords = snapRouteEndpoints(
                orientRouteCoords(last.coords, last.coords[0], end),
                last.coords[0],
                end,
            );
        }
    }

    return finalizePlan(plan, usableLegs, usableSteps);
}

function assertAmapSuccess(payload: any): void {
    const status = toText(payload?.status);
    if (status === '1') return;
    const info = toText(payload?.info) || toText(payload?.message) || '高德路径规划返回失败';
    throw new Error(info);
}

/**
 * 请求高德路径规划并解析为统一模型。
 * @throws 上游失败 / 无结果时抛出 Error（由 routePlanner 决定是否降级）
 */
export async function requestAmapDirection(
    request: RoutePlanRequest,
): Promise<RoutePlan[]> {
    const { mode, start, end, strategy, signal } = request;
    const params: Record<string, string | number> = {
        origin: toAmapLocation(start),
        destination: toAmapLocation(end),
    };
    if (mode === 'drive' || mode === 'transit') params.strategy = Number(strategy) || 0;

    let response: any;
    try {
        response = await backendAPI.get(AMAP_DIRECTION_ENDPOINT[mode], {
            params,
            signal,
            silent: true,
        });
    } catch (error: any) {
        const statusCode = Number(error?.status);
        const message = String(error?.message || '').trim();
        if (statusCode === 404 || message === 'Not Found') {
            const hint = new Error(
                '后端未加载高德路径规划接口（404）：请确认后端运行的是包含本功能的分支代码并已重启服务',
            );
            (hint as any).status = 404;
            throw hint;
        }
        throw error;
    }
    assertAmapSuccess(response);

    if (mode === 'transit') {
        const route = response?.route || {};
        const transits = Array.isArray(route?.transits) ? route.transits : [];
        const taxiCost = route?.taxi_cost == null ? null : toNumber(route.taxi_cost);
        return transits
            .map((transit: any, index: number) =>
                parseAmapTransitPlan(transit, `amap-transit-${index}`, start, end, taxiCost),
            )
            .filter((plan: RoutePlan) => plan.legs.length > 0);
    }

    const container = mode === 'ride' ? response?.data : response?.route;
    const paths = Array.isArray(container?.paths) ? container.paths : [];
    return paths
        .map((path: any, index: number) =>
            parseAmapPathPlan(path, mode, `amap-${mode}-${index}`, start, end),
        )
        .filter((plan: RoutePlan) => plan.coords.length >= 2);
}
