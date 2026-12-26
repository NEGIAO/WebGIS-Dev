/**
 * 路线步骤交互（OpenLayers）。
 *
 * 步骤高亮属于临时选中态（不进入路线业务图层、不参与符号编辑），
 * 使用独立的临时高亮层承载高亮几何，高亮样式本身由统一符号系统的
 * `StyleDocument`（state `'selected'` / `'hover'`）经 `resolvePresentation` + `compileOlGeometry` 编译。
 */

import Feature from 'ol/Feature';
import LineString from 'ol/geom/LineString';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { boundingExtent, createEmpty, extend as extendExtent, isEmpty as isExtentEmpty } from 'ol/extent';
import { createStyleDocument, resolvePresentation } from '@common/portrayal';
import { compileOlGeometry } from '@ol/services/portrayal/olPresentationCompiler';
import { Z_BAND } from '@ol/layer/zIndexBands';

export interface RouteStepInteractionDeps {
    mapInstanceRef: { value: any };
    routeSource: any;
    getRouteLayer: () => any;
    ensureRouteBuilderApi: () => Promise<any>;
}

function routeStepError(code: string, message: string): Error {
    const error = new Error(message);
    (error as any).code = code;
    return error;
}

function normalizeStepIndex(value: unknown): number {
    const num = Number(value);
    return Number.isFinite(num) ? Math.trunc(num) : -1;
}

/**
 * 路线步骤交互功能库。
 */
export function createRouteStepInteraction({
    mapInstanceRef,
    getRouteLayer,
    ensureRouteBuilderApi,
}: RouteStepInteractionDeps) {
    let activeStepIndex = -1;
    let hoverStepIndex = -1;
    let stepGeometryMap = new Map<number, number[][]>();

    const highlightSource = new VectorSource();
    const selectedStyles = compileOlGeometry(
        resolvePresentation(createStyleDocument({ symbolOverrides: { strokeWidth: 9 } }), { state: 'selected' }),
    );
    const previewStyles = compileOlGeometry(
        resolvePresentation(
            createStyleDocument({ symbolOverrides: { strokeWidth: 7, strokeOpacity: 0.82 } }),
            { state: 'selected' },
        ),
    );
    const highlightLayer = new VectorLayer({
        source: highlightSource,
        zIndex: Z_BAND.DATA + 305,
        visible: false,
        properties: { name: 'route-step-highlight', isRouteStepHighlight: true },
        style: (feature: any) => (feature.get('hlKind') === 'preview' ? previewStyles : selectedStyles),
    });

    let selectedFeature: Feature | null = null;
    let previewFeature: Feature | null = null;

    const syncHighlightLayer = () => {
        const map = mapInstanceRef?.value;
        if (map && !map.getLayers().getArray().includes(highlightLayer)) {
            map.addLayer(highlightLayer);
        }
        const baseZ = Number(getRouteLayer?.()?.getZIndex?.()) || Z_BAND.DATA;
        highlightLayer.setZIndex(Math.min(Z_BAND.DATA_LABEL - 1, baseZ + 1));

        if (selectedFeature) selectedFeature.setStyle(null);
        if (previewFeature) previewFeature.setStyle(null);
        const wanted: Feature[] = [];
        if (selectedFeature) wanted.push(selectedFeature);
        if (previewFeature) wanted.push(previewFeature);
        highlightSource.clear();
        if (wanted.length) highlightSource.addFeatures(wanted);
        highlightLayer.setVisible(wanted.length > 0);
        highlightLayer.changed();
    };

    const buildHighlightFeature = (stepIndex: number, kind: 'selected' | 'preview') => {
        const coords = stepGeometryMap.get(stepIndex);
        if (!coords || coords.length < 2) return null;
        const feature = new Feature({ geometry: new LineString(coords), hlKind: kind, stepIndex });
        return feature;
    };

    const setStepGeometries = (steps: Array<{ index: number; coords: number[][] }>) => {
        const next = new Map<number, number[][]>();
        for (const item of steps || []) {
            const idx = Number(item?.index);
            if (Number.isFinite(idx) && Array.isArray(item?.coords) && item.coords.length >= 2) {
                next.set(Math.trunc(idx), item.coords);
            }
        }
        stepGeometryMap = next;
    };

    /** 当前应高亮的步骤：悬停优先于点击选中（供外部只读查询） */
    const getCurrentStepIndex = () => (hoverStepIndex >= 0 ? hoverStepIndex : activeStepIndex);

    const resetRouteStepStates = () => {
        activeStepIndex = -1;
        hoverStepIndex = -1;
        selectedFeature = null;
        previewFeature = null;
        syncHighlightLayer();
    };

    const zoomToRouteStep = async (stepIndex: number | string, options: any = {}) => {
        const map = mapInstanceRef?.value;
        if (!map) {
            throw routeStepError('MAP_NOT_READY', 'map is not ready');
        }

        const targetStepIndex = normalizeStepIndex(stepIndex);
        if (targetStepIndex < 0) {
            throw routeStepError('ROUTE_STEP_INDEX_INVALID', 'invalid step index');
        }

        const { fitExtentToCoverage } = await ensureRouteBuilderApi();
        const coords = stepGeometryMap.get(targetStepIndex);
        if (!coords || coords.length < 2) {
            throw routeStepError('ROUTE_STEP_NOT_FOUND', `step ${targetStepIndex + 1} has no geometry`);
        }

        activeStepIndex = targetStepIndex;
        hoverStepIndex = -1;
        selectedFeature = buildHighlightFeature(targetStepIndex, 'selected');
        previewFeature = null;
        syncHighlightLayer();

        const stepExtent = coords.reduce(
            (extent: number[], coord: number[]) => extendExtent(extent, boundingExtent([coord])),
            createEmpty(),
        );
        if (!isExtentEmpty(stepExtent)) {
            fitExtentToCoverage(map, stepExtent, {
                targetCoverage: options.targetCoverage ?? 0.84,
                bufferRatio: options.bufferRatio ?? 0.16,
                minBufferMeters: options.minBufferMeters ?? 120,
                maxBufferMeters: options.maxBufferMeters ?? 1200,
                padding: options.padding ?? [72, 72, 72, 72],
                duration: options.duration ?? 650,
                minZoom: options.minZoom ?? 10,
                maxZoom: options.maxZoom ?? 19,
            });
        }
    };

    const previewRouteStep = (stepIndex: number | string) => {
        const idx = normalizeStepIndex(stepIndex);
        const feature = idx >= 0 ? buildHighlightFeature(idx, 'preview') : null;
        if (!feature) {
            clearRouteStepPreview();
            return false;
        }
        hoverStepIndex = idx;
        previewFeature = feature;
        syncHighlightLayer();
        return true;
    };

    const clearRouteStepPreview = () => {
        hoverStepIndex = -1;
        previewFeature = null;
        syncHighlightLayer();
    };

    return {
        getCurrentStepIndex,
        setStepGeometries,
        resetRouteStepStates,
        zoomToRouteStep,
        previewRouteStep,
        clearRouteStepPreview,
    };
}
