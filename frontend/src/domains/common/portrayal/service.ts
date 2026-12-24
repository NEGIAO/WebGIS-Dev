import type { ApplyResult, LabelVisibility, PresentationDiagnostic, PresentationPort, PresentationSnapshot, PreviewSession, StyleDocument, TargetRef, UpdatePresentationRequest, VisualState } from './types';
import { asRecord, cloneDocument, createStyleDocument, mergePresentation, normalizeSymbol, PortrayalValidationError } from './documents';
import { resolvePresentation } from './resolve';
import { DEFAULT_LABEL, DEFAULT_SYMBOL } from './presets';

interface Binding {
    port: PresentationPort;
    document: StyleDocument;
    revision: number;
    appliedRevision: number;
    epoch: number;
    queue: Promise<unknown>;
    previewId?: number;
}

/** 构造不依赖活动引擎的稳定地址；要素地址仍路由到其owner图层端口。 */
function targetKey(target: TargetRef): string { return JSON.stringify([target.sceneId, target.engine, target.layerId]); }

/** 统一操作返回值，不把排队或不支持错误误报为已应用。 */
function result(status: ApplyResult['status'], code: string, revision: number, diagnostics: PresentationDiagnostic[] = [], message?: string): ApplyResult {
    return { status, success: status === 'applied', code, revision, diagnostics, ...(message ? { message } : {}) };
}

/** 以可应用字段能力校验完整文档；模拟能力形成诊断而非静默降级。 */
function capabilityDiagnostics(port: PresentationPort, document: StyleDocument): PresentationDiagnostic[] {
    const resolved = resolvePresentation(document); const diagnostics: PresentationDiagnostic[] = [];
    const check = (field: string, entry: PresentationPort['capabilities']['symbol']) => {
        if (entry.support !== 'native') diagnostics.push({ field, code: entry.support === 'unsupported' ? 'CAPABILITY_UNSUPPORTED' : 'CAPABILITY_EMULATED', message: entry.reason ?? `${field}: ${entry.support}`, support: entry.support });
    };
    if (Object.keys(document.symbolOverrides).length || Object.values(document.featureOverrides).some((entry) => Object.keys(entry.symbol ?? {}).length) || document.renderer.type !== 'single') check('symbol', port.capabilities.symbol);
    if (document.renderer.type !== 'single') check('renderer', port.capabilities.rules);
    if (resolved.label.enabled) {
        check('label', port.capabilities.label);
        if (resolved.label.placement === 'line') check('label.placement', port.capabilities.linePlacement);
        if (resolved.label.declutter) check('label.declutter', port.capabilities.declutter);
    }
    if (resolved.symbol.fillPattern !== 'solid') check('symbol.fillPattern', port.capabilities.fillPattern);
    const renderer = document.renderer;
    const branches = renderer.type === 'single' ? [] : renderer.type === 'unique' ? renderer.values : renderer.type === 'class-breaks' ? renderer.breaks : renderer.rules;
    for (const override of [...Object.values(document.featureOverrides), ...branches]) {
        if (override.symbol?.fillPattern && override.symbol.fillPattern !== 'solid') check('feature.symbol.fillPattern', port.capabilities.fillPattern);
        if (override.label?.enabled === true || override.labelVisibility === 'on') check('feature.label', port.capabilities.label);
        if ((override.label?.placement ?? resolved.label.placement) === 'line' && (override.label?.enabled === true || override.labelVisibility === 'on' || resolved.label.enabled)) check('feature.label.placement', port.capabilities.linePlacement);
    }
    return diagnostics;
}

/** 面向单要素的补丁只写featureOverrides，不能意外修改整层renderer。 */
function scopedPatch(target: TargetRef, patch: unknown): unknown {
    if (!target.featureId) return patch;
    const input = asRecord(patch);
    if (input.presentation !== undefined || input.renderer !== undefined || input.sourcePolicy !== undefined) throw new PortrayalValidationError('featureId', '要素范围不接受整层配置');
    const symbol: Record<string, unknown> = { ...normalizeSymbol(input), ...asRecord(input.symbolOverrides), ...asRecord(input.symbol) };
    for (const field of Object.keys(DEFAULT_SYMBOL)) if (input[field] === null) symbol[field] = null;
    const label = { ...asRecord(input.label) };
    if (typeof input.labelVisible === 'boolean') label.enabled = input.labelVisible;
    if (typeof input.labelField === 'string') label.field = input.labelField;
    if (Array.isArray(input.reset)) for (const field of input.reset) {
        if (typeof field === 'string' && field.startsWith('symbol.')) symbol[field.slice(7)] = null;
        if (typeof field === 'string' && field.startsWith('label.')) label[field.slice(6)] = null;
    }
    // 包含可选扩展字段（如模板点形与文字边框）的整类重置由调用时已有覆盖提供。
    if (Array.isArray(input.reset) && input.reset.includes('symbol')) for (const field of [...Object.keys(DEFAULT_SYMBOL), 'pointArchetype', 'pointEmblem']) symbol[field] = null;
    if (Array.isArray(input.reset) && input.reset.includes('label')) for (const field of [...Object.keys(DEFAULT_LABEL), 'expression', 'borderColor', 'borderWidth', 'paddingX', 'paddingY']) label[field] = null;
    return { featureOverrides: { [target.featureId]: {
        symbol,
        label,
        ...(input.labelVisibility !== undefined ? { labelVisibility: input.labelVisibility } : {}),
    } } };
}

/** 注册式表达服务；同owner串行事务、epoch与revision共同隔离过期异步结果。 */
export class PresentationService {
    private bindings = new Map<string, Binding>();
    private listeners = new Set<() => void>();
    private epoch = 0;
    private previewSequence = 0;

    /** 通知依赖方晚注册、样式更新和卸载；订阅者异常不会破坏场景事务。 */
    private notify(): void { for (const listener of this.listeners) { try { listener(); } catch (error) { console.error('[portrayal] subscriber failed', error); } } }

    /** 订阅配置或端口变化，返回可在组件销毁时执行的注销函数。 */
    subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

    /** 注册已入TOC的数据目标；替换绑定会使原异步任务失效。 */
    register(port: PresentationPort): () => void {
        if (!port.target.layerId || !port.target.sceneId) throw new PortrayalValidationError('target', '需要稳定场景和图层ID');
        const key = targetKey(port.target); const previous = this.bindings.get(key);
        const document = previous && previous.appliedRevision < previous.revision ? previous.document : createStyleDocument(port.read());
        const binding: Binding = { port, document, revision: previous?.revision ?? 0, appliedRevision: previous?.appliedRevision ?? 0, epoch: ++this.epoch, queue: Promise.resolve() };
        this.bindings.set(key, binding); this.notify();
        if (binding.appliedRevision < binding.revision && port.isReady?.() !== false) void this.replay(port.target);
        return () => {
            if (this.bindings.get(key) !== binding) return;
            this.bindings.delete(key); ++this.epoch; port.dispose?.(); this.notify();
        };
    }

    /** 清理单一目标，旧事务不会再写回；业务图层移除仍由现有owner负责。 */
    unregister(target: TargetRef): void {
        const key = targetKey(target); const binding = this.bindings.get(key);
        if (!binding) return;
        this.bindings.delete(key); ++this.epoch; binding.port.dispose?.(); this.notify();
    }

    /** 返回已绑定地址副本，避免调用方改写内部注册目标。 */
    listTargets(): TargetRef[] { return [...this.bindings.values()].filter((entry) => entry.port.exists()).map((entry) => ({ ...entry.port.target })); }

    /** 读取指定目标某个字段的原始取值数组，用于分类统计与自动规则生成。 */
    getFieldValues(target: TargetRef, field: string): unknown[] {
        if (!field) return [];
        const binding = this.bindings.get(targetKey(target));
        if (!binding || !binding.port.exists() || binding.port.isReady?.() === false) return [];
        try { return binding.port.readFieldValues?.(field) ?? []; }
        catch { return []; }
    }

    /** 兼容TOC layerId寻址；多场景同名目标存在歧义时返回null。 */
    findTarget(layerId: string, engine?: TargetRef['engine']): TargetRef | null {
        const entries = this.listTargets().filter((target) => target.layerId === layerId && (!engine || target.engine === engine));
        return entries.length === 1 ? entries[0] : null;
    }

    /** 读取持久意图与有效值，返回拷贝；不会将默认值写成覆盖。 */
    get(target: TargetRef): PresentationSnapshot | null {
        const binding = this.bindings.get(targetKey(target));
        if (!binding || !binding.port.exists()) return null;
        if (target.featureId && binding.port.hasFeature?.(target.featureId) === false) return null;
        return { document: cloneDocument(binding.document), resolved: resolvePresentation(binding.document, { ...binding.port.resolveContext?.(target.featureId), featureId: target.featureId }), revision: binding.revision, appliedRevision: binding.appliedRevision, bindingEpoch: binding.epoch, capabilities: { ...binding.port.capabilities } };
    }

    /** 同步既有同步入口已成功应用的配置；不能从port.apply内部递归调用。 */
    refresh(target: TargetRef, document?: unknown): PresentationSnapshot | null {
        const binding = this.bindings.get(targetKey(target));
        if (!binding || !binding.port.exists()) return null;
        const candidate = createStyleDocument(document ?? binding.port.read());
        if (JSON.stringify(candidate) !== JSON.stringify(binding.document)) {
            binding.document = candidate; binding.revision++; binding.appliedRevision = binding.revision; binding.previewId = undefined; this.notify();
        }
        return this.get(target);
    }

    /** 把同一owner的任务串行，任务失败不阻断后续用户修改。 */
    private enqueue(binding: Binding, operation: () => Promise<ApplyResult>): Promise<ApplyResult> {
        const queued = binding.queue.then(operation, operation); binding.queue = queued.catch(() => undefined); return queued;
    }

    /** 验证绑定存续、scene epoch与提交revision，禁止跨场景写入。 */
    private isCurrent(binding: Binding, revision: number): boolean {
        return this.bindings.get(targetKey(binding.port.target)) === binding && binding.port.exists() && binding.revision === revision;
    }

    /** 应用完整候选配置；只有场景成功后才提交已应用revision。 */
    private async apply(binding: Binding, document: StyleDocument, expectedRevision: number, preview = false): Promise<ApplyResult> {
        if (!this.isCurrent(binding, expectedRevision)) return result('rejected', 'REVISION_CONFLICT', binding.revision);
        const diagnostics = capabilityDiagnostics(binding.port, document);
        if (diagnostics.some((entry) => entry.support === 'unsupported')) return result('rejected', 'CAPABILITY_UNSUPPORTED', binding.revision, diagnostics);
        const previous = cloneDocument(binding.document); const epoch = binding.epoch;
        try {
            await binding.port.prepare?.(document);
            if (!this.isCurrent(binding, expectedRevision) || binding.epoch !== epoch) return result('rejected', 'TARGET_STALE', binding.revision);
            const applied = await binding.port.apply(cloneDocument(document), { revision: expectedRevision + (preview ? 0 : 1), sceneEpoch: epoch, preview });
            if (!this.isCurrent(binding, expectedRevision) || binding.epoch !== epoch) return result('rejected', 'TARGET_STALE', binding.revision);
            if (applied === false) throw new Error('引擎拒绝应用表达配置');
            diagnostics.push(...(binding.port.getDiagnostics?.() || []));
            if (!preview) {
                // 引擎可在首编译时补充来源sidecar；不丢弃已捕获的可移植基线。
                const native = createStyleDocument(binding.port.read());
                binding.document = cloneDocument({ ...document, sourceStyles: document.sourceStyles ?? native.sourceStyles });
                binding.revision++; binding.appliedRevision = binding.revision; binding.previewId = undefined; this.notify();
            }
            return result('applied', 'OK', binding.revision, diagnostics);
        } catch (error) {
            // 仅仍由当前事务拥有时补偿，绝不恢复较新场景或较新提交。
            if (this.isCurrent(binding, expectedRevision) && binding.epoch === epoch) {
                try {
                    const recovered = await binding.port.apply(previous, { revision: expectedRevision, sceneEpoch: epoch, preview: false });
                    if (recovered === false) throw new Error('引擎未能恢复上次已应用样式', { cause: error });
                }
                catch (recoveryError) { return result('rejected', 'RECOVERY_FAILED', binding.revision, diagnostics, String(recoveryError)); }
            }
            return result('rejected', 'APPLY_FAILED', binding.revision, diagnostics, error instanceof Error ? error.message : String(error));
        }
    }

    /** 提交层/要素稀疏修改，未挂载时仅在显式允许时排队。 */
    update(request: UpdatePresentationRequest): Promise<ApplyResult> {
        const binding = this.bindings.get(targetKey(request.target));
        if (!binding || !binding.port.exists()) return Promise.resolve(result('rejected', 'TARGET_NOT_FOUND', 0));
        return this.enqueue(binding, async () => {
            if (!this.isCurrent(binding, binding.revision)) return result('rejected', 'TARGET_STALE', binding.revision);
            if (request.target.featureId && binding.port.hasFeature?.(request.target.featureId) === false) return result('rejected', 'FEATURE_NOT_FOUND', binding.revision);
            if (request.expectedBindingEpoch !== undefined && request.expectedBindingEpoch !== binding.epoch) return result('rejected', 'TARGET_STALE', binding.revision);
            if (request.expectedRevision !== undefined && request.expectedRevision !== binding.revision) return result('rejected', 'REVISION_CONFLICT', binding.revision);
            let candidate: StyleDocument;
            try { candidate = mergePresentation(binding.document, scopedPatch(request.target, request.patch)); }
            catch (error) { return result('rejected', 'VALIDATION_FAILED', binding.revision, [], error instanceof Error ? error.message : String(error)); }
            if (binding.port.isReady?.() === false) {
                if (!request.queueIfNotReady) return result('rejected', 'ADAPTER_NOT_READY', binding.revision);
                binding.document = candidate; binding.revision++; binding.previewId = undefined; this.notify();
                return result('queued', 'QUEUED', binding.revision);
            }
            return this.apply(binding, candidate, binding.revision);
        });
    }

    /** 场景恢复后显式回放desired文档，不把排队值误报为已渲染。 */
    replay(target: TargetRef): Promise<ApplyResult> {
        const binding = this.bindings.get(targetKey(target));
        if (!binding) return Promise.resolve(result('rejected', 'TARGET_NOT_FOUND', 0));
        return this.enqueue(binding, async () => {
            if (binding.port.isReady?.() === false) return result('rejected', 'ADAPTER_NOT_READY', binding.revision);
            const revision = binding.revision;
            const applied = await this.apply(binding, binding.document, revision);
            return applied;
        });
    }

    /** 临时状态交由引擎处理，配置文档不会持久化当前选择状态。 */
    setFeatureState(target: TargetRef, state: VisualState): void {
        if (!target.featureId) return;
        const binding = this.bindings.get(targetKey(target));
        if (binding?.port.exists()) binding.port.setFeatureState?.(target.featureId, state);
    }

    /** 标签开关修改意图，重建/图层显隐不会抹掉单条off。 */
    setLabelVisibility(target: TargetRef, visibility: LabelVisibility): Promise<ApplyResult> {
        if (target.featureId) return this.update({ target, patch: { labelVisibility: visibility } });
        return this.update({ target, patch: visibility === 'inherit' ? { reset: ['label.enabled'] } : { label: { enabled: visibility === 'on' } } });
    }

    /** 独立预览：每次update提供相对committed的当前完整稀疏补丁，取消重算已提交配置。 */
    beginPreview(target: TargetRef): PreviewSession {
        const binding = this.bindings.get(targetKey(target)); const id = ++this.previewSequence;
        const startRevision = binding?.revision ?? 0; let draft = binding ? cloneDocument(binding.document) : createStyleDocument(); let closed = false;
        if (binding) binding.previewId = id;
        const valid = () => Boolean(binding && !closed && this.isCurrent(binding, startRevision) && binding.previewId === id
            && (!target.featureId || binding.port.hasFeature?.(target.featureId) !== false));
        const rejected = () => result('rejected', 'PREVIEW_STALE', binding?.revision ?? 0);
        return {
            update: (patch) => {
                if (!binding || !valid()) return Promise.resolve(rejected());
                return this.enqueue(binding, async () => {
                    if (!valid()) return rejected();
                    try { draft = mergePresentation(binding.document, scopedPatch(target, patch)); }
                    catch (error) { return result('rejected', 'VALIDATION_FAILED', binding.revision, [], String(error)); }
                    return this.apply(binding, draft, startRevision, true);
                });
            },
            commit: () => {
                if (!binding || !valid()) return Promise.resolve(rejected());
                return this.enqueue(binding, async () => { if (!valid()) return rejected(); const applied = await this.apply(binding, draft, startRevision); closed = true; return applied; });
            },
            cancel: () => {
                if (!binding || !valid()) { closed = true; return Promise.resolve(rejected()); }
                return this.enqueue(binding, async () => {
                    if (!valid()) { closed = true; return rejected(); }
                    const applied = await this.apply(binding, binding.document, startRevision, true);
                    binding.previewId = undefined; closed = true; return applied;
                });
            },
        };
    }
}

export const presentationService = new PresentationService();
/** 注册引擎表达端口，返回注销函数。 */
export const registerPresentationPort = (port: PresentationPort): (() => void) => presentationService.register(port);
/** 按完整地址移除表达绑定。 */
export const unregisterPresentationPort = (target: TargetRef): void => presentationService.unregister(target);
/** 读配置快照。 */
export const getPresentation = (target: TargetRef): PresentationSnapshot | null => presentationService.get(target);
/** 读取指定目标某个字段的原始取值数组（供分类与规则自动统计）。 */
export const getPresentationFieldValues = (target: TargetRef, field: string): unknown[] => presentationService.getFieldValues(target, field);
/** 同步旧入口的成功修改，不再次执行引擎写入。 */
export const refreshPresentation = (target: TargetRef, document?: unknown): PresentationSnapshot | null => presentationService.refresh(target, document);
/** 读取注册目标的实际渲染能力。 */
export const getPresentationCapabilities = (target: TargetRef): PresentationSnapshot['capabilities'] | null => presentationService.get(target)?.capabilities ?? null;
/** 按既有layerId寻找无歧义目标。 */
export const findPresentationTarget = (layerId: string, engine?: TargetRef['engine']): TargetRef | null => presentationService.findTarget(layerId, engine);
/** 列出当前有效绑定。 */
export const listPresentationTargets = (): TargetRef[] => presentationService.listTargets();
/** 订阅晚注册、提交与移除。 */
export const subscribePresentationChanges = (listener: () => void): (() => void) => presentationService.subscribe(listener);
/** 提交表达事务。 */
export const updatePresentation = (request: UpdatePresentationRequest): Promise<ApplyResult> => presentationService.update(request);
/** 回放明确排队的配置。 */
export const replayPresentation = (target: TargetRef): Promise<ApplyResult> => presentationService.replay(target);
/** 开始独立预览会话。 */
export const beginPreview = (target: TargetRef): PreviewSession => presentationService.beginPreview(target);
/** 改标签可见意图。 */
export const setLabelVisibility = (target: TargetRef, visibility: LabelVisibility): Promise<ApplyResult> => presentationService.setLabelVisibility(target, visibility);
/** 设置临时要素状态。 */
export const setFeatureState = (target: TargetRef, state: VisualState): void => presentationService.setFeatureState(target, state);
