/**
 * useCesiumBatchPicking.ts — GPU 合批图层（buildingBatch / vectorBatch）统一交互拾取与瞬态 InfoBox。
 *
 * 职责：
 * - 接管 `viewer.screenSpaceEventHandler` 的 `LEFT_CLICK` / `LEFT_DOUBLE_CLICK`（备份并透传原生处理器）；
 * - 监听 `viewer.selectedEntityChanged`：关闭 InfoBox 或切换为普通实体时自动清除合批高亮；
 * - 绘制/测量/顶点编辑/逆地理编码激活期间自动挂起拾取，不劫持业务点击。
 */

import { buildBatchPickInfoEntity } from '../dataImport/buildingBatchPicking';
import { frameBoundingSphere } from '../camera/blenderFrameCamera';

export interface UseCesiumBatchPickingOptions {
    getViewer: () => any;
    getCesium: () => any;
    getImportRecords: () => any[];
    getLayerName?: (layerId: string) => string;
    isPickingSuspended?: () => boolean;
}

export function useCesiumBatchPicking({
    getViewer,
    getCesium,
    getImportRecords,
    getLayerName,
    isPickingSuspended = () => false,
}: UseCesiumBatchPickingOptions) {
    let boundViewer: any = null;
    let originalLeftClick: ((movement: any) => void) | undefined;
    let originalDoubleClick: ((movement: any) => void) | undefined;
    let removeSelectedListener: (() => void) | null = null;
    let activeHighlight: {
        kind: 'building' | 'vector';
        recordId: string;
        batch: any;
        entity: any;
    } | null = null;

    function clearHighlight(): void {
        if (!activeHighlight) return;
        const { kind, batch, entity } = activeHighlight;
        activeHighlight = null;
        try {
            if (kind === 'building') batch?.setSelectedFeature?.(-1);
            else batch?.setSelectedFeature?.(null);
        } catch { /* ignore */ }
        const viewer = getViewer();
        if (viewer && !viewer.isDestroyed?.() && entity && viewer.selectedEntity === entity) {
            viewer.selectedEntity = undefined;
        }
    }

    function resolveLayerTitle(record: any): string {
        const id = String(record?.id || '');
        return getLayerName?.(id) || record?.name || id;
    }

    function resolvePickedBatch(movement: any): {
        kind: 'building' | 'vector';
        record: any;
        batch: any;
        featureId: string;
        featureIndex: number;
        properties: Record<string, unknown>;
        position: any;
        geometryType?: string;
    } | null {
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || !movement?.position || typeof viewer.scene?.pick !== 'function') return null;

        let picked: any;
        try { picked = viewer.scene.pick(movement.position); } catch { return null; }
        if (!picked) return null;

        const records = getImportRecords() || [];

        // 1) vectorBatch：PointPrimitive / Billboard / Polyline / GroundPrimitive / GroundPolylinePrimitive
        const token = picked?.id;
        if (token && token.__cesiumVectorBatchPick) {
            const record = records.find((r) => String(r?.id) === String(token.layerId) && r?.vectorBatch);
            if (!record?.vectorBatch) return null;
            const feature = record.vectorBatch.getFeatureById?.(token.featureId);
            if (!feature) return null;
            const sphere = record.vectorBatch.getFeatureBoundingSphere?.(token.featureId);
            const ray = viewer.camera?.getPickRay?.(movement.position);
            const fallbackPos = (ray ? viewer.scene?.globe?.pick?.(ray, viewer.scene) : undefined)
                || viewer.camera?.pickEllipsoid?.(movement.position, Cesium.Ellipsoid?.WGS84);
            return {
                kind: 'vector',
                record,
                batch: record.vectorBatch,
                featureId: feature.featureId,
                featureIndex: feature.featureIndex,
                properties: feature.properties,
                position: sphere?.center || fallbackPos,
                geometryType: token.geometryType,
            };
        }

        // 2) buildingBatch：Primitive + 2D 空间网格 + 3D ECEF 射线棱柱求交
        const pickedPrim = picked?.primitive;
        if (pickedPrim) {
            const record = records.find((r) => r?.buildingBatch?.primitive === pickedPrim);
            if (record?.buildingBatch && typeof record.buildingBatch.pickAtScreenPosition === 'function') {
                const hit = record.buildingBatch.pickAtScreenPosition(movement.position, viewer, Cesium);
                if (!hit) return null;
                return {
                    kind: 'building',
                    record,
                    batch: record.buildingBatch,
                    featureId: hit.featureId,
                    featureIndex: hit.featureIndex,
                    properties: hit.properties,
                    position: hit.position,
                    geometryType: 'Polygon',
                };
            }
        }

        return null;
    }

    function handleLeftClick(movement: any): void {
        if (isPickingSuspended()) return;
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || viewer.isDestroyed?.()) return;

        const hit = resolvePickedBatch(movement);
        if (!hit) {
            clearHighlight();
            originalLeftClick?.(movement);
            return;
        }

        if (activeHighlight && activeHighlight.batch !== hit.batch) {
            clearHighlight();
        }
        if (hit.kind === 'building') hit.batch.setSelectedFeature?.(hit.featureIndex);
        else hit.batch.setSelectedFeature?.(hit.featureId);

        const entity = buildBatchPickInfoEntity(Cesium, {
            layerId: String(hit.record.id),
            layerName: resolveLayerTitle(hit.record),
            featureId: hit.featureId,
            featureIndex: hit.featureIndex,
            properties: hit.properties,
            position: hit.position,
            geometryType: hit.geometryType,
        });
        activeHighlight = {
            kind: hit.kind,
            recordId: String(hit.record.id),
            batch: hit.batch,
            entity,
        };
        viewer.selectedEntity = entity;
        viewer.scene?.requestRender?.();
    }

    function handleDoubleClick(movement: any): void {
        if (isPickingSuspended()) return;
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || viewer.isDestroyed?.()) return;

        const hit = resolvePickedBatch(movement);
        if (!hit) {
            originalDoubleClick?.(movement);
            return;
        }

        const sphere = hit.batch.getFeatureBoundingSphere?.(hit.featureId);
        if (sphere) {
            frameBoundingSphere(viewer, Cesium, sphere, {
                duration: 0.9,
                is3D: hit.kind === 'building',
                minRadius: 20,
            });
        } else if (hit.position && typeof Cesium.BoundingSphere === 'function') {
            frameBoundingSphere(viewer, Cesium, new Cesium.BoundingSphere(hit.position, 40), {
                duration: 0.9,
                is3D: hit.kind === 'building',
                minRadius: 20,
            });
        }
    }

    function setupBatchPicking(): void {
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || viewer.isDestroyed?.()) return;
        if (boundViewer === viewer) return;

        cleanupBatchPicking();
        const handler = viewer.screenSpaceEventHandler;
        if (!handler || typeof handler.setInputAction !== 'function') return;

        boundViewer = viewer;
        originalLeftClick = typeof handler.getInputAction === 'function'
            ? handler.getInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK)
            : undefined;
        originalDoubleClick = typeof handler.getInputAction === 'function'
            ? handler.getInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
            : undefined;

        handler.setInputAction(handleLeftClick, Cesium.ScreenSpaceEventType.LEFT_CLICK);
        handler.setInputAction(handleDoubleClick, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

        const changed = viewer.selectedEntityChanged;
        if (changed?.addEventListener) {
            const onSelectedChanged = (entity: any) => {
                if (activeHighlight && entity !== activeHighlight.entity) {
                    clearHighlight();
                }
            };
            const remove = changed.addEventListener(onSelectedChanged);
            removeSelectedListener = typeof remove === 'function'
                ? remove
                : () => changed.removeEventListener?.(onSelectedChanged);
        }
    }

    function cleanupBatchPicking(): void {
        clearHighlight();
        if (removeSelectedListener) {
            try { removeSelectedListener(); } catch { /* ignore */ }
            removeSelectedListener = null;
        }
        if (boundViewer && !boundViewer.isDestroyed?.()) {
            const Cesium = getCesium();
            const handler = boundViewer.screenSpaceEventHandler;
            if (Cesium && handler && typeof handler.setInputAction === 'function') {
                if (originalLeftClick) handler.setInputAction(originalLeftClick, Cesium.ScreenSpaceEventType.LEFT_CLICK);
                else handler.removeInputAction?.(Cesium.ScreenSpaceEventType.LEFT_CLICK);
                if (originalDoubleClick) handler.setInputAction(originalDoubleClick, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
                else handler.removeInputAction?.(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
            }
        }
        boundViewer = null;
        originalLeftClick = undefined;
        originalDoubleClick = undefined;
    }

    return {
        setupBatchPicking,
        cleanupBatchPicking,
        clearHighlight,
    };
}
