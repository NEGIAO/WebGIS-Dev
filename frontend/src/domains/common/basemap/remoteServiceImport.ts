/** 在线源先准备渲染句柄，再交换元数据与图层；旧源仅在提交后释放。 */
import { executeImport, getActiveImportScene, ImportPipelineError, type ImportContext, type ImportEngine, type ImportResult } from '@common/data-import/pipeline';
import { commitRemoteServiceRecord, getRemoteService, prepareRemoteServiceRecord, rollbackRemoteServiceRecord,
    type RemoteServicePayload, type RemoteServiceRecord } from './remoteServices';

export interface StagedRemoteService {
    publish(): void;
    rollback(): void;
    finalize(): void;
}
export interface RemoteServiceImportPort {
    engine: ImportEngine;
    stage(record: RemoteServiceRecord, context: ImportContext): Promise<StagedRemoteService>;
}
const ports = new Map<ImportEngine, RemoteServiceImportPort>();
const revisions = new Map<string, number>();

/** 引擎装配时注册准备端口；注销不会移除后来装配的同引擎端口。 */
export function registerRemoteServiceImportPort(port: RemoteServiceImportPort): () => void {
    ports.set(port.engine, port);
    return () => { if (ports.get(port.engine) === port) ports.delete(port.engine); };
}

/** 可在已有任务内复用，或为直接URL调用建立完整任务。 */
export async function importRemoteService(payload: RemoteServicePayload, options: {
    engine: ImportEngine; context?: ImportContext; signal?: AbortSignal; origin?: string;
}): Promise<ImportResult | void> {
    if (options.context) return executeRemoteServiceImport(payload, options.engine, options.context);
    return executeImport({ engine: options.engine, sceneId: getActiveImportScene(options.engine) || `${options.engine}-main`,
        source: { kind: 'remote-service', name: payload.title }, displayName: payload.title || '在线服务',
        origin: options.origin, signal: options.signal }, (context) => executeRemoteServiceImport(payload, options.engine, context));
}

/** staging、交换和元数据提交共享同一补偿作用域。 */
async function executeRemoteServiceImport(payload: RemoteServicePayload, engine: ImportEngine, context: ImportContext): Promise<void> {
    const port = ports.get(engine);
    if (!port) throw new ImportPipelineError('ENGINE_NOT_READY', '地图尚未就绪，请稍后重试');
    const candidate = prepareRemoteServiceRecord(payload);
    const previousRecord = getRemoteService(candidate.id);
    const previous = previousRecord ? JSON.parse(JSON.stringify(previousRecord)) as RemoteServiceRecord : undefined;
    const key = candidate.url;
    const revision = (revisions.get(key) || 0) + 1;
    revisions.set(key, revision);
    const assertCurrent = () => {
        context.assertCurrent();
        if (ports.get(engine) !== port || revisions.get(key) !== revision)
            throw new ImportPipelineError('SOURCE_CHANGED', '数据源已由更新的导入任务替换');
    };
    context.setStage('preparing');
    const staged = await port.stage(candidate, context);
    context.defer(() => staged.rollback());
    assertCurrent();
    context.setStage('committing');
    staged.publish();
    /**
     * 元数据补偿的窗口严格位于「场景已 publish」与「context.commit 交出所有权」之间：
     * 该区间唯一可能抛出的是 commit 自身的校验，此时记录已写入注册表，必须回滚；
     * 而 assertCurrent 失败发生在写入之前，由上面的 staged.rollback 单独复原场景。
     */
    let recordPublished = false;
    context.defer(() => { if (recordPublished) rollbackRemoteServiceRecord(candidate.id, previous); });
    assertCurrent();
    recordPublished = true;
    commitRemoteServiceRecord(candidate);
    context.commit({ sceneId: context.request.sceneId, engine, layerId: `rsvc:${candidate.id}`, tocNodeId: `rsvc:${candidate.id}` });
    try { staged.finalize(); } catch (error) { context.warning(error); }
}
