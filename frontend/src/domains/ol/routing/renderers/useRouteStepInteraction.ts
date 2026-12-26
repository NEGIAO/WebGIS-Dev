/**
 * 路线步骤交互（OpenLayers）。
 *
 * 步骤高亮属于临时选中态（不进入路线业务图层、不参与符号编辑），
 * 使用独立的临时高亮层承载高亮几何，高亮样式本身由统一符号系统的
 * `StyleDocument`（state `'selected'` / `'hover'`）经 `resolvePresentation` + `compileOlGeometry` 编译。
 */

import Feature from 'ol/Feature';
import LineString from 'ol/geom/LineString';
import Point from 'ol/geom/Point';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { boundingExtent, createEmpty, extend as extendExtent, isEmpty as isExtentEmpty } from 'ol/extent';
import type Style from 'ol/style/Style';
import { createStyleDocument, getRouteTourIcon, resolvePresentation } from '@common/portrayal';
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
 * 纯函数：按投影折线累计弧长线性插值位置与航向角（顺时针自北向度数：0=北，90=东，180=南，-90=西）。
 * 跳过零长度退化段，供逐步演示 SVG 交通工具图标沿路段平滑转向。
 */
export function interpolateProjectedPolylineWithHeading(
    coords: number[][],
    progress: number,
): { coord: number[]; angleDeg: number } {
    if (!Array.isArray(coords) || !coords.length) return { coord: [0, 0], angleDeg: 0 };
    if (coords.length === 1) return { coord: [coords[0][0], coords[0][1]], angleDeg: 0 };

    const headingBetween = (a: number[], b: number[]): number | null => {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        if (Math.hypot(dx, dy) < 1e-6) return null;
        return (Math.atan2(dx, dy) * 180) / Math.PI;
    };

    const cum: number[] = [0];
    for (let i = 1; i < coords.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]));
    }
    const total = cum[cum.length - 1];
    if (total <= 1e-6) {
        return { coord: [coords[0][0], coords[0][1]], angleDeg: 0 };
    }

    const fallbackHeading = (preferredIdx: number): number => {
        for (let i = preferredIdx; i < coords.length; i++) {
            const h = headingBetween(coords[i - 1], coords[i]);
            if (h !== null) return h;
        }
        for (let i = preferredIdx - 1; i >= 1; i--) {
            const h = headingBetween(coords[i - 1], coords[i]);
            if (h !== null) return h;
        }
        return 0;
    };

    const t = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    if (t <= 0) return { coord: [coords[0][0], coords[0][1]], angleDeg: fallbackHeading(1) };
    const last = coords[coords.length - 1];
    if (t >= 1) return { coord: [last[0], last[1]], angleDeg: fallbackHeading(coords.length - 1) };

    const target = total * t;
    for (let i = 1; i < cum.length; i++) {
        if (target <= cum[i] || i === cum.length - 1) {
            const span = cum[i] - cum[i - 1];
            const ratio = span > 0 ? (target - cum[i - 1]) / span : 0;
            const p0 = coords[i - 1];
            const p1 = coords[i];
            const angleDeg = headingBetween(p0, p1) ?? fallbackHeading(i);
            return {
                coord: [p0[0] + (p1[0] - p0[0]) * ratio, p0[1] + (p1[1] - p0[1]) * ratio],
                angleDeg,
            };
        }
    }
    return { coord: [last[0], last[1]], angleDeg: fallbackHeading(coords.length - 1) };
}

/**
 * 纯函数：按折线累计弧长线性插值坐标点，供逐步演示导航光标沿路段平滑移动。
 */
export function interpolateProjectedPolyline(coords: number[][], progress: number): number[] {
    return interpolateProjectedPolylineWithHeading(coords, progress).coord;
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
        resolvePresentation(
            createStyleDocument({ schemaVersion: 1, symbolOverrides: { strokeWidth: 9 } }),
            { state: 'selected' },
        ),
    );
    const previewStyles = compileOlGeometry(
        resolvePresentation(
            createStyleDocument({ schemaVersion: 1, symbolOverrides: { strokeWidth: 7, strokeOpacity: 0.82 } }),
            { state: 'selected' },
        ),
    );
    const cursorStyleCache = new Map<string, Style[]>();
    const getCursorStyles = (legKind: string, angleDeg: number): Style[] => {
        const icon = getRouteTourIcon(legKind);
        const bucketDeg = icon.rotateWithHeading ? Math.round((Number(angleDeg) || 0) / 2) * 2 : 0;
        const key = `${icon.iconUrl}|${bucketDeg}`;
        let cached = cursorStyleCache.get(key);
        if (!cached) {
            cached = compileOlGeometry(
                resolvePresentation(
                    createStyleDocument({
                        schemaVersion: 1,
                        sourcePolicy: 'replace',
                        symbolOverrides: {
                            iconUrl: icon.iconUrl,
                            iconSize: icon.iconSize,
                            rotation: bucketDeg,
                            fillOpacity: 1,
                        },
                        label: { enabled: false },
                    }),
                ),
            );
            if (cursorStyleCache.size > 256) cursorStyleCache.clear();
            cursorStyleCache.set(key, cached);
        }
        return cached;
    };
    const highlightLayer = new VectorLayer({
        source: highlightSource,
        zIndex: Z_BAND.DATA + 305,
        visible: false,
        properties: { name: 'route-step-highlight', isRouteStepHighlight: true },
        style: (feature: any) => {
            const kind = feature.get('hlKind');
            if (kind === 'cursor') {
                return getCursorStyles(
                    String(feature.get('cursorLegKind') || 'drive'),
                    Number(feature.get('cursorAngleDeg')) || 0,
                );
            }
            return kind === 'preview' ? previewStyles : selectedStyles;
        },
    });

    let selectedFeature: Feature | null = null;
    let previewFeature: Feature | null = null;
    let cursorFeature: Feature | null = null;
    let cursorRafId: number | null = null;
    let cursorAnimSeq = 0;

    const stopCursorAnimation = () => {
        cursorAnimSeq += 1;
        if (cursorRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(cursorRafId);
        }
        cursorRafId = null;
    };

    const syncHighlightLayer = () => {
        const map = mapInstanceRef?.value;
        if (map && !map.getLayers().getArray().includes(highlightLayer)) {
            map.addLayer(highlightLayer);
        }
        const baseZ = Number(getRouteLayer?.()?.getZIndex?.()) || Z_BAND.DATA;
        highlightLayer.setZIndex(Math.min(Z_BAND.DATA_LABEL - 1, baseZ + 1));

        if (selectedFeature) selectedFeature.setStyle(null);
        if (previewFeature) previewFeature.setStyle(null);
        if (cursorFeature) cursorFeature.setStyle(null);
        const wanted: Feature[] = [];
        if (selectedFeature) wanted.push(selectedFeature);
        if (previewFeature) wanted.push(previewFeature);
        if (cursorFeature) wanted.push(cursorFeature);
        highlightSource.clear();
        if (wanted.length) highlightSource.addFeatures(wanted);
        highlightLayer.setVisible(wanted.length > 0);
        highlightLayer.changed();
    };

    const startCursorAnimation = (coords: number[][], dwellMs: number, legKind = 'drive') => {
        stopCursorAnimation();
        if (coords.length < 2) {
            cursorFeature = null;
            return;
        }
        if (typeof requestAnimationFrame !== 'function') {
            const sample = interpolateProjectedPolylineWithHeading(coords, 0.5);
            cursorFeature = new Feature({
                geometry: new Point(sample.coord),
                hlKind: 'cursor',
                cursorLegKind: legKind,
                cursorAngleDeg: sample.angleDeg,
            });
            return;
        }
        const initial = interpolateProjectedPolylineWithHeading(coords, 0);
        const point = new Point(initial.coord);
        cursorFeature = new Feature({
            geometry: point,
            hlKind: 'cursor',
            cursorLegKind: legKind,
            cursorAngleDeg: initial.angleDeg,
        });
        const durationMs = Math.max(400, (Number(dwellMs) || 1800) - 180);
        const startAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const seq = cursorAnimSeq;

        const tick = (now: number) => {
            if (seq !== cursorAnimSeq || !cursorFeature) return;
            const current = typeof now === 'number' ? now : Date.now();
            const progress = Math.max(0, Math.min(1, (current - startAt) / durationMs));
            const eased = 0.5 - 0.5 * Math.cos(Math.PI * progress);
            const sample = interpolateProjectedPolylineWithHeading(coords, eased);
            point.setCoordinates(sample.coord);
            cursorFeature.set('cursorAngleDeg', sample.angleDeg);
            highlightLayer.changed();
            if (progress < 1) {
                cursorRafId = requestAnimationFrame(tick);
            } else {
                cursorRafId = null;
            }
        };
        cursorRafId = requestAnimationFrame(tick);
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
        stopCursorAnimation();
        activeStepIndex = -1;
        hoverStepIndex = -1;
        selectedFeature = null;
        previewFeature = null;
        cursorFeature = null;
        syncHighlightLayer();
    };

    const zoomToRouteStep = async (stepIndex: number | string, options: any = {}) => {
        if (options?.clear) {
            resetRouteStepStates();
            return;
        }
        if (options?.pauseCursor) {
            stopCursorAnimation();
            return;
        }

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

        map.getView?.()?.cancelAnimations?.();

        activeStepIndex = targetStepIndex;
        hoverStepIndex = -1;
        selectedFeature = buildHighlightFeature(targetStepIndex, 'selected');
        previewFeature = null;
        if (options?.tour) {
            startCursorAnimation(coords, Number(options.dwellMs) || 1800, String(options.legKind || 'drive'));
        } else {
            stopCursorAnimation();
            cursorFeature = null;
        }
        syncHighlightLayer();

        const stepExtent = coords.reduce(
            (extent: number[], coord: number[]) => extendExtent(extent, boundingExtent([coord])),
            createEmpty(),
        );
        const isTour = Boolean(options?.tour);
        if (!isExtentEmpty(stepExtent)) {
            fitExtentToCoverage(map, stepExtent, {
                targetCoverage: options.targetCoverage ?? (isTour ? 0.72 : 0.84),
                bufferRatio: options.bufferRatio ?? (isTour ? 0.24 : 0.16),
                minBufferMeters: options.minBufferMeters ?? (isTour ? 160 : 120),
                maxBufferMeters: options.maxBufferMeters ?? (isTour ? 1800 : 1200),
                padding: options.padding ?? [72, 72, 72, 72],
                duration: options.duration ?? (isTour ? 780 : 650),
                minZoom: options.minZoom ?? 10,
                maxZoom: options.maxZoom ?? (isTour ? 17.5 : 19),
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
