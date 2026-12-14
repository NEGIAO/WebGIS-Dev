/** 无业务要素的影像/服务使用独立名称锚点，不改写原栅格或服务数据源。 */
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { getCenter } from 'ol/extent';
import { transform } from 'ol/proj';
import { readRawExtent } from '@common/data-import/utils/extentFromLayers';
import { Z_BAND } from '@ol/layer/zIndexBands';

function validExtent(value: unknown): value is number[] {
    return Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every(Number.isFinite)
        && value[2] >= value[0] && value[3] >= value[1];
}

/** 元数据范围带源投影；原生图层 extent 已处于视图坐标。 */
export function layerLabelCoordinate(item: any, map: any): number[] | null {
    const projection = map?.getView?.()?.getProjection?.() || 'EPSG:3857';
    const metadata = item.metadata || {};
    if (validExtent(metadata.sourceExtent)) {
        try { return transform(getCenter(metadata.sourceExtent), metadata.sourceProjection || projection, projection); }
        catch { /* 原生图层范围仍可能可用 */ }
    }
    const raw = readRawExtent(item.layer, metadata) || item.layer?.getSource?.()?.getImageExtent?.();
    if (validExtent(raw)) return getCenter(raw);
    const center = map?.getView?.()?.getCenter?.();
    return Array.isArray(center) && center.every(Number.isFinite) ? [...center] : null;
}

/** 标注层拥有自己的 Point，不污染栅格/远程图层属性。 */
export function createOlLayerLabelOverlay(item: any, map: any): void {
    const point = new Feature({ geometry: new Point(layerLabelCoordinate(item, map) || [0, 0]) });
    point.setId(`${item.id}:label-anchor`);
    const source = new VectorSource({ features: [point] });
    item._labelOnlyOverlay = true;
    item._labelAnchorSource = source;
    item._updateLabelAnchor = () => {
        const coordinate = layerLabelCoordinate(item, map);
        if (coordinate) point.getGeometry()!.setCoordinates(coordinate);
    };
    item.labelLayer = new VectorLayer({ source, zIndex: Z_BAND.DATA_LABEL,
        properties: { managedLayerId: item.id, isLabelLayer: true, name: `${item.name} · 标注` } });
    map.addLayer(item.labelLayer);
}
