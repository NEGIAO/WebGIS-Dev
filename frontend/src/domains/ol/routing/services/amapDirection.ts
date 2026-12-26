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
    isValidRouteCoord,
    MAX_AVOID_POLYGONS,
    MAX_AVOID_POLYGON_VERTICES,
    MAX_ROUTE_WAYPOINTS,
    MIN_AVOID_POLYGON_VERTICES,
    type RouteCoord,
    type RouteLeg,
    type RouteLegKind,
    type RoutePlan,
    type RoutePlanRequest,
    type RoutePreferenceId,
    type RouteStep,
    type RouteStop,
    type RouteTrafficLevel,
    type RouteTrafficSegment,
} from '../model/routePlan';

/** 新后端（app 层并列挂载）：单前缀 `/api/proxy/amap/direction/*` */
const AMAP_SINGLE_BASE = '/api/proxy/amap/direction';
/**
 * 未重新部署的旧 HF 后端：子 router 曾被嵌套进同前缀父 router，形成双前缀
 * `/api/proxy/api/proxy/amap/direction/*`。该路由在旧线上环境真实可用（带鉴权/配额依赖）。
 */
const AMAP_LEGACY_BASE = '/api/proxy/api/proxy/amap/direction';

const AMAP_DIRECTION_SUFFIX: Record<RoutePlanRequest['mode'], string> = {
    drive: '/driving',
    transit: '/transit',
    walk: '/walking',
    ride: '/riding',
};

/** 会话内已探测成功的路径前缀缓存（仅在 404 路由不存在时切换，0 配额消耗） */
let resolvedDirectionBase: string | null = null;

/**
 * 偏好 → 高德 strategy。
 *
 * 官方文档：strategy 0~9 **仅返回一条**路径，10~20 **返回多条**且「高德地图 APP 策略也包含在内，
 * 强烈建议从此策略之中选择」；因此驾车一律走 10~20 多方案族（10 = App 默认）。
 * 公交只有 0/1/2/3/5 五个单条策略。该服务商不支持的偏好回落到该方式默认值。
 */
const AMAP_DRIVE_STRATEGY_BY_PREFERENCE: Partial<Record<RoutePreferenceId, number>> = {
    default: 10, threeRoutes: 11, avoidCongestion: 12, noHighway: 13, avoidToll: 14,
    avoidCongestionNoHighway: 15, avoidTollNoHighway: 16, avoidCongestionToll: 17,
    avoidCongestionTollNoHighway: 18, highwayFirst: 19, avoidCongestionHighwayFirst: 20,
};

const AMAP_TRANSIT_STRATEGY_BY_PREFERENCE: Partial<Record<RoutePreferenceId, number>> = {
    quick: 0,
    cheapest: 1,
    lessTransfer: 2,
    lessWalk: 3,
    noSubway: 5,
};

/**
 * 旧后端（`Query(le=9)`，不支持 10~20 多方案族）下的驾车偏好兼容映射：
 * 保持同一偏好语义映射到 0~9 单条策略，避免把 strategy>=10 发给旧后端触发 422。
 */
const AMAP_LEGACY_DRIVE_STRATEGY_BY_PREFERENCE: Partial<Record<RoutePreferenceId, number>> = {
    default: 0, threeRoutes: 5, avoidCongestion: 4, noHighway: 6, avoidToll: 1,
    avoidCongestionNoHighway: 6, avoidTollNoHighway: 7, avoidCongestionToll: 8,
    avoidCongestionTollNoHighway: 9, highwayFirst: 0, avoidCongestionHighwayFirst: 4,
};

const AMAP_DEFAULT_STRATEGY: Record<'drive' | 'transit', number> = { drive: 10, transit: 0 };

function resolveAmapStrategy(
    mode: RoutePlanRequest['mode'],
    request: RoutePlanRequest,
    isLegacyEndpoint = false,
): number {
    const preference = request.preference;
    // 兼容旧调用：未传 preference 时沿用数值 strategy，并夹取到后端校验范围（避免 422）
    if (!preference) {
        const raw = Math.round(Number(request.strategy) || 0);
        if (mode === 'drive') return Math.min(isLegacyEndpoint ? 9 : 20, Math.max(0, raw));
        if (mode === 'transit') return Math.min(5, Math.max(0, raw));
        return 0;
    }
    if (mode === 'drive') {
        if (isLegacyEndpoint) {
            return AMAP_LEGACY_DRIVE_STRATEGY_BY_PREFERENCE[preference] ?? 0;
        }
        return AMAP_DRIVE_STRATEGY_BY_PREFERENCE[preference] ?? AMAP_DEFAULT_STRATEGY.drive;
    }
    if (mode === 'transit') {
        return AMAP_TRANSIT_STRATEGY_BY_PREFERENCE[preference] ?? AMAP_DEFAULT_STRATEGY.transit;
    }
    return 0;
}

/** 组装各模式查询参数；isLegacyEndpoint 时 strategy 保证落在旧后端允许的 0..9 / 0..5 */
function buildAmapDirectionParams(
    request: RoutePlanRequest,
    isLegacyEndpoint: boolean,
): Record<string, string | number> {
    const { mode, start, end } = request;
    const params: Record<string, string | number> = {
        origin: toAmapLocation(start),
        destination: toAmapLocation(end),
    };
    if (mode === 'drive' || mode === 'transit') {
        params.strategy = resolveAmapStrategy(mode, request, isLegacyEndpoint);
    }
    if (mode === 'drive') {
        // 高德驾车专属参数（旧后端 FastAPI 忽略未声明参数不报错，新后端透传给上游）
        if (request.cartype != null) params.cartype = Number(request.cartype) || 0;
        if (request.ferry != null) params.ferry = Number(request.ferry) === 1 ? 1 : 0;
        const wps = (request.waypoints || []).filter(isValidRouteCoord).slice(0, MAX_ROUTE_WAYPOINTS);
        if (wps.length) params.waypoints = wps.map((c) => toAmapLocation(c)).join(';');

        const polyStrs: string[] = [];
        for (const ring of (request.avoidPolygons || []).slice(0, MAX_AVOID_POLYGONS)) {
            const pts = (ring || []).filter(isValidRouteCoord).map((c) => toAmapLocation(c));
            // 去掉闭合环末尾与首点重合的重复顶点，避免顶点数多算一个
            if (pts.length > 1 && pts[0] === pts[pts.length - 1]) pts.pop();
            if (pts.length >= MIN_AVOID_POLYGON_VERTICES && pts.length <= MAX_AVOID_POLYGON_VERTICES) {
                polyStrs.push(pts.join(';'));
            }
        }
        if (polyStrs.length) params.avoidpolygons = polyStrs.join('|');

        const province = String(request.province || '').trim();
        const number = String(request.number || '').trim().toUpperCase();
        if (province && number) {
            params.province = province;
            params.number = number;
        }
        if (request.roadaggregation != null) {
            params.roadaggregation = request.roadaggregation ? 'true' : 'false';
        }
    }
    if (mode === 'transit') {
        if (request.nightflag != null) params.nightflag = Number(request.nightflag) === 1 ? 1 : 0;
        const date = String(request.date || '').trim();
        const time = String(request.time || '').trim();
        if (date) params.date = date;
        if (time) params.time = time;
    }
    return params;
}

/**
 * 请求路径规划端点：优先单前缀；仅当后端返回路由级 404（未进鉴权/计费依赖，不耗配额）时，
 * 回退尝试另一个前缀一次，并缓存成功的 base 供本会话后续请求直达。
 * 这样旧 HF 后端（双前缀）与已更新后端（单前缀）双向切换都能自动恢复，无需整页刷新。
 */
async function requestAmapEndpoint(
    mode: RoutePlanRequest['mode'],
    request: RoutePlanRequest,
): Promise<{ response: any; baseUsed: string }> {
    const suffix = AMAP_DIRECTION_SUFFIX[mode];
    const primaryBase =
        resolvedDirectionBase === AMAP_LEGACY_BASE ? AMAP_LEGACY_BASE : AMAP_SINGLE_BASE;
    const fallbackBase =
        primaryBase === AMAP_SINGLE_BASE ? AMAP_LEGACY_BASE : AMAP_SINGLE_BASE;
    const bases = [primaryBase, fallbackBase];

    for (let i = 0; i < bases.length; i++) {
        const base = bases[i];
        try {
            const response = await backendAPI.get(`${base}${suffix}`, {
                params: buildAmapDirectionParams(request, base === AMAP_LEGACY_BASE),
                signal: request.signal,
                silent: true,
            });
            resolvedDirectionBase = base;
            return { response, baseUsed: base };
        } catch (error: any) {
            const statusCode = Number(error?.status);
            const message = String(error?.message || '').trim();
            const isRouteNotFound = statusCode === 404 || message === 'Not Found';
            if (!isRouteNotFound || i === bases.length - 1) {
                if (isRouteNotFound) {
                    const hint = new Error(
                        '后端未提供路径规划接口（HTTP 404，新旧路由前缀均不存在）：请确认后端已部署或重启最新代码',
                    );
                    (hint as any).status = 404;
                    throw hint;
                }
                throw error;
            }
            // 当前前缀 404（路由不存在）→ 进入循环用下一个前缀静默重试一次
        }
    }
    throw new Error('路径规划请求未完成');
}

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
    waypoints: RouteCoord[] = [],
): RoutePlan {
    const leg = createLeg(0, mode, '');
    if (waypoints.length) {
        leg.waypoints = waypoints.map((coord) => ({ name: '', coord: [coord[0], coord[1]] }));
    }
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
        // 多方案族（strategy 10~20）下高德会给出每条方案的策略标签，如「速度最快」「费用最低」
        label: toText(path?.strategy),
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

    // 起终点坐标以请求点为准，避免上游抽稀后首尾与选点不重合；无真实折线时绝不伪造起终点直线
    if (leg.coords.length >= 2) {
        leg.coords = snapRouteEndpoints(orientRouteCoords(leg.coords, start, end), start, end);
    } else {
        leg.coords = [];
    }

    return finalizePlan(plan, [leg], steps);
}

interface ParsedTransitResult {
    plan: RoutePlan | null;
    missingRailway: boolean;
    missingTransit: boolean;
}

/** 公交：transits[].segments[] → 多腿（步行 / 公交 / 地铁）；无真实线路几何时不伪造直线 */
function parseAmapTransitPlan(
    transit: any,
    providerPlanId: string,
    start: RouteCoord,
    end: RouteCoord,
    taxiCost: number | null,
): ParsedTransitResult {
    const legs: RouteLeg[] = [];
    const steps: RouteStep[] = [];
    const segments = Array.isArray(transit?.segments) ? transit.segments : [];
    let missingRailway = false;
    let missingTransit = false;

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
        }

        const busLines = Array.isArray(segment?.bus?.buslines) ? segment.bus.buslines : [];
        if (busLines.length) {
            // 优先取首条携带真实折线的平行线路；若全无真实折线则不再伪造起讫站直线
            const busLine =
                busLines.find((item: any) => parseAmapPolyline(item?.polyline).length >= 2) ||
                busLines[0];
            const parsedLineCoords = parseAmapPolyline(busLine?.polyline);
            if (parsedLineCoords.length < 2) {
                missingTransit = true;
            } else {
                const lineName = normalizeLineName(busLine?.name);
                const kind: RouteLegKind = SUBWAY_PATTERN.test(`${toText(busLine?.type)} ${lineName}`)
                    ? 'subway'
                    : 'bus';
                const leg = pushLeg(createLeg(legs.length, kind, lineName));
                leg.lineName = lineName;
                leg.distance = toNumber(busLine?.distance);
                leg.duration = toNumber(busLine?.duration);
                leg.coords = parsedLineCoords;
                leg.from = parseAmapStop(busLine?.departure_stop);
                leg.to = parseAmapStop(busLine?.arrival_stop);
                if (leg.from && leg.to) {
                    leg.coords = orientRouteCoords(leg.coords, leg.from.coord, leg.to.coord);
                }

                const viaStops = (Array.isArray(busLine?.via_stops) ? busLine.via_stops : [])
                    .map((stop: any) => parseAmapStop(stop))
                    .filter((stop: RouteStop | null): stop is RouteStop => stop !== null);
                leg.stops = [leg.from, ...viaStops, leg.to].filter(
                    (stop): stop is RouteStop => stop !== null,
                );

                const step = createEmptyStep(leg.index, kind);
                step.lineName = lineName;
                step.distance = leg.distance;
                step.duration = leg.duration;
                step.coords = leg.coords;
                step.fromName = leg.from?.name || '';
                step.toName = leg.to?.name || '';
                step.stopCount = viaStops.length;
                step.approximate = false;
                steps.push(step);
            }
        }

        const railway = segment?.railway;
        const viaStops = Array.isArray(railway?.via_stops) ? railway.via_stops : [];
        const hasRailwaySegment =
            viaStops.length >= 2 || Boolean(railway?.departure_stop || railway?.arrival_stop);
        if (hasRailwaySegment) {
            // 高德 v3 铁路段不带线路几何：拒绝用站间直线示意冒充真实线路
            missingRailway = true;
        }
    }

    // 存在缺失几何的主干段或无可用腿时直接丢弃，避免拉出残缺路线或直线
    const usableLegs = legs.filter((leg) => leg.coords.length >= 2);
    if (missingRailway || missingTransit || !usableLegs.length) {
        return { plan: null, missingRailway, missingTransit };
    }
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

    const first = usableLegs[0];
    const last = usableLegs[usableLegs.length - 1];
    first.coords = snapRouteEndpoints(
        orientRouteCoords(first.coords, start, first.coords[first.coords.length - 1]),
        start,
        first.coords[first.coords.length - 1],
    );
    last.coords = snapRouteEndpoints(
        orientRouteCoords(last.coords, last.coords[0], end),
        last.coords[0],
        end,
    );

    return { plan: finalizePlan(plan, usableLegs, usableSteps), missingRailway: false, missingTransit: false };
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
    const { mode, start, end } = request;
    const { response } = await requestAmapEndpoint(mode, request);
    assertAmapSuccess(response);

    if (mode === 'transit') {
        const route = response?.route || {};
        const transits = Array.isArray(route?.transits) ? route.transits : [];
        const taxiCost = route?.taxi_cost == null ? null : toNumber(route.taxi_cost);
        const parsed = transits.map((transit: any, index: number) =>
            parseAmapTransitPlan(transit, `amap-transit-${index}`, start, end, taxiCost),
        );
        const validPlans = parsed
            .map((item: ParsedTransitResult) => item.plan)
            .filter((plan: RoutePlan | null): plan is RoutePlan => plan !== null);
        if (!validPlans.length) {
            if (parsed.some((item: ParsedTransitResult) => item.missingRailway)) {
                throw new Error('该跨城公交方案包含铁路段，高德未提供铁路线路几何，无法绘制真实路线');
            }
            if (
                parsed.some((item: ParsedTransitResult) => item.missingTransit) ||
                transits.length > 0
            ) {
                throw new Error('高德公交未返回可绘制的真实线路几何');
            }
            throw new Error('高德未找到可用公交方案');
        }
        return validPlans;
    }

    const container = mode === 'ride' ? response?.data : response?.route;
    const paths = Array.isArray(container?.paths) ? container.paths : [];
    const legWaypoints =
        mode === 'drive'
            ? (request.waypoints || []).filter(isValidRouteCoord).slice(0, MAX_ROUTE_WAYPOINTS)
            : [];
    const validPlans = paths
        .map((path: any, index: number) =>
            parseAmapPathPlan(path, mode, `amap-${mode}-${index}`, start, end, legWaypoints),
        )
        .filter((plan: RoutePlan) => plan.coords.length >= 2);
    if (!validPlans.length) {
        throw new Error(
            paths.length > 0
                ? '高德未返回可绘制的真实路线几何'
                : '高德未找到可用路线',
        );
    }
    return validPlans;
}
