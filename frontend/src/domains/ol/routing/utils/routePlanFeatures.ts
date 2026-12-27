/**
 * 路线规划业务要素构建（OpenLayers）。
 *
 * 输出干净的业务 Point / LineString 要素（稳定 ID + 业务属性 `routeRole`、`legKind`、`trafficLevel`、
 * `labelText` 等）并写入 `busRouteSource`；符号与标注统一交给 `StyleDocument`
 * （`@common/portrayal/routeDocument` 的默认覆写模板）经统一表达管线编译。
 * 要素在数组中的顺序即地图叠放顺序（线 → 路况 → 箭头 → 途经点 → 上下车站 → 起终点）。
 * 方向箭头以 `route-arrow-*` 点要素落在折线上，朝向通过 `arrowRotations`（featureId → 顺时针自北向角度）
 * 写入 `StyleDocument.featureOverrides`，保证从起点指向终点。
 */

import Feature from 'ol/Feature';
import LineString from 'ol/geom/LineString';
import Point from 'ol/geom/Point';
import { fromLonLat } from 'ol/proj';
import {
    createEmpty,
    extend as extendExtent,
    getHeight as getExtentHeight,
    getWidth as getExtentWidth,
    isEmpty as isExtentEmpty,
} from 'ol/extent';
import { ROUTE_ARROW_FEATURE_PREFIX } from '@common/portrayal';
import type { RouteCoord, RouteLegKind, RoutePlan, RouteStop } from '../model/routePlan';

export interface RoutePlanStepGeometry {
    index: number;
    /** EPSG:3857 投影坐标串 */
    coords: number[][];
}

export interface RoutePlanRenderData {
    features: Feature[];
    fitExtent: number[];
    featureCount: number;
    hasGeometry: boolean;
    /** featureId → 顺时针自北向角度（度），供 StyleDocument.featureOverrides 使用 */
    arrowRotations: Record<string, number>;
    /** 步骤级定位/悬停高亮用的几何（不进入路线业务要素集） */
    stepGeometries: RoutePlanStepGeometry[];
}

/** 站点标注合并项：同一坐标上的上/下车站合并为一个标记 */
interface StopMarker {
    coord: number[];
    board: boolean;
    alight: boolean;
    names: Set<string>;
    legKind: RouteLegKind;
}

function toMapCoord(coord: RouteCoord): number[] {
    return fromLonLat([coord[0], coord[1]]);
}

/** 仅机动直行方式绘制方向箭头（公交/地铁/铁路沿线已有线路名标注，步行短段不加箭头以免拥挤） */
const ARROW_LEG_KINDS = new Set<RouteLegKind>(['drive', 'ride']);

/**
 * 沿折线均匀采样方向箭头位置与朝向（纯函数，便于单测）。
 *
 * @param projected 地图投影坐标串（EPSG:3857，顺序须为起点 → 终点）
 * @param spacingMap 期望相邻箭头的间距（地图单位），由调用方按当前视图分辨率换算为像素间距
 * @returns 位置 `[x, y]` 与顺时针自北向角 `angleDeg`（东 = 90，南 = ±180，西 = -90，北 = 0）
 */
export function sampleRouteArrows(
    projected: number[][],
    spacingMap: number,
): Array<{ x: number; y: number; angleDeg: number }> {
    if (!Array.isArray(projected) || projected.length < 2 || !(spacingMap > 0)) return [];
    const cum: number[] = [0];
    for (let i = 1; i < projected.length; i++) {
        const dx = projected[i][0] - projected[i - 1][0];
        const dy = projected[i][1] - projected[i - 1][1];
        cum.push(cum[i - 1] + Math.hypot(dx, dy));
    }
    const total = cum[cum.length - 1];
    if (total <= 0) return [];

    const pointAt = (s: number): number[] => {
        const target = Math.max(0, Math.min(total, s));
        for (let i = 1; i < cum.length; i++) {
            if (target <= cum[i] || i === cum.length - 1) {
                const span = cum[i] - cum[i - 1];
                const t = span > 0 ? (target - cum[i - 1]) / span : 0;
                const p0 = projected[i - 1];
                const p1 = projected[i];
                return [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
            }
        }
        return projected[projected.length - 1];
    };

    const k = Math.max(1, Math.min(16, Math.floor(total / spacingMap)));
    const margin = total < spacingMap * 1.5 ? total * 0.25 : spacingMap * 0.5;
    const span = Math.max(0, total - 2 * margin);
    const window = Math.min(spacingMap * 0.15, total * 0.05) || total * 0.02;

    const result: Array<{ x: number; y: number; angleDeg: number }> = [];
    for (let j = 0; j < k; j++) {
        const s = margin + (span * (j + 0.5)) / k;
        const p = pointAt(s);
        const before = pointAt(s - window);
        const after = pointAt(s + window);
        const dx = after[0] - before[0];
        const dy = after[1] - before[1];
        if (Math.hypot(dx, dy) < 1e-6) continue;
        const deg = (Math.atan2(dx, dy) * 180) / Math.PI;
        result.push({ x: p[0], y: p[1], angleDeg: Math.round(deg / 2) * 2 });
    }
    return result;
}

function coordKey(coord: number[]): string {
    return `${coord[0].toFixed(3)},${coord[1].toFixed(3)}`;
}

function addStopMarker(
    markers: Map<string, StopMarker>,
    stop: RouteStop | null,
    role: 'board' | 'alight',
    legKind: RouteLegKind,
): void {
    if (!stop) return;
    const coord = toMapCoord(stop.coord);
    const key = coordKey(coord);
    const name = String(stop.name || '').trim();
    const existing = markers.get(key);
    if (!existing) {
        markers.set(key, {
            coord,
            board: role === 'board',
            alight: role === 'alight',
            names: name ? new Set([name]) : new Set(),
            legKind,
        });
        return;
    }
    if (role === 'board') existing.board = true;
    else existing.alight = true;
    if (name) existing.names.add(name);
}

function stopRoleOf(marker: StopMarker): 'board' | 'alight' | 'transfer' {
    if (marker.board && marker.alight) return 'transfer';
    return marker.board ? 'board' : 'alight';
}

/**
 * 由 `RoutePlan` 构建 OpenLayers 业务要素与视口范围（不含私有样式，样式由统一符号系统解析）。
 */
export function buildRoutePlanRenderData(
    plan: RoutePlan,
    options: { resolution?: number; mapSize?: number[] } = {},
): RoutePlanRenderData {
    const legFeatures: Feature[] = [];
    const trafficFeatures: Feature[] = [];
    const arrowFeatures: Feature[] = [];
    const viaFeatures: Feature[] = [];
    const stopFeatures: Feature[] = [];
    const endpointFeatures: Feature[] = [];
    const arrowRotations: Record<string, number> = {};
    const stepGeometries: RoutePlanStepGeometry[] = [];
    const fitExtent = createEmpty();
    let hasGeometry = false;
    const arrowLegs: Array<{ legIndex: number; legKind: RouteLegKind; projected: number[][] }> = [];

    const extendTo = (coord: number[]) => {
        extendExtent(fitExtent, [coord[0], coord[1], coord[0], coord[1]]);
        hasGeometry = true;
    };

    const toLineFeature = (id: string, coords: RouteCoord[], properties: Record<string, unknown>) => {
        if (!Array.isArray(coords) || coords.length < 2) return null;
        const projected = coords.map(toMapCoord);
        projected.forEach(extendTo);
        const feature = new Feature({ geometry: new LineString(projected), ...properties });
        feature.setId(id);
        return feature;
    };

    const toPointFeature = (id: string, projected: number[], properties: Record<string, unknown>) => {
        extendTo(projected);
        const feature = new Feature({ geometry: new Point(projected), ...properties });
        feature.setId(id);
        return feature;
    };

    // 1. 分方式线（外衬由统一 StyleDocument 的 casingWidth 自动生成，不再建重复 casing 要素）
    const LINE_KINDS = new Set<RouteLegKind>(['bus', 'subway', 'railway']);
    for (const leg of plan.legs) {
        const lineLabel = LINE_KINDS.has(leg.kind)
            ? String(leg.displayLabel || leg.lineName || leg.name || '').trim()
            : '';
        const lineFeature = toLineFeature(`route-leg-${leg.index}`, leg.coords, {
            routeRole: 'leg',
            legIndex: leg.index,
            legKind: leg.kind,
            name: String(leg.name || leg.lineName || '').trim(),
            labelText: lineLabel,
            distance: Math.round(Number(leg.distance) || 0),
            duration: Math.round(Number(leg.duration) || 0),
            approximate: !!leg.approximate,
        });
        if (lineFeature) legFeatures.push(lineFeature);

        // 方向箭头：复用已投影折线坐标，待 fitExtent 完整后再按目标分辨率均匀采样
        if (lineFeature && (ARROW_LEG_KINDS.has(leg.kind) || (plan.mode === 'walk' && leg.kind === 'walk')) && leg.coords.length >= 2) {
            arrowLegs.push({
                legIndex: leg.index,
                legKind: leg.kind,
                projected: (lineFeature.getGeometry() as LineString).getCoordinates(),
            });
        }
    }

    let resolution = 1200;
    const rawRes = Number(options.resolution);
    if (Number.isFinite(rawRes) && rawRes > 0) {
        resolution = rawRes;
    } else if (!isExtentEmpty(fitExtent)) {
        const usableW = Math.max(240, (Number(options.mapSize?.[0]) || 1200) - 160);
        const usableH = Math.max(240, (Number(options.mapSize?.[1]) || 720) - 160);
        const spanW = Math.max(1, getExtentWidth(fitExtent)) / 0.72;
        const spanH = Math.max(1, getExtentHeight(fitExtent)) / 0.72;
        resolution = Math.max(spanW / usableW, spanH / usableH, 0.5);
    }
    const arrowSpacingMap = 115 * resolution;
    for (const item of arrowLegs) {
        sampleRouteArrows(item.projected, arrowSpacingMap).forEach((arrow, index) => {
            const id = `${ROUTE_ARROW_FEATURE_PREFIX}${item.legIndex}-${index}`;
            arrowFeatures.push(
                toPointFeature(id, [arrow.x, arrow.y], {
                    routeRole: 'arrow',
                    legKind: item.legKind,
                    legIndex: item.legIndex,
                    labelText: '',
                }),
            );
            arrowRotations[id] = arrow.angleDeg;
        });
    }

    // 2. 驾车路况色带（叠在驾车主线之上，仅高德提供）
    (plan.traffic || []).forEach((segment, index) => {
        const feature = toLineFeature(`route-traffic-${index}`, segment.coords, {
            routeRole: 'traffic',
            trafficLevel: segment.level,
            legKind: 'drive',
            name: '',
            labelText: '',
            distance: Math.round(Number(segment.distance) || 0),
        });
        if (feature) trafficFeatures.push(feature);
    });

    // 3. 站点：先途经小点、再上下车站，避免换乘站被途经点盖住
    const stopMarkers = new Map<string, StopMarker>();
    for (const leg of plan.legs) {
        if (!leg.stops.length) continue;
        addStopMarker(stopMarkers, leg.from, 'board', leg.kind);
        addStopMarker(stopMarkers, leg.to, 'alight', leg.kind);
        leg.stops.slice(1, -1).forEach((stop, index) => {
            const projected = toMapCoord(stop.coord);
            viaFeatures.push(
                toPointFeature(`route-via-${leg.index}-${index}`, projected, {
                    routeRole: 'via',
                    legKind: leg.kind,
                    name: String(stop.name || '').trim(),
                    labelText: '',
                }),
            );
        });
    }
    Array.from(stopMarkers.values()).forEach((marker, index) => {
        const stationName = Array.from(marker.names).join(' / ');
        stopFeatures.push(
            toPointFeature(`route-stop-${index}`, marker.coord, {
                routeRole: 'stop',
                stopRole: stopRoleOf(marker),
                legKind: marker.legKind,
                name: stationName,
                labelText: stationName,
            }),
        );
    });

    // 3b. 用户指定的驾车途经点（leg.waypoints）：用站点样式 + 名称标注区分于普通中间站小点
    let waypointSeq = 0;
    for (const leg of plan.legs) {
        for (const wp of leg.waypoints || []) {
            if (!wp || !Array.isArray(wp.coord)) continue;
            const label = String(wp.name || '').trim();
            stopFeatures.push(
                toPointFeature(`route-waypoint-${leg.index}-${waypointSeq++}`, toMapCoord(wp.coord), {
                    routeRole: 'stop',
                    stopRole: 'waypoint',
                    legKind: leg.kind,
                    name: label,
                    labelText: label,
                }),
            );
        }
    }

    // 4. 步骤几何只供定位/悬停高亮，不写入路线业务要素集
    for (const step of plan.steps || []) {
        if (!Array.isArray(step.coords) || step.coords.length < 2) continue;
        stepGeometries.push({ index: Number(step.index), coords: step.coords.map(toMapCoord) });
    }

    // 5. 起终点标记
    const startBadge = String(plan.start.badge || '起').trim();
    const endBadge = String(plan.end.badge || '终').trim();
    const startName = String(plan.start.name || '').trim();
    const endName = String(plan.end.name || '').trim();
    endpointFeatures.push(
        toPointFeature('route-start', toMapCoord(plan.start.coord), {
            routeRole: 'start',
            name: startName,
            badge: startBadge,
            labelText: [startBadge, startName].filter(Boolean).join(' '),
        }),
        toPointFeature('route-end', toMapCoord(plan.end.coord), {
            routeRole: 'end',
            name: endName,
            badge: endBadge,
            labelText: [endBadge, endName].filter(Boolean).join(' '),
        }),
    );

    const features = [
        ...legFeatures,
        ...trafficFeatures,
        ...arrowFeatures,
        ...viaFeatures,
        ...stopFeatures,
        ...endpointFeatures,
    ];

    return {
        features,
        fitExtent,
        featureCount: features.length,
        hasGeometry,
        arrowRotations,
        stepGeometries,
    };
}

/**
 * 按目标屏幕覆盖率（`targetCoverage`）+ 缓冲（`bufferRatio` / `minBufferMeters` / `maxBufferMeters`）
 * 计算目标范围并 `view.fit`，缩放钳制在 `[minZoom, maxZoom]`。路线级与步骤级缩放共用。
 */
export function fitExtentToCoverage(
    map: any,
    extent: any,
    {
        targetCoverage = 0.9,
        bufferRatio = 0.12,
        minBufferMeters = 80,
        maxBufferMeters = 1200,
        padding = [72, 72, 72, 72],
        duration = 700,
        minZoom = 6,
        maxZoom = 19,
    }: Record<string, any> = {},
) {
    if (!map || !extent || isExtentEmpty(extent)) return;

    const view = map.getView();
    const size = map.getSize();
    if (!view || !size || !size[0] || !size[1]) return;

    const leftPad = Number(padding?.[3] ?? 0);
    const rightPad = Number(padding?.[1] ?? 0);
    const topPad = Number(padding?.[0] ?? 0);
    const bottomPad = Number(padding?.[2] ?? 0);
    const usableWidthPx = Math.max(1, size[0] - leftPad - rightPad);
    const usableHeightPx = Math.max(1, size[1] - topPad - bottomPad);

    const minCoverage = 0.55;
    const maxCoverage = 0.95;
    const coverage = Math.max(minCoverage, Math.min(maxCoverage, Number(targetCoverage) || 0.8));

    let width = getExtentWidth(extent);
    let height = getExtentHeight(extent);

    if (width < 1) width = 1;
    if (height < 1) height = 1;

    const span = Math.max(width, height);
    const centerX = (extent[0] + extent[2]) / 2;
    const centerY = (extent[1] + extent[3]) / 2;

    const bufferMeters = Math.max(minBufferMeters, Math.min(maxBufferMeters, span * bufferRatio));
    const targetWidthByCoverage = width / coverage;
    const targetHeightByCoverage = height / coverage;
    const finalWidth = Math.max(targetWidthByCoverage, width + bufferMeters * 2);
    const finalHeight = Math.max(targetHeightByCoverage, height + bufferMeters * 2);

    const targetExtent = [
        centerX - finalWidth / 2,
        centerY - finalHeight / 2,
        centerX + finalWidth / 2,
        centerY + finalHeight / 2,
    ];

    const resolution = view.getResolutionForExtent(targetExtent, [usableWidthPx, usableHeightPx]);
    const zoomFromResolution = view.getZoomForResolution(resolution);
    const safeZoom = Number.isFinite(zoomFromResolution)
        ? Math.max(minZoom, Math.min(maxZoom, zoomFromResolution))
        : maxZoom;

    view.fit(targetExtent, {
        padding,
        duration,
        zoom: safeZoom,
        maxZoom,
        minZoom,
        nearest: true,
    });
}
