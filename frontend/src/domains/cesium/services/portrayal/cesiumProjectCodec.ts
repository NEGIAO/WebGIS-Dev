/** 项目几何/CZML/测量快照编解码，重建始终经现有导入/绘制注册模块。 */
import type * as Cesium from 'cesium';
import { createStyleDocument, type PresentationProjectCodec, type PresentationProjectLayer, type StyleDocument, type TargetRef } from '@common/portrayal';
import { cesiumBusinessEntities } from './cesiumEntityCompiler';

export interface CesiumProjectCodecDeps {
    getCesium: () => typeof Cesium | undefined;
    getViewer: () => Cesium.Viewer | undefined;
    findImport: (id: string) => { id: string; name?: string; type: string; entity: Cesium.DataSource; sourcePackets?: unknown; presentation?: StyleDocument } | null;
    draw: { isManaged: (id: string) => boolean; exportSnapshot?: (id: string) => unknown; restoreSnapshot?: (value: unknown) => string | null };
    loadDataFile: (file: File, options?: { silent?: boolean }) => Promise<{ id: string } | undefined>;
    sync: () => void;
    getRecord?: (id: string) => { visible?: boolean; opacity?: number; labelVisible?: boolean } | undefined;
    restoreOwnerState?: (id: string, state: { visible: boolean; opacity: number; labelVisible?: boolean }) => void;
}

/** 有界JSON纯数据校验，快照不得传入任意函数或SDK句柄。 */
function record(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }

/** 导出实体为可移植GeoJSON，保留稳定Entity ID和三维坐标。 */
function entitiesGeoJson(C: typeof Cesium, dataSource: Cesium.DataSource, time: Cesium.JulianDate): unknown {
    const coords = (positions: Cesium.Cartesian3[]) => positions.map((position) => { const p = C.Cartographic.fromCartesian(position); return [C.Math.toDegrees(p.longitude), C.Math.toDegrees(p.latitude), p.height]; });
    const features: Array<Record<string, unknown>> = [];
    for (const entity of cesiumBusinessEntities(dataSource.entities)) {
        const props = entity.properties?.getValue(time) || {};
        const base = { type: 'Feature', id: entity.id, properties: { ...props, ...(entity.name ? { name: entity.name } : {}) } };
        const hierarchy = entity.polygon?.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
        if (hierarchy) {
            const close = (positions: Cesium.Cartesian3[]) => { const values = coords(positions); return values.length ? [...values, values[0]] : values; };
            const append = (node: Cesium.PolygonHierarchy, suffix: string): void => {
                features.push({ ...base, id: `${entity.id}${suffix}`, geometry: { type: 'Polygon', coordinates: [close(node.positions), ...(node.holes || []).map((hole) => close(hole.positions))] } });
                (node.holes || []).forEach((hole, i) => (hole.holes || []).forEach((island, j) => append(island, `:island:${i}:${j}`)));
            };
            append(hierarchy, ''); continue;
        }
        const positions = entity.polyline?.positions?.getValue(time) as Cesium.Cartesian3[] | undefined;
        if (positions?.length) { features.push({ ...base, geometry: { type: 'LineString', coordinates: coords(positions) } }); continue; }
        const position = entity.position?.getValue(time);
        if (position) features.push({ ...base, geometry: { type: 'Point', coordinates: coords([position])[0] } });
    }
    return { type: 'FeatureCollection', features };
}

/** 构造项目codec；动态CZML保留原packets，不以当前帧GeoJSON冒充动态往返。 */
export function createCesiumProjectCodec(deps: CesiumProjectCodecDeps): PresentationProjectCodec {
    return {
        exportData(target: TargetRef): unknown {
            if (target.layerId === 'draw') return { kind: 'draw-default' };
            if (deps.draw.isManaged(target.layerId)) return { kind: 'measurement', value: deps.draw.exportSnapshot?.(target.layerId) };
            const source = deps.findImport(target.layerId); const C = deps.getCesium(); const viewer = deps.getViewer();
            if (!source || !C || !viewer) return undefined;
            if (!source.entity?.entities) return { kind: 'unavailable', reason: '模型、影像和瓦片数据不支持以矢量快照导出，请保留原始数据源' };
            const state = deps.getRecord?.(target.layerId);
            if (source.type === 'czml') return source.sourcePackets ? { kind: 'czml', name: source.name, packets: source.sourcePackets,
                visible: state?.visible !== false, opacity: state?.opacity ?? 1, labelVisible: state?.labelVisible }
                : { kind: 'unavailable', reason: '动态数据缺少原始CZML，无法无损重建' };
            return { kind: 'geojson', name: source.name, geojson: entitiesGeoJson(C, source.entity, viewer.clock.currentTime),
                visible: state?.visible !== false, opacity: state?.opacity ?? 1, labelVisible: state?.labelVisible };
        },
        async restore(layer: PresentationProjectLayer): Promise<TargetRef | void> {
            const data = record(layer.data); let id: string | undefined;
            if (data.kind === 'draw-default') { deps.sync(); return { sceneId: 'cesium-main', engine: 'cesium', layerId: 'draw' }; }
            if (data.kind === 'measurement') id = deps.draw.restoreSnapshot?.(data.value) || undefined;
            else if (data.kind === 'geojson' || data.kind === 'czml' || data.kind === 'webgis-annotation') {
                if (data.kind === 'webgis-annotation' && (!Array.isArray(data.position) || data.position.length < 2 || !data.position.every(Number.isFinite) || Math.abs(Number(data.position[0])) > 180 || Math.abs(Number(data.position[1])) > 90)) throw new Error('ANNOTATION_COORDINATE_INVALID');
                const contents = data.kind === 'webgis-annotation' ? { type: 'FeatureCollection', features: [{ type: 'Feature', id: layer.target.layerId,
                    properties: { annotationText: data.text, name: data.name }, geometry: { type: 'Point', coordinates: data.position } }] } : data.kind === 'geojson' ? data.geojson : data.packets;
                const extension = data.kind === 'czml' ? 'czml' : 'geojson';
                const name = typeof data.name === 'string' ? data.name : `project.${extension}`;
                const file = new File([JSON.stringify(contents)], name.endsWith(`.${extension}`) ? name : `${name}.${extension}`, { type: 'application/json' });
                const restored = await deps.loadDataFile(file, { silent: true }); id = restored?.id;
            }
            if (!id) return undefined;
            const imported = deps.findImport(id);
            if (imported) imported.presentation = createStyleDocument(layer.document);
            deps.sync();
            const ownerState = data.kind === 'measurement' ? record(data.value) : data;
            deps.restoreOwnerState?.(id, { visible: ownerState.visible !== false,
                opacity: Math.min(1, Math.max(0, typeof ownerState.opacity === 'number' && Number.isFinite(ownerState.opacity) ? ownerState.opacity : 1)),
                ...(typeof ownerState.labelVisible === 'boolean' ? { labelVisible: ownerState.labelVisible } : {}) });
            return { sceneId: 'cesium-main', engine: 'cesium', layerId: id };
        },
    };
}
