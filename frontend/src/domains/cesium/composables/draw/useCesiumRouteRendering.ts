/**
 * useCesiumRouteRendering.ts — Cesium 公交 / 驾车路线渲染器（引擎感知迁移 P2）
 *
 * 方案来源：Docs/TODO/archive/engine-aware-map-operations-migration-plan.md §3-P2
 *
 * 与 OL 侧 useRouteRendering 同签名的 8 个回调 + 选点 Promise，由 HomeView
 * 桥接函数按当前引擎注入 RoutePlannerPanel。天地图请求/解析在面板内（引擎无关），
 * 本模块只消费其结果载荷：
 * - 公交 route.segments[].segmentLine[].linePoint（分号/竖线分隔的经纬度串）
 * - 驾车 payload.routeLatLonStr + stepLinePoints[]
 * 坐标串解析为本模块自包含纯函数（与 ol/routing/utils/transitRouteBuilder.js
 * 的 normalize 语义一致；域边界禁止 import @ol，故本地实现）。
 *
 * 渲染：贴地折线（地面图元仅支持纯色材质，步行段以细线+低透明度区分，
 * 不做虚线——与 OL 虚线视觉存在已知差异，见日志遗留）；站点为 point+label。
 * 建档：cesiumLayersStore.registerDrawing({category:'route'}) → 「三维数据」分组。
 */

import { pickEarthPoint, cartesianToLngLat } from './scenePicker';
import { frameBoundingSphere } from '../camera/blenderFrameCamera';
// 透明度缩放与矢量类共用同一实现（快照原始色 × 系数，可反复调节不衰减）
import { applyEntityListOpacity } from '../dataImport/display/vectorColorScaling';
import {
    computeSafePointLabelOffset,
    createStyleDocument,
    forgePointSymbol,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    resolvePresentation,
} from '@common/portrayal';
import { cesiumLabelOptions } from '../../services/portrayal/cesiumLabelStyle';
import { pooledCesiumMaterial, presentationColor } from '../../services/portrayal/cesiumMaterialPool';
import { readThemeToken } from '@common/utils/themeTokens';

/**
 * @param {object} deps
 * @param {Function} deps.getCesium Cesium 命名空间 getter
 * @param {Function} deps.getViewer Viewer getter
 * @param {object} deps.cesiumLayersStore cesiumLayers pinia store 实例
 */


/** 与 OL useRouteStepStyles 色板一致（域边界禁止反向 import @ol，本地常量化） */
const BUS_PALETTE = [
    readThemeToken('--route-blue', 'rgb(59, 130, 246)'),
    readThemeToken('--route-emerald', 'rgb(16, 185, 129)'),
    readThemeToken('--route-violet', 'rgb(139, 92, 246)'),
    readThemeToken('--route-amber', 'rgb(245, 158, 11)'),
    readThemeToken('--route-pink', 'rgb(236, 72, 153)'),
    readThemeToken('--route-cyan', 'rgb(6, 182, 212)'),
];
const DRIVE_MAIN_COLOR = readThemeToken('--route-emerald', 'rgb(16, 185, 129)');
const DRIVE_PREVIEW_COLOR = readThemeToken('--route-amber', 'rgb(245, 158, 11)');

// ────────────────── 坐标串解析（纯函数，语义对齐 transitRouteBuilder.js） ──────────────────

export type RouteMode = 'bus' | 'drive';

export interface CesiumRouteFeatureDeps {
    getCesium: () => any;
    getViewer: () => any;
    cesiumLayersStore: any;
}

interface RouteHandle {
    id: string;
    entities: any[];
    stepPositions: any[][];
    positions: any[];
}

interface PendingPickSession {
    type: 'start' | 'end';
    resolve: (result: { lng: number; lat: number } | null) => void;
    handler: any;
}

function normalizeLonLatPair(lon: unknown, lat: unknown): [number, number] | null {
    let lng = Number(lon);
    let latitude = Number(lat);
    if (!Number.isFinite(lng) || !Number.isFinite(latitude)) return null;
    if (
        (Math.abs(lng) <= 90 && Math.abs(latitude) > 90) ||
        (Math.abs(lng) <= 60 && Math.abs(latitude) >= 90)
    ) {
        [lng, latitude] = [latitude, lng];
    }
    if (Math.abs(lng) > 180 || Math.abs(latitude) > 90) return null;
    return [lng, latitude];
}

function parseLinePoints(rawText: unknown): Array<[number, number]> {
    const raw = String(rawText || '').trim();
    if (!raw) return [];
    const chunks = raw
        .split(/[;；|]/)
        .map((item) => item.trim())
        .filter(Boolean);
    const fromChunks = chunks
        .map((chunk) => {
            const nums = chunk
                .split(',')
                .map((v) => Number(v.trim()))
                .filter((v) => Number.isFinite(v));
            if (nums.length < 2) return null;
            return normalizeLonLatPair(nums[0], nums[1]);
        })
        .filter((pair): pair is [number, number] => pair !== null);
    if (fromChunks.length >= 2) return fromChunks;

    const pairMatches = raw.match(/-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?/g) || [];
    const fallback = pairMatches
        .map((pairText) => {
            const [lonText, latText] = pairText.split(',');
            return normalizeLonLatPair(lonText, latText);
        })
        .filter((pair): pair is [number, number] => pair !== null);
    return fallback.length >= 2 ? fallback : [];
}

function parseLonLatText(text: unknown): [number, number] | null {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const [lonText, latText] = raw.split(',');
    if (lonText == null || latText == null) return null;
    return normalizeLonLatPair(lonText, latText);
}

export function createCesiumRouteFeature({ getCesium, getViewer, cesiumLayersStore }: CesiumRouteFeatureDeps) {
    /** 已成图的路线句柄：mode('bus'|'drive') → { id, entities, stepPositions, positions } */
    const routeHandles = new Map<RouteMode, RouteHandle>();
    /** 透明度原始色快照：routeId → Map<entityId, snapshot>（删档/复位时同步清理） */
    const routeOpacitySnapshots = new Map<string, Map<string, any>>();
    /** 当前步骤预览临时实体 */
    let previewEntities: any[] = [];
    /** 进行中的选点：{ type, resolve, handler } */
    let pendingPick: PendingPickSession | null = null;
    let seed = 0;

    // ────────────────────────── 内部工具 ──────────────────────────

    function getC() {
        return getCesium?.();
    }

    function colorOf(hexColor: any, alpha = 1) {
        return presentationColor(getC(), String(hexColor || readThemeToken('--route-emerald', 'rgb(16, 185, 129)')), alpha);
    }

    function toCartesians(lngLatList: Array<[number, number]>): any[] {
        return lngLatList.map(([lng, lat]) => getC().Cartesian3.fromDegrees(lng, lat));
    }

    function safeViewer() {
        const v = getViewer?.();
        return v && !v.isDestroyed?.() ? v : null;
    }

    function addEntity(entity: any) {
        const viewer = safeViewer();
        if (!viewer) return null;
        try {
            return viewer.entities.add(entity);
        } catch {
            return null;
        }
    }

    function removeEntitySafe(entity: any) {
        if (!entity) return;
        try {
            safeViewer()?.entities.remove(entity);
        } catch {
            /* ignore */
        }
    }

    let cachedStationStyle: { forged: any; routeLabel: any; routeTpl: any } | null = null;

    function makeStationMarker(position: any, stationName: unknown): any[] {
        const C = getC();
        const name = String(stationName || '').trim();
        if (!cachedStationStyle) {
            const routeTpl = getCartographicSymbolTemplate('hydro_blue');
            const labelTpl = getCartographicLabelTemplate(routeTpl.recommendedLabelId);
            const safeOffset = computeSafePointLabelOffset(routeTpl.point, labelTpl);
            const forged = forgePointSymbol({ ...routeTpl.point, archetype: 'dot', sizePx: 18 });
            const routeLabel = resolvePresentation(createStyleDocument({
                label: { ...labelTpl.label, enabled: true, offsetY: safeOffset.offsetY, depthTest: false },
            }, 'route')).label;
            cachedStationStyle = { forged, routeLabel, routeTpl };
        }
        const { forged, routeLabel, routeTpl } = cachedStationStyle;
        return [
            addEntity({
                position,
                ...(forged.dataUrl
                    ? {
                        billboard: {
                            image: forged.dataUrl,
                            width: forged.width,
                            height: forged.height,
                            verticalOrigin: C.VerticalOrigin.CENTER,
                            heightReference: C.HeightReference.CLAMP_TO_GROUND,
                            disableDepthTestDistance: Number.POSITIVE_INFINITY,
                        },
                    }
                    : {
                        point: {
                            pixelSize: 9,
                            color: colorOf(readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'), 1),
                            outlineColor: colorOf(routeTpl.line.strokeColor, 1),
                            outlineWidth: 2,
                            heightReference: C.HeightReference.CLAMP_TO_GROUND,
                            disableDepthTestDistance: Number.POSITIVE_INFINITY,
                        },
                    }),
            }),
            name
                ? addEntity({
                      position,
                      label: cesiumLabelOptions(C, routeLabel, name, true),
                  })
                : null,
        ].filter(Boolean);
    }

    function clearPreview() {
        previewEntities.forEach(removeEntitySafe);
        previewEntities = [];
    }

    function destroyHandle(mode: RouteMode) {
        const handle = routeHandles.get(mode);
        if (!handle) return;
        handle.entities.forEach(removeEntitySafe);
        // 快照与句柄同生命周期：不清理会让同一 id 重建后沿用旧快照（颜色基线错位）
        routeOpacitySnapshots.delete(String(handle.id));
        // 路线档案随句柄一起销档：重绘会生成新 id 并重新 registerDrawing，
        // 不清理旧档案会在 TOC 里残留幽灵路线条目（reset/removeHandle 场景幂等无害）
        try { cesiumLayersStore.purgeRecord(String(handle.id)); } catch { /* store 未就绪时忽略 */ }
        routeHandles.delete(mode);
    }

    function boundingSphereOf(cartesians: any) {
        return getC().BoundingSphere.fromPoints(cartesians);
    }

    function flyToSphere(sphere: any) {
        const viewer = safeViewer();
        const C = getC();
        if (!viewer || !C || !sphere || !Number.isFinite(sphere.radius)) return;
        frameBoundingSphere(viewer, C, sphere, {
            duration: 0.9,
            fillFactor: 1.32,
            minRadius: 50,
        });
    }

    function registerRecord(id: string, name: string) {
        cesiumLayersStore.registerDrawing({ id, name, category: 'route' });
    }

    // ────────────────────────── 公交 ──────────────────────────

    /**
     * 解析公交方案 → { lines:[{lngLats, segmentType, stepIndex}], markers:[{lngLat,name}] }
     * 站点按坐标去重合并（与 OL markerMap 语义一致）
     */
    function parseBusRoute(route: any) {
        const segments = Array.isArray(route?.segments) ? route.segments : [];
        const lines: Array<{ lngLats: Array<[number, number]>; segmentType: number; stepIndex: number }> = [];
        const markerMap = new Map<string, { coord: [number, number]; names: Set<string> }>();

        segments.forEach((segment: any, stepIndex: number) => {
            const lineItems = Array.isArray(segment?.segmentLine)
                ? segment.segmentLine
                : segment?.segmentLine
                  ? [{ linePoint: String(segment.segmentLine) }]
                  : [];

            lineItems.forEach((lineItem: any) => {
                const pts = parseLinePoints(lineItem?.linePoint);
                if (pts.length < 2) return;
                lines.push({
                    lngLats: pts,
                    segmentType: Number(segment?.segmentType ?? 0),
                    stepIndex,
                });
            });

            const startCoord = parseLonLatText(segment?.stationStart?.lonlat);
            const endCoord = parseLonLatText(segment?.stationEnd?.lonlat);
            const merge = (coord: [number, number] | null, name: string) => {
                if (!coord) return;
                const key = `${coord[0].toFixed(4)},${coord[1].toFixed(4)}`;
                const existing = markerMap.get(key);
                if (!existing) {
                    markerMap.set(key, { coord, names: new Set(name ? [name] : []) });
                } else if (name) {
                    existing.names.add(name);
                }
            };
            merge(startCoord, String(segment?.stationStart?.name || '').trim());
            merge(endCoord, String(segment?.stationEnd?.name || '').trim());
        });

        const markers = [...markerMap.values()].map((item) => ({
            lngLat: item.coord,
            name: [...item.names].join(' / '),
        }));
        return { lines, markers };
    }

    async function drawBusRoute(route: any) {
        const { lines, markers } = parseBusRoute(route);
        if (!lines.length) throw new Error('公交方案中未找到分段信息（segments 为空）');

        destroyHandle('bus');
        clearPreview();
        seed += 1;
        const id = `cesium-route-bus-${Date.now()}-${seed}`;
        const handle: RouteHandle = { id, entities: [], stepPositions: [], positions: [] };

        const C = getC();
        lines.forEach(({ lngLats, segmentType, stepIndex }) => {
            const cartesians = toCartesians(lngLats);
            const isWalk = segmentType === 0;
            const paletteColor = BUS_PALETTE[Math.abs(stepIndex) % BUS_PALETTE.length];
            const entity = addEntity({
                polyline: {
                    positions: cartesians,
                    width: isWalk ? 3 : 5,
                    material: pooledCesiumMaterial(C, { color: paletteColor, opacity: isWalk ? 0.6 : 0.88 }),
                    clampToGround: true,
                },
            });
            if (entity) handle.entities.push(entity);
            handle.stepPositions[stepIndex] = [
                ...(handle.stepPositions[stepIndex] || []),
                ...cartesians,
            ];
            handle.positions.push(...cartesians);
        });

        const viewer = safeViewer();
        viewer?.entities?.suspendEvents?.();
        try {
            markers.forEach(({ lngLat, name }) => {
                const position = getC().Cartesian3.fromDegrees(lngLat[0], lngLat[1]);
                handle.entities.push(...makeStationMarker(position, name));
                handle.positions.push(position);
            });
        } finally {
            viewer?.entities?.resumeEvents?.();
        }

        routeHandles.set('bus', handle);
        registerRecord(id, `公交方案_${seed}`);
        flyToSphere(boundingSphereOf(handle.positions));
    }

    // ────────────────────────── 驾车 ──────────────────────────

    function parseDrivePayload(payload: any) {
        const input = typeof payload === 'string' ? { routeLatLonStr: payload } : payload || {};
        const fullPts = parseLinePoints(input.routeLatLonStr || input.routelatlon || '');
        const steps = (Array.isArray(input.stepLinePoints) ? input.stepLinePoints : [])
            .map((text: any) => parseLinePoints(text))
            .filter((pts: any) => pts.length >= 2);
        return { fullPts, steps };
    }

    async function drawDriveRoute(payload: any) {
        const { fullPts, steps } = parseDrivePayload(payload);
        if (fullPts.length < 2) throw new Error('驾车方案未解析到可绘制的有效坐标点');

        destroyHandle('drive');
        clearPreview();
        seed += 1;
        const id = `cesium-route-drive-${Date.now()}-${seed}`;
        const handle: RouteHandle = { id, entities: [], stepPositions: [], positions: [] };

        const fullCartesians = toCartesians(fullPts);
        const mainLine = addEntity({
            polyline: {
                positions: fullCartesians,
                width: 6,
                material: pooledCesiumMaterial(getC(), { color: DRIVE_MAIN_COLOR, opacity: 0.9 }),
                clampToGround: true,
            },
        });
        if (mainLine) handle.entities.push(mainLine);
        handle.positions.push(...fullCartesians);

        steps.forEach((pts: Array<[number, number]>, stepIndex: number) => {
            const stepCartesians = toCartesians(pts);
            handle.stepPositions[stepIndex] = stepCartesians;
        });

        // 起终点标注（首尾点，无名称）
        handle.entities.push(
            ...makeStationMarker(fullCartesians[0], ''),
            ...makeStationMarker(fullCartesians[fullCartesians.length - 1], ''),
        );

        routeHandles.set('drive', handle);
        registerRecord(id, `驾车方案_${seed}`);
        flyToSphere(boundingSphereOf(handle.positions));
    }

    // ────────────────────────── 步骤定位 / 预览 / 清理 ──────────────────────────

    function zoomToRouteStep(mode: RouteMode | string, stepIndex: number | string) {
        const handle = routeHandles.get(mode as RouteMode);
        const step = handle?.stepPositions?.[Number(stepIndex)];
        if (!step || !step.length) return false;
        flyToSphere(boundingSphereOf(step));
        return true;
    }

    function previewRouteStep(mode: RouteMode | string, stepIndex: number | string) {
        const handle = routeHandles.get(mode as RouteMode);
        const step = handle?.stepPositions?.[Number(stepIndex)];
        if (!step || !step.length) return false;
        clearPreview();
        const highlight = addEntity({
            polyline: {
                positions: step,
                width: 8,
                material: pooledCesiumMaterial(getC(), { color: DRIVE_PREVIEW_COLOR, opacity: 0.95 }),
                clampToGround: true,
            },
        });
        if (highlight) previewEntities.push(highlight);
        return true;
    }

    /**
     * 起终点选点（Promise 语义对齐 OL startBusPointPick）
     * @param {'start'|'end'} type
     * @returns {Promise<{lng:number,lat:number}|null>}
     */
    function startPointPick(type: 'start' | 'end' | string = 'start'): Promise<{ lng: number; lat: number } | null> {
        const viewer = safeViewer();
        const C = getC();
        if (!viewer || !C) return Promise.reject(new Error('三维场景尚未初始化'));

        cancelPendingPick();
        return new Promise<{ lng: number; lat: number } | null>((resolve) => {
            const handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
            pendingPick = {
                type: type === 'end' ? 'end' : 'start',
                resolve,
                handler,
            };
            handler.setInputAction(async (movement: any) => {
                const picked = pickEarthPoint({ getCesium, getViewer, pixel: movement.position });
                const lngLat = picked ? cartesianToLngLat(C, picked) : null;
                settlePendingPick(lngLat);
            }, C.ScreenSpaceEventType.LEFT_CLICK);
            handler.setInputAction(() => settlePendingPick(null), C.ScreenSpaceEventType.RIGHT_CLICK);
        });
    }

    function settlePendingPick(result: { lng: number; lat: number } | null) {
        if (!pendingPick) return;
        try {
            pendingPick.handler.destroy();
        } catch {
            /* ignore */
        }
        pendingPick.resolve(result);
        pendingPick = null;
    }

    /** 取消进行中的选点（新选点/容器清理前调用，防悬挂 Promise） */
    function cancelPendingPick() {
        settlePendingPick(null);
    }

    /** TOC 移除路由：adapter.remove(id) 命中 route 句柄时走此清理 */
    function isManaged(id: any) {
        for (const handle of routeHandles.values()) {
            if (handle.id === String(id)) return true;
        }
        return false;
    }

    /**
     * 移除路线句柄（实体清理 + 显式校验）：
     * 与绘制管理器同款回执判定——remove 后仍 contains 者二次强制移除并告警，
     * 防「链路已走完、场景仍显示」的静默不同步。
     */
    function removeHandle(id: any) {
        const viewer = safeViewer();
        for (const [mode, handle] of routeHandles.entries()) {
            if (handle.id === String(id)) {
                handle.entities.forEach((e: any) => {
                    try {
                        viewer?.entities.remove(e);
                    } catch {
                        /* ignore */
                    }
                    if (e && typeof e === 'object' && viewer?.entities?.contains?.(e)) {
                        try { viewer.entities.remove(e); } catch { /* 最终兜底失败 */ }
                        if (viewer.entities.contains(e)) {
                            console.warn('[routeRender] 站点/折线实体未能从场景移除', { mode, entityId: e.id ?? '(unknown)' });
                        }
                    }
                });
                destroyHandle(mode);
                return true;
            }
        }
        return false;
    }

    function setVisible(id: string | number, visible: boolean) {
        const handle = [...routeHandles.values()].find((h) => h.id === String(id));
        handle?.entities.forEach((e: any) => {
            try {
                e.show = !!visible;
            } catch {
                /* ignore */
            }
        });
    }

    function setOpacity(id: string | number, opacity: unknown) {
        // 路线实体颜色在创建时已带透明度基线（如主干 0.9、步行段更低），
        // 因此不能直接写 alpha，必须「快照原始色 × 系数」——否则反复拖动滑杆会逐次衰减。
        // 与矢量类共用 applyEntityListOpacity；快照按路线 id 隔离，互不串扰。
        const key = String(id || '');
        const handle = [...routeHandles.values()].find((h) => h.id === key);
        if (!handle?.entities?.length) return;
        const Cesium = getC();
        if (!Cesium) return;

        let snapshots = routeOpacitySnapshots.get(key);
        if (!snapshots) {
            snapshots = new Map();
            routeOpacitySnapshots.set(key, snapshots);
        }
        const alpha = Math.min(1, Math.max(0, Number(opacity) || 0));
        applyEntityListOpacity(Cesium, handle.entities, alpha, snapshots);
        safeViewer()?.scene?.requestRender?.();
    }

    function flyTo(id: any) {
        const handle = [...routeHandles.values()].find((h) => h.id === String(id));
        if (handle?.positions?.length) flyToSphere(boundingSphereOf(handle.positions));
    }

    /** 容器卸载 / viewer 重建时复位（旧实体随旧 viewer 销毁；route 档案同步清，防僵尸记录） */
    function reset() {
        clearPreview();
        for (const handle of routeHandles.values()) {
            try { cesiumLayersStore.purgeRecord(handle.id); } catch { /* store 未就绪时忽略 */ }
        }
        routeHandles.clear();
        routeOpacitySnapshots.clear();
        settlePendingPick(null);
    }

    return {
        drawBusRoute,
        drawDriveRoute,
        zoomToRouteStep,
        previewRouteStep,
        clearPreview,
        startPointPick,
        cancelPendingPick,
        isManaged,
        /** 表达适配器只读实体列表；原路线控制器仍管理主对象生命周期。 */
        getEntitiesById: (id: string) => [...routeHandles.values()].find((handle) => handle.id === id)?.entities || [],
        removeHandle,
        setVisible,
        setOpacity,
        flyTo,
        reset,
    };
}

