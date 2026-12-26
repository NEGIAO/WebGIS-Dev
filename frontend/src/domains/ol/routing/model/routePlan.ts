/**
 * 路线规划统一数据模型（与服务商、与渲染引擎无关）。
 *
 * 天地图（XML / 自定义 JSON）与高德（v3 / v4 JSON）的返回结构差异极大，
 * 服务层统一收敛为本模型，渲染层（OpenLayers / Cesium）只认本模型，
 * 避免每新增一种交通方式就多一套解析与符号化分支。
 *
 * 坐标约定：全部为 WGS-84 `[lng, lat]`；服务层负责与 GCJ-02 互转。
 */

/** 交通方式 */
export type RouteTravelMode = 'drive' | 'transit' | 'walk' | 'ride';

/** 路线服务商 */
export type RouteProviderId = 'amap' | 'tianditu';

/** 面板可选数据源顺序（默认高德） */
export const ROUTE_PROVIDERS: readonly RouteProviderId[] = Object.freeze(['amap', 'tianditu']);

export function isRouteProviderId(value: unknown): value is RouteProviderId {
    return ROUTE_PROVIDERS.includes(value as RouteProviderId);
}

/** 分段（腿）类型 */
export type RouteLegKind = 'drive' | 'walk' | 'ride' | 'bus' | 'subway' | 'railway';

/** 路况等级（仅高德驾车 tmcs 提供） */
export type RouteTrafficLevel = 'unknown' | 'smooth' | 'slow' | 'congested' | 'severe';

/** WGS-84 坐标 `[lng, lat]` */
export type RouteCoord = [number, number];

/** 站点 / 起终点 */
export interface RouteStop {
    name: string;
    coord: RouteCoord;
    /** 徽标文字（起终点用，由面板按语言注入；渲染层不硬编码文案） */
    badge?: string;
}

/** 路况片段 */
export interface RouteTrafficSegment {
    level: RouteTrafficLevel;
    /** 米 */
    distance: number;
    coords: RouteCoord[];
}

/** 导航步骤（面板列表的一行） */
export interface RouteStep {
    /** 全局步骤序号（从 0 起，面板按此定位与高亮） */
    index: number;
    /** 所属腿序号 */
    legIndex: number;
    kind: RouteLegKind;
    instruction: string;
    /** 道路名（可为空） */
    road: string;
    /** 转向动作（可为空） */
    action: string;
    /** 米 */
    distance: number;
    /** 秒 */
    duration: number;
    coords: RouteCoord[];
    /** 线路名（公交 / 地铁 / 铁路） */
    lineName: string;
    /** 上车站 */
    fromName: string;
    /** 下车站 */
    toName: string;
    /** 途经站数 */
    stopCount: number;
    /** 该步几何为示意（无真实线形，如高德铁路段） */
    approximate: boolean;
}

/** 一段连续同方式的行程 */
export interface RouteLeg {
    index: number;
    kind: RouteLegKind;
    /** 展示名，如「地铁1号线」「步行」 */
    name: string;
    /** 线路名 */
    lineName: string;
    /** 沿线标注文字（由面板按语言注入，如「地铁1号线 · 约18分钟」；空则只标线路名） */
    displayLabel?: string;
    /** 米 */
    distance: number;
    /** 秒 */
    duration: number;
    coords: RouteCoord[];
    from: RouteStop | null;
    to: RouteStop | null;
    /** 途经站（含上下车站），仅公交 / 地铁 / 铁路 */
    stops: RouteStop[];
    /** 无真实线形，几何为起讫站间示意 */
    approximate: boolean;
}

/** 一个可选方案 */
export interface RoutePlan {
    id: string;
    mode: RouteTravelMode;
    provider: RouteProviderId;
    /** 米 */
    distance: number;
    /** 秒 */
    duration: number;
    /** 换乘摘要，如「地铁1号线 → 步行」 */
    summary: string;
    /** 费用（元）：公交票价 / 驾车过路费 */
    cost: number | null;
    /** 过路费（元，仅驾车） */
    tolls: number | null;
    /** 红绿灯数（仅驾车） */
    trafficLights: number | null;
    /** 打车参考价（元，仅高德公交） */
    taxiCost: number | null;
    legs: RouteLeg[];
    steps: RouteStep[];
    traffic: RouteTrafficSegment[];
    /** 全线坐标（腿坐标顺序拼接，去重相邻重复点） */
    coords: RouteCoord[];
    start: RouteStop;
    end: RouteStop;
    /** 托管图层显示名（由面板按语言注入，如「驾车路线 · 高德」） */
    displayName?: string;
}

/** 规划结果（含实际服务商与降级信息） */
export interface RoutePlanResult {
    plans: RoutePlan[];
    provider: RouteProviderId;
    /** 首选服务商失败并降级时的原因；未降级为 null */
    fallbackReason: string | null;
}

/** 规划请求入参 */
export interface RoutePlanRequest {
    mode: RouteTravelMode;
    start: RouteCoord;
    end: RouteCoord;
    /** 偏好：驾车 0..9、公交 0..5；步行 / 骑行忽略 */
    strategy: number;
    /**
     * 指定服务商时严格只用该服务商（面板总是传，默认 `amap`），失败不做静默跨源降级；
     * 未指定时保留「高德优先 → 天地图降级」兼容行为。
     */
    provider?: RouteProviderId;
    signal?: AbortSignal;
    /** 天地图查询所需 token（浏览器直连天地图时使用） */
    tiandituTk?: string;
}

/** 交通方式展示顺序 */
export const ROUTE_TRAVEL_MODES: readonly RouteTravelMode[] = Object.freeze([
    'drive',
    'transit',
    'walk',
    'ride',
]);

export function isRouteTravelMode(value: unknown): value is RouteTravelMode {
    return ROUTE_TRAVEL_MODES.includes(value as RouteTravelMode);
}

/** 坐标是否有限且在合法经纬度范围内 */
export function isValidRouteCoord(coord: unknown): coord is RouteCoord {
    if (!Array.isArray(coord) || coord.length < 2) return false;
    const [lng, lat] = coord;
    return (
        Number.isFinite(lng) &&
        Number.isFinite(lat) &&
        lng >= -180 &&
        lng <= 180 &&
        lat >= -90 &&
        lat <= 90
    );
}

/** 去掉相邻重复点与非法点，供渲染层直接消费 */
export function dedupeRouteCoords(coords: RouteCoord[]): RouteCoord[] {
    const result: RouteCoord[] = [];
    for (const coord of coords) {
        if (!isValidRouteCoord(coord)) continue;
        const prev = result[result.length - 1];
        if (prev && prev[0] === coord[0] && prev[1] === coord[1]) continue;
        result.push([coord[0], coord[1]]);
    }
    return result;
}

/** 由各腿坐标拼出全线坐标 */
export function concatLegCoords(legs: RouteLeg[]): RouteCoord[] {
    const merged: RouteCoord[] = [];
    for (const leg of legs) merged.push(...leg.coords);
    return dedupeRouteCoords(merged);
}

/** 换乘摘要：取各腿展示名，过滤纯重复项 */
export function summarizeLegs(legs: RouteLeg[]): string {
    const names: string[] = [];
    for (const leg of legs) {
        const name = String(leg.name || '').trim();
        if (!name) continue;
        if (names[names.length - 1] === name) continue;
        names.push(name);
    }
    return names.join(' → ');
}

/**
 * 保证折线坐标方向为 from → to：若首点比末点更靠近终点（说明上游逆序返回），则反转副本。
 */
export function orientRouteCoords(coords: RouteCoord[], from: RouteCoord, to: RouteCoord): RouteCoord[] {
    if (coords.length < 2) return coords.map((c) => [c[0], c[1]] as RouteCoord);
    const d2 = (a: RouteCoord, b: RouteCoord) => {
        const dx = (a[0] - b[0]) * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
        const dy = a[1] - b[1];
        return dx * dx + dy * dy;
    };
    const headCost = d2(coords[0], from) + d2(coords[coords.length - 1], to);
    const tailCost = d2(coords[coords.length - 1], from) + d2(coords[0], to);
    const ordered = tailCost < headCost ? [...coords].reverse() : coords;
    return ordered.map((c) => [c[0], c[1]] as RouteCoord);
}

/**
 * 把折线首末点贴合到指定起终点：仅在阈值（度）内覆盖原端点，否则前插/后插，避免拉出长直线尖刺。
 */
export function snapRouteEndpoints(
    coords: RouteCoord[],
    start: RouteCoord,
    end: RouteCoord,
    maxSnapDegrees = 0.05,
): RouteCoord[] {
    const result = coords.map((c) => [c[0], c[1]] as RouteCoord);
    if (!result.length) return [[start[0], start[1]], [end[0], end[1]]];
    const near = (a: RouteCoord, b: RouteCoord) =>
        Math.hypot(a[0] - b[0], a[1] - b[1]) <= maxSnapDegrees;
    if (near(result[0], start)) result[0] = [start[0], start[1]];
    else result.unshift([start[0], start[1]]);
    const last = result[result.length - 1];
    if (near(last, end)) result[result.length - 1] = [end[0], end[1]];
    else result.push([end[0], end[1]]);
    return dedupeRouteCoords(result);
}
