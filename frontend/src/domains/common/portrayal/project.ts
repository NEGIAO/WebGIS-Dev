import type { ApplyResult, StyleDocument, TargetRef } from './types';
import { asRecord, cloneDocument, createStyleDocument, PortrayalValidationError } from './documents';
import { findPresentationTarget, getPresentation, listPresentationTargets, updatePresentation } from './service';

export interface PresentationProjectLayer {
    target: TargetRef;
    document: StyleDocument;
    /** 可选业务数据：引擎注册模块负责几何、测量和source资源的往返。 */
    data?: unknown;
}
export interface PresentationProject {
    schemaVersion: 1;
    type: 'webgis-presentation-project';
    createdAt: string;
    layers: PresentationProjectLayer[];
}

export interface PresentationProjectCodec {
    exportData: (target: TargetRef) => unknown;
    restore: (layer: PresentationProjectLayer) => TargetRef | void | Promise<TargetRef | void>;
}
const codecs = new Map<TargetRef['engine'], PresentationProjectCodec>();

/** 引擎注册自己的几何/测量序列化能力，common不持有任何SDK对象。 */
export function registerPresentationProjectCodec(engine: TargetRef['engine'], codec: PresentationProjectCodec): () => void {
    codecs.set(engine, codec);
    return () => { if (codecs.get(engine) === codec) codecs.delete(engine); };
}

/** 从当前绑定导出中立sidecar；几何需由调用方的数据导出函数提供。 */
export function exportPresentationProject(exportData?: (target: TargetRef) => unknown): PresentationProject {
    return {
        schemaVersion: 1, type: 'webgis-presentation-project', createdAt: new Date().toISOString(),
        layers: listPresentationTargets().flatMap((target) => {
            const snapshot = getPresentation(target);
            if (!snapshot) return [];
            const data = exportData ? exportData(target) : codecs.get(target.engine)?.exportData(target);
            return [{ target, document: cloneDocument(snapshot.document), ...(data === undefined ? {} : { data }) }];
        }),
    };
}

/** 校验项目sidecar，不接受未来版本或与已有引擎无关的任意执行内容。 */
export function parsePresentationProject(value: unknown): PresentationProject {
    const record = asRecord(typeof value === 'string' ? JSON.parse(value) as unknown : value);
    if (record.type !== 'webgis-presentation-project' || record.schemaVersion !== 1 || !Array.isArray(record.layers) || record.layers.length > 10000) throw new PortrayalValidationError('project', '无效或不支持的项目版本');
    return {
        schemaVersion: 1, type: 'webgis-presentation-project', createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
        layers: record.layers.map((value) => {
            const item = asRecord(value); const ref = asRecord(item.target);
            if (!['openlayers', 'cesium'].includes(String(ref.engine)) || typeof ref.sceneId !== 'string' || typeof ref.layerId !== 'string' || !ref.layerId || !ref.sceneId) throw new PortrayalValidationError('project.target', '缺少有效引擎与目标');
            return { target: { sceneId: ref.sceneId, engine: ref.engine as TargetRef['engine'], layerId: ref.layerId }, document: createStyleDocument(item.document), ...(item.data === undefined ? {} : { data: item.data }) };
        }),
    };
}

/** 恢复已加载目标的表达；缺数据时明确失败，绝不假造跨引擎几何。 */
export async function importPresentationProject(value: unknown, restoreTarget?: (layer: PresentationProjectLayer) => TargetRef | void | Promise<TargetRef | void>, options: { isCurrent?: () => boolean } = {}): Promise<Array<{ target: TargetRef; result: ApplyResult }>> {
    const project = parsePresentationProject(value); const results: Array<{ target: TargetRef; result: ApplyResult }> = [];
    for (const layer of project.layers) {
        if (options.isCurrent?.() === false) break;
        let target = getPresentation(layer.target) ? layer.target : findPresentationTarget(layer.target.layerId, layer.target.engine);
        const restore = restoreTarget ?? codecs.get(layer.target.engine)?.restore;
        if (!target && restore) {
            try { target = await restore(layer) || null; }
            catch (error) { results.push({ target: layer.target, result: { status: 'rejected', success: false, code: 'RESTORE_FAILED', revision: 0, diagnostics: [], message: error instanceof Error ? error.message : String(error) } }); continue; }
        }
        if (!target) { results.push({ target: layer.target, result: { status: 'rejected', success: false, code: 'TARGET_NOT_FOUND', revision: 0, diagnostics: [], message: '数据尚未在对应场景加载，无法仅凭样式重建几何' } }); continue; }
        // 已在运行的loader由各引擎负责清理；失效后不继续写样式或启动下一图层恢复。
        if (options.isCurrent?.() === false) break;
        const applied = await updatePresentation({ target, patch: { presentation: layer.document }, queueIfNotReady: true });
        results.push({ target, result: applied });
    }
    return results;
}
