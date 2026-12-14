import { ImportPipelineError, normalizeImportError, redactImportResource } from './errors';
import { publishImportFeedback } from './feedback';
import { ImportResourceScope } from './resourceScope';
import type { ImportContext, ImportDiagnostic, ImportEngine, ImportFeedbackPublisher, ImportInputOptions, ImportInputRequest, ImportItemResult, ImportMessageCollector, ImportOperation, ImportOperationResult, ImportOutcome, ImportPort, ImportRequest, ImportResult, ImportStage, ImportTaskHandle, ImportTaskSummary, ImportUserInput, LayerRef } from './types';

type PortBinding = { port: ImportPort; controllers: Set<AbortController> };
type PendingInput = ImportInputRequest & { resolve: (value: unknown) => void; reject: (error: unknown) => void; validate?: (value: unknown) => string | undefined };
const ports = new Map<string, PortBinding>();
const summaries = new Map<string, ImportTaskSummary>();
const listeners = new Set<() => void>();
const activeHandles = new Map<string, ImportTaskHandle>();
let sequence = 0;
let publisher: ImportFeedbackPublisher = publishImportFeedback;
const MAX_SUMMARIES = 60;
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
    const binding: PortBinding = { port, controllers: new Set() };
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

/** Read bounded serializable task snapshots; no source files, native objects or raw causes are retained. */
export function listImportTaskSummaries(): ImportTaskSummary[] {
    return [...summaries.values()].reverse().map((summary) => ({ ...summary, counts: { ...summary.counts }, diagnostics: summary.diagnostics.map((entry) => ({ ...entry })), pendingInputs: summary.pendingInputs.map((entry) => ({ ...entry })) }));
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
    let stage: ImportStage = 'validating';
    let finished = false;
    let inputSequence = 0;
    let duplicateSequence = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timeoutRemaining = request.timeoutMs;
    let timeoutStarted = Date.now();
    const childRuns: Promise<ImportItemResult>[] = [];
    const summary: ImportTaskSummary = { taskId, displayName: redactImportResource(request.displayName), sceneId: request.sceneId, engine: request.engine, stage,
        status: 'running', counts: { prepared: 0, committed: 0, failed: 0, cancelled: 0 }, diagnostics: [], updatedAt: Date.now(), pendingInputs: [] };
    summaries.set(taskId, summary);
    // Prefer evicting completed summaries; retain bounded state even for abandoned UI tasks.
    while (summaries.size > MAX_SUMMARIES) {
        const removable = [...summaries].find(([, entry]) => entry.status !== 'running')?.[0] ?? summaries.keys().next().value;
        if (removable) summaries.delete(removable); else break;
    }
    const update = () => { summary.stage = stage; summary.pendingInputs = [...pending.values()].map(({ itemId, requestId, prompt }) => ({ itemId, requestId, prompt: prompt ? redactImportResource(prompt) : undefined })); summary.updatedAt = Date.now(); notify(); };
    const pauseDeadline = () => {
        if (!timeout) return;
        clearTimeout(timeout); timeout = undefined;
        if (timeoutRemaining !== undefined) timeoutRemaining = Math.max(1, timeoutRemaining - (Date.now() - timeoutStarted));
    };
    const armDeadline = () => {
        if (timeout || finished || !Number.isFinite(timeoutRemaining) || (timeoutRemaining ?? 0) <= 0 || pending.size) return;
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
            get stage() { return itemStage; }, set stage(value) { itemStage = value; stage = value; update(); },
            setStage(value) { itemStage = value; stage = value; update(); }, message,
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
                const inputId = options.requestId ?? `${taskId}:input:${++inputSequence}`;
                if (pending.has(inputId)) throw new ImportPipelineError('INPUT_CONFLICT', '输入请求 ID 已存在');
                itemStage = 'awaiting-input'; stage = itemStage;
                const promise = new Promise<unknown>((resolve, reject) => {
                    pending.set(inputId, { itemId: options.itemId ?? itemId, requestId: inputId, prompt: options.prompt, resolve, reject, validate: options.validate });
                });
                pauseDeadline();
                update();
                try { const value = await promise; assertCurrent(); return options.map ? options.map(value) : value as T; }
                finally { pending.delete(inputId); if (!finished) { itemStage = 'preparing'; stage = itemStage; armDeadline(); update(); } }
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
            const value: ImportOperationResult = await Promise.race([Promise.resolve().then(() => { assertCurrent(); return runner(context); }), interrupted]);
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
            if (root && childRuns.length && cancelled) {
                await Promise.all(childRuns); taskDiagnostics.push(...diagnostics);
                return { itemId, status: 'cancelled', layers: [], diagnostics };
            }
            const result: ImportItemResult = { itemId, status: cancelled ? 'cancelled' : 'failed', layers: [], diagnostics }; items.set(itemId, result); return result;
        } finally {
            await scope.dispose(); settled = true; controller.signal.removeEventListener('abort', abort);
        }
    };

    const onAbort = () => { for (const input of pending.values()) input.reject(controller.signal.reason ?? new ImportPipelineError('CANCELLED', '导入已取消')); pending.clear(); update(); };
    controller.signal.addEventListener('abort', onAbort, { once: true });
    armDeadline();

    const result = (async (): Promise<ImportResult> => {
        const rootId = `${taskId}:root`;
        const runner: ImportOperation = operation ?? (async (context) => {
            if (!binding) throw new ImportPipelineError('PORT_MISSING', '地图未就绪或当前视图不支持该导入');
            let currentRequest = request;
            if (request.source.kind === 'deferred-upload') {
                const load = request.source.load;
                if (typeof load !== 'function') throw new ImportPipelineError('INVALID_SOURCE', '缺少数据获取方法');
                context.stage = 'fetching'; const payload: unknown = await load(context.signal); context.assertCurrent();
                currentRequest = { ...request, source: { kind: 'upload', name: request.source.name, payload } };
            }
            return binding.port.execute(currentRequest, context);
        });
        await runItem(rootId, runner, true);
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
        if (timeout) clearTimeout(timeout);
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
        pendingInputs: () => [...pending.values()].map(({ itemId, requestId, prompt }) => ({ itemId, requestId, prompt })),
    };
    activeHandles.set(taskId, handle); return handle;
}

/** Awaitable import entry point used by callers that do not require interactive continuation. */
export function executeImport(request: ImportRequest, operation?: ImportOperation): Promise<ImportResult> { return startImport(request, operation).result; }
