/** 无要素图层的单锚点标注；锚点跟随模型位置、覆盖范围或当前地形视域。 */
import type * as Cesium from 'cesium';
import { getLabelText, hasLabelableAttribute, resolvePresentation, type StyleDocument } from '@common/portrayal';
import { cesiumLabelOptions } from './cesiumLabelStyle';
import type { CesiumLabelEntry } from './cesiumLabelLayout';
import { isViewerAlive } from '../../utils/viewerGuard';

export const CESIUM_SINGLE_LABEL_TYPES = new Set(['gltf', '3dtiles', 'tif', 'imagery', 'terrain']);

/** 数据源记录含不同原生句柄，读取空间信息时不把它们放入图层元数据。 */
interface LayerLabelSource {
    entity: any;
    tileset?: any;
    rectangle?: Cesium.Rectangle;
    position?: { lng: number; lat: number; height?: number };
}

function anchor(C: typeof Cesium, viewer: Cesium.Viewer, source: LayerLabelSource, time: Cesium.JulianDate): Cesium.Cartesian3 | undefined {
    const handle = source.tileset || source.entity;
    const position = handle?.position?.getValue?.(time);
    if (position) return position;
    const center = handle?.boundingSphere?.center;
    if (center) return center;
    if (source.position && Number.isFinite(source.position.lng) && Number.isFinite(source.position.lat)) {
        return C.Cartesian3.fromDegrees(source.position.lng, source.position.lat, source.position.height || 0);
    }
    const rectangle = source.rectangle || handle?.rectangle || handle?.imageryProvider?.rectangle
        || viewer.camera.computeViewRectangle?.(viewer.scene.globe?.ellipsoid);
    if (rectangle) return C.Ellipsoid.WGS84.cartographicToCartesian(C.Rectangle.center(rectangle));
    const cartographic = viewer.camera.positionCartographic;
    if (cartographic) return C.Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude);
    return undefined;
}

export function createCesiumLayerLabel(C: typeof Cesium, viewer: Cesium.Viewer) {
    const entities = new Map<string, Cesium.Entity>();
    return {
        apply(id: string, name: string, visible: boolean, document: StyleDocument, source: LayerLabelSource): CesiumLabelEntry[] {
            const { label } = resolvePresentation(document);
            const raw = source.entity?.properties;
            const properties = typeof raw?.getValue === 'function' ? raw.getValue(viewer.clock.currentTime) : raw || {};
            const text = getLabelText(label, properties, name, { hasLabelAttributes: hasLabelableAttribute(properties) });
            let entity = entities.get(id);
            if (!label.enabled) {
                if (entity && isViewerAlive(viewer)) viewer.entities.remove(entity);
                entities.delete(id);
                return [];
            }
            if (!entity) {
                entity = viewer.entities.add(new C.Entity({ id: `${id}:layer-label` }));
                entities.set(id, entity);
            }
            entity.position = new C.CallbackPositionProperty((time) => anchor(C, viewer, source, time || viewer.clock.currentTime), false);
            entity.show = visible;
            const handle = source.tileset || source.entity;
            const clamp = !handle?.position && !handle?.boundingSphere?.center;
            entity.label = new C.LabelGraphics(cesiumLabelOptions(C, { ...label, depthTest: false }, text, clamp));
            if (handle?.model?.heightReference) entity.label.heightReference = handle.model.heightReference;
            return [{ entity, spec: label, text }];
        },
        setVisible(id: string, visible: boolean) { const entity = entities.get(id); if (entity) entity.show = visible; },
        remove(id: string) {
            const entity = entities.get(id);
            if (entity && isViewerAlive(viewer)) {
                try { viewer.entities.remove(entity); } catch { /* ignore */ }
            }
            entities.delete(id);
        },
        dispose() {
            if (isViewerAlive(viewer)) {
                for (const entity of entities.values()) {
                    try { viewer.entities.remove(entity); } catch { /* ignore */ }
                }
            }
            entities.clear();
        },
    };
}
