/**
 * 天地图路径规划服务（降级数据源，浏览器直连）。
 *
 * 官方 Web 服务只有两类路径规划（lbs.tianditu.gov.cn/server/drive.html、bus.html）：
 * - 驾车规划 `api.tianditu.gov.cn/drive`（XML）：style 0 最快 / 1 最短 / 2 避开高速 / **3 步行**
 * - 公交规划 `api.tianditu.gov.cn/transit`（JSON）：`linetype` **位掩码**
 *   （1 较快捷 / 2 少换乘 / 4 少步行 / 8 不坐地铁；15 一次取回 4 组，每组最多 5 条线路）。
 * **没有骑行接口**：骑行模式调用本服务会显式抛错，由上层提示用户，禁止静默降级为其它方式。
 *
 * 天地图使用 WGS-84，无需坐标转换。
 */

import { parseDriveRouteXml, type DriveResult } from '@ol/routing/utils/driveXmlParser';
import {
    concatLegCoords,
    dedupeRouteCoords,
    orientRouteCoords,
    snapRouteEndpoints,
    summarizeLegs,
    isValidRouteCoord,
    MAX_ROUTE_WAYPOINTS,
    type RouteCoord,
    type RouteLeg,
    type RouteLegKind,
    type RoutePlan,
    type RoutePlanRequest,
    type RoutePreferenceId,
    type RouteStep,
    type RouteStop,
} from '../model/routePlan';

const TIANDITU_API_BASE = 'https://api.tianditu.gov.cn';

const SUBWAY_PATTERN = /地铁|轨道交通|轻轨|有轨电车|磁悬浮/;

const TIANDITU_MODE_LABEL: Record<string, string> = {
    drive: '驾车',
    transit: '公交',
    walk: '步行',
    ride: '骑行',
};

/** 天地图不支持的交通方式 */
export class TiandituUnsupportedModeError extends Error {
    constructor(public readonly mode: string) {
        super(`天地图不支持「${TIANDITU_MODE_LABEL[mode] || mode}」路径规划`);
        this.name = 'TiandituUnsupportedModeError';
    }
}

/** 兼容旧调用：高德驾车 strategy → 天地图 style（0 最快 / 1 最短 / 2 避开高速） */
const DRIVE_STYLE_BY_STRATEGY: Record<number, string> = {
    0: '0',
    2: '1',
    4: '2',
};

/**
 * 兼容旧调用：高德公交 strategy → 天地图 lineType **位掩码**
 * （第 0 位较快捷=1 / 第 1 位少换乘=2 / 第 2 位少步行=4 / 第 3 位不坐地铁=8）。
 * 旧实现把 3 当「少步行」、把 4 当「不坐地铁」，与位掩码语义不符，此处订正。
 */
const TRANSIT_LINETYPE_BY_STRATEGY: Record<number, string> = {
    0: '1',
    2: '2',
    3: '4',
    5: '8',
};

/** 偏好 → 天地图驾车 style（该服务商只有最快 / 最短 / 避开高速三种） */
const DRIVE_STYLE_BY_PREFERENCE: Partial<Record<RoutePreferenceId, string>> = {
    fastest: '0',
    shortest: '1',
    noHighway: '2',
};

/** 偏好 → 天地图公交 lineType 位掩码；`multi` = 四种全取（一次请求拿回 4 组结果） */
const TRANSIT_LINETYPE_BY_PREFERENCE: Partial<Record<RoutePreferenceId, string>> = {
    quick: '1',
    lessTransfer: '2',
    lessWalk: '4',
    noSubway: '8',
    multi: '15',
};

const DEFAULT_DRIVE_STYLE = '0';
const DEFAULT_TRANSIT_LINETYPE = '1';

/** 多类型结果合并后的方案上限（每组最多 5 条，四组共 20 条；面板卡片不宜过多） */
const TIANDITU_MAX_PLANS = 8;

/**
 * 天地图公交 resultCode → 可读原因（0 正常 / 5 起终点 500 米内仍返回线路，均视为成功）。
 * 注意：面板已在外层拼接「天地图规划失败：{reason}」，这里不再重复「天地图」前缀。
 * `resultCode=1/2` 实测常见于天地图公交线网未收录该区域（如县级市邓州市）或站点超出固定
 * 2000 米检索半径（`searchArea` 参数被上游忽略），并非用户输入的地址 POI 不存在。
 */
const TIANDITU_TRANSIT_ERRORS: Record<number, string> = {
    1: '公交线网未匹配到起点（该区域公交线网可能未被天地图收录，或起点距其公交站点超过 2000 米），建议改用高德公交',
    2: '公交线网未匹配到终点（该区域公交线网可能未被天地图收录，或终点距其公交站点超过 2000 米），建议改用高德公交',
    3: '公交未能规划出可用线路（受该区域线网覆盖或换乘条件限制），建议改用高德公交',
    4: '起终点距离在 200 米以内，无需乘车，建议步行',
    6: '公交规划参数错误（天地图接口拒绝了请求参数）',
};

function resolveTiandituDriveStyle(request: RoutePlanRequest): string {
    if (request.preference) {
        return DRIVE_STYLE_BY_PREFERENCE[request.preference] ?? DEFAULT_DRIVE_STYLE;
    }
    return DRIVE_STYLE_BY_STRATEGY[Number(request.strategy)] || DEFAULT_DRIVE_STYLE;
}

function resolveTiandituTransitLinetype(request: RoutePlanRequest): string {
    if (request.preference) {
        return TRANSIT_LINETYPE_BY_PREFERENCE[request.preference] ?? DEFAULT_TRANSIT_LINETYPE;
    }
    return TRANSIT_LINETYPE_BY_STRATEGY[Number(request.strategy)] || DEFAULT_TRANSIT_LINETYPE;
}

function toNumber(value: unknown): number {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
}

function toText(value: unknown): string {
    return String(value ?? '').trim();
}

/** 天地图 `lng,lat;lng,lat;...` → 坐标串（WGS-84；兼容个别接口 lat,lng 顺序颠倒） */
export function parseTiandituLinePoint(raw: unknown): RouteCoord[] {
    const text = toText(raw);
    if (!text) return [];
    const coords: RouteCoord[] = [];
    for (const chunk of text.split(/[;；|]/)) {
        const parts = chunk.trim().split(/[\s,]+/);
        if (parts.length < 2) continue;
        let lng = Number(parts[0]);
        let lat = Number(parts[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        if (Math.abs(lng) <= 90 && Math.abs(lat) > 90) {
            const tmp = lng;
            lng = lat;
            lat = tmp;
        }
        if (lng < -180 || lng > 180 || lat < -90 || lat > 90) continue;
        coords.push([lng, lat]);
    }
    return dedupeRouteCoords(coords);
}

function parseTiandituLonLat(raw: unknown): RouteCoord | null {
    const coords = parseTiandituLinePoint(raw);
    return coords.length ? coords[0] : null;
}

/** 折线长度（米，Haversine），用于上游 segmentDistance 缺失或为负时兜底 */
function polylineLengthMeters(coords: RouteCoord[]): number {
    const earthRadius = 6371000;
    const rad = Math.PI / 180;
    let total = 0;
    for (let i = 1; i < coords.length; i++) {
        const [lng1, lat1] = coords[i - 1];
        const [lng2, lat2] = coords[i];
        const dLat = (lat2 - lat1) * rad;
        const dLng = (lng2 - lng1) * rad;
        const a =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
        total += 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a)));
    }
    return total;
}

/** 公交段 `segmentLine` 归一为对象数组（实测为数组；兼容单对象或纯坐标串） */
function extractSegmentLineItems(raw: unknown): any[] {
    if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
    if (raw && typeof raw === 'object') return [raw];
    if (typeof raw === 'string' && raw.trim()) return [{ linePoint: raw }];
    return [];
}

/**
 * `segmentTime` 缺失或为负时的耗时兜底估算（秒）。
 * 上游环线方向异常时会返回 `segmentTime = -1`，直接累加会污染排序与摘要。
 */
function estimateTransitDurationSeconds(kind: RouteLegKind, distanceMeters: number): number {
    const meters = Math.max(0, distanceMeters);
    if (kind === 'walk') return Math.max(60, Math.round((meters / 75) * 60));
    if (kind === 'subway') return Math.max(60, Math.round((meters / 35000) * 3600));
    return Math.max(60, Math.round((meters / 20000) * 3600));
}

/**
 * 天地图驾车取线守卫（纯函数，便于单测）。
 *
 * 天地图对部分起终点只回 HTTP 200 + 空 `<result></result>`（无 status、无 routelatlon），
 * 早期实现会在这种「假成功」下兜底成起终点直线并当成功返回，用户只看到一条直线、
 * 距离/耗时为 0 且无任何提示。这里改为：
 * - 上游显式错误码（`<status><code>` ≠ 0）→ 抛错并带出原因；
 * - `routelatlon` ≥2 点 → 直接使用；
 * - `routelatlon` 缺失但分段有几何 → 用分段坐标拼接；
 * - 其余 → 抛错，**禁止**再合成起终点直线。
 */
export function pickTiandituDriveLine(
    parsed: Pick<DriveResult, 'statusCode' | 'statusMessage' | 'routeLatLon'>,
    stepCoords: RouteCoord[][],
): RouteCoord[] {
    const statusCode = toText(parsed.statusCode);
    if (statusCode && statusCode !== '0') {
        const detail = toText(parsed.statusMessage);
        throw new Error(`天地图规划失败（${statusCode}）${detail ? `：${detail}` : ''}`);
    }

    const routeLine = parseTiandituLinePoint(parsed.routeLatLon);
    if (routeLine.length >= 2) return routeLine;

    const merged = stepCoords.flat();
    if (merged.length >= 2) return merged;

    throw new Error(
        '天地图未返回路线（上游返回空结果，可能超出其路网覆盖或该起终点组合不支持），请改用高德或调整起终点',
    );
}

function parseTiandituStation(raw: any): RouteStop | null {
    if (!raw || typeof raw !== 'object') return null;
    const coord = parseTiandituLonLat(raw.lonlat);
    if (!coord) return null;
    return { name: toText(raw.name), coord };
}

function createStep(legIndex: number, kind: RouteLegKind): RouteStep {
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

async function fetchTianditu(
    endpoint: 'drive' | 'transit',
    postObj: Record<string, string>,
    token: string,
    signal?: AbortSignal,
): Promise<Response> {
    const encodedPostStr = encodeURIComponent(JSON.stringify(postObj));
    const url = `${TIANDITU_API_BASE}/${endpoint}?tk=${encodeURIComponent(token)}&type=${
        endpoint === 'drive' ? 'search' : 'busplan'
    }&postStr=${encodedPostStr}`;
    const response = await fetch(url, { method: 'GET', signal });
    if (!response.ok) {
        throw new Error(`天地图请求失败（HTTP ${response.status}）`);
    }
    return response;
}

/** 驾车 / 步行（style 0..3） */
async function requestTiandituDrive(
    request: RoutePlanRequest,
    kind: 'drive' | 'walk',
): Promise<RoutePlan[]> {
    const { start, end, signal, tiandituTk } = request;
    const style = kind === 'walk' ? '3' : resolveTiandituDriveStyle(request);
    // 天地图驾车原生途经参数 `mid`（WGS-84 `经度,纬度` 分号分隔；步行 style=3 不传）
    const driveWaypoints =
        kind === 'drive'
            ? (request.waypoints || []).filter(isValidRouteCoord).slice(0, MAX_ROUTE_WAYPOINTS)
            : [];
    const postObj: Record<string, string> = {
        orig: `${start[0].toFixed(6)},${start[1].toFixed(6)}`,
        dest: `${end[0].toFixed(6)},${end[1].toFixed(6)}`,
        style,
    };
    if (driveWaypoints.length) {
        postObj.mid = driveWaypoints.map((c) => `${c[0].toFixed(6)},${c[1].toFixed(6)}`).join(';');
    }

    const response = await fetchTianditu('drive', postObj, toText(tiandituTk), signal);

    const parsed = parseDriveRouteXml(await response.text());

    let prevAnchor: RouteCoord = [start[0], start[1]];
    const steps: RouteStep[] = parsed.segments
        .filter((segment) => toText(segment.guide))
        .map((segment) => {
            const step = createStep(0, kind);
            step.instruction = toText(segment.guide);
            step.distance = toNumber(segment.streetDistanceMeter);
            // 天地图 simple 分段自带道路名（streetNames / linkStreetName），补进步骤避免只显示转向文字
            step.road = toText(segment.streetNames) || toText(segment.linkStreetName);
            const rawCoords = parseTiandituLinePoint(segment.streetLatLon);
            step.coords = rawCoords.length
                ? orientRouteCoords(rawCoords, prevAnchor, end)
                : [];
            if (step.coords.length) {
                prevAnchor = step.coords[step.coords.length - 1];
            }
            return step;
        });

    // 空结果 / 上游错误码一律显式报错，绝不再兜底成起终点直线
    const lineCoords = pickTiandituDriveLine(
        parsed,
        steps.map((step) => step.coords),
    );

    const leg = createLeg(0, kind, '');
    if (driveWaypoints.length) {
        leg.waypoints = driveWaypoints.map((coord) => ({ name: '', coord: [coord[0], coord[1]] }));
    }
    // 上游 distance/duration 缺失（如仅分段拼接出几何）时回落到步骤汇总，避免 0 m / 0 分钟误导
    leg.distance =
        toNumber(parsed.distanceKm) * 1000 || steps.reduce((sum, step) => sum + step.distance, 0);
    leg.duration =
        toNumber(parsed.durationSec) || steps.reduce((sum, step) => sum + step.duration, 0);
    leg.coords = snapRouteEndpoints(orientRouteCoords(lineCoords, start, end), start, end);

    const plan: RoutePlan = {
        id: `tianditu-${kind}-0`,
        mode: kind,
        provider: 'tianditu',
        distance: leg.distance,
        duration: leg.duration,
        summary: '',
        cost: null,
        tolls: null,
        trafficLights: null,
        taxiCost: null,
        legs: [],
        steps: [],
        traffic: [],
        coords: [],
        start: { name: '', coord: start },
        end: { name: '', coord: end },
    };

    return [finalizePlan(plan, [leg], steps)];
}

/** 公交（lineType 位掩码：1 较快捷 / 2 少换乘 / 4 少步行 / 8 不坐地铁 / 15 四种全取） */
async function requestTiandituTransit(request: RoutePlanRequest): Promise<RoutePlan[]> {
    const { start, end, signal, tiandituTk } = request;
    const response = await fetchTianditu(
        'transit',
        {
            startposition: `${start[0].toFixed(6)},${start[1].toFixed(6)}`,
            endposition: `${end[0].toFixed(6)},${end[1].toFixed(6)}`,
            linetype: resolveTiandituTransitLinetype(request),
        },
        toText(tiandituTk),
        signal,
    );

    const data: any = await response.json();
    const resultCode = toNumber(data?.resultCode);
    // resultCode：0 正常；5 起终点 500 米内仍返回线路；其余为失败，给出可读原因
    if (resultCode !== 0 && resultCode !== 5) {
        throw new Error(
            TIANDITU_TRANSIT_ERRORS[resultCode] ||
                toText(data?.msg) ||
                toText(data?.message) ||
                '公交规划未返回可用结果',
        );
    }

    const groups = Array.isArray(data?.results) ? data.results : [];
    // 位掩码一次可取回多组（每组最多 5 条）：逐组展开并记录所属 lineType 供面板打标签
    const lines: Array<{ line: any; lineType: number }> = [];
    for (const group of groups) {
        const lineType = toNumber(group?.lineType);
        for (const line of Array.isArray(group?.lines) ? group.lines : []) {
            lines.push({ line, lineType });
        }
    }

    const plans: RoutePlan[] = [];
    let droppedMissingTransitGeometry = false;
    lines.forEach(({ line, lineType }, lineIndex) => {
        const segments = Array.isArray(line?.segments) ? line.segments : [];
        const legs: RouteLeg[] = [];
        const steps: RouteStep[] = [];
        // segmentType=4 为换乘段（from≈to 同站/相邻出入口，segmentDistance 空、segmentTime 为换乘分钟，
        // lineName 是下一段线路名）：不单独成腿，其耗时并入下一条腿（末尾换乘段则并入最后一条腿）。
        let pendingExtraSeconds = 0;
        let hasMissingTransitGeometry = false;

        for (const segment of segments) {
            const segmentType = toNumber(segment?.segmentType);
            // 实测 segmentLine 数组里的多个元素是「同起讫的可替代平行线路」（如 运通126路 / 375路），
            // 不是顺序衔接的子段——优先取首条携带真实折线（>=2 点）的代表线路，避免几何折返与距离/耗时翻倍。
            const items = extractSegmentLineItems(segment?.segmentLine);
            const primaryItem =
                items.find((item) => parseTiandituLinePoint(item?.linePoint).length >= 2) ||
                items[0];
            // 官方文档：segmentTime 单位为分钟（实测 810 m 公交=3、换乘=2~6，绝非秒）
            const rawMinutes = toNumber(primaryItem?.segmentTime);
            const segmentSeconds = rawMinutes > 0 ? rawMinutes * 60 : 0;

            if (segmentType === 4) {
                pendingExtraSeconds += Math.max(0, segmentSeconds);
                continue;
            }

            const coords = primaryItem ? parseTiandituLinePoint(primaryItem.linePoint) : [];
            if (coords.length < 2) {
                // 公交/地铁主干段缺失折线几何时丢弃残缺方案，避免跳过后拉出失真路线或长直线；
                // 仅极短步行段（<20 m 上游常不返回 linePoint）保留耗时并跳过。
                if (segmentType === 2 || segmentType === 3) {
                    hasMissingTransitGeometry = true;
                    break;
                }
                pendingExtraSeconds += Math.max(0, segmentSeconds);
                continue;
            }

            const isWalk = segmentType === 1;
            const lineName = toText(primaryItem?.lineName) || toText(primaryItem?.segmentName);
            const kind: RouteLegKind = isWalk
                ? 'walk'
                : segmentType === 3 || SUBWAY_PATTERN.test(lineName)
                  ? 'subway'
                  : 'bus';

            const leg = createLeg(legs.length, kind, isWalk ? '' : lineName);
            leg.lineName = isWalk ? '' : lineName;
            leg.from = parseTiandituStation(segment?.stationStart);
            leg.to = parseTiandituStation(segment?.stationEnd);
            const legFrom =
                leg.from?.coord ||
                (legs.length === 0 ? start : legs[legs.length - 1]?.coords?.slice(-1)[0] || start);
            const legTo = leg.to?.coord || end;
            leg.coords = orientRouteCoords(coords, legFrom, legTo);

            // 环线方向异常时上游会返回负 segmentDistance / 负 segmentTime，必须非负消毒后再汇总与排序
            const rawDistance = toNumber(primaryItem?.segmentDistance);
            leg.distance = rawDistance > 0 ? rawDistance : polylineLengthMeters(leg.coords);
            leg.duration =
                (segmentSeconds > 0 ? segmentSeconds : estimateTransitDurationSeconds(kind, leg.distance)) +
                pendingExtraSeconds;
            pendingExtraSeconds = 0;
            leg.stops = [leg.from, leg.to].filter((stop): stop is RouteStop => stop !== null);
            legs.push(leg);

            const step = createStep(leg.index, kind);
            step.lineName = leg.lineName;
            step.distance = leg.distance;
            step.duration = leg.duration;
            step.coords = leg.coords;
            step.fromName = leg.from?.name || '';
            step.toName = leg.to?.name || '';
            const stationCount = toNumber(primaryItem?.segmentStationCount);
            // segmentStationCount 为乘坐站间数（如天安门东→建国门=3），与高德 viaStops.length 对齐为中间站数
            step.stopCount = !isWalk && stationCount > 1 ? Math.round(stationCount) - 1 : 0;
            steps.push(step);
        }

        if (pendingExtraSeconds > 0 && legs.length) {
            const lastLeg = legs[legs.length - 1];
            lastLeg.duration += pendingExtraSeconds;
            const lastStep = [...steps].reverse().find((step) => step.legIndex === lastLeg.index);
            if (lastStep) lastStep.duration += pendingExtraSeconds;
        }

        if (hasMissingTransitGeometry) {
            droppedMissingTransitGeometry = true;
            return;
        }
        if (!legs.length) return;
        legs[0].coords = snapRouteEndpoints(legs[0].coords, start, legs[0].coords[legs[0].coords.length - 1]);
        const lastLeg = legs[legs.length - 1];
        lastLeg.coords = snapRouteEndpoints(
            lastLeg.coords,
            lastLeg.coords[0],
            end,
        );
        // 首腿起点吸附若改变了数组引用，同步该腿步骤几何
        steps.forEach((step) => {
            const leg = legs[step.legIndex];
            if (leg) step.coords = leg.coords;
        });

        const plan: RoutePlan = {
            id: `tianditu-transit-${lineIndex}`,
            mode: 'transit',
            provider: 'tianditu',
            distance: legs.reduce((sum, leg) => sum + leg.distance, 0),
            duration: legs.reduce((sum, leg) => sum + leg.duration, 0),
            summary: '',
            // 该方案所属的 lineType 位掩码（面板据此渲染「较快捷 / 少换乘 / 少步行 / 不坐地铁」）
            tiandituLineType: lineType,
            cost: null,
            tolls: null,
            trafficLights: null,
            taxiCost: null,
            legs: [],
            steps: [],
            traffic: [],
            coords: [],
            start: { name: '', coord: start },
            end: { name: '', coord: end },
        };
        plans.push(finalizePlan(plan, legs, steps));
    });

    if (!plans.length) {
        throw new Error(
            droppedMissingTransitGeometry
                ? '天地图公交未返回可绘制的真实线路几何'
                : '天地图未找到可用公交方案',
        );
    }

    // 多类型（linetype 位掩码）会返回多组 × 最多 5 条：按耗时升序并限制条数，避免方案卡片淹没面板
    plans.sort((a, b) => a.duration - b.duration || a.distance - b.distance);
    return plans.slice(0, TIANDITU_MAX_PLANS);
}

/**
 * 天地图路径规划（降级）。
 * @throws {TiandituUnsupportedModeError} 骑行模式（天地图无接口）
 */
export async function requestTiandituDirection(
    request: RoutePlanRequest,
): Promise<RoutePlan[]> {
    const token = toText(request.tiandituTk);
    if (!token) {
        throw new Error('缺少天地图 Token');
    }

    switch (request.mode) {
        case 'drive':
            return requestTiandituDrive(request, 'drive');
        case 'walk':
            return requestTiandituDrive(request, 'walk');
        case 'transit':
            return requestTiandituTransit(request);
        case 'ride':
            throw new TiandituUnsupportedModeError('ride');
        default:
            throw new TiandituUnsupportedModeError(String(request.mode));
    }
}
