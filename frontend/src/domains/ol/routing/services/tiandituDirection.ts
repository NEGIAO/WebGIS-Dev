/**
 * 天地图路径规划服务（降级数据源，浏览器直连）。
 *
 * 官方 Web 服务只有两类路径规划（lbs.tianditu.gov.cn/server/drive.html、bus.html）：
 * - 驾车规划 `api.tianditu.gov.cn/drive`（XML）：style 0 最快 / 1 最短 / 2 躲避拥堵 / **3 步行**
 * - 公交规划 `api.tianditu.gov.cn/transit`（JSON）：linetype 0..5
 * **没有骑行接口**：骑行模式调用本服务会显式抛错，由上层提示用户，禁止静默降级为其它方式。
 *
 * 天地图使用 WGS-84，无需坐标转换。
 */

import { parseDriveRouteXml } from '@ol/routing/utils/driveXmlParser';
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

/** 高德驾车 strategy → 天地图 style（0 最快 / 1 最短 / 2 躲避拥堵） */
const DRIVE_STYLE_BY_STRATEGY: Record<number, string> = {
    0: '0',
    2: '1',
    4: '2',
};

/** 高德公交 strategy → 天地图 linetype（1 较快捷 / 2 少换乘 / 3 少步行 / 4 不乘地铁） */
const TRANSIT_LINETYPE_BY_STRATEGY: Record<number, string> = {
    0: '1',
    2: '2',
    3: '3',
    5: '4',
};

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
    const { start, end, strategy, signal, tiandituTk } = request;
    const style = kind === 'walk' ? '3' : DRIVE_STYLE_BY_STRATEGY[Number(strategy)] || '0';

    const response = await fetchTianditu(
        'drive',
        {
            orig: `${start[0].toFixed(6)},${start[1].toFixed(6)}`,
            dest: `${end[0].toFixed(6)},${end[1].toFixed(6)}`,
            style,
        },
        toText(tiandituTk),
        signal,
    );

    const parsed = parseDriveRouteXml(await response.text());
    const leg = createLeg(0, kind, '');
    const rawLine = parseTiandituLinePoint(parsed.routeLatLon);
    leg.distance = toNumber(parsed.distanceKm) * 1000;
    leg.duration = toNumber(parsed.durationSec);
    if (rawLine.length < 2) {
        leg.coords = [
            [start[0], start[1]],
            [end[0], end[1]],
        ];
        leg.approximate = true;
    } else {
        leg.coords = snapRouteEndpoints(orientRouteCoords(rawLine, start, end), start, end);
    }

    let prevAnchor: RouteCoord = [start[0], start[1]];
    const steps: RouteStep[] = parsed.segments
        .filter((segment) => toText(segment.guide))
        .map((segment) => {
            const step = createStep(0, kind);
            step.instruction = toText(segment.guide);
            step.distance = toNumber(segment.streetDistanceMeter);
            const rawCoords = parseTiandituLinePoint(segment.streetLatLon);
            step.coords = rawCoords.length
                ? orientRouteCoords(rawCoords, prevAnchor, end)
                : [];
            if (step.coords.length) {
                prevAnchor = step.coords[step.coords.length - 1];
            }
            return step;
        });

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

/** 公交（linetype 0..5） */
async function requestTiandituTransit(request: RoutePlanRequest): Promise<RoutePlan[]> {
    const { start, end, strategy, signal, tiandituTk } = request;
    const response = await fetchTianditu(
        'transit',
        {
            startposition: `${start[0].toFixed(6)},${start[1].toFixed(6)}`,
            endposition: `${end[0].toFixed(6)},${end[1].toFixed(6)}`,
            linetype: TRANSIT_LINETYPE_BY_STRATEGY[Number(strategy)] || '1',
        },
        toText(tiandituTk),
        signal,
    );

    const data: any = await response.json();
    if (toNumber(data?.resultCode) !== 0 && !Array.isArray(data?.results)) {
        throw new Error(toText(data?.msg) || toText(data?.message) || '天地图公交规划失败');
    }

    const groups = Array.isArray(data?.results) ? data.results : [];
    const lines: any[] = [];
    for (const group of groups) {
        for (const line of Array.isArray(group?.lines) ? group.lines : []) lines.push(line);
    }

    const plans: RoutePlan[] = [];
    lines.forEach((line, lineIndex) => {
        const segments = Array.isArray(line?.segments) ? line.segments : [];
        const legs: RouteLeg[] = [];
        const steps: RouteStep[] = [];

        for (const segment of segments) {
            const lineItems = Array.isArray(segment?.segmentLine)
                ? segment.segmentLine
                : segment?.segmentLine
                  ? [{ linePoint: toText(segment.segmentLine) }]
                  : [];
            const coords: RouteCoord[] = [];
            let distance = 0;
            let duration = 0;
            for (const item of lineItems) {
                coords.push(...parseTiandituLinePoint(item?.linePoint));
                distance += toNumber(item?.segmentDistance);
                duration += toNumber(item?.segmentTime);
            }
            if (coords.length < 2) continue;

            const isWalk = toNumber(segment?.segmentType) === 1;
            const lineName = toText(lineItems[0]?.lineName);
            const kind: RouteLegKind = isWalk
                ? 'walk'
                : SUBWAY_PATTERN.test(lineName)
                  ? 'subway'
                  : 'bus';

            const leg = createLeg(legs.length, kind, isWalk ? '' : lineName);
            leg.lineName = isWalk ? '' : lineName;
            leg.from = parseTiandituStation(segment?.stationStart);
            leg.to = parseTiandituStation(segment?.stationEnd);
            const legFrom = leg.from?.coord || (leg.index === 0 ? start : legs[leg.index - 1]?.coords?.slice(-1)[0] || start);
            const legTo = leg.to?.coord || end;
            leg.coords = orientRouteCoords(coords, legFrom, legTo);
            leg.distance = distance;
            leg.duration = duration;
            leg.stops = [leg.from, leg.to].filter((stop): stop is RouteStop => stop !== null);
            legs.push(leg);

            const step = createStep(leg.index, kind);
            step.lineName = leg.lineName;
            step.distance = distance;
            step.duration = duration;
            step.coords = leg.coords;
            step.fromName = leg.from?.name || '';
            step.toName = leg.to?.name || '';
            steps.push(step);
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

    return plans;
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
