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

/**
 * 与服务商无关的路线偏好。
 *
 * 高德与天地图的偏好参数语义完全不同（高德 strategy 数值分「单条 0~9 / 多条 10~20」两族，
 * 天地图驾车是 style 0~3、公交是 lineType 位掩码），因此面板只表达「想要什么」，
 * 由各服务层映射到自家参数；面板按「交通方式 × 数据源」只展示该服务商真正支持的偏好。
 */
export type RoutePreferenceId =
    | 'default'
    | 'threeRoutes'
    | 'fastest'
    | 'shortest'
    | 'avoidCongestion'
    | 'noHighway'
    | 'avoidToll'
    | 'avoidCongestionNoHighway'
    | 'avoidTollNoHighway'
    | 'avoidCongestionToll'
    | 'avoidCongestionTollNoHighway'
    | 'highwayFirst'
    | 'avoidCongestionHighwayFirst'
    | 'quick'
    | 'cheapest'
    | 'lessTransfer'
    | 'lessWalk'
    | 'noSubway'
    | 'multi';

export const ROUTE_PREFERENCE_IDS: readonly RoutePreferenceId[] = Object.freeze([
    'default',
    'threeRoutes',
    'fastest',
    'shortest',
    'avoidCongestion',
    'noHighway',
    'avoidToll',
    'avoidCongestionNoHighway',
    'avoidTollNoHighway',
    'avoidCongestionToll',
    'avoidCongestionTollNoHighway',
    'highwayFirst',
    'avoidCongestionHighwayFirst',
    'quick',
    'cheapest',
    'lessTransfer',
    'lessWalk',
    'noSubway',
    'multi',
]);

export function isRoutePreferenceId(value: unknown): value is RoutePreferenceId {
    return ROUTE_PREFERENCE_IDS.includes(value as RoutePreferenceId);
}

/** 各「交通方式 × 数据源」支持的偏好（面板选项来源；只列该服务商真正支持的） */
export const ROUTE_PREFERENCES: Readonly<
    Record<'drive' | 'transit', Readonly<Record<RouteProviderId, readonly RoutePreferenceId[]>>>
> = Object.freeze({
    drive: Object.freeze({
        // 高德 10~20 为多方案族（全 11 个值全量开放）：10 App 默认 / 11 三条对比 / 12 躲避拥堵 / 13 不走高速 /
        // 14 避免收费 / 15 避堵+不走高速 / 16 避免收费+不走高速 / 17 避堵+避费 / 18 避堵+避费+不走高速 / 19 高速优先 / 20 避堵+高速优先
        amap: Object.freeze<RoutePreferenceId[]>([
            'default',
            'threeRoutes',
            'avoidCongestion',
            'noHighway',
            'avoidToll',
            'avoidCongestionNoHighway',
            'avoidTollNoHighway',
            'avoidCongestionToll',
            'avoidCongestionTollNoHighway',
            'highwayFirst',
            'avoidCongestionHighwayFirst',
        ]),
        // 天地图驾车 style：0 最快 / 1 最短 / 2 避开高速（无躲避拥堵、避免收费、高速优先）
        tianditu: Object.freeze<RoutePreferenceId[]>(['fastest', 'shortest', 'noHighway']),
    }),
    transit: Object.freeze({
        // 高德公交换乘策略：0 最快捷 / 1 最经济 / 2 最少换乘 / 3 最少步行 / 5 不乘地铁
        amap: Object.freeze<RoutePreferenceId[]>([
            'quick',
            'cheapest',
            'lessTransfer',
            'lessWalk',
            'noSubway',
        ]),
        // 天地图公交 lineType 位掩码：1 较快捷 / 2 少换乘 / 4 少步行 / 8 不坐地铁 / 15 四种全取
        tianditu: Object.freeze<RoutePreferenceId[]>([
            'quick',
            'lessTransfer',
            'lessWalk',
            'noSubway',
            'multi',
        ]),
    }),
});

/** 该「方式 × 数据源」的默认偏好；步行 / 骑行无偏好返回 null */
export function defaultRoutePreference(
    mode: RouteTravelMode,
    provider: RouteProviderId,
): RoutePreferenceId | null {
    if (mode !== 'drive' && mode !== 'transit') return null;
    return ROUTE_PREFERENCES[mode][provider][0] ?? null;
}

/** 该偏好是否被该「方式 × 数据源」支持 */
export function supportsRoutePreference(
    mode: RouteTravelMode,
    provider: RouteProviderId,
    preference: RoutePreferenceId | null | undefined,
): boolean {
    if (!preference) return false;
    if (mode !== 'drive' && mode !== 'transit') return false;
    return ROUTE_PREFERENCES[mode][provider].includes(preference);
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
    /** 驾车途经点标记（对应高德 waypoints / 天地图 mid；名称由面板注入供地图标注，渲染层不硬编码文案） */
    waypoints?: RouteStop[];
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
    /** 上游给出的方案标签原文（如高德 path.strategy「速度最快」「费用最低」）；无则为空 */
    label?: string;
    /** 天地图公交 lineType 位掩码（面板据此渲染「较快捷 / 少换乘 / 少步行 / 不坐地铁」） */
    tiandituLineType?: number;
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
    /**
     * 兼容旧调用：高德 strategy 数值（驾车 0..20、公交 0..5；步行 / 骑行忽略）。
     * 面板改传 `preference`，未传 `preference` 时才回落到本字段。
     */
    strategy: number;
    /** 与服务商无关的偏好（面板首选）；由各服务层映射到自家参数 */
    preference?: RoutePreferenceId;
    /** 驾车车辆类型（高德 cartype：0 普通 / 1 纯电 / 2 插混；天地图忽略） */
    cartype?: number;
    /** 驾车是否使用轮渡（高德 ferry：0 使用 / 1 不使用；天地图忽略） */
    ferry?: number;
    /** 公交是否计算夜班车（高德 nightflag：0 否 / 1 是；天地图忽略） */
    nightflag?: number;
    /**
     * 途经点（WGS-84 `[lng,lat]`，≤16 个）：高德驾车映射 `waypoints`（服务层转 GCJ-02），
     * 天地图驾车映射 `mid`（直接 WGS-84）。两家 API 的步行/公交/骑行不支持原生途经参数，服务层忽略。
     */
    waypoints?: RouteCoord[];
    /** 避让区域（WGS-84 多边形环数组，≤32 区 × 3..16 顶点；仅高德驾车 avoidpolygons 使用） */
    avoidPolygons?: RouteCoord[][];
    /** 限行省份汉字简称（仅高德驾车，需与 number 成对，如「京」） */
    province?: string;
    /** 限行号牌（不含省简称的字母数字，仅高德驾车 number，如 `A12345`） */
    number?: string;
    /** 公交出发日期 `YYYY-MM-DD`（仅高德公交 date；留空不携带） */
    date?: string;
    /** 公交出发时间 `HH:MM`（仅高德公交 time；留空不携带） */
    time?: string;
    /** 高德驾车 `roadaggregation`：是否额外返回 roads 聚合信息（不影响 steps） */
    roadaggregation?: boolean;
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

/** 途经点数量上限（与高德 waypoints 官方上限对齐，天地图 mid 同样控制在此范围内） */
export const MAX_ROUTE_WAYPOINTS = 16;
/** 避让区域数量与顶点上限（高德官方：≤32 区、每区 3~16 顶点、单区 ≤81 km²） */
export const MAX_AVOID_POLYGONS = 32;
export const MIN_AVOID_POLYGON_VERTICES = 3;
export const MAX_AVOID_POLYGON_VERTICES = 16;
export const MAX_AVOID_POLYGON_AREA_KM2 = 81;

/** 途经点编辑项（坐标 + 展示地址） */
export interface WaypointItem {
    coord: RouteCoord;
    address: string;
}

/** 路线输入叠加层：途经点 */
export interface RouteOverlayWaypoint {
    coord: RouteCoord;
    label: string;
    index: number;
}

/** 路线输入叠加层：已添加避让区域 */
export interface RouteOverlayAvoidPolygon {
    ring: RouteCoord[];
    label: string;
    index: number;
}

/** 路线输入叠加层：交互选定起终点 */
export interface RouteOverlayEndpoint {
    coord: RouteCoord;
    name: string;
    badge: string;
}

/** 路线输入叠加层完整快照（二维 / 三维同签名 syncRouteOverlays） */
export interface RouteOverlaysState {
    start?: RouteOverlayEndpoint | null;
    end?: RouteOverlayEndpoint | null;
    waypoints: RouteOverlayWaypoint[];
    avoidPolygons: RouteOverlayAvoidPolygon[];
    avoidDraft: RouteCoord[];
}

/** 多边形面积（km²，局部等距圆柱投影 Shoelace），用于避让区域 81 km² 上限预检 */
export function polygonAreaKm2(points: RouteCoord[]): number {
    if (!Array.isArray(points) || points.length < 3) return 0;
    const lat0Rad = (points.reduce((sum, c) => sum + c[1], 0) / points.length) * (Math.PI / 180);
    const mPerDegLng = 111320 * Math.cos(lat0Rad);
    const mPerDegLat = 111320;
    const ref = points[0];
    let areaM2 = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        areaM2 += (a[0] - ref[0]) * mPerDegLng * ((b[1] - ref[1]) * mPerDegLat) -
            (b[0] - ref[0]) * mPerDegLng * ((a[1] - ref[1]) * mPerDegLat);
    }
    return Math.abs(areaM2) / 2 / 1e6;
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
 * 把折线首末点贴合到指定起终点：仅在阈值（度）内覆盖原端点，否则前插/后插。
 * 几何不足 2 点时直接返回空数组，绝不伪造起终点直线。
 */
export function snapRouteEndpoints(
    coords: RouteCoord[],
    start: RouteCoord,
    end: RouteCoord,
    maxSnapDegrees = 0.05,
): RouteCoord[] {
    const result = coords.map((c) => [c[0], c[1]] as RouteCoord);
    if (result.length < 2) return [];
    const near = (a: RouteCoord, b: RouteCoord) =>
        Math.hypot(a[0] - b[0], a[1] - b[1]) <= maxSnapDegrees;
    if (near(result[0], start)) result[0] = [start[0], start[1]];
    else result.unshift([start[0], start[1]]);
    const last = result[result.length - 1];
    if (near(last, end)) result[result.length - 1] = [end[0], end[1]];
    else result.push([end[0], end[1]]);
    return dedupeRouteCoords(result);
}
