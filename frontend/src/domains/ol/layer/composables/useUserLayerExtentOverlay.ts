import { Feature } from 'ol';
import { fromExtent as polygonFromExtent } from 'ol/geom/Polygon';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { transformExtent } from 'ol/proj';
import { createStyleDocument, resolvePresentation } from '@common/portrayal';
import { compileOlGeometry, compileOlLabelAuto } from '@ol/services/portrayal/olPresentationCompiler';
import { layerActionFailed, layerActionOk, type LayerActionResult } from '@common/map-adapter/types';
import { buildExtentSourcesFromMap, readVectorExtent } from '@common/data-import/utils/extentFromLayers';

export function useUserLayerExtentOverlay({
    mapInstance,
    userDataLayers,
    normalizeLayerId,
    findUserLayer,
    emitUserLayersChange,
    projectExtentToMapView,
}: {
    mapInstance: any;
    userDataLayers: any[];
    normalizeLayerId: (layerId: any) => string;
    findUserLayer: (layerId: any) => any;
    emitUserLayersChange: () => void;
    projectExtentToMapView?: (extent: any, sourceProjection?: string) => any;
}) {
    let extentOverlaySource: VectorSource | null = null;
    let extentOverlayLayer: VectorLayer<VectorSource> | null = null;
    let extentOverlayOwnerMap: any = null;
    const extentOverlayStyleCache = new WeakMap<object, { revision: number; key: string; styles: any[] }>();

    function disposeExtentOverlay(): void {
        if (extentOverlayLayer && extentOverlayOwnerMap) {
            try {
                extentOverlayOwnerMap.removeLayer(extentOverlayLayer);
            } catch {
                /* ignore */
            }
        }
        try {
            extentOverlaySource?.clear?.();
        } catch {
            /* ignore */
        }
        try {
            extentOverlayLayer?.dispose?.();
        } catch {
            /* ignore */
        }
        extentOverlaySource = null;
        extentOverlayLayer = null;
        extentOverlayOwnerMap = null;
    }

    function ensureExtentOverlay(): VectorSource | null {
        const currentMap = mapInstance?.value;
        if (!currentMap) return null;
        if (extentOverlaySource && extentOverlayLayer && extentOverlayOwnerMap === currentMap) {
            return extentOverlaySource;
        }
        if (extentOverlayLayer || extentOverlayOwnerMap) {
            disposeExtentOverlay();
        }
        extentOverlaySource = new VectorSource();
        extentOverlayLayer = new VectorLayer({
            source: extentOverlaySource,
            zIndex: 9500,
            properties: {
                isSystemOverlay: true,
                name: '__raster_extent_overlay__',
            },
            style: (feature) => {
                const label = String(feature.get('label') || '');
                const color = String(feature.get('color') || '#f59e0b');
                const revision = typeof (feature as any).getRevision === 'function' ? (feature as any).getRevision() : 0;
                const key = `${label}|${color}`;
                const cached = extentOverlayStyleCache.get(feature);
                if (cached && cached.revision === revision && cached.key === key) {
                    return cached.styles;
                }
                const resolved = resolvePresentation(
                    createStyleDocument({
                        sourcePolicy: 'replace',
                        fillColor: color,
                        fillOpacity: 0.08,
                        strokeColor: color,
                        strokeWidth: 2.5,
                        lineDash: 'dash',
                        casingWidth: 0,
                        label: {
                            enabled: !!label,
                            text: label,
                            color,
                            haloColor: '#ffffff',
                            haloWidth: 3,
                            fontWeight: 'bold',
                            fontSize: 12,
                            offsetY: 0,
                        },
                    }, 'selected'),
                );
                const styles = compileOlGeometry(resolved);
                if (label) styles.push(compileOlLabelAuto(resolved.label, label));
                extentOverlayStyleCache.set(feature, { revision, key, styles });
                return styles;
            },
        });
        currentMap.addLayer(extentOverlayLayer);
        extentOverlayOwnerMap = currentMap;
        return extentOverlaySource;
    }

    function removeLayerExtentOverlay(id: string): void {
        if (!extentOverlaySource) return;
        const existing = extentOverlaySource.getFeatureById(id);
        if (existing) extentOverlaySource.removeFeature(existing);
    }

    async function zoomToUserLayer(layerId: any): Promise<LayerActionResult> {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const target = findUserLayer(layerId);
        if (!target) {
            return layerActionFailed(
                'LAYER_NOT_FOUND',
                `No user layer matches id "${String(layerId ?? '')}"`,
                normalizeLayerId(layerId),
            );
        }

        const source = target.layer.getSource?.();
        const fitExtent = (extent: any): boolean => {
            if (!extent || typeof extent.some !== 'function') return false;
            if (extent.some((v: any) => !Number.isFinite(v))) return false;
            const projected = projectExtentToMapView
                ? projectExtentToMapView(extent, target.metadata?.sourceProjection) || extent
                : extent;
            mapInstance.value.getView().fit(projected, {
                padding: [80, 80, 80, 80],
                duration: 800,
                maxZoom: 18,
            });
            return true;
        };

        const extent = source?.getExtent?.();
        if (extent && extent.every?.((v: any) => Number.isFinite(v))) {
            fitExtent(extent);
            return layerActionOk(target.id, { extent: Array.from(extent) });
        }

        if (typeof source?.getView === 'function') {
            try {
                const viewCfg = await source.getView();
                if (viewCfg?.projection) {
                    target.metadata = {
                        ...(target.metadata || {}),
                        sourceProjection: viewCfg.projection,
                    };
                }
                if (fitExtent(viewCfg?.extent)) {
                    return layerActionOk(target.id, { extent: Array.from(viewCfg.extent) });
                }
            } catch {
                /* 落到下方统一失败返回 */
            }
        }

        return layerActionFailed(
            'EXTENT_UNAVAILABLE',
            `Layer "${target.name || target.id}" exposes no usable extent`,
            target.id,
        );
    }

    async function computeLayerExtent(
        target: any,
    ): Promise<{ projectedExtent: number[]; extent4326: number[] } | null> {
        if (!mapInstance?.value) return null;

        const source = target.layer?.getSource?.();
        let rawExtent: any = readVectorExtent(source)
            ?? source?.getExtent?.()
            ?? target.layer?.getExtent?.()
            ?? source?.getTileGrid?.()?.getExtent?.()
            ?? target.metadata?.extent;
        let sourceProj = target.metadata?.sourceProjection;

        if ((!rawExtent || !rawExtent.every?.((v: any) => Number.isFinite(v))) && typeof source?.getView === 'function') {
            try {
                const viewCfg = await source.getView();
                if (viewCfg?.projection) {
                    sourceProj = viewCfg.projection;
                    target.metadata = { ...(target.metadata || {}), sourceProjection: sourceProj };
                }
                rawExtent = viewCfg?.extent;
            } catch {
                /* 落到下方统一失败返回 */
            }
        }

        if (
            !Array.isArray(rawExtent)
            || rawExtent.length < 4
            || rawExtent.slice(0, 4).some((v: any) => !Number.isFinite(v))
            || rawExtent[2] <= rawExtent[0]
            || rawExtent[3] <= rawExtent[1]
        ) {
            return null;
        }

        const viewProj = mapInstance.value.getView()?.getProjection?.() || 'EPSG:3857';
        const projectedExtent = projectExtentToMapView
            ? projectExtentToMapView(rawExtent, sourceProj) || rawExtent
            : rawExtent;

        let extent4326: number[];
        try {
            extent4326 = transformExtent(projectedExtent, viewProj, 'EPSG:4326');
        } catch {
            extent4326 = Array.from(projectedExtent);
        }

        return { projectedExtent, extent4326 };
    }

    async function resolveUserLayerExtent4326({ layerId }: { layerId?: any } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }
        const resolved = await computeLayerExtent(target);
        if (!resolved) {
            return layerActionFailed(
                'EXTENT_UNAVAILABLE',
                `图层「${target.name || target.id}」暂无有效地理范围`,
                id,
            );
        }
        return layerActionOk(id, {
            name: target.name || id,
            extent4326: Array.from(resolved.extent4326),
        });
    }

    function listExtentSources(): Array<{ id: string; label: string; bbox: number[] }> {
        const map = mapInstance?.value;
        if (!map) return [];
        const nameById = new Map<string, string>(
            (userDataLayers || [])
                .map((item: any) => [String(item?.id || ''), String(item?.name || '')] as [string, string])
                .filter(([id, name]) => id && name),
        );
        return buildExtentSourcesFromMap(map, (id) => nameById.get(id));
    }

    async function toggleUserLayerExtent({ layerId }: { layerId?: any } = {}): Promise<LayerActionResult> {
        if (!mapInstance?.value) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                'Map instance is not ready',
                normalizeLayerId(layerId),
            );
        }

        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
        const currentlyVisible = target.metadata?.rasterExtentVisible === true;
        if (currentlyVisible) {
            removeLayerExtentOverlay(id);
            target.metadata = { ...(target.metadata || {}), rasterExtentVisible: false };
            if (standardItem) {
                standardItem.metadata = { ...(standardItem.metadata || {}), rasterExtentVisible: false };
            }
            emitUserLayersChange();
            return layerActionOk(id, { visible: false });
        }

        const resolved = await computeLayerExtent(target);
        if (!resolved) {
            return layerActionFailed(
                'EXTENT_UNAVAILABLE',
                `图层「${target.name || target.id}」暂无有效地理范围，无法计算边框`,
                id,
            );
        }
        const { projectedExtent, extent4326 } = resolved;

        const overlaySource = ensureExtentOverlay();
        if (overlaySource) {
            removeLayerExtentOverlay(id);
            const randomHue = Math.floor(Math.random() * 360);
            const borderColor = `hsl(${randomHue}, 85%, 45%)`;
            const feature = new Feature({
                geometry: polygonFromExtent(projectedExtent),
                label: String(target.name || id),
                color: borderColor,
            });
            feature.setId(id);
            overlaySource.addFeature(feature);
        }

        mapInstance.value.getView().fit(projectedExtent, {
            padding: [80, 80, 80, 80],
            duration: 600,
            maxZoom: 18,
        });

        target.metadata = { ...(target.metadata || {}), rasterExtentVisible: true };
        if (standardItem) {
            standardItem.metadata = { ...(standardItem.metadata || {}), rasterExtentVisible: true };
        }
        emitUserLayersChange();

        return layerActionOk(id, {
            visible: true,
            extent3857: Array.from(projectedExtent),
            extent4326: Array.from(extent4326),
        });
    }

    return {
        disposeExtentOverlay,
        removeLayerExtentOverlay,
        zoomToUserLayer,
        resolveUserLayerExtent4326,
        listExtentSources,
        toggleUserLayerExtent,
    };
}
