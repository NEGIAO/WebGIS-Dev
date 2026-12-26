/**
 * 路线绘制功能库（OpenLayers）。
 *
 * 路线结果图层完全纳入统一符号系统（`StyleDocument` + `PresentationService`）：
 * - 业务要素只携带几何与 `routeRole` / `legKind` / `labelText` 等属性，不挂私有 feature Style；
 * - 默认符号与标注来自 `@common/portrayal/routeDocument` 的覆写模板，经
 *   `addManagedLayerRecord` 常规矢量分支创建独立标注层、`applyManagedLayerStyle` 与 `bindOlPresentation`；
 * - 重绘新方案时读取当前已提交 `StyleDocument` 合并新的箭头角度，保留用户在 TOC 样式/标注页签的定制。
 */

import { isEmpty as isExtentEmpty } from 'ol/extent';
import {
    findPresentationTarget,
    getPresentation,
    mergeRouteStyleDocumentForPlan,
    refreshPresentation,
} from '@common/portrayal';
import { createManagedLayerStyleFeature } from '@ol/layer/style/useManagedLayerStyle';
import type { StyleDocument } from '@common/portrayal';
import type { RoutePlan } from '../model/routePlan';

function routeRenderError(code: string, message: string): Error {
    const error = new Error(message);
    (error as any).code = code;
    return error;
}

export function createRouteRenderingFeature({
    mapInstanceRef = { value: null },
    getBusRouteLayer = () => null,
    busRouteSource = null,
    resetRouteStepStates = () => {},
    setStepGeometries = () => {},
    ensureRouteBuilderApi = async () => ({}),
    userDataLayers = [],
    addManagedLayerRecord = () => null,
    busRouteManagedLayerIdRef = { value: null },
    serializeManagedFeatures = () => [],
    emitUserLayersChange = () => {},
    emitGraphicsOverview = () => {},
}: {
    mapInstanceRef?: { value: any };
    getBusRouteLayer?: () => any;
    busRouteSource?: any;
    resetRouteStepStates?: () => void;
    setStepGeometries?: (steps: Array<{ index: number; coords: number[][] }>) => void;
    ensureRouteBuilderApi?: () => Promise<any>;
    userDataLayers?: any[];
    addManagedLayerRecord?: (record: any) => any;
    busRouteManagedLayerIdRef?: { value: any };
    serializeManagedFeatures?: (features: any[], layerName?: string) => any[];
    emitUserLayersChange?: () => void;
    emitGraphicsOverview?: () => void;
}) {
    const { applyManagedLayerStyle } = createManagedLayerStyleFeature();

    /** 读取当前图层已提交的最新 StyleDocument（含用户在 TOC 的编辑） */
    function readCommittedDocument(managedItem: any): StyleDocument | undefined {
        if (!managedItem?.id) return managedItem?.presentation;
        const target = findPresentationTarget(String(managedItem.id), 'openlayers');
        return (target ? getPresentation(target)?.document : undefined) || managedItem.presentation;
    }

    /**
     * 同步路线图层到托管图层记录（图层树「路线」分组，接入统一符号系统）。
     */
    function syncRouteManagedLayer({
        name,
        featureCount,
        features = [],
        arrowRotations = {},
    }: Record<string, any>) {
        const routeFeatureCount = Number(featureCount || 0);
        const managedItem = busRouteManagedLayerIdRef.value
            ? userDataLayers.find((item) => item.id === busRouteManagedLayerIdRef.value)
            : null;

        const routeLayer = getBusRouteLayer();
        if (!routeLayer) return;

        // 移除后重新建档或首次建档：传 styleConfig.presentation 走 addManagedLayerRecord 常规矢量分支
        if (!managedItem) {
            const initialDoc = mergeRouteStyleDocumentForPlan(undefined, arrowRotations);
            const createdId = addManagedLayerRecord({
                name,
                type: 'route',
                sourceType: 'search',
                layer: routeLayer,
                featureCount: routeFeatureCount,
                features,
                styleConfig: { presentation: initialDoc },
                metadata: { category: 'route' },
            });
            if (createdId) busRouteManagedLayerIdRef.value = createdId;
            emitUserLayersChange();
            emitGraphicsOverview();
            return;
        }

        // 已在托管中重绘：保留用户样式定制，更新要素元数据并复用统一符号管线重挂样式
        const previousDoc = readCommittedDocument(managedItem);
        const nextDoc = mergeRouteStyleDocumentForPlan(previousDoc, arrowRotations);
        managedItem.name = name;
        managedItem.type = 'route';
        managedItem.sourceType = 'search';
        managedItem.featureCount = routeFeatureCount;
        managedItem.features = features;
        managedItem.metadata = { category: 'route' };
        managedItem.presentation = nextDoc;
        managedItem.styleConfig = { presentation: nextDoc };
        managedItem.layer?.set?.('name', name);
        managedItem.labelLayer?.set?.('name', `${name} · 标注`);
        managedItem.layer?.setVisible?.(managedItem.visible !== false);
        applyManagedLayerStyle(managedItem);

        const target = findPresentationTarget(String(managedItem.id), 'openlayers');
        if (target) refreshPresentation(target, nextDoc);

        emitUserLayersChange();
        emitGraphicsOverview();
    }

    /**
     * 将一个路线方案绘制到路线图层并自动缩放。
     * @throws 地图未初始化或方案无可绘制几何时抛出（`code` 供面板按语言提示）
     */
    async function drawRoutePlan(plan: RoutePlan) {
        const map = mapInstanceRef.value;
        if (!map) {
            throw routeRenderError('MAP_NOT_READY', 'map is not ready');
        }

        const routeLayer = getBusRouteLayer();
        if (!routeLayer) {
            throw routeRenderError('MAP_NOT_READY', 'route layer is not ready');
        }
        if (!map.getLayers().getArray().includes(routeLayer)) {
            map.addLayer(routeLayer);
        }
        routeLayer.setVisible(true);
        const managedBefore = busRouteManagedLayerIdRef.value
            ? userDataLayers.find((item) => item.id === busRouteManagedLayerIdRef.value)
            : null;
        if (managedBefore) managedBefore.visible = true;

        busRouteSource.clear();
        resetRouteStepStates();

        const { buildRoutePlanRenderData, fitExtentToCoverage } = await ensureRouteBuilderApi();
        const renderData = buildRoutePlanRenderData(plan, {
            resolution: map.getView?.()?.getResolution?.(),
        });
        const { features, fitExtent, featureCount, hasGeometry, arrowRotations, stepGeometries } = renderData;

        if (!featureCount || !hasGeometry || isExtentEmpty(fitExtent)) {
            throw routeRenderError('ROUTE_PLAN_EMPTY', 'route plan has no drawable geometry');
        }

        busRouteSource.addFeatures(features);
        setStepGeometries(stepGeometries || []);

        if (!isExtentEmpty(fitExtent)) {
            fitExtentToCoverage(map, fitExtent, {
                targetCoverage: 0.72,
                bufferRatio: 0.08,
                minBufferMeters: 120,
                maxBufferMeters: 1800,
                padding: [80, 80, 80, 80],
                duration: 700,
                minZoom: 6,
                maxZoom: 19,
            });
        }

        routeLayer.changed?.();

        const layerName = String(plan.displayName || plan.mode || '').trim() || 'route';
        const routeFeatures = busRouteSource.getFeatures();
        syncRouteManagedLayer({
            name: layerName,
            featureCount: routeFeatures.length,
            features: serializeManagedFeatures(routeFeatures, layerName),
            arrowRotations,
        });
    }

    return {
        drawRoutePlan,
        syncRouteManagedLayer,
    };
}
