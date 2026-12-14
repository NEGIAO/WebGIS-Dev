/** OL项目数据编解码：几何统一WGS-84，表达sidecar与测量值经原托管入口恢复。 */
import GeoJSON from 'ol/format/GeoJSON';
import Feature from 'ol/Feature';
import Circle from 'ol/geom/Circle';
import Point from 'ol/geom/Point';
import { transform } from 'ol/proj';
import { registerPresentationProjectCodec } from '@common/portrayal';
import type { PresentationProjectLayer, TargetRef } from '@common/portrayal';

/** 注册当前地图的项目codec，导出/恢复均针对已受管业务数据，draw默认目标无需几何。 */
export function registerOlPresentationProjectCodec(userDataLayers: any[], createManagedVectorLayer: (options: any) => Promise<string | null>): () => void {
    const format = new GeoJSON();
    return registerPresentationProjectCodec('openlayers', {
        exportData: (target: TargetRef) => {
            if (target.layerId === 'draw') return { kind: 'draw-default' };
            const item = userDataLayers.find((entry) => String(entry.id) === target.layerId);
            if (!item) return undefined;
            const source = item.layer?.getSource?.();
            if (!source?.getFeatures) return undefined;
            const projection = item._portrayalMap?.getView?.()?.getProjection?.() || 'EPSG:3857';
            const features = source.getFeatures().map((feature: any) => {
                const geometry = feature.getGeometry();
                const clean = feature.clone(); clean.setId(feature.getId());
                Object.keys(clean.getProperties()).filter((key) => key.startsWith('_portrayal')).forEach((key) => clean.unset(key, true));
                if (geometry instanceof Circle) {
                    const properties = { ...clean.getProperties() }; delete properties.geometry;
                    return { type: 'Feature', id: feature.getId(), properties,
                        geometry: { type: 'Point', coordinates: transform(geometry.getCenter(), projection, 'EPSG:4326') },
                        circle: { center: geometry.getCenter(), radius: geometry.getRadius(), projection: typeof projection === 'string' ? projection : projection.getCode() } };
                }
                return format.writeFeatureObject(clean, { featureProjection: projection, dataProjection: 'EPSG:4326' });
            });
            return { kind: 'ol-managed-vector', schemaVersion: 1, name: item.name, type: item.type, sourceType: item.sourceType,
                autoLabel: item.autoLabel !== false, labelVisible: item.labelVisible === true, metadata: item.metadata,
                visible: item.visible !== false, opacity: item.opacity ?? 1, features };
        },
        restore: async (layer: PresentationProjectLayer) => {
            const data = layer.data as Record<string, any> | undefined;
            if (data?.kind === 'draw-default') return { sceneId: 'ol-main', engine: 'openlayers', layerId: 'draw' };
            if (data?.kind === 'webgis-annotation') {
                if (!Array.isArray(data.position) || data.position.length < 2 || !data.position.every(Number.isFinite) || Math.abs(data.position[0]) > 180 || Math.abs(data.position[1]) > 90) throw new Error('ANNOTATION_COORDINATE_INVALID');
                const feature = new Feature({ geometry: new Point(transform(data.position, 'EPSG:4326', 'EPSG:3857')), annotationText: data.text });
                feature.setId(layer.target.layerId);
                const id = await createManagedVectorLayer({ name: String(data.name || '注记'), type: 'Point', sourceType: 'draw', features: [feature],
                    styleConfig: { presentation: layer.document }, labelVisible: true, metadata: { category: 'annotation', labelField: 'annotationText' }, fitView: false });
                return id ? { sceneId: 'ol-main', engine: 'openlayers', layerId: id } : undefined;
            }
            if (!data || data.kind !== 'ol-managed-vector' || data.schemaVersion !== 1 || !Array.isArray(data.features) || !data.features.length) return;
            const features = data.features.map((entry: any) => {
                if (entry.circle) {
                    const geometry = new Circle(entry.circle.center, entry.circle.radius);
                    if (entry.circle.projection && entry.circle.projection !== 'EPSG:3857') geometry.transform(entry.circle.projection, 'EPSG:3857');
                    const feature = new Feature({ ...entry.properties, geometry });
                    feature.setId(entry.id); return feature;
                }
                return format.readFeature(entry, { featureProjection: 'EPSG:3857', dataProjection: 'EPSG:4326' });
            });
            const id = await createManagedVectorLayer({ name: String(data.name || '项目图层'), type: String(data.type || 'geojson'),
                sourceType: data.sourceType || 'upload', features, styleConfig: { presentation: layer.document },
                autoLabel: data.autoLabel !== false, labelVisible: data.labelVisible === true, metadata: data.metadata || null, fitView: false });
            if (!id) return;
            const item = userDataLayers.find((entry) => entry.id === id);
            if (item) {
                item.visible = data.visible !== false; item.opacity = Math.min(1, Math.max(0, Number.isFinite(Number(data.opacity)) ? Number(data.opacity) : 1));
                item.layer.setVisible(item.visible); item.layer.setOpacity(item.opacity);
                item.labelLayer?.setVisible(item.visible && item.labelVisible); item.labelLayer?.setOpacity(item.opacity);
            }
            return { sceneId: 'ol-main', engine: 'openlayers', layerId: id };
        },
    });
}
