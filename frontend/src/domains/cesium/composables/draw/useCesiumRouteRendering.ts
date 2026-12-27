/**
 * useCesiumRouteRendering.ts — Cesium 路线规划渲染器（统一模型 + 统一符号系统）
 *
 * 与 OL 侧同签名的回调（drawRoutePlan / zoomToRouteStep / previewRouteStep /
 * clearRouteStepPreview）+ 选点 Promise，由 HomeView 桥接函数按当前引擎注入 RoutePlannerPanel。
 *
 * 符号系统接入：路线结果只落「业务实体」（polyline / point + PropertyBag 业务属性），
 * 建档到 `cesiumLayersStore.registerDrawing({ category: 'route' })` 并写入种子 `StyleDocument`，
 * 由 `cesiumPresentationBridge` + `applyCesiumEntityPresentation` 统一编译线宽/外衬/点形/旋转/标注，
 * TOC 样式页签、标注开关、规则编辑、透明度与项目快照均走统一表达端口。
 * 步骤选中/悬停高亮属于临时选中态，落在独立临时实体（不进 `getEntitiesById`），颜色取自统一 `'selected'` 状态。
 */

import { pickEarthPoint, cartesianToLngLat } from './scenePicker';
import { collectEntityShapes } from '../../utils/cesiumLayerSerialization';
import { frameBoundingSphere } from '../camera/blenderFrameCamera';
import { acquireContinuous } from '../interaction/useCesiumRenderMode';
import {
    createRouteStyleDocument,
    createStyleDocument,
    getRouteTourIcon,
    mergeRouteStyleDocumentForPlan,
    replayPresentation,
    resolvePresentation,
} from '@common/portrayal';
import {
    applyCesiumEntityPresentation,
    disposeCesiumEntityPresentation,
} from '../../services/portrayal/cesiumEntityCompiler';
import { pooledCesiumMaterial } from '../../services/portrayal/cesiumMaterialPool';
import {
    buildCesiumOverlayEntitySpecs,
    buildCesiumRouteEntitySpecs,
    computeCesiumTourProgress,
    computeCesiumTourTiming,
    interpolateCesiumStepCoord,
    isValidCoord,
    routeError,
    type TourCursorTiming,
} from './cesiumRoutePlan';
import type { RouteCoord, RouteOverlaysState, RoutePlan } from './cesiumRoutePlan';

export interface CesiumRouteFeatureDeps {
    getCesium: () => any;
    getViewer: () => any;
    cesiumLayersStore: any;
}

interface RouteHandle {
    id: string;
    entities: any[];
    stepPositions: Map<number, any[]>;
    stepCoords: Map<number, RouteCoord[]>;
    positions: any[];
}

interface PendingPickSession {
    type: string;
    resolve: (result: { lng: number; lat: number } | null) => void;
    handler: any;
}

const HANDLE_KEY = 'route';

export function createCesiumRouteFeature({ getCesium, getViewer, cesiumLayersStore }: CesiumRouteFeatureDeps) {
    /** 已成图的路线句柄（统一面板同时只有一条路线） */
    const routeHandles = new Map<string, RouteHandle>();
    /** 当前选中步骤高亮临时实体（不进入路线业务实体集合） */
    let activeEntities: any[] = [];
    /** 当前悬停步骤预览临时实体 */
    let previewEntities: any[] = [];
    /** 路线输入叠加层业务实体（起终点、途经点、避让区域与绘制草稿；由统一符号系统编译） */
    let overlayEntities: any[] = [];
    const overlayScope = {};
    /** 逐步演示 SVG 导航光标（独立作用域由统一符号系统编译为 BillboardGraphics） */
    const tourCursorScope = {};
    let cursorEntity: any = null;
    interface CursorAnimState {
        coords: RouteCoord[];
        startAt: number;
        timing: TourCursorTiming;
        paused: boolean;
        frozenProgress: number;
        releaseRender: (() => void) | null;
        unsubPostRender: (() => void) | null;
    }
    let cursorAnim: CursorAnimState | null = null;
    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const releaseCursorDrivers = (anim: CursorAnimState | null) => {
        if (!anim) return;
        const { unsubPostRender, releaseRender } = anim;
        anim.unsubPostRender = null;
        anim.releaseRender = null;
        try { unsubPostRender?.(); } catch { /* ignore */ }
        try { releaseRender?.(); } catch { /* ignore */ }
    };
    const currentCursorProgress = (anim: CursorAnimState): number => {
        if (anim.paused) return anim.frozenProgress;
        const state = computeCesiumTourProgress(nowMs() - anim.startAt, anim.timing);
        if (state.done) {
            anim.paused = true;
            anim.frozenProgress = 1;
            releaseCursorDrivers(anim);
        }
        return state.eased;
    };
    /** 进行中的选点 */
    let pendingPick: PendingPickSession | null = null;
    let seed = 0;

    function getC() {
        return getCesium?.();
    }

    function safeViewer() {
        const v = getViewer?.();
        return v && !v.isDestroyed?.() ? v : null;
    }

    function toCartesians(coords: RouteCoord[]): any[] {
        return coords.filter(isValidCoord).map(([lng, lat]) => getC().Cartesian3.fromDegrees(lng, lat));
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

    /** 临时高亮线（步骤定位/悬停专用，不进业务图层） */
    function addGroundPolyline(positions: any[], color: string, width: number, opacity: number) {
        if (positions.length < 2) return null;
        return addEntity({
            polyline: {
                positions,
                width,
                material: pooledCesiumMaterial(getC(), { color, opacity }),
                clampToGround: true,
            },
        });
    }

    function stopCursorAnimation() {
        if (!cursorAnim) return;
        cursorAnim.frozenProgress = currentCursorProgress(cursorAnim);
        cursorAnim.paused = true;
        releaseCursorDrivers(cursorAnim);
    }

    function clearCursor() {
        stopCursorAnimation();
        cursorAnim = null;
        const viewer = safeViewer();
        if (viewer) {
            try {
                disposeCesiumEntityPresentation(viewer.entities, tourCursorScope);
            } catch {
                /* ignore */
            }
        }
        if (cursorEntity) {
            removeEntitySafe(cursorEntity);
            cursorEntity = null;
        }
    }

    function clearPreview() {
        previewEntities.forEach(removeEntitySafe);
        previewEntities = [];
    }

    function clearActive() {
        clearCursor();
        activeEntities.forEach(removeEntitySafe);
        activeEntities = [];
    }

    function clearOverlays() {
        const viewer = safeViewer();
        if (viewer) {
            try {
                disposeCesiumEntityPresentation(viewer.entities, overlayScope);
            } catch {
                /* ignore */
            }
        }
        overlayEntities.forEach(removeEntitySafe);
        overlayEntities = [];
    }

    /** 实时同步起终点、途经点、避让区域与绘制草稿（接入统一符号系统，不进入 TOC） */
    function syncRouteOverlays(
        state: RouteOverlaysState | null | undefined,
        options?: { focusCoords?: RouteCoord[] },
    ) {
        clearOverlays();
        const C = getC();
        const viewer = safeViewer();
        if (!C || !viewer || !state) return;

        for (const spec of buildCesiumOverlayEntitySpecs(state)) {
            const props = new C.PropertyBag({ ...spec.properties });
            const name = String(spec.properties.name || spec.properties.labelText || '');
            let entity: any;
            if (spec.kind === 'polygon') {
                entity = addEntity({
                    id: spec.id,
                    name,
                    polygon: { hierarchy: new C.PolygonHierarchy(toCartesians(spec.coords)) },
                    properties: props,
                });
            } else if (spec.kind === 'line') {
                entity = addEntity({
                    id: spec.id,
                    polyline: { positions: toCartesians(spec.coords), width: 2.2, clampToGround: true },
                    properties: props,
                });
            } else {
                const [lng, lat] = spec.coords[0];
                entity = addEntity({
                    id: spec.id,
                    name,
                    position: C.Cartesian3.fromDegrees(lng, lat),
                    point: {
                        pixelSize: 12,
                        heightReference: C.HeightReference.CLAMP_TO_GROUND,
                        disableDepthTestDistance: Number.POSITIVE_INFINITY,
                    },
                    properties: props,
                });
            }
            if (entity) overlayEntities.push(entity);
        }

        if (overlayEntities.length) {
            applyCesiumEntityPresentation(C, viewer.entities, createRouteStyleDocument(), {
                entities: overlayEntities,
                scope: overlayScope,
                omitDisabledLabels: true,
            });
        }

        const focusCoords = (options?.focusCoords || []).filter(isValidCoord);
        if (focusCoords.length) {
            const focusPositions = toCartesians(focusCoords);
            if (focusPositions.length) flyToSphere(boundingSphereOf(focusPositions));
        }

        viewer.scene?.requestRender?.();
    }

    function destroyHandle(key: string) {
        const handle = routeHandles.get(key);
        if (!handle) return;
        handle.entities.forEach(removeEntitySafe);
        routeHandles.delete(key);
        // 档案销档后 cesiumPresentationBridge 的 watch 会注销端口并清理派生外衬/派生标签实体
        try {
            cesiumLayersStore.purgeRecord(String(handle.id));
        } catch {
            /* store 未就绪时忽略 */
        }
    }

    function boundingSphereOf(cartesians: any[]) {
        return getC().BoundingSphere.fromPoints(cartesians);
    }

    function flyToSphere(sphere: any, durationSec = 0.9) {
        const viewer = safeViewer();
        const C = getC();
        if (!viewer || !C || !sphere || !Number.isFinite(sphere.radius)) return;
        frameBoundingSphere(viewer, C, sphere, {
            duration: durationSec,
            fillFactor: 1.32,
            minRadius: 50,
        });
    }

    function registerRecord(id: string, name: string, featureCount?: number) {
        cesiumLayersStore.registerDrawing({ id, name, category: 'route', featureCount });
    }

    /** 把一条业务描述转成 Cesium 业务实体（初始图形仅作占位与位置承载，统一编译器覆盖符号） */
    function buildBusinessEntity(spec: ReturnType<typeof buildCesiumRouteEntitySpecs>['items'][number]) {
        const C = getC();
        const properties = new C.PropertyBag({ ...spec.properties });
        if (spec.kind === 'line') {
            return addEntity({
                id: spec.id,
                name: String(spec.properties.name || ''),
                polyline: {
                    positions: toCartesians(spec.coords),
                    width: 5,
                    clampToGround: true,
                    zIndex: spec.zIndex ?? 0,
                },
                properties,
            });
        }
        const [lon, lat] = spec.coords[0];
        return addEntity({
            id: spec.id,
            name: String(spec.properties.name || ''),
            position: C.Cartesian3.fromDegrees(lon, lat),
            point: {
                pixelSize: 12,
                heightReference: C.HeightReference.CLAMP_TO_GROUND,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
            },
            properties,
        });
    }

    /**
     * 绘制一个路线方案（统一模型），结果经统一符号系统渲染。
     * @throws 场景未就绪（MAP_NOT_READY）/ 方案无可绘制几何（ROUTE_PLAN_EMPTY）
     */
    async function drawRoutePlan(plan: RoutePlan) {
        const C = getC();
        if (!C || !safeViewer()) {
            throw routeError('MAP_NOT_READY', '3d scene is not ready');
        }

        const built = buildCesiumRouteEntitySpecs(plan);
        if (!built.items.some((item) => item.kind === 'line')) {
            throw routeError('ROUTE_PLAN_EMPTY', 'route plan has no drawable geometry');
        }

        // 读取上一次用户已提交的定制样式，重绘时保留
        const prevHandle = routeHandles.get(HANDLE_KEY);
        const prevPresentation = prevHandle
            ? cesiumLayersStore.getRecord?.(prevHandle.id)?.presentation
            : undefined;

        destroyHandle(HANDLE_KEY);
        clearPreview();
        clearActive();
        seed += 1;
        const id = `cesium-route-${Date.now()}-${seed}`;
        const handle: RouteHandle = {
            id,
            entities: [],
            stepPositions: new Map(),
            stepCoords: new Map(),
            positions: [],
        };

        const viewer = safeViewer();
        viewer?.entities?.suspendEvents?.();
        try {
            for (const spec of built.items) {
                const entity = buildBusinessEntity(spec);
                if (entity) handle.entities.push(entity);
                for (const cartesian of toCartesians(spec.coords)) handle.positions.push(cartesian);
            }
        } finally {
            viewer?.entities?.resumeEvents?.();
        }

        for (const step of Array.isArray(plan.steps) ? plan.steps : []) {
            const validCoords = (Array.isArray(step.coords) ? step.coords : []).filter(isValidCoord);
            const cartesians = toCartesians(validCoords);
            if (cartesians.length) {
                const idx = Number(step.index);
                handle.stepPositions.set(idx, cartesians);
                handle.stepCoords.set(idx, validCoords);
            }
        }

        routeHandles.set(HANDLE_KEY, handle);
        const nextDocument = mergeRouteStyleDocumentForPlan(prevPresentation, built.arrowRotations);
        registerRecord(id, String(plan.displayName || plan.mode || 'route'), handle.entities.length);
        // 种子 StyleDocument 写入 store 并触发桥接 sync → 首次注册端口即编译应用该文档
        cesiumLayersStore.setPresentation(id, nextDocument);
        safeViewer()?.scene?.requestRender?.();

        if (handle.positions.length) flyToSphere(boundingSphereOf(handle.positions));
    }

    // ────────────────────────── 步骤定位 / 预览 / 清理 ──────────────────────────

    function requireStepPositions(stepIndex: number | string): any[] {
        const handle = routeHandles.get(HANDLE_KEY);
        const positions = handle?.stepPositions?.get(Number(stepIndex));
        if (!positions?.length) {
            throw routeError('ROUTE_STEP_NOT_FOUND', `step ${Number(stepIndex) + 1} has no geometry`);
        }
        return positions;
    }

    /** 步骤高亮色取自统一 selected 状态（琥珀色），宽度随状态增粗规则一致 */
    function selectedStrokeColor(): string {
        return resolvePresentation(
            createStyleDocument({ schemaVersion: 1, symbolOverrides: { strokeWidth: 9 } }),
            { state: 'selected' },
        ).symbol.strokeColor;
    }

    /** 选中步骤：定位并保留高亮段（临时实体，不写入业务图层符号）；支持 SVG 交通工具演示光标 */
    function zoomToRouteStep(stepIndex: number | string, options: Record<string, any> = {}) {
        if (options?.clear) {
            clearActive();
            clearPreview();
            safeViewer()?.scene?.requestRender?.();
            return true;
        }
        if (options?.pauseCursor) {
            stopCursorAnimation();
            return true;
        }
        const positions = requireStepPositions(stepIndex);
        clearActive();
        clearPreview();
        const highlight = addGroundPolyline(positions, selectedStrokeColor(), 11, 0.95);
        if (highlight) activeEntities.push(highlight);
        const C = getC();
        const viewer = safeViewer();
        if (options?.tour && C && viewer && positions.length) {
            const rawStepCoords = routeHandles.get(HANDLE_KEY)?.stepCoords?.get(Number(stepIndex)) || [];
            const animCoords: RouteCoord[] = rawStepCoords.length >= 2
                ? rawStepCoords
                : positions
                    .map((p: any) => {
                        const ll = cartesianToLngLat(C, p);
                        return ll ? ([ll.lng, ll.lat] as RouteCoord) : null;
                    })
                    .filter(isValidCoord);
            const icon = getRouteTourIcon(String(options.legKind || 'drive'));
            const initSample = animCoords.length >= 2 ? interpolateCesiumStepCoord(animCoords, 0) : null;
            const initPos = initSample
                ? C.Cartesian3.fromDegrees(initSample.coord[0], initSample.coord[1])
                : positions[Math.floor(positions.length / 2)];
            const initHeadingDeg = initSample ? initSample.headingDeg : 0;
            const toBillboardRad = (headingDeg: number) =>
                icon.rotateWithHeading
                    ? (Number(safeViewer()?.camera?.heading) || 0) - C.Math.toRadians(headingDeg)
                    : 0;
            cursorEntity = addEntity({
                id: 'route-step-tour-cursor',
                position: initPos,
                point: {
                    pixelSize: 12,
                    heightReference: C.HeightReference.CLAMP_TO_GROUND,
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
                properties: new C.PropertyBag({ routeRole: 'tour-cursor' }),
            });
            if (cursorEntity) {
                // 不传 fillColor，避免 cesiumEntityCompiler 置 hasCustomFill=true 将彩色 SVG 染成单色
                applyCesiumEntityPresentation(
                    C,
                    viewer.entities,
                    createStyleDocument({
                        schemaVersion: 1,
                        sourcePolicy: 'replace',
                        symbolOverrides: {
                            iconUrl: icon.iconUrl,
                            iconSize: icon.iconSize,
                            rotation: icon.rotateWithHeading ? initHeadingDeg : 0,
                            fillOpacity: 1,
                        },
                        label: { enabled: false },
                    }),
                    { entities: [cursorEntity], scope: tourCursorScope, omitDisabledLabels: true },
                );
                if (animCoords.length >= 2) {
                    const anim: CursorAnimState = {
                        coords: animCoords,
                        startAt: nowMs(),
                        timing: computeCesiumTourTiming(Number(options.duration) || 700, Number(options.dwellMs) || 1800),
                        paused: false,
                        frozenProgress: 0,
                        releaseRender: acquireContinuous(viewer, 'route-step-tour'),
                        unsubPostRender: null,
                    };
                    cursorAnim = anim;
                    cursorEntity.position = new C.CallbackPositionProperty((_time: any, result: any) => {
                        const p = cursorAnim === anim ? currentCursorProgress(anim) : anim.frozenProgress;
                        const s = interpolateCesiumStepCoord(anim.coords, p);
                        return C.Cartesian3.fromDegrees(s.coord[0], s.coord[1], 0, undefined, result);
                    }, false);
                    if (cursorEntity.billboard) {
                        cursorEntity.billboard.rotation = new C.CallbackProperty(() => {
                            if (!icon.rotateWithHeading) return 0;
                            const p = cursorAnim === anim ? currentCursorProgress(anim) : anim.frozenProgress;
                            return toBillboardRad(interpolateCesiumStepCoord(anim.coords, p).headingDeg);
                        }, false);
                        cursorEntity.billboard.eyeOffset = new C.ConstantProperty(new C.Cartesian3(0, 0, -30));
                    }
                    const removePost = viewer.scene?.postRender?.addEventListener?.(() => {
                        if (cursorAnim !== anim || anim.paused) {
                            releaseCursorDrivers(anim);
                            return;
                        }
                        if (computeCesiumTourProgress(nowMs() - anim.startAt, anim.timing).done) {
                            anim.paused = true;
                            anim.frozenProgress = 1;
                            releaseCursorDrivers(anim);
                            return;
                        }
                        safeViewer()?.scene?.requestRender?.();
                    });
                    if (typeof removePost === 'function') anim.unsubPostRender = removePost;
                } else if (cursorEntity.billboard) {
                    cursorEntity.billboard.rotation = new C.ConstantProperty(toBillboardRad(initHeadingDeg));
                }
            }
        }
        const durationSec = options?.duration
            ? Math.max(0.35, Number(options.duration) / 1000)
            : 0.9;
        flyToSphere(boundingSphereOf(positions), durationSec);
        safeViewer()?.scene?.requestRender?.();
        return true;
    }

    /** 悬停预览：临时高亮段，不影响已选中的步骤 */
    function previewRouteStep(stepIndex: number | string) {
        const handle = routeHandles.get(HANDLE_KEY);
        if (handle && cesiumLayersStore.getRecord(handle.id)?.visible === false) {
            clearPreview();
            return false;
        }
        let positions: any[];
        try {
            positions = requireStepPositions(stepIndex);
        } catch {
            return false;
        }
        clearPreview();
        const highlight = addGroundPolyline(positions, selectedStrokeColor(), 9, 0.75);
        if (highlight) previewEntities.push(highlight);
        return true;
    }

    function clearRouteStepPreview() {
        clearPreview();
        return true;
    }

    /**
     * 起终点选点（Promise 语义对齐 OL startBusPointPick）
     */
    function startPointPick(type: 'start' | 'end' | string = 'start'): Promise<{ lng: number; lat: number } | null> {
        const viewer = safeViewer();
        const C = getC();
        if (!viewer || !C) return Promise.reject(routeError('MAP_NOT_READY', '3d scene is not ready'));

        cancelPendingPick();
        return new Promise<{ lng: number; lat: number } | null>((resolve) => {
            const handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
            pendingPick = {
                type: String(type || 'start'),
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

    function removeHandle(id: any) {
        for (const [key, handle] of routeHandles.entries()) {
            if (handle.id === String(id)) {
                clearPreview();
                clearActive();
                clearOverlays();
                destroyHandle(key);
                safeViewer()?.scene?.requestRender?.();
                return true;
            }
        }
        return false;
    }

    function setVisible(id: string | number, visible: boolean) {
        const handle = [...routeHandles.values()].find((h) => h.id === String(id));
        if (!handle) return;
        const show = !!visible;
        if (!show) stopCursorAnimation();
        [...handle.entities, ...activeEntities, ...previewEntities, cursorEntity].forEach((e: any) => {
            if (!e) return;
            try { e.show = show; } catch { /* ignore */ }
        });
        safeViewer()?.scene?.requestRender?.();
    }

    function setOpacity(id: string | number, _opacity: unknown) {
        // 透明度由统一表达桥接 apply 内 applyVectorDataSourceOpacity 对业务实体+派生外衬/标签统一合成；
        // store.setOpacity 已更新 record.opacity 但不变换 records 数组引用，此处回放一次已提交文档即可。
        void replayPresentation({ sceneId: 'cesium-main', engine: 'cesium', layerId: String(id) });
        safeViewer()?.scene?.requestRender?.();
    }

    function flyTo(id: any) {
        const handle = [...routeHandles.values()].find((h) => h.id === String(id));
        if (handle?.positions?.length) flyToSphere(boundingSphereOf(handle.positions));
    }

    /** 容器卸载 / viewer 重建时复位 */
    function reset() {
        clearPreview();
        clearActive();
        clearOverlays();
        [...routeHandles.keys()].forEach(destroyHandle);
        routeHandles.clear();
        settlePendingPick(null);
    }

    return {
        drawRoutePlan,
        zoomToRouteStep,
        previewRouteStep,
        clearRouteStepPreview,
        syncRouteOverlays,
        startPointPick,
        cancelPendingPick,
        isManaged,
        /** 统一表达桥接读取的业务实体列表（不含步骤临时高亮实体） */
        getEntitiesById: (id: string) =>
            [...routeHandles.values()].find((handle) => handle.id === String(id))?.entities || [],
        /** TOC 导出 / 复制坐标 / 导入 2D 读取的路线几何形状 */
        getShapesById: (id: string) => {
            const entities = [...routeHandles.values()].find((handle) => handle.id === String(id))?.entities || [];
            return entities.length ? collectEntityShapes(getC(), entities) : [];
        },
        removeHandle,
        setVisible,
        setOpacity,
        flyTo,
        reset,
    };
}
