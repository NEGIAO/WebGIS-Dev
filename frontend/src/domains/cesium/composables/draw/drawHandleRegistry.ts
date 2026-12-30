/**
 * drawHandleRegistry.ts — Cesium 绘制/测量成品句柄管理与顶点拖拽编辑子模块
 *
 * 从 useCesiumDrawMeasure.ts 按职责拆分：
 * - 句柄注册表（registry + orderIds）与成品实体落地/回滚
 * - 样式补丁归一化、全局/单条样式回放、测量标注刷新
 * - 顶点拖拽编辑会话（startVertexEdit / stopVertexEdit / isEditing）
 * - TOC 控制接口（setVisible / setOpacity / setLabelVisible / getShapesById / flyTo / removeHandle / clear / undo / reset）
 */

import { pickEarthPoint } from './scenePicker';
import { frameBoundingSphere } from '../camera/blenderFrameCamera';
import type {
    DrawHandle,
    MeasureOptions,
    StyledDescriptor,
} from './drawEntityFactory';
import type { DrawStyleParams } from '../../stores/useDrawMeasureStore';
import {
    EDITABLE_TYPES,
    TYPE_META,
    TYPE_SHORT_LABELS,
} from './drawMeasureSpec';
import { polygonAreaPerimeter } from '../../utils/drawGeometry';
import {
    createRandomTemplatePresentation,
    createStyleDocument,
    getPreset,
    mergePresentation,
    resolvePresentation,
    type StyleDocument,
    type LabelSpec,
} from '@common/portrayal';
import { applyCesiumEntityPresentation, disposeCesiumEntityPresentation } from '../../services/portrayal/cesiumEntityCompiler';
import { presentationColor } from '../../services/portrayal/cesiumMaterialPool';
import type { CesiumLabelEntry } from '../../services/portrayal/cesiumLabelLayout';
import { applyEntityListOpacity } from '../dataImport/display/vectorColorScaling';
import { encodeDrawPayload, decodeDrawPayload } from '../../services/portrayal/cesiumDrawSnapshot';

/** 绘制预设默认符号（与 useDrawMeasureStore 的 DEFAULT_STYLE 同源），用于判定面板是否被显式改过。 */
const DRAW_DEFAULT_SYMBOL = resolvePresentation(createStyleDocument(undefined, 'draw')).symbol;

/**
 * 判定 3D 绘制面板是否被用户显式改过。
 * 核心逻辑：与绘制预设默认值逐项比较；全部相同视为「未改动」，允许随机分配模板。
 * @param params 面板当前样式参数
 * @returns true 表示用户显式设置过，必须尊重面板
 */
export function hasExplicitStyleIntent(params: DrawStyleParams): boolean {
    return params.fillColor !== DRAW_DEFAULT_SYMBOL.fillColor
        || params.fillOpacity !== DRAW_DEFAULT_SYMBOL.fillOpacity
        || params.outlineColor !== DRAW_DEFAULT_SYMBOL.strokeColor
        || params.outlineWidth !== DRAW_DEFAULT_SYMBOL.strokeWidth;
}

export interface DrawHandleRegistryDeps {
    getCesium: () => any;
    getViewer: () => any;
    viewerAlive: () => boolean;
    cesiumLayersStore: any;
    factory: any;
    styleParams: DrawStyleParams;
    measureOptions: MeasureOptions;
    toLonLat: (cartesian: any) => [number, number];
    surfacePolylineLength: (positions: any[]) => number;
    isFiniteCartesian: (cartesian: any) => boolean;
    toPlainResult: (handle: DrawHandle) => any;
    onResult?: (result: any) => void;
    onRemoved?: (id: string) => void;
    cancelActive: () => void;
}

export function createDrawHandleRegistry({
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
}: DrawHandleRegistryDeps) {
    /** 成品句柄表 id → handle */
    const registry = new Map<string, DrawHandle>();
    /** 成图顺序（撤销用） */
    const orderIds: string[] = [];
    let seed = 0;
    const opacitySnapshots = new WeakMap<DrawHandle, Map<string, unknown>>();
    const geometryLabels = new WeakMap<DrawHandle, CesiumLabelEntry[]>();
    const measurementLabels = new WeakMap<DrawHandle, Array<{ entity: any; spec: LabelSpec }>>();
    let defaultPresentation = createStyleDocument({ fillColor: styleParams.fillColor, fillOpacity: styleParams.fillOpacity,
        strokeColor: styleParams.outlineColor, strokeWidth: styleParams.outlineWidth, sourcePolicy: 'replace', label: { enabled: false, field: '' } }, 'draw');

    /** 顶点编辑会话：{ id, handle, markers, handler, positions, dragging } */
    let editSession: any = null;

    function getC() {
        return getCesium?.();
    }

    function requestSceneRender() {
        const viewer = getViewer?.();
        if (viewer && !viewer.isDestroyed?.()) {
            viewer.scene?.requestRender?.();
        }
    }

    // ────────────────────────── 成品句柄落地与标注刷新 ──────────────────────────

    function createHandle(payload: any, options: { entityIds?: string[] } = {}) {
        if (!viewerAlive() || !payload) return null;
        const viewer = getViewer();

        seed += 1;
        const id = `cesium-draw-${Date.now()}-${seed}`;
        const meta = TYPE_META[payload.type] || { prefix: '绘制' };
        const short = TYPE_SHORT_LABELS[payload.type] || payload.type;
        const name = `${meta.prefix}_${short}_${seed}`;

        /** 面板显式改过 → 完全尊重面板；未改动 → 随机分配图形与标注模板（与 OL 侧一致）。 */
        const isMeasure = String(payload.type).startsWith('Measure');
        const handle: DrawHandle = {
            id,
            name,
            drawType: payload.type,
            entities: [],
            styled: [],
            vertices: [],
            labels: [],
            payload,
            positions: payload.positions || [],
            visible: true,
            labelVisible: true,
            opacity: 1,
            presentation: hasExplicitStyleIntent(styleParams)
                ? (isMeasure
                    ? mergePresentation(createStyleDocument(undefined, 'measure'), { ...defaultPresentation, label: { enabled: true }, preset: { id: 'measure', version: 1, mode: 'follow' } })
                    : createStyleDocument(defaultPresentation))
                : createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: isMeasure, labelField: isMeasure ? 'measureText' : '' }),
            scopedStyle: { ...styleParams },
        };
        // labelVisible 与文档同步，避免 TOC 显示与实际渲染不一致。
        handle.labelVisible = resolvePresentation(handle.presentation!).label.enabled;
        try {
            const resolvedStyle = resolvePresentation(handle.presentation!);
            const initialStyle = { ...styleParams, fillColor: resolvedStyle.symbol.fillColor, fillOpacity: resolvedStyle.symbol.fillOpacity,
                outlineColor: resolvedStyle.symbol.strokeColor, outlineWidth: resolvedStyle.symbol.strokeWidth };
            const built = factory.buildShape(payload, initialStyle, options.entityIds);
            if (!built.entities.length) return null;
            handle.entities = built.entities;
            handle.styled = built.styled;
            handle.vertices = factory.buildVertices(payload, styleParams);
        } catch (error) {
            // 回滚半成品：实体留在场景却不在句柄表时，TOC 无档、清空也清不掉
            [...handle.entities, ...handle.vertices, ...handle.labels].forEach((entity) => {
                try {
                    viewer.entities.remove(entity);
                } catch {
                    /* 已随异常销毁 */
                }
            });
            console.warn('[CesiumDraw] 成品落盘失败，已回滚半成品:', error);
            return null;
        }

        registry.set(id, handle);
        orderIds.push(id);
        cesiumLayersStore.registerDrawing({
            id,
            name,
            category: 'draw',
            shapeType: payload.type,
        });
        applyHandlePresentation(handle);
        refreshLabels(handle);

        if (!cesiumLayersStore.getRecord?.(id)) {
            console.warn('[CesiumDraw] 绘制成品未进入元数据店，TOC 将不可控:', { id, name });
        }

        try {
            onResult?.(toPlainResult(handle));
        } catch {
            /* 面板回调异常不得影响成图 */
        }
        requestSceneRender();
        return handle;
    }

    /** 主业务实体控制一个绘制结果的测量文字，逐要素覆盖与分类规则均由同一解析器合成。 */
    function effectiveLabel(handle: DrawHandle): LabelSpec {
        const primary = handle.entities[0];
        const time = getViewer()?.clock?.currentTime || getC().JulianDate.now();
        return resolvePresentation(handle.presentation || createStyleDocument(undefined, 'measure'), {
            featureId: primary?.id, properties: primary?.properties?.getValue(time) || {},
        }).label;
    }

    /** 显隐只写 LabelGraphics.show，避免标签候选与业务实体相同时误关整幅几何。 */
    function syncLabelVisibility(handle: DrawHandle): void {
        const C = getC();
        const record = cesiumLayersStore.getRecord?.(handle.id);
        const ownerVisible = handle.visible !== false && record?.visible !== false;
        for (const { entity, spec, pill } of geometryLabels.get(handle) || []) {
            const target = pill ? entity.billboard : entity.label;
            // LabelGraphics/BillboardGraphics.show 是 Property，须包 ConstantProperty 写入。
            if (target && C) target.show = new C.ConstantProperty(ownerVisible && spec.enabled);
        }
        for (const { entity, spec } of measurementLabels.get(handle) || []) {
            entity.show = ownerVisible && spec.enabled;
            if (entity.label) entity.label.show = ownerVisible && spec.enabled;
        }
    }

    /** 重算单条成品的测量标注（测量开关变化 / 显隐变化时调用） */
    function refreshLabels(handle: any) {
        if (!handle || !viewerAlive()) return;
        const currentOpacity = handle.opacity ?? 1;
        setOpacity(handle.id, 1);
        handle.labels.forEach((entity: any) => {
            try {
                getViewer().entities.remove(entity);
            } catch {
                /* 场景已销毁 */
            }
        });
        const label = effectiveLabel(handle);
        handle.labels = factory.buildLabels(handle.payload, measureOptions, label);
        measurementLabels.set(handle, handle.labels.map((entity: any) => ({ entity, spec: label })));
        syncLabelVisibility(handle);
        opacitySnapshots.delete(handle);
        setOpacity(handle.id, currentOpacity);
        requestSceneRender();
    }

    // ────────────────────────── 样式与测量开关 ──────────────────────────

    /** 测量开关（面板复选框）：已成品即时重算标注，无需重绘 */
    function setMeasureOptions(patch: any = {}) {
        if (typeof patch.measure === 'boolean') measureOptions.measure = patch.measure;
        if (typeof patch.showArea === 'boolean') measureOptions.showArea = patch.showArea;
        if (typeof patch.showPerimeter === 'boolean') measureOptions.showPerimeter = patch.showPerimeter;
        [...registry.values()].forEach(refreshLabels);
    }

    /**
     * 样式补丁归一化写入目标对象。
     * 字段口径与 OL `drawingToolRegistry.normalizeDrawingStyleParams` 对齐：
     * 同时接受 outline 系与 stroke 系两种命名，避免 2D/3D 调用方各写一套。
     */
    function mergeStylePatch(target: any, patch: any = {}) {
        const numeric = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
        if (typeof patch.fillColor === 'string') target.fillColor = patch.fillColor;
        if (typeof patch.outlineColor === 'string') target.outlineColor = patch.outlineColor;
        if (typeof patch.strokeColor === 'string') target.outlineColor = patch.strokeColor;
        const w = numeric(patch.outlineWidth ?? patch.strokeWidth);
        if (w !== undefined && w > 0) target.outlineWidth = w;
        const fo = numeric(patch.fillOpacity);
        if (fo !== undefined) target.fillOpacity = Math.min(1, Math.max(0, fo));
        if (typeof patch.showVertices === 'boolean') target.showVertices = patch.showVertices;
        const vs = numeric(patch.vertexSize);
        if (vs !== undefined && vs > 0) target.vertexSize = vs;
        return target;
    }

    /** 更新全局默认样式并回放全部成品（对齐面板「样式即时生效」） */
    function updateStyle(patch: any = {}) {
        mergeStylePatch(styleParams, patch);
        defaultPresentation = mergePresentation(defaultPresentation, patch);
        [...registry.values()].forEach((handle) => {
            handle.scopedStyle = mergeStylePatch({ ...styleParams }, cesiumLayersStore.getRecord?.(handle.id)?.style || {});
            handle.presentation = mergePresentation(handle.presentation || createStyleDocument(undefined, 'draw'), patch);
            applyHandlePresentation(handle);
            refreshLabels(handle);
        });
    }

    /**
     * 仅更新单条成品样式（TOC 右键「样式设置」/ 样式页签按 id 定向修改）。
     * 用 styleParams 的副本叠加补丁，不污染后续绘制的默认样式。
     */
    function updateStyleById(id: any, patch: any = {}) {
        const handle = registry.get(String(id || ''));
        if (!handle) return false;
        handle.scopedStyle = mergeStylePatch({ ...styleParams, ...handle.scopedStyle }, patch);
        handle.presentation = mergePresentation(handle.presentation || createStyleDocument(undefined, 'draw'), patch);
        handle.labelVisible = resolvePresentation(handle.presentation).label.enabled;
        applyHandlePresentation(handle);
        refreshLabels(handle);
        return true;
    }

    /** 仅渲染预览文档；句柄持久意图不变，取消由服务回放已提交配置。 */
    function previewPresentation(id: string, document: StyleDocument): boolean {
        const handle = registry.get(id);
        if (!handle) return false;
        const previous = handle.presentation; const scoped = handle.scopedStyle;
        const labelVisible = handle.labelVisible;
        try {
            handle.presentation = createStyleDocument(document);
            handle.labelVisible = resolvePresentation(document).label.enabled;
            applyHandlePresentation(handle); refreshLabels(handle);
            return true;
        } finally { handle.presentation = previous; handle.scopedStyle = scoped; handle.labelVisible = labelVisible; }
    }

    /** 把单条有效文档编译到原有句柄；语义测量保持三角形与箭头的专用材质。 */
    function applyHandlePresentation(handle: DrawHandle): void {
        const C = getC(); const viewer = getViewer();
        if (!C || !viewer) return;
        const currentOpacity = handle.opacity ?? 1;
        setOpacity(handle.id, 1);
        const document = handle.presentation || createStyleDocument(undefined, 'draw');
        const resolved = resolvePresentation(document);
        const scoped = { ...(handle.scopedStyle || styleParams), fillColor: resolved.symbol.fillColor,
            fillOpacity: resolved.symbol.fillOpacity, outlineColor: resolved.symbol.strokeColor, outlineWidth: resolved.symbol.strokeWidth };
        factory.applyStyleToHandle(handle, scoped);
        if (handle.drawType !== 'MeasureHeight' && handle.drawType !== 'MeasureAzimuth') {
            const result = applyCesiumEntityPresentation(C, viewer.entities, document, {
                scope: handle, entities: handle.entities, geometryLabels: !String(handle.drawType).startsWith('Measure'), polygonOutlines: false,
                layerName: cesiumLayersStore.getRecord?.(handle.id)?.name || handle.name,
            });
            // 面的边界折线是同一结果的辅助实体，只在主业务图形生成一条属性注记。
            geometryLabels.set(handle, result.labels.filter(({ entity }) => {
                if (entity === handle.entities[0] || entity.parent === handle.entities[0]) return true;
                if (result.parts.includes(entity)) viewer.entities.remove(entity);
                else entity.label = undefined;
                return false;
            }));
            handle.parts = result.parts.filter((entity) => viewer.entities.contains(entity));
        }
        opacitySnapshots.delete(handle);
        setOpacity(handle.id, currentOpacity);
        setVisible(handle.id, handle.visible !== false);
    }

    /** 端口读取当前完整文档，避免元数据只暴露最后一次增量。 */
    function getPresentation(id: string): StyleDocument | null {
        return registry.get(id)?.presentation || null;
    }

    /** 只调整后续绘制默认表达；已成品通过各自端口独立设置。 */
    function updateDefaultPresentation(document: StyleDocument): boolean {
        defaultPresentation = createStyleDocument(document);
        const resolved = resolvePresentation(defaultPresentation);
        mergeStylePatch(styleParams, { ...resolved.symbol, outlineColor: resolved.symbol.strokeColor, outlineWidth: resolved.symbol.strokeWidth });
        return true;
    }

    /** 项目快照/布局读取当前 owner 的运行时部件；不进入响应式状态。 */
    function getEntitiesById(id: string): { entities: any[]; labels: any[]; labelEntries: CesiumLabelEntry[] } | null {
        const handle = registry.get(id);
        return handle ? { entities: [...handle.entities, ...(handle.parts || [])], labels: handle.labels,
            labelEntries: [...(geometryLabels.get(handle) || []), ...(measurementLabels.get(handle) || [])] } : null;
    }

    /** 是否为绘制管理器持有的成品句柄（adapter 分流判据） */
    function isManaged(id: any) {
        return registry.has(String(id || ''));
    }

    // ────────────────────────── 要素编辑（顶点拖拽） ──────────────────────────

    /** 编辑期间锁相机，避免拖顶点变成转地球 */
    function setCameraControlEnabled(enabled: any) {
        try {
            const controller = getViewer()?.scene?.screenSpaceCameraController;
            if (!controller) return;
            controller.enableRotate = enabled;
            controller.enableTranslate = enabled;
            controller.enableLook = enabled;
        } catch {
            /* 场景已销毁 */
        }
    }

    /** 把编辑中的顶点写回实体（面类同时更新多边形层级与描边折线） */
    function applyEditGeometry() {
        if (!editSession) return;
        const C = getC();
        const { handle, positions } = editSession;
        const isArea = handle.drawType === 'Polygon' || handle.drawType === 'MeasureArea';

        handle.styled.forEach(({ entity, kind }: StyledDescriptor) => {
            try {
                if (kind === 'polygon') {
                    entity.polygon.hierarchy = new C.PolygonHierarchy(positions);
                } else if (kind === 'polyline') {
                    entity.polyline.positions = isArea ? [...positions, positions[0]] : positions;
                } else if (kind === 'point') {
                    entity.position = positions[0];
                }
            } catch {
                /* 实体可能已销毁 */
            }
        });

        editSession.markers.forEach((marker: any, index: number) => {
            try {
                marker.position = positions[index];
            } catch {
                /* ignore */
            }
        });
        requestSceneRender();
    }

    /**
     * 提交编辑结果：重算载荷测量值 → 刷新标注 → 通知面板。
     */
    function commitEdit() {
        if (!editSession) return;
        const { handle, positions } = editSession;
        const payload = handle.payload;

        payload.positions = positions.slice();
        payload.lonLats = positions.map(toLonLat);
        handle.positions = payload.positions;

        if (payload.type === 'Polygon' || payload.type === 'MeasureArea') {
            const { area, perimeter } = polygonAreaPerimeter(payload.lonLats);
            payload.area = area;
            payload.perimeter = perimeter;
        } else if (payload.type === 'LineString' || payload.type === 'MeasureDistance') {
            payload.length = surfacePolylineLength(positions);
        } else if (payload.type === 'Point') {
            payload.lonLats = [toLonLat(positions[0])];
        }

        handle.vertices.forEach((entity: any) => {
            try {
                getViewer()?.entities.remove(entity);
            } catch {
                /* ignore */
            }
        });
        handle.vertices = factory.buildVertices(payload, styleParams);

        // 顶点已提交为新的几何基线，后续改色不得从表达编译器恢复编辑前的形状。
        disposeCesiumEntityPresentation(getViewer().entities, handle);
        handle.parts = [];
        applyHandlePresentation(handle);

        refreshLabels(handle);

        try {
            onResult?.(toPlainResult(handle));
        } catch {
            /* 面板回调异常不影响编辑 */
        }
        getViewer()?.scene?.requestRender?.();
    }

    /**
     * 进入顶点编辑（TOC 右键「编辑要素」，仅绘制成品）。
     */
    function startVertexEdit(id: any) {
        const handle = registry.get(String(id || ''));
        if (!handle || !EDITABLE_TYPES.has(handle.drawType)) return false;
        if (!viewerAlive()) return false;

        stopVertexEdit();
        const C = getC();
        const viewer = getViewer();
        const positions = (handle.payload.positions || []).map((p: any) => C.Cartesian3.clone(p));
        if (!positions.length) return false;

        const editSymbol = getPreset('editing').symbol;
        const markers = positions.map((position: any) => {
            const marker = viewer.entities.add({
                position,
                point: {
                    pixelSize: 12,
                    color: presentationColor(C, editSymbol.strokeColor, 1),
                    outlineColor: C.Color.WHITE,
                    outlineWidth: 2,
                    disableDepthTestDistance: Number.POSITIVE_INFINITY,
                },
            });
            return marker;
        });

        const handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas);
        const cancelEditMoveRaf = () => {
            if (editSession?.moveRafId != null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(editSession.moveRafId);
            }
            if (editSession) editSession.moveRafId = null;
        };
        const applyPendingEditMove = () => {
            if (!editSession || editSession.dragging === null || !editSession.pendingEndPos) return;
            const pos = editSession.pendingEndPos;
            editSession.pendingEndPos = null;
            const point = pickEarthPoint({ getCesium, getViewer, pixel: pos });
            if (!point) return;
            editSession.positions[editSession.dragging] = point;
            applyEditGeometry();
            viewer.scene.requestRender?.();
        };
        const release = () => {
            if (!editSession || editSession.dragging === null) return;
            cancelEditMoveRaf();
            applyPendingEditMove();
            editSession.dragging = null;
            window.removeEventListener('pointerup', release);
            setCameraControlEnabled(true);
            commitEdit();
        };
        editSession = {
            id: handle.id,
            handle,
            markers,
            handler,
            positions,
            dragging: null,
            releasePointerUp: release,
            moveRafId: null,
            pendingEndPos: null,
        };

        handler.setInputAction((movement: any) => {
            if (!editSession) return;
            const picked = viewer.scene.pick(movement.position);
            const index = editSession.markers.indexOf(picked?.id);
            if (index < 0) return;
            editSession.dragging = index;
            setCameraControlEnabled(false);
            window.removeEventListener('pointerup', release);
            window.addEventListener('pointerup', release, { once: true });
        }, C.ScreenSpaceEventType.LEFT_DOWN);

        handler.setInputAction((movement: any) => {
            if (!editSession || editSession.dragging === null || !movement?.endPosition) return;
            editSession.pendingEndPos = { x: movement.endPosition.x, y: movement.endPosition.y };
            if (editSession.moveRafId != null) return;
            if (typeof requestAnimationFrame === 'function') {
                editSession.moveRafId = requestAnimationFrame(() => {
                    if (editSession) editSession.moveRafId = null;
                    applyPendingEditMove();
                });
            } else {
                applyPendingEditMove();
            }
        }, C.ScreenSpaceEventType.MOUSE_MOVE);

        handler.setInputAction(release, C.ScreenSpaceEventType.LEFT_UP);
        requestSceneRender();

        return true;
    }

    /** 退出顶点编辑（提交由 LEFT_UP 完成，这里只做清理） */
    function stopVertexEdit() {
        if (!editSession) return;
        if (editSession.moveRafId != null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(editSession.moveRafId);
        }
        editSession.moveRafId = null;
        editSession.pendingEndPos = null;
        if (editSession.releasePointerUp) {
            window.removeEventListener('pointerup', editSession.releasePointerUp);
        }
        try {
            editSession.handler?.destroy?.();
        } catch {
            /* ignore */
        }
        editSession.markers.forEach((marker: any) => {
            try {
                getViewer()?.entities.remove(marker);
            } catch {
                /* ignore */
            }
        });
        editSession = null;
        setCameraControlEnabled(true);
        requestSceneRender();
    }

    /** 是否正在编辑指定成品（未传 id 时返回是否有任意成品处于编辑态） */
    function isEditing(id?: any) {
        return id === undefined ? !!editSession : !!editSession && editSession.id === String(id || '');
    }

    // ────────────────────────── TOC 与句柄控制 ──────────────────────────

    function setLabelVisible(id: string | number, visible: boolean) {
        const handle = registry.get(String(id || ''));
        if (!handle) return false;
        handle.labelVisible = !!visible;
        handle.presentation = mergePresentation(handle.presentation || createStyleDocument(undefined, 'draw'), { label: { enabled: !!visible } });
        applyHandlePresentation(handle);
        refreshLabels(handle);
        return true;
    }

    function getShapesById(id: any) {
        const handle = registry.get(String(id || ''));
        const payload = handle?.payload;
        const lonLats = Array.isArray(payload?.lonLats) ? payload.lonLats : [];
        if (!payload || !lonLats.length) return [];

        const type = payload.type;
        if (type === 'Point') return [{ type: 'point', lonLats }];
        if (type === 'Polygon' || type === 'Rectangle' || type === 'Circle' || type === 'MeasureArea') {
            return [{ type: 'polygon', lonLats }];
        }
        return [{ type: 'line', lonLats }];
    }

    function setVisible(id: string | number, visible: boolean) {
        const handle = registry.get(String(id));
        if (!handle) return;
        const show = !!visible;
        handle.visible = show;
        [...handle.entities, ...(handle.parts || []), ...(handle.vertices || [])].forEach((entity) => {
            try {
                entity.show = show;
            } catch {
                /* ignore */
            }
        });
        syncLabelVisibility(handle);
        requestSceneRender();
    }

    function setOpacity(id: string | number, opacity: unknown) {
        const handle = registry.get(String(id));
        if (!handle) return;
        const numeric = Number(opacity);
        const o = Number.isFinite(numeric) ? Math.min(1, Math.max(0, numeric)) : 1;
        handle.opacity = o;
        const C = getC();
        let snapshots = opacitySnapshots.get(handle);
        if (!snapshots) { snapshots = new Map(); opacitySnapshots.set(handle, snapshots); }
        applyEntityListOpacity(C, [...handle.entities, ...(handle.parts || []), ...handle.labels, ...handle.vertices], o, snapshots);
        requestSceneRender();
    }

    function flyTo(id: any) {
        const handle = registry.get(String(id));
        if (!handle || !viewerAlive()) return;
        const points = (handle.positions || []).filter(isFiniteCartesian);
        if (!points.length) return;
        const C = getC() as any;
        const sphere = C.BoundingSphere.fromPoints(points);
        frameBoundingSphere(getViewer(), C, sphere, {
            duration: 0.9,
            minRadius: points.length === 1 ? 60 : 30,
        });
    }

    function flyToLast() {
        const lastId = orderIds[orderIds.length - 1];
        if (!lastId) return false;
        flyTo(lastId);
        return true;
    }

    function removeHandle(id: any) {
        const key = String(id);
        const handle = registry.get(key);
        if (!handle) return;
        if (editSession?.id === key) stopVertexEdit();

        const viewer = getViewer();
        if (viewer?.entities) disposeCesiumEntityPresentation(viewer.entities, handle);
        const survivors: any[] = [];
        const all = [...handle.entities, ...(handle.vertices || []), ...(handle.labels || [])];

        all.forEach((entity) => {
            try {
                viewer?.entities.remove(entity);
            } catch {
                /* ignore */
            }
            if (entity && typeof entity === 'object' && viewer?.entities?.contains?.(entity)) {
                try {
                    viewer.entities.remove(entity);
                } catch {
                    /* 最终兜底失败 */
                }
                if (viewer.entities.contains(entity)) survivors.push(entity.id ?? '(unknown)');
            }
        });
        if (survivors.length) {
            console.warn('[drawMeasure] 成品实体未能从场景移除（疑似句柄失配），受影响 id:', key, survivors);
        }

        registry.delete(key);
        opacitySnapshots.delete(handle);
        const idx = orderIds.indexOf(key);
        if (idx >= 0) orderIds.splice(idx, 1);

        try {
            onRemoved?.(key);
        } catch {
            /* 回调异常不得影响移除主流程 */
        }
        requestSceneRender();
    }

    function undoLastDrawing() {
        const lastId = orderIds[orderIds.length - 1];
        if (!lastId) return false;
        cesiumLayersStore.remove(lastId);
        return true;
    }

    function clearAllDrawings() {
        [...orderIds].forEach((id) => {
            removeHandle(id);
            cesiumLayersStore.purgeRecord(id);
        });
    }

    /** 仅清除测量成品，保留绘制图形（与 clearAllDrawings 的区别）。 */
    function clearMeasurements() {
        [...orderIds]
            .filter((id) => String(registry.get(id)?.drawType || '').startsWith('Measure'))
            .forEach((id) => {
                removeHandle(id);
                cesiumLayersStore.purgeRecord(id);
            });
    }

    function reset() {
        stopVertexEdit();
        cancelActive();
        for (const id of [...registry.keys()]) {
            try {
                removeHandle(id);
                cesiumLayersStore.purgeRecord(id);
            } catch {
                /* store 未就绪时忽略 */
            }
        }
        registry.clear();
        orderIds.length = 0;
    }

    /** 项目保存几何与测量原值，样式独立随sidecar保存。 */
    function exportSnapshot(id: string): unknown {
        const handle = registry.get(id); const C = getC();
        if (!handle || !C) return undefined;
        return { schemaVersion: 1, payload: encodeDrawPayload(C, handle.payload), name: cesiumLayersStore.getRecord?.(id)?.name || handle.name,
            entityIds: handle.entities.map((entity) => entity.id),
            presentation: handle.presentation, visible: handle.visible !== false,
            labelVisible: handle.labelVisible !== false, opacity: handle.opacity ?? 1 };
    }

    /** 恢复仍经createHandle注册，禁止仅entities.add而不入TOC。 */
    function restoreSnapshot(value: unknown): string | null {
        const C = getC();
        if (!C || !value || typeof value !== 'object') return null;
        const data = value as Record<string, unknown>;
        if (data.schemaVersion !== 1) throw new Error('DRAW_SNAPSHOT_VERSION');
        const payload = decodeDrawPayload(C, data.payload) as Record<string, unknown>;
        if (!payload || typeof payload.type !== 'string' || !TYPE_META[payload.type] || !Array.isArray(payload.positions) || payload.positions.length > 100000) throw new Error('DRAW_SNAPSHOT_PAYLOAD');
        const entityIds = data.entityIds;
        if (entityIds !== undefined && (!Array.isArray(entityIds) || entityIds.length > 1000 || entityIds.some((id) => typeof id !== 'string' || !id || id.length > 1024)
            || new Set(entityIds).size !== entityIds.length)) throw new Error('DRAW_SNAPSHOT_ENTITY_IDS');
        if (Array.isArray(entityIds) && entityIds.some((id) => getViewer().entities.getById(id))) throw new Error('DRAW_SNAPSHOT_ENTITY_ID_CONFLICT');
        const handle = createHandle(payload, { entityIds: entityIds as string[] | undefined });
        if (!handle) return null;
        if (data.presentation) updateStyleById(handle.id, { presentation: createStyleDocument(data.presentation) });
        setLabelVisible(handle.id, data.labelVisible !== false);
        setOpacity(handle.id, data.opacity ?? 1); setVisible(handle.id, data.visible !== false);
        if (typeof data.name === 'string') { handle.name = data.name.slice(0, 256); cesiumLayersStore.rename?.(handle.id, handle.name); }
        return handle.id;
    }

    return {
        createHandle,
        setMeasureOptions,
        updateStyle,
        updateStyleById,
        previewPresentation,
        getPresentation,
        getDefaultPresentation: () => createStyleDocument(defaultPresentation),
        updateDefaultPresentation,
        exportSnapshot,
        restoreSnapshot,
        getEntitiesById,
        isManaged,
        getShapesById,
        setLabelVisible,
        startVertexEdit,
        stopVertexEdit,
        isEditing,
        setVisible,
        setOpacity,
        flyTo,
        flyToLast,
        removeHandle,
        clearAllDrawings,
        clearMeasurements,
        undoLastDrawing,
        reset,
    };
}
