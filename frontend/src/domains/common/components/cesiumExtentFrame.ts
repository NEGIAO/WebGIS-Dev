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

export function safeCesiumRequestRender(viewer: any): void {
    if (!isCesiumViewerAlive(viewer)) return;
    try { viewer.scene?.requestRender?.(); } catch { /* 视图已销毁时忽略 */ }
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
            const c = viewer.camera.pickEllipsoid(pos, viewer.scene.globe.ellipsoid);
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

/** 结束拾取并安全销毁 handler / 恢复相机旋转状态。 */
export function disposeExtentPickHandler(pickHandler: any, viewer: any, savedEnableRotate: any): void {
    if (pickHandler) {
        try { pickHandler.destroy(); } catch { /* 忽略 */ }
    }
    if (isCesiumViewerAlive(viewer)) {
        try {
            const controller = viewer.scene?.screenSpaceCameraController;
            if (controller && savedEnableRotate !== null) controller.enableRotate = savedEnableRotate;
        } catch { /* 视图已销毁时忽略 */ }
    }
}

/** 解析当前 Cesium 视图范围为 WGS-84 bbox 并按比例策略内接/内缩。 */
export function readCesiumViewExtent(
    viewer: any,
    ratio: number | null,
    fitCentered: (bbox: [number, number, number, number], r: number, mode: 'inscribe' | 'preserve-area', scale: number) => [number, number, number, number],
    inset: (bbox: [number, number, number, number], scale: number) => [number, number, number, number],
): [number, number, number, number] | null {
    let rect: any;
    try { rect = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid); } catch { rect = null; }
    if (!rect) return null;
    const toDeg = (rad: number) => (Number(rad) * 180) / Math.PI;
    const raw: [number, number, number, number] = [toDeg(rect.west), toDeg(rect.south), toDeg(rect.east), toDeg(rect.north)];
    if (!raw.every(Number.isFinite) || raw[2] <= raw[0] || raw[3] <= raw[1]) return null;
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
            if (!viewer.isDestroyed?.()) viewer.scene?.requestRender?.();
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
        if (!viewer.isDestroyed?.()) viewer.scene?.requestRender?.();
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
