/** OL导入资源的精确补偿；只处理当前数据集，保留之前已提交图层。 */
import { unregisterQuerySource } from '@common/data-protocol/querySource';
import { forgetSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';

/** 释放建档期间已发布的记录、查询、表达、地图层和数据管理器条目。 */
export function rollbackOlImportLayer(map: any, records: any[], id: string, extraLayers: any[] = []): void {
    const index = records.findIndex((record) => String(record.id) === id);
    const record = index >= 0 ? records[index] : undefined;
    const errors: unknown[] = [];
    const clean = (operation: () => unknown) => { try { operation(); } catch (error) { errors.push(error); } };
    clean(() => record?._disposePresentation?.());
    clean(() => record?._disposeImportResources?.());
    clean(() => unregisterQuerySource(id));
    clean(() => unregisterQuerySource(`raster_${id}`));
    clean(() => forgetSourceSnapshot(id));
    const layers = new Set([record?.layer, record?.labelLayer, ...extraLayers].filter(Boolean));
    for (const layer of layers) { clean(() => map?.removeLayer(layer)); clean(() => layer.dispose?.()); }
    if (index >= 0) records.splice(index, 1);
    if (errors.length) throw new AggregateError(errors, '导入回滚未能释放部分资源');
}

/** 一个压缩包可能有多个图层引用同一图标，最后一个owner移除才回收对象URL。 */
export function createOlImportResourceLease(urls: string[]): { retain: () => () => void; release: () => void } {
    let references = 1;
    const release = () => { if (references <= 0) return; if (--references === 0) for (const url of urls) URL.revokeObjectURL(url); };
    return { release, retain: () => { references++; let active = true; return () => { if (active) { active = false; release(); } }; } };
}
