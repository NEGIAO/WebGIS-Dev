/**
 * @file cesiumExtentFrame.ts
 * @description Cesium 三维范围取景框装饰实体管理（双层贴地边框 + 四角 L 型角标 + 顶部尺寸标牌）。
 *
 * 通过 `clampToGround` polyline + `PolylineOutlineMaterialProperty` 绕开 WebGL
 * `rectangle.outline` 在 Windows/ANGLE 上固定 1px 的限制，并统一标记为非交互系统叠加层。
 * 零 `cesium` 静态导入，所有 Cesium 对象通过参数传入，兼容无头单测 mock。
 */
import {
    buildCornerBracketCoords,
    buildNonInteractiveOverlayMeta,
    buildRectRingCoords,
    formatExtentFrameLabel,
    resolveExtentFramePalette,
    type FramePoint,
} from '@common/data-import/utils/extentFrameStyle';

export interface CesiumExtentFrameController {
    entities: any[];
    contains: (entity: any) => boolean;
    setVisible: (visible: boolean) => void;
    clear: (viewer: any) => void;
    updatePreviewBorder: (viewer: any, Cesium: any, bbox: number[]) => void;
    rebuildCommittedFrame: (viewer: any, Cesium: any, bbox: number[]) => void;
}

export function isCesiumViewerAlive(viewer: any): boolean {
    return Boolean(viewer && !viewer.isDestroyed?.());
}

interface ExtentRenderPumpState {
    remaining: number;
    remove: (() => void) | null;
}

const extentRenderPumps = new WeakMap<object, ExtentRenderPumpState>();

/** 取消指定 viewer 上的范围框有界重渲泵（组件卸载/销毁时调用）。 */
export function cancelCesiumExtentRenderPump(viewer: any): void {
    if (!viewer || typeof viewer !== 'object') return;
    const state = extentRenderPumps.get(viewer);
    if (!state) return;
    extentRenderPumps.delete(viewer);
    try { state.remove?.(); } catch { /* 视图已销毁 */ }
}

/**
 * 同步推进 DataSourceDisplay 并在 requestRenderMode 下有界泵送后续帧。
 *
 * 根因：Cesium 贴地矩形（classificationType: TERRAIN）、clampToGround 折线与贴地标牌
 * 在按需渲染模式下需多帧异步构建完成；仅调用一次 scene.requestRender() 常导致
 * 静止视角下「点击无反应 / 必须移动屏幕才出现」。
 */
export function flushCesiumExtentRender(viewer: any, frames = 10): void {
    if (!isCesiumViewerAlive(viewer)) return;
    const scene = viewer.scene;
    if (!scene) return;
    try {
        if (viewer.dataSourceDisplay?.update && viewer.clock?.currentTime !== undefined) {
            viewer.dataSourceDisplay.update(viewer.clock.currentTime);
        }
    } catch {
        /* 视图销毁/时序异常时忽略 */
    }
    const extraFrames = Math.max(0, Math.floor(frames));
    const state = extentRenderPumps.get(viewer);
    if (state) {
        state.remaining = Math.max(state.remaining, extraFrames);
    } else if (extraFrames > 0 && typeof scene.postRender?.addEventListener === 'function') {
        const nextState: ExtentRenderPumpState = { remaining: extraFrames, remove: null };
        const onPostRender = () => {
            if (!isCesiumViewerAlive(viewer)) {
                cancelCesiumExtentRenderPump(viewer);
                return;
            }
            nextState.remaining -= 1;
            if (nextState.remaining <= 0) {
                cancelCesiumExtentRenderPump(viewer);
                return;
            }
            try { viewer.scene?.requestRender?.(); } catch { /* 忽略 */ }
        };
        try {
            const ret = scene.postRender.addEventListener(onPostRender);
            nextState.remove = typeof ret === 'function'
                ? ret
                : () => scene.postRender?.removeEventListener?.(onPostRender);
            extentRenderPumps.set(viewer, nextState);
        } catch {
            /* 忽略 */
        }
    }
    try { scene.requestRender?.(); } catch { /* 视图已销毁时忽略 */ }
}

export function safeCesiumRequestRender(viewer: any): void {
    flushCesiumExtentRender(viewer, 6);
}

/** 单点地表拾取：地形开启/大倾角时优先 globe.pick，回退椭球面 pickEllipsoid。 */
function pickGroundCartesian(viewer: any, pos: any): any {
    if (!pos) return null;
    const scene = viewer?.scene;
    if (typeof viewer?.camera?.getPickRay === 'function' && typeof scene?.globe?.pick === 'function') {
        try {
            const ray = viewer.camera.getPickRay(pos);
            const hit = ray ? scene.globe.pick(ray, scene) : null;
            if (hit) return hit;
        } catch {
            /* 回退椭球拾取 */
        }
    }
    try {
        return viewer?.camera?.pickEllipsoid?.(pos, scene?.globe?.ellipsoid) ?? null;
    } catch {
        return null;
    }
}

/** 屏幕两点转 WGS-84 bbox（锁定比例时在 EPSG:3857 空间按锚点约束）。 */
export function pickScreenBoxLonLat(
    viewer: any,
    Cesium: any,
    a: any,
    b: any,
    lockedRatio: number | null,
    computeAnchored: (start: [number, number], end: [number, number], ratio: number) => [number, number, number, number],
): number[] | null {
    const pick = (pos: any): [number, number] | null => {
        try {
            const c = pickGroundCartesian(viewer, pos);
            const g = c ? Cesium.Cartographic.fromCartesian(c) : null;
            return g ? [Cesium.Math.toDegrees(g.longitude), Cesium.Math.toDegrees(g.latitude)] : null;
        } catch {
            return null;
        }
    };
    const pa = pick(a);
    const pb = pick(b);
    if (!pa || !pb) return null;
    const [w, s, e, n] = lockedRatio
        ? computeAnchored(pa, pb, lockedRatio)
        : [Math.min(pa[0], pb[0]), Math.min(pa[1], pb[1]), Math.max(pa[0], pb[0]), Math.max(pa[1], pb[1])];
    if (![w, s, e, n].every(Number.isFinite) || e - w < 1e-6 || n - s < 1e-6) return null;
    return [w, s, e, n];
}

/** 防止点击范围框自身弹出 Cesium InfoBox。 */
export function attachExtentSelectedEntityGuard(
    viewer: any,
    isOwnEntity: (entity: any) => boolean,
): (() => void) | null {
    const event = isCesiumViewerAlive(viewer) ? viewer.selectedEntityChanged : null;
    if (typeof event?.addEventListener !== 'function') return null;
    const handler = (entity: any) => {
        if (entity && isOwnEntity(entity)) {
            try { if (isCesiumViewerAlive(viewer)) viewer.selectedEntity = undefined; } catch { /* 忽略 */ }
        }
    };
    event.addEventListener(handler);
    return () => event.removeEventListener?.(handler);
}

/** 创建/复用贴地预览矩形覆盖层实体（拖拽期支持 CallbackProperty）。 */
export function ensureExtentRectEntity(
    viewer: any,
    Cesium: any,
    existing: any,
    getDragRect: () => any,
    useDragCallback: boolean,
): any {
    if (existing && viewer.entities.contains(existing)) return existing;
    const p = resolveExtentFramePalette();
    const coordsProp = useDragCallback && typeof Cesium.CallbackProperty === 'function'
        ? new Cesium.CallbackProperty(getDragRect, false)
        : Cesium.Rectangle.fromDegrees(0, 0, 0, 0);
    return viewer.entities.add({
        name: OVERLAY_NAME,
        properties: buildNonInteractiveOverlayMeta(Cesium),
        rectangle: {
            coordinates: coordsProp,
            material: Cesium.Color.fromCssColorString(p.previewFill),
            outline: false,
            classificationType: Cesium.ClassificationType?.TERRAIN,
        },
    });
}

export interface CameraControlSnapshot {
    enableRotate?: boolean;
    enableTranslate?: boolean;
    enableTilt?: boolean;
}

/** 锁定拖拽框选期间的相机控制（返回原始快照供结束时还原）。 */
export function lockExtentCameraControls(viewer: any): CameraControlSnapshot | null {
    const controller = viewer?.scene?.screenSpaceCameraController;
    if (!controller) return null;
    const snapshot: CameraControlSnapshot = {
        enableRotate: controller.enableRotate,
        enableTranslate: controller.enableTranslate,
        enableTilt: controller.enableTilt,
    };
    if (typeof controller.enableRotate === 'boolean') controller.enableRotate = false;
    if (typeof controller.enableTranslate === 'boolean') controller.enableTranslate = false;
    if (typeof controller.enableTilt === 'boolean') controller.enableTilt = false;
    return snapshot;
}

/** 绑定窗口级框选兜底（画布外松开鼠标 / Escape / 窗口失焦），防止 picking 卡死。 */
export function attachExtentWindowPickGuards(opts: {
    isActive: () => boolean;
    onReleaseFallback: () => void;
    onCancel: () => void;
}): { detach: () => void; clearReleaseTimer: () => void } {
    if (typeof window === 'undefined') {
        return { detach: () => {}, clearReleaseTimer: () => {} };
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearReleaseTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };
    const onWindowPointerUp = () => {
        if (!opts.isActive()) return;
        clearReleaseTimer();
        // 让画布自身的 LEFT_UP 优先执行；仅当事件未命中画布时由兜底收尾
        timer = setTimeout(() => {
            timer = null;
            opts.onReleaseFallback();
        }, 0);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            opts.onCancel();
        }
    };
    const onWindowBlur = () => opts.onCancel();
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('mouseup', onWindowPointerUp);
    window.addEventListener('keydown', onWindowKeyDown, true);
    window.addEventListener('blur', onWindowBlur);
    return {
        clearReleaseTimer,
        detach: () => {
            clearReleaseTimer();
            window.removeEventListener('pointerup', onWindowPointerUp);
            window.removeEventListener('mouseup', onWindowPointerUp);
            window.removeEventListener('keydown', onWindowKeyDown, true);
            window.removeEventListener('blur', onWindowBlur);
        },
    };
}

export interface ExtentTocDiagnostics {
    hasMap: boolean;
    mapLayers: number;
    managed: number;
    noExtent: number;
    noBbox: number;
}

/** 实时读取图层树范围候选并汇总空态诊断。 */
export async function loadExtentTocCandidates(opts: {
    fromProp: any[];
    tocSourceLoader: (() => Promise<any[]> | any[]) | null;
    hasRegisteredReader: () => boolean;
    readRegistered: () => any[];
    buildFromMap: (map: any) => any[];
    getDiagnostics: () => { managed: number; managedWithoutExtent: number; managedWithoutBbox: number };
    olMap: any;
}): Promise<{ candidates: any[]; diag: ExtentTocDiagnostics | null }> {
    if (opts.fromProp.length) return { candidates: opts.fromProp, diag: null };
    let candidates: any[] = [];
    try {
        if (opts.tocSourceLoader) {
            const list = await opts.tocSourceLoader();
            candidates = Array.isArray(list) ? list : [];
        } else if (opts.hasRegisteredReader()) {
            candidates = opts.readRegistered();
        }
        if (!candidates.length) candidates = opts.buildFromMap(opts.olMap);
    } catch (error) {
        console.warn('[extent] 读取图层清单失败', error);
        candidates = [];
    }
    const allLayers = opts.olMap?.getLayers?.().getArray?.() || [];
    const last = opts.getDiagnostics();
    const diag: ExtentTocDiagnostics = {
        hasMap: Boolean(opts.olMap),
        mapLayers: allLayers.length,
        managed: last.managed || allLayers.filter((layer: any) => layer?.get?.('managedLayerId')).length,
        noExtent: last.managedWithoutExtent,
        noBbox: last.managedWithoutBbox,
    };
    if (!candidates.length) console.warn('[extent] 候选为空', diag);
    return { candidates, diag };
}

/** 校验范围覆盖层的填充矩形与装饰实体是否仍挂载在 viewer.entities 中。 */
export function areCesiumExtentEntitiesAlive(viewer: any, rectEntity: any, frameEntities: any[]): boolean {
    if (!rectEntity || !frameEntities.length) return false;
    if (typeof viewer?.entities?.contains !== 'function') return true;
    return viewer.entities.contains(rectEntity)
        && frameEntities.every((entity: any) => viewer.entities.contains(entity));
}

/** 格式化 WGS-84 bbox 摘要文本。 */
export function formatCesiumExtentBox(bbox: number[], digits = 4): string {
    if (!Array.isArray(bbox) || bbox.length < 4) return '';
    return `${bbox[0].toFixed(digits)},${bbox[1].toFixed(digits)} → ${bbox[2].toFixed(digits)},${bbox[3].toFixed(digits)}`;
}

/** 绑定 Cesium 框选拖拽事件（LEFT_DOWN / MOUSE_MOVE / LEFT_UP / RIGHT_CLICK）。 */
export function createCesiumExtentPickHandler(opts: {
    viewer: any;
    Cesium: any;
    isPicking: () => boolean;
    onDown: (pos: any) => void;
    onMove: (endPos: any) => void;
    onUp: (pos: any) => void;
    onCancel: () => void;
}): any {
    const handler = new opts.Cesium.ScreenSpaceEventHandler(opts.viewer.scene.canvas);
    handler.setInputAction((movement: any) => {
        opts.onDown(movement.position?.clone?.() || movement.position);
    }, opts.Cesium.ScreenSpaceEventType.LEFT_DOWN);
    handler.setInputAction((movement: any) => {
        if (!opts.isPicking()) return;
        opts.onMove(movement.endPosition);
    }, opts.Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    handler.setInputAction((movement: any) => {
        opts.onUp(movement.position);
    }, opts.Cesium.ScreenSpaceEventType.LEFT_UP);
    if (opts.Cesium.ScreenSpaceEventType.RIGHT_CLICK !== undefined) {
        handler.setInputAction(() => {
            if (opts.isPicking()) opts.onCancel();
        }, opts.Cesium.ScreenSpaceEventType.RIGHT_CLICK);
    }
    return handler;
}

/** 结束拾取并安全销毁 handler / 恢复相机控制状态（兼容旧 boolean 快照）。 */
export function disposeExtentPickHandler(
    pickHandler: any,
    viewer: any,
    savedControls: CameraControlSnapshot | boolean | null,
): void {
    if (pickHandler) {
        try { pickHandler.destroy(); } catch { /* 忽略 */ }
    }
    if (isCesiumViewerAlive(viewer)) {
        try {
            const controller = viewer.scene?.screenSpaceCameraController;
            if (!controller || savedControls === null || savedControls === undefined) return;
            if (typeof savedControls === 'boolean') {
                controller.enableRotate = savedControls;
                return;
            }
            if (typeof savedControls.enableRotate === 'boolean') controller.enableRotate = savedControls.enableRotate;
            if (typeof savedControls.enableTranslate === 'boolean') controller.enableTranslate = savedControls.enableTranslate;
            if (typeof savedControls.enableTilt === 'boolean') controller.enableTilt = savedControls.enableTilt;
        } catch { /* 视图已销毁时忽略 */ }
    }
}

function sampleFallbackViewBbox(viewer: any, Cesium: any): [number, number, number, number] | null {
    const canvas = viewer?.scene?.canvas;
    const width = Number(canvas?.clientWidth || canvas?.width || 0);
    const height = Number(canvas?.clientHeight || canvas?.height || 0);
    if (!(width > 0) || !(height > 0) || !Cesium?.Cartographic?.fromCartesian || !Cesium?.Math?.toDegrees) {
        return null;
    }
    const fractions: Array<[number, number]> = [
        [0.08, 0.25], [0.92, 0.25],
        [0.08, 0.55], [0.5, 0.5], [0.92, 0.55],
        [0.08, 0.88], [0.5, 0.88], [0.92, 0.88],
    ];
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    let hitCount = 0;
    for (const [fx, fy] of fractions) {
        const pos = typeof Cesium.Cartesian2 === 'function'
            ? new Cesium.Cartesian2(width * fx, height * fy)
            : { x: width * fx, y: height * fy };
        const cartesian = pickGroundCartesian(viewer, pos);
        const carto = cartesian ? Cesium.Cartographic.fromCartesian(cartesian) : null;
        if (!carto) continue;
        const lon = Cesium.Math.toDegrees(carto.longitude);
        const lat = Cesium.Math.toDegrees(carto.latitude);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        minLon = Math.min(minLon, lon);
        minLat = Math.min(minLat, lat);
        maxLon = Math.max(maxLon, lon);
        maxLat = Math.max(maxLat, lat);
        hitCount += 1;
    }
    if (hitCount < 2 || maxLon <= minLon || maxLat <= minLat || maxLon - minLon >= 180) {
        return null;
    }
    const clampedMinLat = Math.max(-85, minLat);
    const clampedMaxLat = Math.min(85, maxLat);
    if (clampedMaxLat <= clampedMinLat) return null;
    return [minLon, clampedMinLat, maxLon, clampedMaxLat];
}

/** 解析当前 Cesium 视图范围为 WGS-84 bbox 并按比例策略内接/内缩（倾斜视角自动回退多点采样）。 */
export function readCesiumViewExtent(
    viewer: any,
    ratio: number | null,
    fitCentered: (bbox: [number, number, number, number], r: number, mode: 'inscribe' | 'preserve-area', scale: number) => [number, number, number, number],
    inset: (bbox: [number, number, number, number], scale: number) => [number, number, number, number],
    Cesium?: any,
): [number, number, number, number] | null {
    let raw: [number, number, number, number] | null = null;
    let rect: any;
    try { rect = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid); } catch { rect = null; }
    if (rect) {
        const toDeg = (rad: number) => (Number(rad) * 180) / Math.PI;
        const candidate: [number, number, number, number] = [toDeg(rect.west), toDeg(rect.south), toDeg(rect.east), toDeg(rect.north)];
        if (candidate.every(Number.isFinite) && candidate[2] > candidate[0] && candidate[3] > candidate[1]) {
            raw = candidate;
        }
    }
    if (!raw) {
        raw = sampleFallbackViewBbox(viewer, Cesium);
    }
    if (!raw) return null;
    return ratio ? fitCentered(raw, ratio, 'inscribe', 0.92) : inset(raw, 0.92);
}

const OVERLAY_NAME = '__extent_picker_overlay__';

function makeLineMaterial(Cesium: any, colorCss: string, haloCss: string, outlineWidth: number) {
    const color = Cesium.Color.fromCssColorString(colorCss);
    return typeof Cesium.PolylineOutlineMaterialProperty === 'function'
        ? new Cesium.PolylineOutlineMaterialProperty({
            color,
            outlineWidth,
            outlineColor: Cesium.Color.fromCssColorString(haloCss),
        })
        : color;
}

function toCartesians(Cesium: any, pts: FramePoint[]) {
    return typeof Cesium.Cartesian3?.fromDegreesArray === 'function'
        ? Cesium.Cartesian3.fromDegreesArray(pts.flat())
        : pts;
}

export function createCesiumExtentFrame(): CesiumExtentFrameController {
    let entities: any[] = [];
    let borderPolyline: any = null;
    let previewPositions: any = null;

    const clear = (viewer: any): void => {
        for (const entity of entities) {
            try {
                viewer?.entities?.remove?.(entity);
            } catch {
                // 视图已销毁时忽略
            }
        }
        entities = [];
        borderPolyline = null;
        previewPositions = null;
    };

    const updatePreviewBorder = (viewer: any, Cesium: any, bbox: number[]): void => {
        if (!viewer?.entities?.add) return;
        const positions = toCartesians(Cesium, buildRectRingCoords(bbox[0], bbox[1], bbox[2], bbox[3]));
        previewPositions = positions;
        if (borderPolyline) {
            if (typeof Cesium.CallbackProperty !== 'function') {
                borderPolyline.polyline.positions = positions;
            }
            flushCesiumExtentRender(viewer, 4);
            return;
        }
        const p = resolveExtentFramePalette();
        const posProp = typeof Cesium.CallbackProperty === 'function'
            ? new Cesium.CallbackProperty(() => previewPositions, false)
            : positions;
        const entity = viewer.entities.add({
            name: OVERLAY_NAME,
            properties: buildNonInteractiveOverlayMeta(Cesium),
            polyline: {
                positions: posProp,
                clampToGround: true,
                arcType: Cesium.ArcType?.RHUMB,
                width: 3.5,
                material: makeLineMaterial(Cesium, p.previewStroke, p.previewHalo, 1.5),
                zIndex: 0,
            },
        });
        borderPolyline = entity;
        entities.push(entity);
        flushCesiumExtentRender(viewer, 4);
    };

    const rebuildCommittedFrame = (viewer: any, Cesium: any, bbox: number[]): void => {
        clear(viewer);
        if (!viewer?.entities?.add) return;
        const p = resolveExtentFramePalette();
        const addLine = (pts: FramePoint[], width: number, stroke: string, outlineWidth: number, zIndex: number) => {
            const entity = viewer.entities.add({
                name: OVERLAY_NAME,
                properties: buildNonInteractiveOverlayMeta(Cesium),
                polyline: {
                    positions: toCartesians(Cesium, pts),
                    clampToGround: true,
                    arcType: Cesium.ArcType?.RHUMB,
                    width,
                    material: makeLineMaterial(Cesium, stroke, p.overlayHalo, outlineWidth),
                    zIndex,
                },
            });
            entities.push(entity);
        };

        const [w, s, e, n] = bbox;
        addLine(buildRectRingCoords(w, s, e, n), 4, p.overlayStroke, 1.8, 0);
        const cosLat = Math.max(0.1, Math.cos(((s + n) * Math.PI) / 360));
        const minSpan = Math.min((e - w) * cosLat, n - s) * 0.16;
        const armX = minSpan / cosLat;
        const armY = minSpan;
        for (const pts of buildCornerBracketCoords(w, s, e, n, armX, armY)) {
            addLine(pts, 7, p.cornerStroke, 1.5, 1);
        }

        const labelText = formatExtentFrameLabel(bbox);
        if (labelText && typeof Cesium.Cartesian3?.fromDegrees === 'function') {
            entities.push(viewer.entities.add({
                name: OVERLAY_NAME,
                properties: buildNonInteractiveOverlayMeta(Cesium),
                position: Cesium.Cartesian3.fromDegrees((w + e) / 2, n),
                label: {
                    text: labelText,
                    font: '600 11px system-ui, -apple-system, sans-serif',
                    fillColor: Cesium.Color.fromCssColorString(p.labelText),
                    showBackground: true,
                    backgroundColor: Cesium.Color.fromCssColorString(p.labelBg),
                    backgroundPadding: typeof Cesium.Cartesian2 === 'function' ? new Cesium.Cartesian2(8, 4) : undefined,
                    pixelOffset: typeof Cesium.Cartesian2 === 'function' ? new Cesium.Cartesian2(0, -10) : undefined,
                    heightReference: Cesium.HeightReference?.CLAMP_TO_GROUND,
                    horizontalOrigin: Cesium.HorizontalOrigin?.CENTER,
                    verticalOrigin: Cesium.VerticalOrigin?.BOTTOM,
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
            }));
        }
    };

    return {
        get entities() {
            return entities;
        },
        contains: (entity: any) => entities.includes(entity),
        setVisible: (visible: boolean) => {
            for (const entity of entities) entity.show = visible;
        },
        clear,
        updatePreviewBorder,
        rebuildCommittedFrame,
    };
}
