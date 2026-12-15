/**
 * TOC 图层拖拽的内存载荷。
 *
 * 为什么需要它：HTML5 拖拽在 `dragover` 阶段禁止读取 `dataTransfer.getData()`（安全限制），
 * 落点容器只能看到 `types`。为了在拖拽悬停时就能判断「当前拖的图层能否导入到本引擎」
 * 并给出正确的覆盖层文案，拖拽起点把载荷同步写到这里，落点优先读内存、回退读 dataTransfer。
 */

export type TocLayerDragEngine = 'ol' | 'cesium';

export interface TocLayerDragPayload {
    layerId: string;
    /** 图层所属引擎（由节点 id 前缀决定） */
    engine: TocLayerDragEngine;
    /** 该图层是否具备跨引擎转换能力（目标引擎可消费） */
    convertible: boolean;
}

let activePayload: TocLayerDragPayload | null = null;

export function setTocLayerDragPayload(payload: TocLayerDragPayload): void {
    activePayload = payload && payload.layerId ? { ...payload } : null;
}

export function getTocLayerDragPayload(): TocLayerDragPayload | null {
    return activePayload;
}

export function clearTocLayerDragPayload(): void {
    activePayload = null;
}

/** 由 TOC 节点 id 推断图层所属引擎（`cesium:` 前缀为三维，其余为二维）。 */
export function resolveTocLayerDragEngine(layerId: unknown): TocLayerDragEngine {
    return String(layerId || '').trim().startsWith('cesium:') ? 'cesium' : 'ol';
}
