import { bindImportActivityPipeline } from '../importActivityBridge';
import { ImportPipelineError, normalizeImportError, redactImportResource } from './errors';
import { publishImportFeedback } from './feedback';
import { ImportResourceScope } from './resourceScope';
import { acquireImportSlot, type ImportSlot } from './scheduler';
import type { ImportContext, ImportDiagnostic, ImportEngine, ImportFeedbackPublisher, ImportInputOptions, ImportInputRequest, ImportItemResult, ImportMessageCollector, ImportOperation, ImportOperationResult, ImportOutcome, ImportPort, ImportRequest, ImportResult, ImportStage, ImportTaskHandle, ImportTaskSummary, ImportUserInput, LayerRef } from './types';

type PortBinding = { port: ImportPort; controllers: Set<AbortController>; generation: number };
type PendingInput = ImportInputRequest & { resolve: (value: unknown) => void; reject: (error: unknown) => void; validate?: (value: unknown) => string | undefined };
const ports = new Map<string, PortBinding>();
const summaries = new Map<string, ImportTaskSummary>();
const listeners = new Set<() => void>();
const activeHandles = new Map<string, ImportTaskHandle>();
let sequence = 0;
let portGeneration = 0;
let publisher: ImportFeedbackPublisher = publishImportFeedback;
const MAX_SUMMARIES = 60;
/** GlobalLoading 仅能渲染这两类 overlay 输入卡片；其他 kind 或后台任务使用 overlay 会永久挂起。 */
const OVERLAY_INPUT_KINDS = new Set(['crs-confirm', 'large-file-confirm']);
const portKey = (engine: ImportEngine, sceneId: string) => `${engine}:${sceneId}`;

/** Use an injected terminal feedback sink in integration tests or a dedicated application host. */
export function configureImportFeedback(sink?: ImportFeedbackPublisher): () => void {
    const previous = publisher; publisher = sink ?? publishImportFeedback;
    return () => { publisher = previous; };
}

/** Register one scene instance. Replacing/unmounting it invalidates old uncommitted work. */
export function registerImportPort(port: ImportPort): () => void {
    const key = portKey(port.engine, port.sceneId);
    const previous = ports.get(key);
    if (previous) for (const controller of previous.controllers) controller.abort(new ImportPipelineError('SCENE_STALE', '当前场景已切换'));
    const binding: PortBinding = { port, controllers: new Set(), generation: ++portGeneration };
    ports.delete(key); ports.set(key, binding);
    return () => {
        if (ports.get(key) !== binding) return;
        ports.delete(key);
        for (const controller of binding.controllers) controller.abort(new ImportPipelineError('SCENE_STALE', '当前场景已关闭'));
    };
}

/** Resolve the newest currently mounted scene for an engine without exposing its container. */
export function getActiveImportScene(engine: ImportEngine): string | null {
    return [...ports.values()].reverse().find((binding) => binding.port.engine === engine)?.port.sceneId ?? null;
}

/** Clone plain serializable metadata attached to an input request (never retaining source buffers). */
function cloneInputMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!meta || typeof meta !== 'object') return undefined;
    try {
        return JSON.parse(JSON.stringify(meta));
    } catch {
        return undefined;
    }
}

/** Read bounded serializable task snapshots; no source files, native objects or raw causes are retained. */
export function listImportTaskSummaries(): ImportTaskSummary[] {
    return [...summaries.values()].reverse().map((summary) => ({
        ...summary,
        ...(summary.progress ? { progress: { ...summary.progress } } : {}),
        counts: { ...summary.counts },
        diagnostics: summary.diagnostics.map((entry) => ({ ...entry })),
        pendingInputs: summary.pendingInputs.map((entry) => ({
            ...entry,
            ...(entry.meta ? { meta: cloneInputMeta(entry.meta) } : {}),
        })),
    }));
}

/** Subscribe to task changes. Consumer failures never interfere with import or cleanup. */
export function subscribeImportTasks(listener: () => void): () => void {
    listeners.add(listener); return () => { listeners.delete(listener); };
}

/** Submit modal input when a task was started through an engine port rather than by that modal. */
export function submitImportInput(taskId: string, input: ImportUserInput): Promise<void> {
    const handle = activeHandles.get(taskId);
    if (!handle) return Promise.reject(new ImportPipelineError('INPUT_STALE', '输入请求已失效，请重新打开导入'));
    return handle.submitInput(input);
}

/** Cancel a pending task by its stable ID; completed task ownership is never revoked. */
export function cancelImportTask(taskId: string): void { activeHandles.get(taskId)?.cancel(); }

function notify(): void { for (const listener of listeners) { try { listener(); } catch (error) { console.warn('[ImportPipeline] task listener failed', error); } } }

/** Keep completed history bounded without evicting cancellable live tasks. */
function trimSummaries(): void {
    while (summaries.size > MAX_SUMMARIES) {
        const removable = [...summaries].find(([, entry]) => entry.status !== 'running')?.[0];
        if (!removable) break;
        summaries.delete(removable);
    }
}

/** Validate real registry references before they become the successful import receipt. */
function validatedRefs(value: LayerRef | LayerRef[], request: ImportRequest): LayerRef[] {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length) throw new ImportPipelineError('REGISTER_FAILED', '未获得可管理图层，请检查数据或图层注册');
    return values.map((layer) => {
        if (!layer || typeof layer.layerId !== 'string' || !layer.layerId.trim() || !layer.tocNodeId?.trim()
            || layer.engine !== request.engine || layer.sceneId !== request.sceneId) throw new ImportPipelineError('REGISTER_FAILED', '图层注册没有返回当前场景的有效 ID');
        return { sceneId: layer.sceneId, engine: layer.engine, layerId: layer.layerId, tocNodeId: layer.tocNodeId };
    });
}

function isLayerRef(value: unknown): value is LayerRef { return !!value && typeof value === 'object' && 'layerId' in value && 'tocNodeId' in value; }

/** Keep only the serializable public diagnostic contract, including caller-supplied item outcomes. */
function sanitizedDiagnostic(value: ImportDiagnostic, taskId: string, itemId: string): ImportDiagnostic {
    return { code: typeof value.code === 'string' ? value.code : 'UNKNOWN', message: redactImportResource(value.message),
        severity: value.severity === 'warning' || value.severity === 'info' ? value.severity : 'error', stage: value.stage,
        taskId, itemId, ...(typeof value.httpStatus === 'number' ? { httpStatus: value.httpStatus } : {}),
        ...(value.resource ? { resource: redactImportResource(value.resource) } : {}) };
}

/** Start a task before source fetching or parsing; every ordinary failure resolves to an explicit result. */
export function startImport(request: ImportRequest, operation?: ImportOperation): ImportTaskHandle {
    const taskId = `import_${Date.now()}_${++sequence}`;
    const controller = new AbortController();
    const binding = ports.get(portKey(request.engine, request.sceneId));
    const taskDiagnostics: ImportDiagnostic[] = [];
    const items = new Map<string, ImportItemResult>();
    const claimedItems = new Set<string>();
    const pending = new Map<string, PendingInput>();
    let stage: ImportStage = 'queued';
    let finished = false;
    let inputSequence = 0;
    let duplicateSequence = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timeoutRemaining = request.timeoutMs ?? 30 * 60 * 1000;
    let timeoutStarted = Date.now();
    let idleTimeout: ReturnType<typeof setTimeout> | undefined;
    let progressNotification: ReturnType<typeof setTimeout> | undefined;
    const idleTimeoutMs = request.idleTimeoutMs ?? 120000;
    let executing = false;
    let slot: ImportSlot | undefined;
    const childRuns: Promise<ImportItemResult>[] = [];
    const childExecutions = new Set<Promise<unknown>>();
    const summary: ImportTaskSummary = { taskId, displayName: redactImportResource(request.displayName), sceneId: request.sceneId, engine: request.engine, stage,
        status: 'running', counts: { prepared: 0, committed: 0, failed: 0, cancelled: 0 }, diagnostics: [], updatedAt: Date.now(), pendingInputs: [], startedAt: Date.now(),
        activity: request.activity ?? ((typeof request.feedback === 'object' && ['agent', 'inline'].includes(request.feedback.kind)) || /restore|recovery|agent/.test(request.origin ?? '') ? 'background' : 'foreground') };
    summaries.set(taskId, summary);
    trimSummaries();
    const update = (throttled = false) => {
        summary.stage = stage;
        summary.pendingInputs = [...pending.values()].map(({ itemId, requestId, prompt, kind, display, meta }) => ({
            itemId,
            requestId,
            prompt: prompt ? redactImportResource(prompt) : undefined,
            ...(kind ? { kind } : {}),
            ...(display ? { display } : {}),
            ...(meta ? { meta: cloneInputMeta(meta) } : {}),
        }));
        summary.updatedAt = Date.now();
        if (throttled) { progressNotification ??= setTimeout(() => { progressNotification = undefined; notify(); }, 80); }
        else { if (progressNotification) clearTimeout(progressNotification); progressNotification = undefined; notify(); }
    };
    const resetIdleDeadline = () => {
        if (idleTimeout) clearTimeout(idleTimeout);
        idleTimeout = undefined;
        if (!finished && executing && !pending.size && !controller.signal.aborted && Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0) {
            idleTimeout = setTimeout(() => controller.abort(new ImportPipelineError('TIMEOUT', '数据导入长时间没有进展，请检查网络或重试')), idleTimeoutMs);
        }
    };
    const pauseDeadline = () => {
        if (idleTimeout) clearTimeout(idleTimeout); idleTimeout = undefined;
        if (!timeout) return;
        clearTimeout(timeout); timeout = undefined;
        if (timeoutRemaining !== undefined) timeoutRemaining = Math.max(1, timeoutRemaining - (Date.now() - timeoutStarted));
    };
    const armDeadline = () => {
        resetIdleDeadline();
        if (timeout || finished || !executing || !Number.isFinite(timeoutRemaining) || timeoutRemaining <= 0 || pending.size) return;
        timeoutStarted = Date.now();
        timeout = setTimeout(() => { controller.abort(new ImportPipelineError('TIMEOUT', '导入超时，请重试')); }, timeoutRemaining);
    };
    const abortFromCaller = () => controller.abort(request.signal?.reason ?? new ImportPipelineError('CANCELLED', '导入已取消'));
    if (request.signal?.aborted) abortFromCaller();
    else request.signal?.addEventListener('abort', abortFromCaller, { once: true });
    binding?.controllers.add(controller);

    const assertCurrent = () => {
        if (controller.signal.aborted) throw controller.signal.reason ?? new ImportPipelineError('CANCELLED', '导入已取消');
        if (request.isCurrent?.() === false || (binding && ports.get(portKey(request.engine, request.sceneId)) !== binding)) throw new ImportPipelineError('SCENE_STALE', '当前场景已切换');
        if (finished) throw new ImportPipelineError('TARGET_STALE', '导入任务已结束');
    };
    const diagnose = (error: unknown, itemId: string, severity: ImportDiagnostic['severity'] = 'error', itemStage = stage): ImportDiagnostic => normalizeImportError(error, itemStage, { taskId, itemId, severity });

    /** One item owns its rollback stack until commit, independently from sibling items. */
    const runItem = async (itemId: string, runner: ImportOperation, root = false): Promise<ImportItemResult> => {
        if (claimedItems.has(itemId)) {
            const duplicateId = `${itemId}:duplicate:${++duplicateSequence}`;
            const diagnostic = diagnose(new ImportPipelineError('ITEM_CONFLICT', '同一导入任务重复使用了数据集 ID'), duplicateId);
            const duplicate: ImportItemResult = { itemId: duplicateId, status: 'failed', layers: [], diagnostics: [diagnostic] };
            items.set(duplicateId, duplicate); return duplicate;
        }
        claimedItems.add(itemId);
        const diagnostics: ImportDiagnostic[] = [];
        let itemStage: ImportStage = stage;
        let committed: LayerRef[] = [];
        let settled = false;
        const scope = new ImportResourceScope((error) => {
            const diagnostic = diagnose(error, itemId, 'warning', itemStage); diagnostic.code = 'CLEANUP_FAILED';
            diagnostic.message = `导入清理未完全完成：${diagnostic.message}`; diagnostics.push(diagnostic);
            if (settled) { taskDiagnostics.push(diagnostic); summary.diagnostics = taskDiagnostics.slice(-30); update(); }
        });
        const addDiagnostic = (error: unknown, severity: ImportDiagnostic['severity']) => { diagnostics.push(diagnose(error, itemId, severity, itemStage)); };
        const message: ImportMessageCollector = {
            success: () => undefined,
            error: (text) => addDiagnostic(text, 'error'),
            warning: (text) => addDiagnostic(text, 'warning'),
            info: (text) => addDiagnostic(text, 'info'),
            notifyBatch: () => undefined,
        };
        const context: ImportContext = {
            taskId, itemId, request, signal: controller.signal,
            get stage() { return itemStage; }, set stage(value) { context.setStage(value); },
            setStage(value) {
                if (finished || settled || controller.signal.aborted) return;
                if (itemStage !== value || summary.progress?.itemId !== itemId) summary.progress = undefined;
                const changed = itemStage !== value; itemStage = value; stage = value;
                if (changed) resetIdleDeadline(); update();
            },
            reportProgress(value) {
                if (finished || settled || controller.signal.aborted) return;
                const nextStage = value.stage ?? itemStage;
                const previous = summary.progress;
                const same = previous?.itemId === itemId && previous.stage === nextStage;
                const loaded = typeof value.loaded === 'number' && Number.isFinite(value.loaded) && value.loaded >= 0 ? value.loaded : undefined;
                const total = typeof value.total === 'number' && Number.isFinite(value.total) && value.total > 0 && (loaded === undefined || value.total >= loaded) ? value.total : undefined;
                const changed = nextStage !== itemStage || !same;
                itemStage = nextStage; stage = nextStage;
                summary.progress = { itemId, stage: nextStage, ...(value.message ? { message: redactImportResource(value.message) } : {}),
                    ...(loaded !== undefined ? { loaded } : {}), ...(total !== undefined ? { total } : {}), ...(value.unit ? { unit: value.unit } : {}) };
                // Repeated heartbeats cannot keep a stalled download alive indefinitely.
                if (changed || (loaded !== undefined && loaded > (previous?.loaded ?? -1))) resetIdleDeadline();
                update(!changed);
            },
            async yieldToMain() {
                context.assertCurrent();
                // 让帧前强制 flush 节流中的进度更新，确保浏览器在重操作前绘制出最新阶段与进度条
                if (progressNotification) update(false);
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
                context.assertCurrent();
            },
            message,
            assertCurrent() { if (!committed.length) assertCurrent(); },
            defer: (cleanup) => scope.defer(cleanup),
            commit(value) {
                if (committed.length) return committed;
                assertCurrent(); const refs = validatedRefs(value, request);
                // No await between validation, receipt and resource transfer: this is the commit boundary.
                committed = refs; scope.transfer(); return refs;
            },
            warning: (error) => addDiagnostic(error, 'warning'),
            async waitForInput<T = unknown>(options: ImportInputOptions<T> = {}): Promise<T> {
                assertCurrent();
                if (options.display === 'overlay') {
                    if (!OVERLAY_INPUT_KINDS.has(options.kind ?? '')) {
                        throw new ImportPipelineError('INPUT_INVALID', 'overlay 输入仅支持 crs-confirm / large-file-confirm 类型，请改用 modal 显示');
                    }
                    if (summary.activity === 'background') {
                        throw new ImportPipelineError('INPUT_INVALID', '后台导入任务不支持 overlay 输入，请改用 modal 显示');
                    }
                }
                const inputId = options.requestId ?? `${taskId}:input:${++inputSequence}`;
                if (pending.has(inputId)) throw new ImportPipelineError('INPUT_CONFLICT', '输入请求 ID 已存在');
                itemStage = 'awaiting-input'; stage = itemStage; summary.progress = undefined;
                const promise = new Promise<unknown>((resolve, reject) => {
                    pending.set(inputId, {
                        itemId: options.itemId ?? itemId,
                        requestId: inputId,
                        prompt: options.prompt,
                        kind: options.kind,
                        display: options.display,
                        meta: cloneInputMeta(options.meta),
                        resolve,
                        reject,
                        validate: options.validate,
                    });
                });
                pauseDeadline();
                if (pending.size === 1) slot?.suspend();
                update();
                try { const value = await promise; assertCurrent(); return options.map ? options.map(value) : value as T; }
                finally {
                    pending.delete(inputId);
                    if (!finished && !controller.signal.aborted && !pending.size) {
                        itemStage = 'queued'; stage = itemStage; update();
                        await slot?.resume(); assertCurrent();
                        itemStage = 'preparing'; stage = itemStage; armDeadline(); update();
                    }
                }
            },
            runItem: (childId, childOperation) => {
                const child = runItem(childId, (childContext) => { assertCurrent(); return childOperation(childContext); }); childRuns.push(child); return child;
            },
        };
        let rejectInterrupted: ((error: unknown) => void) | undefined;
        const interrupted = new Promise<never>((_resolve, reject) => { rejectInterrupted = reject; });
        const abort = () => {
            if (!committed.length) {
                void scope.dispose();
            }
            rejectInterrupted?.(controller.signal.reason ?? new ImportPipelineError('CANCELLED', '导入已取消'));
        };
        controller.signal.addEventListener('abort', abort, { once: true });
        try {
            assertCurrent();
            const execution = Promise.resolve().then(() => { assertCurrent(); return runner(context); });
            if (!root) {
                childExecutions.add(execution);
                void execution.then(() => childExecutions.delete(execution), () => childExecutions.delete(execution));
            }
            const value: ImportOperationResult = await Promise.race([execution, interrupted]);
            if (root && childRuns.length) await Promise.all(childRuns);
            if (!committed.length) assertCurrent();
            if (isLayerRef(value)) context.commit(value);
            else if (Array.isArray(value)) context.commit(value);
            else if (value && typeof value === 'object') {
                const outcome = value as ImportOutcome;
                if (outcome.diagnostics) diagnostics.push(...outcome.diagnostics.map((entry) => sanitizedDiagnostic(entry, taskId, entry.itemId ?? itemId)));
                for (const item of outcome.items ?? []) {
                    if (typeof item.itemId !== 'string' || !item.itemId.trim() || !['succeeded', 'failed', 'cancelled'].includes(item.status)
                        || !Array.isArray(item.layers) || !Array.isArray(item.diagnostics)) throw new ImportPipelineError('INVALID_RESULT', '导入实现返回了无效的数据集结果');
                    if (items.has(item.itemId)) continue;
                    if (claimedItems.has(item.itemId)) throw new ImportPipelineError('ITEM_CONFLICT', '数据集 ID 与运行中事务冲突');
                    if (item.status === 'succeeded') validatedRefs(item.layers, request);
                    claimedItems.add(item.itemId);
                    items.set(item.itemId, { itemId: item.itemId, status: item.status, layers: item.status === 'succeeded' ? validatedRefs(item.layers, request) : [],
                        diagnostics: item.diagnostics.map((entry) => sanitizedDiagnostic(entry, taskId, item.itemId)) });
                }
                if (outcome.layers?.length && !committed.length) context.commit(outcome.layers);
            }
            // A batch coordinator delegates actual datasets; its own void return is not another failed dataset.
            if (!committed.length && !(root && items.size)) {
                if (diagnostics.some((entry) => entry.severity === 'error')) throw new ImportPipelineError('REGISTER_FAILED', diagnostics.find((entry) => entry.severity === 'error')!.message);
                throw new ImportPipelineError('REGISTER_FAILED', '未获得可管理图层，导入未完成');
            }
            const result: ImportItemResult = { itemId, status: 'succeeded', layers: committed, diagnostics };
            if (committed.length) items.set(itemId, result);
            else if (root) taskDiagnostics.push(...diagnostics);
            return result;
        } catch (error) {
            if (committed.length) {
                const code = normalizeImportError(error).code;
                if (code !== 'CANCELLED' && code !== 'SCENE_STALE') addDiagnostic(error, 'warning');
                const result: ImportItemResult = { itemId, status: 'succeeded', layers: committed, diagnostics }; items.set(itemId, result); return result;
            }
            const diagnostic = diagnose(error, itemId, 'error', itemStage);
            const cancelled = diagnostic.code === 'CANCELLED' || diagnostic.code === 'SCENE_STALE' || diagnostic.code === 'TARGET_STALE';
            if (!diagnostics.some((entry) => entry.severity === 'error' && entry.message === diagnostic.message)) diagnostics.push(diagnostic);
            if (root && childRuns.length && (cancelled || controller.signal.aborted)) {
                await Promise.all(childRuns); taskDiagnostics.push(...diagnostics);
                return { itemId, status: cancelled ? 'cancelled' : 'failed', layers: [], diagnostics };
            }
            const result: ImportItemResult = { itemId, status: cancelled ? 'cancelled' : 'failed', layers: [], diagnostics }; items.set(itemId, result); return result;
        } finally {
            await scope.dispose(); settled = true; controller.signal.removeEventListener('abort', abort);
            if (!finished) {
                const results = [...items.values()];
                summary.counts = { prepared: results.length, committed: results.filter((entry) => entry.status === 'succeeded').length,
                    failed: results.filter((entry) => entry.status === 'failed').length, cancelled: results.filter((entry) => entry.status === 'cancelled').length };
                update();
            }
        }
    };

    const onAbort = () => { for (const input of pending.values()) input.reject(controller.signal.reason ?? new ImportPipelineError('CANCELLED', '导入已取消')); pending.clear(); update(); };
    controller.signal.addEventListener('abort', onAbort, { once: true });

    const result = (async (): Promise<ImportResult> => {
        const rootId = `${taskId}:root`;
        const runner: ImportOperation = operation ?? (async (context) => {
            if (!binding) throw new ImportPipelineError('PORT_MISSING', '地图未就绪或当前视图不支持该导入');
            let currentRequest = request;
            if (request.source.kind === 'deferred-upload') {
                const load = request.source.load;
                if (typeof load !== 'function') throw new ImportPipelineError('INVALID_SOURCE', '缺少数据获取方法');
                context.stage = 'fetching'; const payload: unknown = await load(context.signal, context); context.assertCurrent();
                currentRequest = { ...request, source: { kind: 'upload', name: request.source.name, payload } };
            }
            return binding.port.execute(currentRequest, context);
        });
        await runItem(rootId, async (context) => {
            slot = await acquireImportSlot(`${portKey(request.engine, request.sceneId)}:${binding?.generation ?? 'direct'}`, controller.signal);
            try {
                context.assertCurrent(); context.setStage('validating');
                // Give the newly published activity a browser turn before starting synchronous parsers.
                await new Promise<void>((resolve) => setTimeout(resolve, 16)); context.assertCurrent(); executing = true; armDeadline();
                return await runner(context);
            } finally {
                // A child's result may settle on cancellation while its native parser still runs.
                // Retain the scene slot until that work ends, so the next import cannot double its memory peak.
                while (childExecutions.size) await Promise.allSettled([...childExecutions]);
                slot.release();
            }
        }, true);
        await Promise.all(childRuns);
        const allItems = [...items.values()];
        const layers = [...new Map(allItems.flatMap((item) => item.layers).map((layer) => [`${layer.sceneId}:${layer.tocNodeId}`, layer])).values()];
        const counts = { prepared: allItems.length, committed: allItems.filter((item) => item.status === 'succeeded').length,
            failed: allItems.filter((item) => item.status === 'failed').length, cancelled: allItems.filter((item) => item.status === 'cancelled').length };
        const status = counts.committed ? counts.failed || counts.cancelled ? 'partial' : 'succeeded' : counts.failed ? 'failed' : 'cancelled';
        const diagnostics = [...allItems.flatMap((item) => item.diagnostics), ...taskDiagnostics];
        const outcome: ImportResult = { taskId, status, success: status === 'succeeded', layers, items: allItems, diagnostics, counts };
        finished = true;
        activeHandles.delete(taskId);
        summary.status = status; summary.counts = counts; summary.diagnostics = diagnostics.slice(-30); summary.pendingInputs = [];
        trimSummaries();
        if (timeout) clearTimeout(timeout);
        if (idleTimeout) clearTimeout(idleTimeout);
        if (progressNotification) clearTimeout(progressNotification); progressNotification = undefined;
        binding?.controllers.delete(controller); request.signal?.removeEventListener('abort', abortFromCaller); controller.signal.removeEventListener('abort', onAbort); update();
        try { await publisher(request, outcome); } catch (error) {
            console.warn('[ImportPipeline] feedback failed', normalizeImportError(error));
            if (publisher !== publishImportFeedback) {
                try { await publishImportFeedback(request, outcome); }
                catch (fallbackError) { console.warn('[ImportPipeline] fallback feedback unavailable', normalizeImportError(fallbackError)); }
            }
        }
        return outcome;
    })();
    update();
    const handle: ImportTaskHandle = {
        taskId, result,
        cancel() { if (!finished) controller.abort(new ImportPipelineError('CANCELLED', '导入已取消')); },
        async submitInput(input: ImportUserInput): Promise<void> {
            const target = pending.get(input.requestId);
            if (!target || target.itemId !== input.itemId || finished) throw new ImportPipelineError('INPUT_STALE', '输入请求已失效，请重新打开导入');
            const validation = target.validate?.(input.value);
            if (validation) throw new ImportPipelineError('INPUT_INVALID', validation);
            pending.delete(input.requestId); target.resolve(input.value); update();
        },
        pendingInputs: () => [...pending.values()].map(({ itemId, requestId, prompt, kind, display, meta }) => ({
            itemId,
            requestId,
            prompt,
            ...(kind ? { kind } : {}),
            ...(display ? { display } : {}),
            ...(meta ? { meta: cloneInputMeta(meta) } : {}),
        })),
    };
    activeHandles.set(taskId, handle); return handle;
}

/** Awaitable import entry point used by callers that do not require interactive continuation. */
export function executeImport(request: ImportRequest, operation?: ImportOperation): Promise<ImportResult> { return startImport(request, operation).result; }

// 将任务状态与控制句柄注入轻量桥接层，保持 GlobalLoading 首屏零静态依赖本模块。
bindImportActivityPipeline({
    listTaskSummaries: listImportTaskSummaries,
    subscribeTasks: subscribeImportTasks,
    cancelTask: cancelImportTask,
    submitInput: submitImportInput,
});
