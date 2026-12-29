/**
 * useCesiumDrawMeasure.ts — Cesium 绘制 / 测量管理器
 * 三态状态机：multi(线/面/测距/测面) · anchor(矩形/圆) · two-point(测高距/方位角)
 * 详情见 drawEntityFactory.ts / drawHandleRegistry.ts / drawMeasureSpec.ts。
 */

import { formatDistanceMeasure, formatAreaMeasure } from '@common/map-view/units';
import { pickEarthPoint } from './scenePicker';
import {
    createDrawEntityFactory,
    type MeasureOptions,
} from './drawEntityFactory';
import type { DrawStyleParams } from '../../stores/useDrawMeasureStore';
import { createDrawMeasureCalc } from './drawMeasureCalc';
import { createDrawHandleRegistry } from './drawHandleRegistry';
import { type ShapeType, MIN_POINTS, MULTI_CLICK_TYPES, TWO_POINT_TYPES, interactionModelOf, normalizeType } from './drawMeasureSpec';
import { circleRingLonLats, polygonAreaPerimeter, rectangleMetrics } from '../../utils/drawGeometry';
import { createStyleDocument, resolvePresentation } from '@common/portrayal';
import { cesiumLabelOptions } from '../../services/portrayal/cesiumLabelStyle';
import { pooledCesiumMaterial, presentationColor } from '../../services/portrayal/cesiumMaterialPool';

/**
 * 默认绘制样式：与 OL `drawingToolRegistry.DEFAULT_DRAWING_STYLE_PARAMS` 视觉对齐。
 * 域边界禁止反向 import @ol，故本地常量化；改这里需同步改 OL 侧，保持双引擎观感一致。
 */
const DRAW_PRESET = resolvePresentation(createStyleDocument(undefined, 'draw')).symbol;
const DEFAULT_STYLE = Object.freeze({
    fillColor: DRAW_PRESET.fillColor,
    fillOpacity: DRAW_PRESET.fillOpacity,
    outlineColor: DRAW_PRESET.strokeColor,
    outlineWidth: DRAW_PRESET.strokeWidth,
    showVertices: true,
    vertexSize: 8,
});

/** 测量开关默认值：默认开启测量（面板可关成「只绘制」） */
const DEFAULT_MEASURE_OPTIONS = Object.freeze({
    measure: true,
    showArea: true,
    showPerimeter: true,
});

/** 双击结束去重阈值（屏幕像素） */
const DUPLICATE_CLICK_PX = 3;

export interface CesiumDrawMeasureDeps {
    getCesium: () => any;
    getViewer: () => any;
    cesiumLayersStore: any;
    getLabel?: (key: string) => string;
    onResult?: (result: any) => void;
    onStateChange?: (state: { drawing: boolean; mode: string | null; clickCount: number }) => void;
    onReject?: (code: string) => void;
    onRemoved?: (id: string) => void;
}

export function createCesiumDrawMeasureFeature({
    getCesium,
    getViewer,
    cesiumLayersStore,
    getLabel,
    onResult,
    onStateChange,
    onReject,
    onRemoved,
}: CesiumDrawMeasureDeps) {
    /** 进行中的交互态 */
    let active: any = null;
    /** 交互期间暂存的 Cesium 默认双击回调（结束/取消后必须恢复，否则默认双击缩放永久失效） */
    let savedDefaultDoubleClick: { handler: any; action: any } | null = null;
    let escapeListener: ((e: KeyboardEvent) => void) | null = null;

    const styleParams: DrawStyleParams = { ...DEFAULT_STYLE };
    const measureOptions: MeasureOptions = { ...DEFAULT_MEASURE_OPTIONS };

    const factory = createDrawEntityFactory({ getCesium, getViewer, getLabel });

    // ────────────────────────── 内部工具 ──────────────────────────
    const {
        toLonLat,
        surfacePolylineLength,
        centroidOf,
        isFiniteCartesian,
        rectangleFromPoints,
        groundDistanceOf,
        buildPayload,
        toPlainResult,
    } = createDrawMeasureCalc({
        getCesium,
        getMeasureOptions: () => measureOptions,
        labelOf: (key) => factory.labelOf(key),
    });

    const getC = () => getCesium?.();
    const viewerAlive = () => { const viewer = getViewer?.(); return !!viewer && !viewer.isDestroyed?.(); };
    const requestSceneRender = () => { const v = getViewer?.(); if (v && !v.isDestroyed?.()) v.scene?.requestRender?.(); };

    function emitState() {
        try {
            onStateChange?.({
                drawing: !!active,
                mode: active?.type || null,
                clickCount: active?.clicks?.length || 0,
            });
        } catch {
            /* 回调异常不得影响绘制主流程 */
        }
    }

    // ────────────────────────── 交互生命周期清理 ──────────────────────────

    /** 摘除预览实体与事件处理器（不含成品） */
    function teardown() {
        if (escapeListener && typeof window !== 'undefined') {
            window.removeEventListener('keydown', escapeListener);
            escapeListener = null;
        }
        if (active?.handler) {
            try {
                active.handler.destroy();
            } catch {
                /* ignore */
            }
        }
        if (active) {
            if (active.moveRafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(active.moveRafId);
            active.moveRafId = null; active.pendingMovePos = null;
            active.sketch.forEach((entity: any) => {
                try {
                    getViewer()?.entities.remove(entity);
                } catch {
                    /* viewer 可能已销毁 */
                }
            });
            active.sketch = [];
            if (active.previewLabel) {
                try {
                    getViewer()?.entities.remove(active.previewLabel);
                } catch {
                    /* viewer 可能已销毁 */
                }
                active.previewLabel = null;
            }
        }
        active = null;
        restoreDefaultDoubleClick();
        requestSceneRender();
        emitState();
    }

    /** 放弃当前交互（成品不受影响） */
    function cancelActive() {
        if (!active) return;
        teardown();
    }

    // 成品句柄表与顶点编辑会话委托给子模块
    const handleRegistry = createDrawHandleRegistry({
        getCesium,
        getViewer,
        viewerAlive,
        cesiumLayersStore,
        factory,
        styleParams,
        measureOptions,
        toLonLat,
        surfacePolylineLength,
        isFiniteCartesian,
        toPlainResult,
        onResult,
        onRemoved,
        cancelActive,
    });

    // ────────────────────────── 预览 ──────────────────────────

    /** 关闭默认双击追踪（否则双击会拉近相机 / 追踪实体），并暂存原回调以便交互结束后恢复 */
    function disableDefaultDoubleClick() {
        try {
            const C = getC();
            const widgetHandler = getViewer().cesiumWidget.screenSpaceEventHandler;
            if (!C || !widgetHandler) return;
            const eventType = C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK;
            const existing =
                typeof widgetHandler.getInputAction === 'function'
                    ? widgetHandler.getInputAction(eventType)
                    : undefined;
            if (existing && !savedDefaultDoubleClick) {
                savedDefaultDoubleClick = { handler: widgetHandler, action: existing };
            }
            widgetHandler.removeInputAction(eventType);
        } catch {
            /* viewer 未就绪时忽略 */
        }
    }

    /** 恢复交互前被移除的 Cesium 默认双击回调（幂等；viewer 重建/销毁时静默跳过） */
    function restoreDefaultDoubleClick() {
        const saved = savedDefaultDoubleClick;
        savedDefaultDoubleClick = null;
        if (!saved) return;
        try {
            const C = getC();
            const eventType = C?.ScreenSpaceEventType?.LEFT_DOUBLE_CLICK;
            if (!eventType) return;
            // 若交互期间已有其它逻辑重新注册了双击回调，不覆盖
            if (typeof saved.handler.getInputAction === 'function' && saved.handler.getInputAction(eventType)) {
                return;
            }
            saved.handler.setInputAction(saved.action, eventType);
        } catch {
            /* viewer 可能已销毁 */
        }
    }

    /** 预览：当前已取点 + 鼠标悬停点 */
    function dynamicPositions() {
        if (!active) return [];
        const list = [...active.clicks];
        if (active.cursorPos) list.push(active.cursorPos);
        return list;
    }

    /** 预览标注文本与锚点（线显长度、面显面积；矩形/圆显面积或半径） */
    function updatePreviewLabel() {
        if (!active?.previewLabel) return;
        const C = getC();
        const type = active.type;
        const positions = dynamicPositions().filter(isFiniteCartesian);

        let text = '';
        let anchor: any = null;

        if (MULTI_CLICK_TYPES.has(type)) {
            if (positions.length >= 2) {
                const lonLats = positions.map(toLonLat);
                if (type === 'Polygon' || type === 'MeasureArea') {
                    const { area } = polygonAreaPerimeter(lonLats as any);
                    if (positions.length >= 3) {
                        text = formatAreaMeasure(area);
                        anchor = centroidOf(positions);
                    }
                } else {
                    text = formatDistanceMeasure(surfacePolylineLength(positions));
                    anchor = positions[positions.length - 1];
                }
            }
        } else if (type === 'Rectangle' && active.previewRect) {
            const r = active.previewRect;
            const { area } = rectangleMetrics(r);
            text = formatAreaMeasure(area);
            anchor = C.Cartesian3.fromDegrees(
                (r.west + r.east) / 2,
                (r.south + r.north) / 2,
            );
        } else if (type === 'Circle' && active.previewRadius && active.anchor) {
            text = formatDistanceMeasure(active.previewRadius);
            anchor = active.anchor;
        } else if (TWO_POINT_TYPES.has(type) && positions.length >= 2) {
            text = formatDistanceMeasure(groundDistanceOf(positions[0], positions[1]));
            anchor = positions[positions.length - 1];
        }

        active.previewLabel.label.text = text;
        if (anchor && isFiniteCartesian(anchor)) {
            active.previewLabel.position = C.Cartesian3.clone(anchor, new C.Cartesian3());
            active.previewLabel.show = true;
        } else {
            active.previewLabel.show = false;
        }
    }

    /** 建预览实体（按交互模型分派） */
    function buildPreview() {
        const viewer = getViewer();
        const C = getC();
        const type = active.type;
        const model = active.model;
        const sketchSymbol = resolvePresentation(
            createStyleDocument(undefined, type.startsWith('Measure') ? 'measure' : 'draw'),
            { state: 'sketch' },
        ).symbol;
        const sketchLineMat = pooledCesiumMaterial(C, { color: sketchSymbol.strokeColor, opacity: sketchSymbol.strokeOpacity });
        const sketchFillMat = pooledCesiumMaterial(C, { color: sketchSymbol.fillColor, opacity: sketchSymbol.fillOpacity });

        if (model === 'multi') {
            const isClosed = type === 'Polygon' || type === 'MeasureArea';
            active.sketch.push(
                viewer.entities.add({
                    polyline: {
                        positions: new C.CallbackProperty(() => dynamicPositions(), false),
                        width: styleParams.outlineWidth + 1,
                        material: sketchLineMat,
                        clampToGround: true,
                    },
                }),
            );
            if (isClosed) {
                active.sketch.push(
                    viewer.entities.add({
                        polygon: {
                            hierarchy: new C.CallbackProperty(() => {
                                const p = dynamicPositions();
                                return p.length >= 3 ? new C.PolygonHierarchy(p) : undefined;
                            }, false),
                            material: sketchFillMat,
                            classificationType: C.ClassificationType.TERRAIN,
                        },
                    }),
                );
            }
        } else if (type === 'Rectangle') {
            const rectFillEntity = viewer.entities.add({
                show: Boolean(active?.previewRect),
                rectangle: {
                    coordinates: new C.CallbackProperty(() => {
                        const r = active?.previewRect;
                        if (!r || r.west === r.east || r.south === r.north) return undefined;
                        return C.Rectangle.fromDegrees(r.west, r.south, r.east, r.north);
                    }, false),
                    material: sketchFillMat,
                    classificationType: C.ClassificationType.TERRAIN,
                },
            });
            active.rectFillEntity = rectFillEntity;
            active.sketch.push(rectFillEntity);
            active.sketch.push(
                viewer.entities.add({
                    polyline: {
                        positions: new C.CallbackProperty(() => {
                            const r = active?.previewRect;
                            if (!r) return [];
                            return C.Cartesian3.fromDegreesArray([
                                r.west, r.south,
                                r.west, r.north,
                                r.east, r.north,
                                r.east, r.south,
                                r.west, r.south,
                            ]);
                        }, false),
                        width: styleParams.outlineWidth + 1,
                        material: sketchLineMat,
                        clampToGround: true,
                    },
                }),
            );
        } else if (type === 'Circle') {
            let cachedAnchor: any = null;
            let cachedRadius = -1;
            let cachedRing: any[] = [];
            let cachedClosedRing: any[] = [];
            const ringOf = () => {
                if (!active?.anchor || !active.previewRadius) return [];
                if (active.anchor === cachedAnchor && active.previewRadius === cachedRadius) {
                    return cachedRing;
                }
                cachedAnchor = active.anchor;
                cachedRadius = active.previewRadius;
                const center = toLonLat(active.anchor);
                cachedRing = circleRingLonLats(center as any, active.previewRadius).map(([lon, lat]) =>
                    C.Cartesian3.fromDegrees(lon, lat),
                );
                cachedClosedRing = cachedRing.length ? [...cachedRing, cachedRing[0]] : [];
                return cachedRing;
            };
            active.sketch.push(
                viewer.entities.add({
                    polyline: {
                        positions: new C.CallbackProperty(() => {
                            const ring = ringOf();
                            return ring.length ? cachedClosedRing : [];
                        }, false),
                        width: styleParams.outlineWidth + 1,
                        material: sketchLineMat,
                        clampToGround: true,
                    },
                }),
            );
            active.sketch.push(
                viewer.entities.add({
                    polygon: {
                        hierarchy: new C.CallbackProperty(() => {
                            const ring = ringOf();
                            return ring.length > 2 ? new C.PolygonHierarchy(ring) : undefined;
                        }, false),
                        material: sketchFillMat,
                        classificationType: C.ClassificationType.TERRAIN,
                    },
                }),
            );
        } else if (model === 'two-point') {
            active.sketch.push(
                viewer.entities.add({
                    polyline: {
                        positions: new C.CallbackProperty(() => dynamicPositions(), false),
                        width: 2,
                        material: sketchLineMat,
                        clampToGround: type === 'MeasureAzimuth',
                    },
                }),
            );
        }

        active.previewLabel = viewer.entities.add({
            position: C.Cartesian3.ZERO,
            show: false,
            label: cesiumLabelOptions(C, resolvePresentation(createStyleDocument(undefined, 'measure')).label, '', false),
        });
    }

    // ────────────────────────── 事件 ──────────────────────────

    function addClickMarker(position: any) {
        const C = getC();
        const vertexSymbol = resolvePresentation(createStyleDocument(undefined, 'draw')).symbol;
        active.sketch.push(
            getViewer().entities.add({
                position,
                point: {
                    pixelSize: styleParams.vertexSize,
                    color: presentationColor(C, vertexSymbol.strokeColor, 1),
                    outlineColor: C.Color.WHITE,
                    outlineWidth: 1,
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
            }),
        );
    }

    function handleLeftClick(movement: any) {
        if (!active) return;
        const picked = pickEarthPoint({ getCesium, getViewer, pixel: movement.position });
        if (!picked) return;

        const model = active.model;

        if (model === 'single') {
            active.clicks = [picked];
            finishInteraction('gesture');
            return;
        }

        if (model === 'two-point') {
            active.clicks.push(picked);
            active.clickPixels.push({ x: movement.position.x, y: movement.position.y });
            addClickMarker(picked);
            if (active.clicks.length >= 2) finishInteraction('gesture');
            else { requestSceneRender(); emitState(); }
            return;
        }

        if (model === 'anchor') {
            if (!active.anchor) {
                active.anchor = picked;
                addClickMarker(picked);
                requestSceneRender();
                emitState();
            } else {
                if (active.type === 'Rectangle') {
                    const rect = rectangleFromPoints(active.anchor, picked);
                    if (rect.west === rect.east || rect.south === rect.north) return;
                    active.previewRect = rect;
                    if (active.rectFillEntity) active.rectFillEntity.show = true;
                } else {
                    active.previewRadius = groundDistanceOf(active.anchor, picked);
                }
                active.clicks = [active.anchor, picked];
                finishInteraction('gesture');
            }
            return;
        }

        // multi
        active.clicks.push(picked);
        active.clickPixels.push({ x: movement.position.x, y: movement.position.y });
        addClickMarker(picked);
        updatePreviewLabel();
        requestSceneRender();
        emitState();
    }

    function applyPendingMove() {
        if (!active || !active.pendingMovePos) return;
        const pos = active.pendingMovePos;
        active.pendingMovePos = null;
        const picked = pickEarthPoint({ getCesium, getViewer, pixel: pos });
        if (!picked) return;
        active.cursorPos = picked;
        if (active.model === 'anchor' && active.anchor) {
            if (active.type === 'Rectangle') {
                const rect = rectangleFromPoints(active.anchor, picked);
                const validRect = rect.west !== rect.east && rect.south !== rect.north;
                active.previewRect = validRect ? rect : null;
                if (active.rectFillEntity) active.rectFillEntity.show = validRect;
            } else {
                active.previewRadius = groundDistanceOf(active.anchor, picked);
            }
        }
        updatePreviewLabel();
        requestSceneRender();
    }

    function handleMouseMove(movement: any) {
        if (!active || !movement?.endPosition) return;
        active.pendingMovePos = { x: movement.endPosition.x, y: movement.endPosition.y };
        if (active.moveRafId != null) return;
        if (typeof requestAnimationFrame === 'function') {
            active.moveRafId = requestAnimationFrame(() => {
                if (active) active.moveRafId = null;
                applyPendingMove();
            });
        } else applyPendingMove();
    }

    function bindEvents() {
        const C = getC();
        disableDefaultDoubleClick();
        const handler = new C.ScreenSpaceEventHandler(getViewer().scene.canvas);
        active.handler = handler;

        handler.setInputAction((movement: any) => handleLeftClick(movement), C.ScreenSpaceEventType.LEFT_CLICK);
        handler.setInputAction((movement: any) => handleMouseMove(movement), C.ScreenSpaceEventType.MOUSE_MOVE);

        if (active.model === 'multi') {
            const tryFinish = () => finishInteraction('gesture');
            handler.setInputAction(tryFinish, C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
            handler.setInputAction(tryFinish, C.ScreenSpaceEventType.RIGHT_CLICK);
        }
    }

    function beginInteraction(type: any) {
        const model = interactionModelOf(type);
        if (!model) return false;
        if (!viewerAlive() || !getC()) return false;

        active = {
            type,
            model,
            clicks: [],
            clickPixels: [],
            cursorPos: null,
            handler: null,
            sketch: [],
            previewLabel: null,
            anchor: null,
            previewRect: null,
            previewRadius: null,
            moveRafId: null,
            pendingMovePos: null,
        };

        buildPreview();
        bindEvents();
        if (typeof window !== 'undefined' && !escapeListener) {
            escapeListener = (event: KeyboardEvent) => {
                if (event.key === 'Escape') cancelActive();
            };
            window.addEventListener('keydown', escapeListener);
        }
        emitState();
        return true;
    }

    function finishInteraction(source: 'gesture' | 'panel' = 'panel') {
        const reject = (code: string) => {
            if (source === 'gesture') {
                try {
                    onReject?.(code);
                } catch {
                    /* 提示回调异常不得影响交互 */
                }
            }
            return code;
        };

        const state = active;
        if (!state) return reject('not-drawing');

        const { type, model } = state;

        if (model === 'multi') {
            const min = MIN_POINTS[type as ShapeType] || 2;
            if (state.clicks.length >= 2) {
                const last = state.clickPixels[state.clickPixels.length - 1];
                const prev = state.clickPixels[state.clickPixels.length - 2];
                if (last && prev && Math.hypot(last.x - prev.x, last.y - prev.y) <= DUPLICATE_CLICK_PX) {
                    state.clicks.pop();
                    state.clickPixels.pop();
                }
            }
            if (state.clicks.length < min) return reject('need-more-points');
        } else if (model === 'anchor') {
            if (!state.anchor) return reject('need-more-points');
            const ready = type === 'Rectangle' ? !!state.previewRect : !!state.previewRadius;
            if (!ready) return reject('need-second-click');
        } else if (model === 'two-point') {
            if (state.clicks.length < 2) return reject('need-more-points');
        }

        const payload = buildPayload(state);
        teardown();
        if (!payload) return reject('failed');

        const handle = handleRegistry.createHandle(payload);
        if (!handle) return reject('failed');
        return 'ok';
    }

    // ────────────────────────── 对外能力 ──────────────────────────

    function activateInteraction(type: any) {
        const nextType = normalizeType(type);
        if (!nextType) return false;

        if (nextType === 'Clear') {
            cancelActive();
            handleRegistry.clearAllDrawings();
            return true;
        }
        // 清除测量结果只删测量成品，不得连带删除绘制图形。
        if (nextType === 'ClearMeasure') {
            cancelActive();
            handleRegistry.clearMeasurements();
            return true;
        }
        if (nextType === 'UndoLastDrawing') {
            handleRegistry.undoLastDrawing();
            return true;
        }

        cancelActive();
        const started = beginInteraction(nextType);
        if (!started) active = null;
        return started;
    }

    function finish() {
        return finishInteraction();
    }

    function cancel() {
        cancelActive();
        return true;
    }

    function getState() {
        return {
            drawing: !!active,
            mode: active?.type || null,
            clickCount: active?.clicks?.length || 0,
        };
    }

    return {
        activateInteraction,
        finish,
        cancel,
        setMeasureOptions: handleRegistry.setMeasureOptions,
        updateStyle: handleRegistry.updateStyle,
        updateStyleById: handleRegistry.updateStyleById,
        previewPresentation: handleRegistry.previewPresentation,
        getPresentation: handleRegistry.getPresentation,
        getDefaultPresentation: handleRegistry.getDefaultPresentation,
        updateDefaultPresentation: handleRegistry.updateDefaultPresentation,
        exportSnapshot: handleRegistry.exportSnapshot,
        restoreSnapshot: handleRegistry.restoreSnapshot,
        getEntitiesById: handleRegistry.getEntitiesById,
        isManaged: handleRegistry.isManaged,
        getShapesById: handleRegistry.getShapesById,
        setLabelVisible: handleRegistry.setLabelVisible,
        startVertexEdit: handleRegistry.startVertexEdit,
        stopVertexEdit: handleRegistry.stopVertexEdit,
        isEditing: handleRegistry.isEditing,
        setVisible: handleRegistry.setVisible,
        setOpacity: handleRegistry.setOpacity,
        flyTo: handleRegistry.flyTo,
        flyToLast: handleRegistry.flyToLast,
        removeHandle: handleRegistry.removeHandle,
        clearAllDrawings: handleRegistry.clearAllDrawings,
        undoLastDrawing: handleRegistry.undoLastDrawing,
        getState,
        reset: handleRegistry.reset,
    };
}
