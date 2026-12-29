import {
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    buildLabelVisibilityPatch,
    createStyleDocument,
    createTemplatePresentation,
    mergePresentation,
    refreshPresentation,
} from '@common/portrayal';
import { measureOlLayerFeatures } from '@ol/layer/feature/useLayerGeometryMeasure';
import { layerActionFailed, layerActionOk } from '@common/map-adapter/types';

export function useUserLayerStyleAndMeasure({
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
}: {
    normalizeLayerId: (layerId: any) => string;
    findUserLayer: (layerId: any) => any;
    mergeStyleConfig: (currentConfig: any, patch: any) => any;
    applyManagedLayerStyle: (target: any) => void;
    refreshUserLayerZIndex: () => void;
    emitUserLayersChange: () => void;
    emitGraphicsOverview: () => void;
    styleTemplates?: Record<string, any>;
    setDrawStyle?: (style: any) => void;
    message: any;
}) {
    function setUserLayerStyle({ layerId, styleConfig }: { layerId: any; styleConfig: any }) {
        const target = findUserLayer(layerId);
        if (!target) return;
        if (typeof target.layer?.setStyle !== 'function') {
            message.warning('当前图层类型不支持矢量样式编辑');
            return;
        }

        const patch = styleConfig?.presentation ? styleConfig : { sourcePolicy: 'merge', ...styleConfig };
        target.presentation = mergePresentation(createStyleDocument(target.presentation || target.styleConfig), patch);
        target.styleConfig = mergeStyleConfig(target.styleConfig, { presentation: target.presentation });
        target.layer.getSource()?.getFeatures?.().forEach((feature: any) => feature.setStyle(null));
        target.labelStyleCache = new globalThis.Map();
        applyManagedLayerStyle(target);
        refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: String(target.id) }, target.presentation);
        emitUserLayersChange();
    }

    function calcLayerGeometry({ layerId }: { layerId?: any } = {}) {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', '目标图层不存在或已移除', id);
        }

        const olFeatures = target.layer?.getSource?.()?.getFeatures?.() || [];
        if (!olFeatures.length) {
            return layerActionFailed('NO_FEATURES', '当前图层没有可量算的要素', target.id);
        }

        const { byId, summary } = measureOlLayerFeatures(olFeatures);
        if (!summary.measuredCount) {
            return layerActionFailed('NO_MEASURABLE_GEOMETRY', summary.description, target.id);
        }

        olFeatures.forEach((feature: any, index: number) => {
            const key = String(feature?.getId?.() ?? feature?.get?.('_gid') ?? `#${index}`);
            const metrics = byId.get(key);
            if (!metrics) return;
            Object.entries(metrics).forEach(([field, value]) => feature?.set?.(field, value));
        });

        if (Array.isArray(target.features)) {
            target.features = target.features.map((item: any) => {
                const key = String(item?.id ?? item?.properties?._gid ?? '');
                const metrics = byId.get(key);
                if (!metrics) return item;
                return {
                    ...item,
                    properties: { ...(item?.properties || {}), ...metrics },
                };
            });
            target.featureCount = target.features.length;
        } else {
            target.featureCount = olFeatures.length;
        }
        target.revision = (Number(target.revision) || 0) + 1;
        emitUserLayersChange();
        emitGraphicsOverview?.();

        return layerActionOk(target.id, {
            measuredCount: summary.measuredCount,
            fieldKeys: summary.fieldKeys,
            description: summary.description,
        });
    }

    function setUserLayerLabelVisibility({ layerId, visible }: { layerId: any; visible: boolean }) {
        const target = findUserLayer(layerId);
        if (!target) {
            console.warn('[userLayers] 标注开关找不到目标图层（id 未建档或已移除）', { layerId });
            return;
        }
        target.labelVisible = !!visible;
        const currentDocument = createStyleDocument(target.presentation || target.styleConfig);
        target.presentation = mergePresentation(currentDocument,
            { label: { ...buildLabelVisibilityPatch(currentDocument, !!visible), enabled: !!visible } });
        applyManagedLayerStyle(target);
        refreshPresentation({ sceneId: 'ol-main', engine: 'openlayers', layerId: String(target.id) }, target.presentation);
        try {
            refreshUserLayerZIndex?.();
        } catch {
            /* ignore */
        }
        emitUserLayersChange();
    }

    function applyStyleTemplate({ target, layerId, templateId }: { target: string; layerId?: any; templateId: string }) {
        const matchedCarto = CARTOGRAPHIC_SYMBOL_TEMPLATES.find((item) => item.id === templateId);
        const tpl = matchedCarto
            ? { presentation: createTemplatePresentation(matchedCarto.id, { sourcePolicy: 'merge' }) }
            : styleTemplates?.[templateId];
        if (!tpl) return;
        if (target === 'draw') {
            setDrawStyle?.(tpl);
            return;
        }
        if (target === 'layer' && layerId) {
            setUserLayerStyle({ layerId, styleConfig: tpl });
        }
    }

    return {
        setUserLayerStyle,
        calcLayerGeometry,
        setUserLayerLabelVisibility,
        applyStyleTemplate,
    };
}
