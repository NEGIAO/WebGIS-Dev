/**
 * cesiumRoutePlan.ts — Cesium 路线规划的结构类型与业务实体描述构建（纯函数）。
 *
 * 与 `@ol/routing/model/routePlan` 一一对应，但域边界禁止 import @ol，故在 Cesium 域内本地声明。
 * 样式统一由 `StyleDocument`（`@common/portrayal/routeDocument`）经 `cesiumPresentationBridge`
 * 和 `applyCesiumEntityPresentation` 编译；这里只产出带业务属性 `properties` 的业务实体描述，
 * 不预烘焙颜色、材质、站名标签或箭头贴图。
 */

import { ROUTE_ARROW_FEATURE_PREFIX } from '@common/portrayal';

// ────────────────────────── 结构类型 ──────────────────────────

export type RouteCoord = [number, number];
export type RouteLegKind = 'drive' | 'walk' | 'ride' | 'bus' | 'subway' | 'railway';
export type RouteTrafficLevel = 'unknown' | 'smooth' | 'slow' | 'congested' | 'severe';

export interface RouteStop {
    name: string;
    coord: RouteCoord;
    badge?: string;
}

export interface RouteLeg {
    index: number;
    kind: RouteLegKind;
    name: string;
    lineName: string;
    displayLabel?: string;
    distance: number;
    duration: number;
    coords: RouteCoord[];
    from: RouteStop | null;
    to: RouteStop | null;
    stops: RouteStop[];
    approximate: boolean;
    waypoints?: RouteStop[];
}

export interface RouteStep {
    index: number;
    kind: RouteLegKind;
    coords: RouteCoord[];
}

export interface RouteTrafficSegment {
    level: RouteTrafficLevel;
    distance?: number;
    coords: RouteCoord[];
}

export interface RoutePlan {
    mode: string;
    distance: number;
    duration: number;
    legs: RouteLeg[];
    steps: RouteStep[];
    traffic: RouteTrafficSegment[];
    start: RouteStop;
    end: RouteStop;
    displayName?: string;
}

export interface RouteOverlayEndpoint {
    coord: RouteCoord;
    name: string;
    badge: string;
}

export interface RouteOverlaysState {
    start?: RouteOverlayEndpoint | null;
    end?: RouteOverlayEndpoint | null;
    waypoints: Array<{ coord: RouteCoord; label: string; index: number }>;
    avoidPolygons: Array<{ ring: RouteCoord[]; label: string; index: number }>;
    avoidDraft: RouteCoord[];
}

/** 业务实体描述（交给 useCesiumRouteRendering 转成 Cesium Entity 后由统一编译器渲染） */
export interface CesiumRouteEntitySpec {
    id: string;
    kind: 'line' | 'point' | 'polygon';
    /** 经纬度坐标串（point 为单元素数组） */
    coords: RouteCoord[];
    /** 贴地折线 zIndex：主线 0，路况叠加 1 */
    zIndex?: number;
    properties: Record<string, string | number | boolean>;
}

/**
 * 纯函数：将路线输入叠加层快照（起终点/途经点/避让区域/草稿）转换为 Cesium 业务实体描述，
 * 由统一符号系统（`createRouteStyleDocument` + `applyCesiumEntityPresentation`）编译。
 */
export function buildCesiumOverlayEntitySpecs(
    state: RouteOverlaysState | null | undefined,
): CesiumRouteEntitySpec[] {
    if (!state) return [];
    const specs: CesiumRouteEntitySpec[] = [];
    const pushEndpoint = (
        id: string,
        role: 'start' | 'end',
        ep: RouteOverlayEndpoint | null | undefined,
    ) => {
        if (!ep || !isValidCoord(ep.coord)) return;
        const badge = String(ep.badge || '').trim();
        const name = String(ep.name || '').trim();
        specs.push({
            id,
            kind: 'point',
            coords: [ep.coord],
            properties: {
                routeRole: role,
                name,
                badge,
                labelText: [badge, name].filter(Boolean).join(' '),
            },
        });
    };
    pushEndpoint('route-overlay-start', 'start', state.start);
    pushEndpoint('route-overlay-end', 'end', state.end);

    for (const item of state.avoidPolygons || []) {
        const validRing = (item.ring || []).filter(isValidCoord);
        if (validRing.length < 3) continue;
        const label = String(item.label || '').trim();
        specs.push({
            id: `route-overlay-avoid-${item.index}`,
            kind: 'polygon',
            coords: validRing,
            properties: { routeRole: 'avoid-polygon', name: label, labelText: label },
        });
    }

    const draft = (state.avoidDraft || []).filter(isValidCoord);
    if (draft.length >= 3) {
        specs.push({
            id: 'route-overlay-avoid-draft',
            kind: 'polygon',
            coords: draft,
            properties: { routeRole: 'avoid-draft', labelText: '' },
        });
    } else if (draft.length === 2) {
        specs.push({
            id: 'route-overlay-avoid-draft',
            kind: 'line',
            coords: draft,
            properties: { routeRole: 'avoid-draft', labelText: '' },
        });
    }

    draft.forEach((coord, idx) => {
        specs.push({
            id: `route-overlay-avoid-draft-vertex-${idx}`,
            kind: 'point',
            coords: [coord],
            properties: { routeRole: 'avoid-draft-vertex', labelText: String(idx + 1) },
        });
    });

    for (const wp of state.waypoints || []) {
        if (!isValidCoord(wp.coord)) continue;
        const label = String(wp.label || '').trim();
        specs.push({
            id: `route-overlay-waypoint-${wp.index}`,
            kind: 'point',
            coords: [wp.coord],
            properties: { routeRole: 'stop', stopRole: 'waypoint', name: label, labelText: label },
        });
    }
    return specs;
}

export interface CesiumRouteEntityBuildResult {
    items: CesiumRouteEntitySpec[];
    arrowRotations: Record<string, number>;
}

// ────────────────────────── 纯函数 ──────────────────────────

export function routeError(code: string, message: string): Error {
    const error = new Error(message);
    (error as any).code = code;
    return error;
}

export function isValidCoord(coord: unknown): coord is RouteCoord {
    return (
        Array.isArray(coord) &&
        coord.length >= 2 &&
        Number.isFinite(coord[0]) &&
        Number.isFinite(coord[1]) &&
        Math.abs(coord[0]) <= 180 &&
        Math.abs(coord[1]) <= 90
    );
}

const DEG_TO_RAD = Math.PI / 180;
const LINE_LABEL_KINDS = new Set<RouteLegKind>(['bus', 'subway', 'railway']);
const ARROW_LEG_KINDS = new Set<RouteLegKind>(['drive', 'ride']);

function haversineKm(a: RouteCoord, b: RouteCoord): number {
    const dLat = (b[1] - a[1]) * DEG_TO_RAD;
    const dLng = (b[0] - a[0]) * DEG_TO_RAD;
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 纯函数：按经纬度折线的局部平面弧长插值位置与航向角（顺时针自北向度数：0=北，90=东，180=南，-90=西）。
 * 跳过零长度退化段，与 `sampleLegArrowBearings` 的方位角定义保持一致。
 */
export function interpolateCesiumStepCoord(
    coords: RouteCoord[],
    progress: number,
): { coord: RouteCoord; headingDeg: number } {
    const valid = (Array.isArray(coords) ? coords : []).filter(isValidCoord);
    if (!valid.length) return { coord: [0, 0], headingDeg: 0 };
    if (valid.length === 1) return { coord: [valid[0][0], valid[0][1]], headingDeg: 0 };

    const headingBetween = (a: RouteCoord, b: RouteCoord): number | null => {
        const midLat = ((a[1] + b[1]) / 2) * DEG_TO_RAD;
        const dx = (b[0] - a[0]) * Math.cos(midLat);
        const dy = b[1] - a[1];
        if (Math.hypot(dx, dy) < 1e-9) return null;
        return (Math.atan2(dx, dy) * 180) / Math.PI;
    };

    const cum: number[] = [0];
    for (let i = 1; i < valid.length; i++) {
        const midLat = ((valid[i - 1][1] + valid[i][1]) / 2) * DEG_TO_RAD;
        const dx = (valid[i][0] - valid[i - 1][0]) * Math.cos(midLat);
        const dy = valid[i][1] - valid[i - 1][1];
        cum.push(cum[i - 1] + Math.hypot(dx, dy));
    }

    const total = cum[cum.length - 1];
    if (total <= 1e-12) {
        return { coord: [valid[0][0], valid[0][1]], headingDeg: 0 };
    }

    const fallbackHeading = (preferredIdx: number): number => {
        for (let i = preferredIdx; i < valid.length; i++) {
            const h = headingBetween(valid[i - 1], valid[i]);
            if (h !== null) return h;
        }
        for (let i = preferredIdx - 1; i >= 1; i--) {
            const h = headingBetween(valid[i - 1], valid[i]);
            if (h !== null) return h;
        }
        return 0;
    };

    const t = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    if (t <= 0) {
        return { coord: [valid[0][0], valid[0][1]], headingDeg: fallbackHeading(1) };
    }
    const last = valid[valid.length - 1];
    if (t >= 1) {
        return { coord: [last[0], last[1]], headingDeg: fallbackHeading(valid.length - 1) };
    }

    const target = total * t;
    for (let i = 1; i < cum.length; i++) {
        if (target <= cum[i] || i === cum.length - 1) {
            const span = cum[i] - cum[i - 1];
            const ratio = span > 0 ? (target - cum[i - 1]) / span : 0;
            const p0 = valid[i - 1];
            const p1 = valid[i];
            const headingDeg = headingBetween(p0, p1) ?? fallbackHeading(i);
            return {
                coord: [p0[0] + (p1[0] - p0[0]) * ratio, p0[1] + (p1[1] - p0[1]) * ratio],
                headingDeg,
            };
        }
    }
    return { coord: [last[0], last[1]], headingDeg: fallbackHeading(valid.length - 1) };
}

export interface TourCursorTiming {
    leadInMs: number;
    moveDurationMs: number;
}

/** 平滑缓动曲线（正弦缓入缓出，输入输出均钳制于 [0, 1]）。 */
export function easeInOutSine(t: number): number {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
    return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

/**
 * 计算 Cesium 逐步演示图标的启动缓冲与移动时长：
 * 给相机飞入留一小段前导时间，随后在剩余停留时间内完成平滑巡航。
 */
export function computeCesiumTourTiming(flyDurationMs: number, dwellMs: number): TourCursorTiming {
    const leadInMs = Math.min(180, Math.max(60, Math.round((Number(flyDurationMs) || 700) * 0.18)));
    const moveDurationMs = Math.max(450, (Number(dwellMs) || 1800) - leadInMs - 100);
    return { leadInMs, moveDurationMs };
}

/** 计算给定流逝毫秒数下的原始进度、缓动进度与结束标记。 */
export function computeCesiumTourProgress(
    elapsedMs: number,
    timing: TourCursorTiming,
): { raw: number; eased: number; done: boolean } {
    const span = Math.max(1, Number(timing.moveDurationMs) || 1);
    const raw = Math.max(0, Math.min(1, (elapsedMs - timing.leadInMs) / span));
    return { raw, eased: easeInOutSine(raw), done: raw >= 1 };
}

/**
 * 沿折线均匀采样方向箭头位置与方位角（bearing 为顺时针自北向弧度，与 Cesium billboard.rotation 取负对应）。
 * @returns 有序数组（沿 coords 顺序，即起点 → 终点）
 */
export function sampleLegArrowBearings(coords: RouteCoord[]): Array<{ coord: RouteCoord; bearing: number }> {
    if (!Array.isArray(coords) || coords.length < 2) return [];
    const valid = coords.filter(isValidCoord);
    if (valid.length < 2) return [];

    const cumKm: number[] = [0];
    for (let i = 1; i < valid.length; i++) cumKm.push(cumKm[i - 1] + haversineKm(valid[i - 1], valid[i]));
    const totalKm = cumKm[cumKm.length - 1];
    if (totalKm < 0.08) return [];

    const atKm = (km: number): RouteCoord => {
        const target = Math.max(0, Math.min(totalKm, km));
        for (let i = 1; i < cumKm.length; i++) {
            if (target <= cumKm[i] || i === cumKm.length - 1) {
                const span = cumKm[i] - cumKm[i - 1];
                const t = span > 1e-6 ? (target - cumKm[i - 1]) / span : 0;
                const a = valid[i - 1];
                const b = valid[i];
                return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            }
        }
        return valid[valid.length - 1];
    };

    const count =
        totalKm < 0.3
            ? 1
            : totalKm < 1.0
              ? 3
              : Math.max(4, Math.min(12, Math.round(3 + Math.log2(totalKm) * 1.45)));
    const deltaKm = Math.min(totalKm * 0.04, Math.max(0.015, (totalKm / count) * 0.18));
    const result: Array<{ coord: RouteCoord; bearing: number }> = [];
    for (let j = 0; j < count; j++) {
        const f = 0.1 + (0.8 * (j + 0.5)) / count;
        const km = f * totalKm;
        const coord = atKm(km);
        const before = atKm(km - deltaKm);
        const after = atKm(km + deltaKm);
        const midLat = ((before[1] + after[1]) / 2) * DEG_TO_RAD;
        const dx = (after[0] - before[0]) * Math.cos(midLat);
        const dy = after[1] - before[1];
        if (Math.hypot(dx, dy) < 1e-9) continue;
        result.push({ coord, bearing: Math.atan2(dx, dy) });
    }
    return result;
}

/**
 * 由统一 `RoutePlan` 构建 Cesium 路线业务实体描述与箭头角度覆盖。
 * 箭头角度以「顺时针自北向度数」表示（与统一 `SymbolSpec.rotation` 单位一致），
 * 实体 ID 与二维业务要素 ID 规则保持一致，且均带 `route-arrow-` 前缀便于重绘替换。
 */
export function buildCesiumRouteEntitySpecs(plan: RoutePlan): CesiumRouteEntityBuildResult {
    const items: CesiumRouteEntitySpec[] = [];
    const arrowRotations: Record<string, number> = {};
    const legs = (Array.isArray(plan?.legs) ? plan.legs : []).filter(
        (leg) => Array.isArray(leg?.coords) && leg.coords.filter(isValidCoord).length >= 2,
    );

    for (const leg of legs) {
        const lineLabel = LINE_LABEL_KINDS.has(leg.kind)
            ? String(leg.displayLabel || leg.lineName || leg.name || '').trim()
            : '';
        items.push({
            id: `route-leg-${leg.index}`,
            kind: 'line',
            coords: leg.coords,
            zIndex: 0,
            properties: {
                routeRole: 'leg',
                legIndex: Number(leg.index) || 0,
                legKind: leg.kind,
                name: String(leg.name || leg.lineName || '').trim(),
                labelText: lineLabel,
                distance: Math.round(Number(leg.distance) || 0),
                duration: Math.round(Number(leg.duration) || 0),
            },
        });
    }

    (Array.isArray(plan?.traffic) ? plan.traffic : []).forEach((segment, index) => {
        if (!Array.isArray(segment?.coords) || segment.coords.filter(isValidCoord).length < 2) return;
        items.push({
            id: `route-traffic-${index}`,
            kind: 'line',
            coords: segment.coords,
            zIndex: 1,
            properties: {
                routeRole: 'traffic',
                trafficLevel: segment.level,
                legKind: 'drive',
                name: '',
                labelText: '',
                distance: Math.round(Number(segment.distance) || 0),
            },
        });
    });

    for (const leg of legs) {
        if (!ARROW_LEG_KINDS.has(leg.kind) && !(plan?.mode === 'walk' && leg.kind === 'walk')) continue;
        sampleLegArrowBearings(leg.coords).forEach((arrow, index) => {
            const id = `${ROUTE_ARROW_FEATURE_PREFIX}${leg.index}-${index}`;
            items.push({
                id,
                kind: 'point',
                coords: [arrow.coord],
                properties: {
                    routeRole: 'arrow',
                    legKind: leg.kind,
                    legIndex: Number(leg.index) || 0,
                    labelText: '',
                },
            });
            const deg = (arrow.bearing * 180) / Math.PI;
            arrowRotations[id] = Math.round(deg / 2) * 2;
        });
    }

    const stopMarkers = new Map<string, { coord: RouteCoord; board: boolean; alight: boolean; names: Set<string>; kind: RouteLegKind }>();
    const mergeStop = (stop: RouteStop | null, role: 'board' | 'alight', kind: RouteLegKind) => {
        if (!stop || !isValidCoord(stop.coord)) return;
        const key = `${stop.coord[0].toFixed(4)},${stop.coord[1].toFixed(4)}`;
        const name = String(stop.name || '').trim();
        const existing = stopMarkers.get(key);
        if (!existing) {
            stopMarkers.set(key, {
                coord: stop.coord,
                board: role === 'board',
                alight: role === 'alight',
                names: name ? new Set([name]) : new Set(),
                kind,
            });
            return;
        }
        if (role === 'board') existing.board = true;
        else existing.alight = true;
        if (name) existing.names.add(name);
    };

    for (const leg of legs) {
        if (!leg.stops?.length) continue;
        mergeStop(leg.from, 'board', leg.kind);
        mergeStop(leg.to, 'alight', leg.kind);
        leg.stops.slice(1, -1).forEach((stop, index) => {
            if (!isValidCoord(stop.coord)) return;
            items.push({
                id: `route-via-${leg.index}-${index}`,
                kind: 'point',
                coords: [stop.coord],
                properties: {
                    routeRole: 'via',
                    legKind: leg.kind,
                    name: String(stop.name || '').trim(),
                    labelText: '',
                },
            });
        });
    }

    let stopSeq = 0;
    stopMarkers.forEach((marker) => {
        const stationName = [...marker.names].join(' / ');
        items.push({
            id: `route-stop-${stopSeq++}`,
            kind: 'point',
            coords: [marker.coord],
            properties: {
                routeRole: 'stop',
                stopRole: marker.board && marker.alight ? 'transfer' : marker.board ? 'board' : 'alight',
                legKind: marker.kind,
                name: stationName,
                labelText: stationName,
            },
        });
    });

    for (const leg of legs) {
        for (const wp of leg.waypoints || []) {
            if (!wp || !isValidCoord(wp.coord)) continue;
            const label = String(wp.name || '').trim();
            items.push({
                id: `route-waypoint-${stopSeq++}`,
                kind: 'point',
                coords: [wp.coord],
                properties: {
                    routeRole: 'stop',
                    stopRole: 'waypoint',
                    legKind: leg.kind,
                    name: label,
                    labelText: label,
                },
            });
        }
    }

    if (isValidCoord(plan?.start?.coord)) {
        const badge = String(plan.start.badge || '起').trim();
        const name = String(plan.start.name || '').trim();
        items.push({
            id: 'route-start',
            kind: 'point',
            coords: [plan.start.coord],
            properties: {
                routeRole: 'start',
                name,
                badge,
                labelText: [badge, name].filter(Boolean).join(' '),
            },
        });
    }
    if (isValidCoord(plan?.end?.coord)) {
        const badge = String(plan.end.badge || '终').trim();
        const name = String(plan.end.name || '').trim();
        items.push({
            id: 'route-end',
            kind: 'point',
            coords: [plan.end.coord],
            properties: {
                routeRole: 'end',
                name,
                badge,
                labelText: [badge, name].filter(Boolean).join(' '),
            },
        });
    }

    return { items, arrowRotations };
}
