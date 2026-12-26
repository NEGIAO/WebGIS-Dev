/**
 * 路线输入叠加层（OpenLayers）：全量实时渲染途经点、已添加避让区域及避让绘制草稿。
 *
 * 与 `busPickSource`（仅负责起终点单点）分离，也不进入图层树 TOC：
 * - `avoidOverlayLayer`（Z_BAND.DATA + 295）：位于路线主线（+300）之下，使路线清晰绕行红斜线区域；
 * - `pointOverlayLayer`（Z_BAND.DATA + 315）：位于路线与 `BUS_PICK` 之上，确保途经点与草稿顶点清晰可见。
 *
 * 样式统一走 `@common/portrayal` + `olPresentationCompiler`，不手写 `new Style` / `#hex`。
 */

import Feature from 'ol/Feature';
import LineString from 'ol/geom/LineString';
import Point from 'ol/geom/Point';
import Polygon from 'ol/geom/Polygon';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { fromLonLat } from 'ol/proj';
import { createEmpty, extend as extendExtent, isEmpty as isExtentEmpty } from 'ol/extent';
import type Style from 'ol/style/Style';
import { createStyleDocument, resolvePresentation } from '@common/portrayal';
import type { LabelSpec, SymbolSpec } from '@common/portrayal/types';
import { compileOlGeometry, compileOlLabelAuto } from '@ol/services/portrayal/olPresentationCompiler';
import { Z_BAND } from '@ol/layer/zIndexBands';
import { isValidRouteCoord, type RouteCoord, type RouteOverlaysState } from '../model/routePlan';

export interface RouteInputOverlayFeatures {
    avoidFeatures: Feature[];
    pointFeatures: Feature[];
}

export interface RouteOverlaySyncOptions {
    focusCoords?: RouteCoord[];
}

function toProjectedRing(coords: RouteCoord[]): number[][] {
    const valid = (coords || []).filter(isValidRouteCoord).map((c) => fromLonLat([c[0], c[1]]));
    if (valid.length >= 3) {
        const first = valid[0];
        const last = valid[valid.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) {
            valid.push([first[0], first[1]]);
        }
    }
    return valid;
}

/**
 * 纯函数：由路线输入叠加状态构建避让区/草稿面线要素与途经点/草稿顶点要素。
 */
export function buildRouteInputOverlayFeatures(
    state: RouteOverlaysState | null | undefined,
): RouteInputOverlayFeatures {
    const avoidFeatures: Feature[] = [];
    const pointFeatures: Feature[] = [];
    if (!state) return { avoidFeatures, pointFeatures };

    if (state.start && isValidRouteCoord(state.start.coord)) {
        const badge = String(state.start.badge || '').trim();
        const name = String(state.start.name || '').trim();
        const startFeature = new Feature({
            geometry: new Point(fromLonLat([state.start.coord[0], state.start.coord[1]])),
            overlayKind: 'start',
            labelText: [badge, name].filter(Boolean).join(' '),
        });
        startFeature.setId('route-input-start');
        pointFeatures.push(startFeature);
    }

    if (state.end && isValidRouteCoord(state.end.coord)) {
        const badge = String(state.end.badge || '').trim();
        const name = String(state.end.name || '').trim();
        const endFeature = new Feature({
            geometry: new Point(fromLonLat([state.end.coord[0], state.end.coord[1]])),
            overlayKind: 'end',
            labelText: [badge, name].filter(Boolean).join(' '),
        });
        endFeature.setId('route-input-end');
        pointFeatures.push(endFeature);
    }

    for (const item of state.avoidPolygons || []) {
        const ring = toProjectedRing(item.ring);
        if (ring.length < 4) continue;
        const feature = new Feature({
            geometry: new Polygon([ring]),
            overlayKind: 'avoid-polygon',
            index: item.index,
            labelText: String(item.label || '').trim(),
        });
        feature.setId(`route-avoid-poly-${item.index}`);
        avoidFeatures.push(feature);
    }

    const validDraft = (state.avoidDraft || []).filter(isValidRouteCoord);
    const projectedDraft = validDraft.map((c) => fromLonLat([c[0], c[1]]));
    if (validDraft.length >= 3) {
        const ring = toProjectedRing(validDraft);
        if (ring.length >= 4) {
            const poly = new Feature({
                geometry: new Polygon([ring]),
                overlayKind: 'avoid-draft-polygon',
                labelText: '',
            });
            poly.setId('route-avoid-draft-poly');
            avoidFeatures.push(poly);
        }
    } else if (projectedDraft.length === 2) {
        const line = new Feature({
            geometry: new LineString(projectedDraft),
            overlayKind: 'avoid-draft-line',
            labelText: '',
        });
        line.setId('route-avoid-draft-line');
        avoidFeatures.push(line);
    }

    projectedDraft.forEach((coord, idx) => {
        const vertex = new Feature({
            geometry: new Point(coord),
            overlayKind: 'avoid-draft-vertex',
            index: idx + 1,
            labelText: String(idx + 1),
        });
        vertex.setId(`route-avoid-draft-vertex-${idx}`);
        pointFeatures.push(vertex);
    });

    for (const wp of state.waypoints || []) {
        if (!isValidRouteCoord(wp.coord)) continue;
        const feature = new Feature({
            geometry: new Point(fromLonLat([wp.coord[0], wp.coord[1]])),
            overlayKind: 'waypoint',
            index: wp.index,
            labelText: String(wp.label || '').trim(),
        });
        feature.setId(`route-input-waypoint-${wp.index}`);
        pointFeatures.push(feature);
    }

    return { avoidFeatures, pointFeatures };
}

function compileOverlayStyles(symbol: Partial<SymbolSpec>, label?: Partial<LabelSpec>, text = ''): Style[] {
    const resolved = resolvePresentation(
        createStyleDocument({
            schemaVersion: 1,
            sourcePolicy: 'replace',
            symbolOverrides: symbol,
            label: label ? { enabled: Boolean(text), ...label } : { enabled: false },
        }),
    );
    const styles = compileOlGeometry(resolved);
    if (label && text) {
        styles.push(compileOlLabelAuto(resolved.label, text));
    }
    return styles;
}

function resolveOverlayStyle(kind: string, labelText: string): Style[] {
    switch (kind) {
        case 'avoid-polygon':
            return compileOverlayStyles(
                {
                    fillColor: 'rgb(239, 68, 68)',
                    fillOpacity: 0.22,
                    fillPattern: 'hatch',
                    strokeColor: 'rgb(220, 38, 38)',
                    strokeOpacity: 0.95,
                    strokeWidth: 2.5,
                    lineDash: 'dash',
                    casingWidth: 0,
                },
                {
                    color: 'rgb(153, 27, 27)',
                    fontSize: 12,
                    fontWeight: 'bold',
                    haloColor: 'rgb(255, 255, 255)',
                    haloWidth: 3,
                    backgroundEnabled: true,
                    backgroundColor: 'rgba(255, 255, 255, 0.9)',
                    borderColor: 'rgba(220, 38, 38, 0.45)',
                    borderWidth: 1,
                    borderRadius: 6,
                    paddingX: 6,
                    paddingY: 3,
                    declutter: false,
                },
                labelText,
            );
        case 'avoid-draft-polygon':
        case 'avoid-draft-line':
            return compileOverlayStyles({
                fillColor: 'rgb(249, 115, 22)',
                fillOpacity: 0.16,
                fillPattern: 'solid',
                strokeColor: 'rgb(234, 88, 12)',
                strokeOpacity: 0.95,
                strokeWidth: 2.2,
                lineDash: 'dot',
                casingWidth: 0,
            });
        case 'avoid-draft-vertex':
            return compileOverlayStyles(
                {
                    pointShape: 'circle',
                    pointRadius: 5.5,
                    fillColor: 'rgb(255, 255, 255)',
                    fillOpacity: 1,
                    strokeColor: 'rgb(234, 88, 12)',
                    strokeOpacity: 1,
                    strokeWidth: 2.2,
                    casingWidth: 0,
                },
                {
                    offsetY: -14,
                    fontSize: 11,
                    fontWeight: 'bold',
                    color: 'rgb(194, 65, 12)',
                    haloColor: 'rgb(255, 255, 255)',
                    haloWidth: 3,
                    declutter: false,
                },
                labelText,
            );
        case 'start':
            return compileOverlayStyles(
                {
                    pointShape: 'circle',
                    pointRadius: 11,
                    fillColor: 'rgb(16, 185, 129)',
                    fillOpacity: 1,
                    strokeColor: 'rgb(255, 255, 255)',
                    strokeOpacity: 1,
                    strokeWidth: 3,
                    casingWidth: 0,
                },
                {
                    color: 'rgb(6, 95, 70)',
                    fontSize: 12,
                    fontWeight: 'bold',
                    haloColor: 'rgb(255, 255, 255)',
                    haloWidth: 3,
                    backgroundEnabled: true,
                    backgroundColor: 'rgba(255, 255, 255, 0.94)',
                    borderColor: 'rgba(16, 185, 129, 0.55)',
                    borderWidth: 1,
                    borderRadius: 6,
                    paddingX: 6,
                    paddingY: 2,
                    offsetY: -24,
                    declutter: false,
                },
                labelText,
            );
        case 'end':
            return compileOverlayStyles(
                {
                    pointShape: 'circle',
                    pointRadius: 11,
                    fillColor: 'rgb(239, 68, 68)',
                    fillOpacity: 1,
                    strokeColor: 'rgb(255, 255, 255)',
                    strokeOpacity: 1,
                    strokeWidth: 3,
                    casingWidth: 0,
                },
                {
                    color: 'rgb(153, 27, 27)',
                    fontSize: 12,
                    fontWeight: 'bold',
                    haloColor: 'rgb(255, 255, 255)',
                    haloWidth: 3,
                    backgroundEnabled: true,
                    backgroundColor: 'rgba(255, 255, 255, 0.94)',
                    borderColor: 'rgba(239, 68, 68, 0.55)',
                    borderWidth: 1,
                    borderRadius: 6,
                    paddingX: 6,
                    paddingY: 2,
                    offsetY: -24,
                    declutter: false,
                },
                labelText,
            );
        case 'waypoint':
            return compileOverlayStyles(
                {
                    pointShape: 'circle',
                    pointRadius: 8,
                    fillColor: 'rgb(245, 158, 11)',
                    fillOpacity: 1,
                    strokeColor: 'rgb(255, 255, 255)',
                    strokeOpacity: 1,
                    strokeWidth: 2.5,
                    casingWidth: 0,
                },
                {
                    color: 'rgb(146, 64, 14)',
                    fontSize: 11,
                    fontWeight: 'bold',
                    haloColor: 'rgb(255, 255, 255)',
                    haloWidth: 2.5,
                    backgroundEnabled: true,
                    backgroundColor: 'rgba(255, 255, 255, 0.92)',
                    borderColor: 'rgba(245, 158, 11, 0.55)',
                    borderWidth: 1,
                    borderRadius: 6,
                    paddingX: 6,
                    paddingY: 2,
                    offsetY: -20,
                    declutter: false,
                },
                labelText,
            );
        default:
            return [];
    }
}

export function createRouteInputOverlay({
    mapInstanceRef,
    ensureRouteBuilderApi,
    busPickSource,
}: {
    mapInstanceRef: { value: any };
    ensureRouteBuilderApi: () => Promise<any>;
    busPickSource?: VectorSource;
}) {
    const avoidSource = new VectorSource();
    const pointSource = new VectorSource();
    const styleCache = new Map<string, Style[]>();

    const styleFn = (feature: any): Style[] => {
        const kind = String(feature.get?.('overlayKind') || '');
        const labelText = String(feature.get?.('labelText') || '').trim();
        const key = `${kind}|${labelText}`;
        let cached = styleCache.get(key);
        if (!cached) {
            cached = resolveOverlayStyle(kind, labelText);
            if (styleCache.size > 128) styleCache.clear();
            styleCache.set(key, cached);
        }
        return cached;
    };

    const avoidOverlayLayer = new VectorLayer({
        source: avoidSource,
        zIndex: Z_BAND.DATA + 295,
        visible: false,
        properties: { name: 'route-avoid-overlay', isRouteInputOverlay: true },
        style: styleFn,
    });

    const pointOverlayLayer = new VectorLayer({
        source: pointSource,
        zIndex: Z_BAND.DATA + 315,
        visible: false,
        properties: { name: 'route-waypoint-overlay', isRouteInputOverlay: true },
        style: styleFn,
    });

    const ensureMounted = (map: any, layer: VectorLayer<any>) => {
        if (!map?.getLayers?.().getArray?.().includes(layer)) {
            map.addLayer(layer);
        }
    };

    const clearRouteOverlays = () => {
        busPickSource?.clear?.();
        avoidSource.clear();
        pointSource.clear();
        avoidOverlayLayer.setVisible(false);
        pointOverlayLayer.setVisible(false);
        avoidOverlayLayer.changed();
        pointOverlayLayer.changed();
    };

    const syncRouteOverlays = async (
        state: RouteOverlaysState | null | undefined,
        options?: RouteOverlaySyncOptions,
    ) => {
        const { avoidFeatures, pointFeatures } = buildRouteInputOverlayFeatures(state);
        const map = mapInstanceRef?.value;

        // 统一叠加层接管起终点后同步清空旧 busPickSource，避免交换/搜索/规划/关闭时出现重复或残留圆点
        busPickSource?.clear?.();
        avoidSource.clear();
        pointSource.clear();

        if (avoidFeatures.length) {
            if (map) ensureMounted(map, avoidOverlayLayer);
            avoidSource.addFeatures(avoidFeatures);
        }
        if (pointFeatures.length) {
            if (map) ensureMounted(map, pointOverlayLayer);
            pointSource.addFeatures(pointFeatures);
        }

        avoidOverlayLayer.setVisible(avoidFeatures.length > 0);
        pointOverlayLayer.setVisible(pointFeatures.length > 0);
        avoidOverlayLayer.changed();
        pointOverlayLayer.changed();

        const focusCoords = (options?.focusCoords || []).filter(isValidRouteCoord);
        if (!map || !focusCoords.length) return;

        const extent = createEmpty();
        for (const coord of focusCoords) {
            const p = fromLonLat([coord[0], coord[1]]);
            extendExtent(extent, [p[0], p[1], p[0], p[1]]);
        }
        if (isExtentEmpty(extent)) return;

        const { fitExtentToCoverage } = await ensureRouteBuilderApi();
        fitExtentToCoverage?.(map, extent, {
            targetCoverage: 0.68,
            minBufferMeters: 300,
            maxBufferMeters: 2500,
            duration: 550,
            maxZoom: 16,
        });
    };

    return {
        syncRouteOverlays,
        clearRouteOverlays,
    };
}
