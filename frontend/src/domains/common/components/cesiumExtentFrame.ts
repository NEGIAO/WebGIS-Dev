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
        const armX = (e - w) * 0.14;
        const armY = (n - s) * 0.14;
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
