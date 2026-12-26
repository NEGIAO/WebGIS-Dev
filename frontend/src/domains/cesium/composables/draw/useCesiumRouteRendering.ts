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
import { frameBoundingSphere } from '../camera/blenderFrameCamera';
import { createStyleDocument, mergeRouteStyleDocumentForPlan, replayPresentation, resolvePresentation } from '@common/portrayal';
import { pooledCesiumMaterial } from '../../services/portrayal/cesiumMaterialPool';
import {
    buildCesiumRouteEntitySpecs,
    isValidCoord,
    routeError,
} from './cesiumRoutePlan';
import type { RouteCoord, RoutePlan } from './cesiumRoutePlan';

export interface CesiumRouteFeatureDeps {
    getCesium: () => any;
    getViewer: () => any;
    cesiumLayersStore: any;
}

interface RouteHandle {
    id: string;
    entities: any[];
    stepPositions: Map<number, any[]>;
    positions: any[];
}

interface PendingPickSession {
    type: 'start' | 'end';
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

    function clearPreview() {
        previewEntities.forEach(removeEntitySafe);
        previewEntities = [];
    }

    function clearActive() {
        activeEntities.forEach(removeEntitySafe);
        activeEntities = [];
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
        const handle: RouteHandle = { id, entities: [], stepPositions: new Map(), positions: [] };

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
            const cartesians = toCartesians(step.coords);
            if (cartesians.length) handle.stepPositions.set(Number(step.index), cartesians);
        }

        routeHandles.set(HANDLE_KEY, handle);
        const nextDocument = mergeRouteStyleDocumentForPlan(prevPresentation, built.arrowRotations);
        registerRecord(id, String(plan.displayName || plan.mode || 'route'));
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
            createStyleDocument({ symbolOverrides: { strokeWidth: 9 } }),
            { state: 'selected' },
        ).symbol.strokeColor;
    }

    /** 选中步骤：定位并保留高亮段（临时实体，不写入业务图层符号） */
    function zoomToRouteStep(stepIndex: number | string) {
        const positions = requireStepPositions(stepIndex);
        clearActive();
        clearPreview();
        const highlight = addGroundPolyline(positions, selectedStrokeColor(), 11, 0.95);
        if (highlight) activeEntities.push(highlight);
        flyToSphere(boundingSphereOf(positions));
        return true;
    }

    /** 悬停预览：临时高亮段，不影响已选中的步骤 */
    function previewRouteStep(stepIndex: number | string) {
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

    function removeHandle(id: any) {
        for (const [key, handle] of routeHandles.entries()) {
            if (handle.id === String(id)) {
                clearPreview();
                clearActive();
                destroyHandle(key);
                safeViewer()?.scene?.requestRender?.();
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
        for (const handle of routeHandles.values()) {
            try {
                cesiumLayersStore.purgeRecord(handle.id);
            } catch {
                /* store 未就绪时忽略 */
            }
        }
        routeHandles.clear();
        settlePendingPick(null);
    }

    return {
        drawRoutePlan,
        zoomToRouteStep,
        previewRouteStep,
        clearRouteStepPreview,
        startPointPick,
        cancelPendingPick,
        isManaged,
        /** 统一表达桥接读取的业务实体列表（不含步骤临时高亮实体） */
        getEntitiesById: (id: string) =>
            [...routeHandles.values()].find((handle) => handle.id === id)?.entities || [],
        removeHandle,
        setVisible,
        setOpacity,
        flyTo,
        reset,
    };
}
