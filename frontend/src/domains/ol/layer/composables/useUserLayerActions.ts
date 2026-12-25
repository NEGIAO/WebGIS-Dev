import { useMessage } from '@common/shell/useMessage';
import { createStyleDocument, mayHaveVisibleLabels } from '@common/portrayal';
import { disposeOwnedOverlays } from '@ol/drawing/composables/useOwnedOverlayRegistry';
import { createSystemEnvelope, unregisterQuerySource } from '@common/data-protocol/querySource';
import { clearManagedVectorQueryDescriptor } from './useManagedLayerRegistry';
import { forgetSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { layerActionFailed, layerActionOk, type LayerActionResult } from '@common/map-adapter/types';
import { useUserLayerExtentOverlay } from './useUserLayerExtentOverlay';
import { useUserLayerRasterActions } from './useUserLayerRasterActions';
import { useUserLayerStyleAndMeasure } from './useUserLayerStyleAndMeasure';

export interface UserLayerActionsDeps {
    mapInstance: any;
    drawSource: any;
    userDataLayers: any[];
    refreshUserLayerZIndex: () => void;
    emitUserLayersChange: () => void;
    emitGraphicsOverview: () => void;
    isRouteManagedLayer?: (options: { layerId: string; removed: any }) => boolean;
    onRouteManagedLayerRemoved?: (options: { layerId: string; removed: any }) => void;
    isLocationManagedLayer?: (options: { layerId: string; removed: any }) => boolean;
    onLocationManagedLayerRemoved?: (options: { layerId: string; removed: any }) => void;
    mergeStyleConfig: (currentConfig: any, patch: any) => any;
    applyManagedLayerStyle: (target: any) => void;
    styleTemplates?: Record<string, any>;
    setDrawStyle?: (style: any) => void;
    layerList?: any;
    selectedLayer?: any;
    refreshLayersState?: () => void;
    projectExtentToMapView?: (extent: any, sourceProjection?: string) => any;
    emitQueryResult?: (payload?: any) => void;
}

export function useUserLayerActions({
    mapInstance,
    drawSource,
    userDataLayers,
    refreshUserLayerZIndex,
    emitUserLayersChange,
    emitGraphicsOverview,
    isRouteManagedLayer,
    onRouteManagedLayerRemoved,
    isLocationManagedLayer,
    onLocationManagedLayerRemoved,
    mergeStyleConfig,
    applyManagedLayerStyle,
    styleTemplates,
    setDrawStyle,
    layerList,
    selectedLayer,
    refreshLayersState,
    projectExtentToMapView,
    emitQueryResult,
}: UserLayerActionsDeps) {
    const message = useMessage();

    function normalizeLayerId(layerId: any) {
        return String(layerId || '').trim();
    }

    function findUserLayer(layerId: any) {
        const id = normalizeLayerId(layerId);
        return userDataLayers.find((item: any) => normalizeLayerId(item?.id) === id);
    }

    function findMapLayersByManagedId(layerId: any) {
        const id = normalizeLayerId(layerId);
        if (!id || !mapInstance?.value) return [];

        const layers = mapInstance.value.getLayers?.().getArray?.() || [];
        return layers.filter((layer: any) => normalizeLayerId(layer?.get?.('managedLayerId')) === id);
    }

    function getFeatureKey(feature: any) {
        return normalizeLayerId(
            feature?.getId?.() ||
                feature?.get?.('_gid') ||
                feature?.get?.('id') ||
                feature?.get?.('name'),
        );
    }

    function clearLayerSource(layer: any) {
        layer?.getSource?.()?.clear?.();
    }

    function removeDrawSourceFeatures(removed: any) {
        if (removed?.sourceType !== 'draw' || !drawSource) return;

        const layerFeatures = removed.layer?.getSource?.()?.getFeatures?.() || [];
        if (!layerFeatures.length) return;

        const featureSet = new Set(layerFeatures);
        const featureKeys = new Set(layerFeatures.map(getFeatureKey).filter(Boolean));

        (drawSource.getFeatures?.() || []).forEach((feature: any) => {
            const key = getFeatureKey(feature);
            if (featureSet.has(feature) || (key && featureKeys.has(key))) {
                drawSource.removeFeature?.(feature);
            }
        });
    }

    const {
        disposeExtentOverlay,
        removeLayerExtentOverlay,
        zoomToUserLayer,
        resolveUserLayerExtent4326,
        listExtentSources,
        toggleUserLayerExtent,
    } = useUserLayerExtentOverlay({
        mapInstance,
        userDataLayers,
        normalizeLayerId,
        findUserLayer,
        emitUserLayersChange,
        projectExtentToMapView,
    });

    const {
        setUserLayerNodata,
        setUserLayerColorRamp,
    } = useUserLayerRasterActions({
        normalizeLayerId,
        findUserLayer,
        emitUserLayersChange,
    });

    const {
        setUserLayerStyle,
        calcLayerGeometry,
        setUserLayerLabelVisibility,
        applyStyleTemplate,
    } = useUserLayerStyleAndMeasure({
        normalizeLayerId,
        findUserLayer,
        mergeStyleConfig,
        applyManagedLayerStyle,
        refreshUserLayerZIndex,
        emitUserLayersChange,
        emitGraphicsOverview,
        styleTemplates,
        setDrawStyle,
        message,
    });

    function setUserLayerVisibility(layerId: any, visible: boolean | number): LayerActionResult {
        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }
        target.visible = !!visible;
        target.layer?.setVisible?.(target.visible);
        if (target.labelLayer) {
            const doc = createStyleDocument(target.presentation || target.styleConfig);
            const enabled = mayHaveVisibleLabels(doc);
            target.labelLayer.setVisible?.(target.visible && enabled);
        }
        emitUserLayersChange();
        return layerActionOk(target.id, { visible: target.visible });
    }

    function setUserLayerOpacity(layerId: any, opacity: number | string): LayerActionResult {
        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }
        const val = Math.min(1, Math.max(0, Number(opacity)));
        target.opacity = Number.isFinite(val) ? val : 1;
        target.layer?.setOpacity?.(target.opacity);
        if (target.labelLayer) {
            target.labelLayer.setOpacity?.(target.opacity);
        }
        emitUserLayersChange();
        return layerActionOk(target.id, { opacity: target.opacity });
    }

    function removeUserLayer(layerId: any): LayerActionResult {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const id = normalizeLayerId(layerId);
        if (!id) {
            return layerActionFailed('LAYER_ID_INVALID', 'layerId is required');
        }

        const idx = userDataLayers.findIndex((item: any) => normalizeLayerId(item?.id) === id);
        const before = idx >= 0 ? userDataLayers[idx] : null;
        const removedName = String(before?.name || id);
        const removedFeatureCount = Number(before?.featureCount ?? 0);

        forgetSourceSnapshot(id);
        unregisterQuerySource(id);
        unregisterQuerySource(`raster_${id}`);
        clearManagedVectorQueryDescriptor(id);
        removeLayerExtentOverlay(id);
        disposeOwnedOverlays(mapInstance.value, id);

        if (idx < 0) {
            const managedLayers = findMapLayersByManagedId(id);
            if (!managedLayers.length) {
                return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
            }
            managedLayers.forEach((layer: any) => {
                const layerSourceType = String(layer?.get?.('sourceType') || '');
                const isReusable = layerSourceType === 'location' || layerSourceType === 'route';
                clearLayerSource(layer);
                mapInstance.value.removeLayer(layer);
                if (!isReusable || layer?.get?.('isLabelLayer')) {
                    layer.dispose?.();
                }
            });
            emitGraphicsOverview();
            return layerActionOk(id, {
                name: removedName,
                featureCount: removedFeatureCount,
                deleted: true,
            });
        }

        const removed = userDataLayers[idx];
        const isRoute = !!isRouteManagedLayer?.({ layerId: id, removed });
        const isLocation = !!isLocationManagedLayer?.({ layerId: id, removed }) || removed?.sourceType === 'location';
        removed._disposePresentation?.();
        removed._disposeImportResources?.();
        const layersToRemove = new Set(
            [removed.layer, removed.labelLayer, ...findMapLayersByManagedId(id)].filter(Boolean),
        );
        removeDrawSourceFeatures(removed);
        layersToRemove.forEach((layer) => {
            if (!layer) return;
            clearLayerSource(layer);
            mapInstance.value.removeLayer(layer);
            const isReusableMainLayer = (isRoute || isLocation) && layer === removed.layer;
            if (!isReusableMainLayer) {
                layer.dispose?.();
            }
        });
        userDataLayers.splice(idx, 1);

        if (isRoute) {
            onRouteManagedLayerRemoved?.({ layerId: id, removed });
        }
        if (isLocation) {
            onLocationManagedLayerRemoved?.({ layerId: id, removed });
        }

        refreshUserLayerZIndex();
        emitUserLayersChange();
        emitGraphicsOverview();

        return layerActionOk(id, {
            name: String(removed?.name || removedName),
            featureCount: Number(removed?.featureCount ?? removedFeatureCount),
            deleted: true,
        });
    }

    function reorderUserLayers({ fromId, toId }: { fromId: string; toId: string }) {
        const fromIndex = userDataLayers.findIndex((item: any) => item.id === fromId);
        const toIndex = userDataLayers.findIndex((item: any) => item.id === toId);
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;

        const moved = userDataLayers.splice(fromIndex, 1)[0];
        userDataLayers.splice(toIndex, 0, moved);
        refreshUserLayerZIndex();
        emitUserLayersChange();
    }

    function soloUserLayer(layerId: any): LayerActionResult {
        const targetId = normalizeLayerId(layerId);
        const target = findUserLayer(targetId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${targetId}"`,
                targetId,
            );
        }

        const hiddenLayers: string[] = [];
        userDataLayers.forEach((item: any) => {
            const isTarget = normalizeLayerId(item?.id) === targetId;
            item.visible = isTarget;
            item.layer?.setVisible?.(item.visible);
            if (item.labelLayer) {
                const document = createStyleDocument(item.presentation || item.styleConfig);
                const enabled = mayHaveVisibleLabels(document);
                item.labelLayer.setVisible?.(item.visible && enabled);
            }
            if (!isTarget) hiddenLayers.push(String(item?.name || item?.id || ''));
        });
        emitUserLayersChange();
        return layerActionOk(targetId, { visible: true, hiddenLayers, hiddenCount: hiddenLayers.length });
    }

    function setBaseLayerActive(layerId: any) {
        if (!layerId || !selectedLayer) return;

        if (selectedLayer.value !== layerId) {
            selectedLayer.value = layerId;
        }
    }

    function setLayerVisibility(layerId: any, visible: boolean) {
        const target = layerList?.value?.find((item: any) => item.id === layerId);
        if (!target) return;
        target.visible = !!visible;
        refreshLayersState?.();
    }

    function viewUserLayer(layerId: any) {
        const target = findUserLayer(layerId);
        if (!target) return;
        const payload: { 图层名称: any; 图层类型: any; 可见状态: string; 要素数量: any; 纬度?: any; 经度?: any } = {
            图层名称: target.name,
            图层类型: target.type,
            可见状态: target.visible ? '显示' : '隐藏',
            要素数量: target.featureCount,
        };
        if (
            Number.isFinite(target.metadata?.longitude) &&
            Number.isFinite(target.metadata?.latitude)
        ) {
            payload.经度 = Number(target.metadata.longitude).toFixed(6);
            payload.纬度 = Number(target.metadata.latitude).toFixed(6);
        }
        const envelope = createSystemEnvelope('system:user-layer', '图层信息', payload);
        if (envelope) emitQueryResult?.(envelope);
    }

    return {
        setUserLayerVisibility,
        setUserLayerOpacity,
        setUserLayerNodata,
        setUserLayerColorRamp,
        toggleUserLayerExtent,
        resolveUserLayerExtent4326,
        listExtentSources,
        removeUserLayer,
        reorderUserLayers,
        soloUserLayer,
        setUserLayerStyle,
        setUserLayerLabelVisibility,
        calcLayerGeometry,
        applyStyleTemplate,
        setBaseLayerActive,
        setLayerVisibility,
        zoomToUserLayer,
        viewUserLayer,
        disposeExtentOverlay,
    };
}
