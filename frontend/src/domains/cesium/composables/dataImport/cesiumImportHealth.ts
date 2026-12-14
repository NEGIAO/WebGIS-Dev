/** Runtime stream errors belong to their committed TOC owner, not the original import toast. */
import { registerLayerHealth } from '@common/data-import/pipeline';

/** Subscribe only public SDK events and retain unknown HTTP status for tileFailed. */
export function observeCesiumImportHealth(record: any, sceneId: string): () => void {
    const removers: Array<() => void> = [];
    const health = registerLayerHealth({
        ownerId: `${sceneId}:cesium:${record.id}`, sceneId, engine: 'cesium', displayName: record.name || record.id,
        dispose: () => removers.splice(0).forEach((remove) => remove()),
    });
    const handle = record.tileset || record.entity;
    const errors = handle?.tileFailed || handle?.errorEvent || handle?.imageryProvider?.errorEvent;
    if (errors?.addEventListener) {
        const remove = errors.addEventListener((event: any) => health.report({
            code: handle?.tileFailed ? 'TILE_FAILED' : 'RESOURCE_FAILED',
            message: String(event?.message || event?.error?.message || '资源加载失败'),
            resource: event?.url,
            // Cesium tileFailed does not expose the original RequestErrorEvent.
            ...(typeof event?.statusCode === 'number' ? { httpStatus: event.statusCode } : {}),
        }));
        if (typeof remove === 'function') removers.push(remove);
    }
    return () => health.dispose();
}
