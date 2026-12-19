/** Shared import contracts. Native SDK objects remain inside engine-owned closures. */
export type ImportEngine = 'ol' | 'cesium';
export type ImportStatus = 'succeeded' | 'partial' | 'failed' | 'cancelled';
export type ImportStage = 'queued' | 'validating' | 'fetching' | 'parsing' | 'preparing' | 'awaiting-input' | 'committing';
/** Progress describes one stage of one item, never an invented whole-task percentage. */
export interface ImportProgress {
    itemId: string; stage: ImportStage; message?: string; loaded?: number; total?: number;
    unit?: 'bytes' | 'items' | 'features' | 'pixels';
}
export type ImportProgressUpdate = Partial<Omit<ImportProgress, 'itemId'>>;
export interface ImportSource { kind: string; name?: string; [key: string]: unknown }
export interface LayerRef { sceneId: string; engine: ImportEngine; layerId: string; tocNodeId: string }
export interface ImportDiagnostic {
    code: string; message: string; severity: 'error' | 'warning' | 'info'; stage: ImportStage;
    taskId?: string; itemId?: string; httpStatus?: number; resource?: string;
}
export interface ImportCounts { prepared: number; committed: number; failed: number; cancelled: number }
export interface ImportItemResult {
    itemId: string; status: Exclude<ImportStatus, 'partial'>; layers: LayerRef[]; diagnostics: ImportDiagnostic[];
}
export interface ImportResult {
    taskId: string; status: ImportStatus; success: boolean; layers: LayerRef[];
    items: ImportItemResult[]; diagnostics: ImportDiagnostic[]; counts: ImportCounts;
}
export type ImportResultConsumer = (result: ImportResult) => void | boolean | Promise<void | boolean>;
export type ImportFeedback = 'toast' | 'batch' | { kind: 'toast' | 'batch' | 'inline' | 'agent'; consume?: ImportResultConsumer };
export interface ImportRequest {
    sceneId: string; engine: ImportEngine; source: ImportSource; origin?: string; displayName: string;
    feedback?: ImportFeedback; signal?: AbortSignal; timeoutMs?: number;
    /** Time without observable progress; queued tasks and input dialogs pause both deadlines. */
    idleTimeoutMs?: number;
    activity?: 'foreground' | 'background';
    /** Engine instance ownership check, evaluated before uncommitted work is published. */
    isCurrent?: () => boolean;
    options?: Record<string, unknown>;
}
export type ImportInputKind = 'crs-confirm' | 'large-file-confirm' | 'custom';
export type ImportInputDisplay = 'overlay' | 'modal';
export interface ImportInputRequest {
    itemId: string;
    requestId: string;
    prompt?: string;
    kind?: ImportInputKind;
    display?: ImportInputDisplay;
    meta?: Record<string, unknown>;
}
export interface ImportUserInput { itemId: string; requestId: string; value: unknown }
export interface ImportInputOptions<T> {
    itemId?: string; requestId?: string; prompt?: string;
    kind?: ImportInputKind;
    display?: ImportInputDisplay;
    meta?: Record<string, unknown>;
    /** Return a validation message to keep the request pending; throw also rejects that submission only. */
    validate?: (value: unknown) => string | undefined;
    map?: (value: unknown) => T;
}
export interface ImportMessageCollector {
    success(text: unknown, options?: unknown): void;
    error(text: unknown, options?: unknown): void;
    warning(text: unknown, options?: unknown): void;
    info(text: unknown, options?: unknown): void;
    notifyBatch(options?: unknown): void;
}
export interface ImportOutcome {
    layers?: LayerRef[]; items?: ImportItemResult[]; diagnostics?: ImportDiagnostic[]; prepared?: number;
}
export type ImportOperationResult = LayerRef | LayerRef[] | ImportOutcome | void;
export type ImportOperation = (context: ImportContext) => ImportOperationResult | Promise<ImportOperationResult>;
export interface ImportContext {
    readonly taskId: string; readonly itemId: string; readonly request: ImportRequest; readonly signal: AbortSignal;
    stage: ImportStage; readonly message: ImportMessageCollector;
    setStage(stage: ImportStage): void;
    reportProgress(progress: ImportProgressUpdate): void;
    /** Yield a main-thread turn, checking cancellation before and after it. */
    yieldToMain(): Promise<void>;
    assertCurrent(): void;
    /** Register rollback immediately after allocation. After commit, new allocations are immediately cleaned. */
    defer(cleanup: () => unknown | Promise<unknown>): () => void;
    /** Linearization point: validated refs and resource ownership transfer atomically; later cancellation cannot undo it. */
    commit(layers: LayerRef | LayerRef[]): LayerRef[];
    warning(error: unknown): void;
    waitForInput<T = unknown>(options?: ImportInputOptions<T>): Promise<T>;
    /** Separate resource scope and terminal result for each dataset in a batch. Never rejects for ordinary import failure. */
    runItem(itemId: string, operation: ImportOperation): Promise<ImportItemResult>;
}
export interface ImportTaskHandle {
    taskId: string; result: Promise<ImportResult>;
    cancel(): void;
    submitInput(input: ImportUserInput): Promise<void>;
    pendingInputs(): ImportInputRequest[];
}
export interface ImportPort { engine: ImportEngine; sceneId: string; execute(request: ImportRequest, context: ImportContext): ImportOperationResult | Promise<ImportOperationResult> }
export interface ImportTaskSummary {
    taskId: string; displayName: string; sceneId: string; engine: ImportEngine; stage: ImportStage;
    status: ImportStatus | 'running'; counts: ImportCounts; diagnostics: ImportDiagnostic[]; updatedAt: number;
    pendingInputs: ImportInputRequest[];
    progress?: ImportProgress; startedAt: number; activity: 'foreground' | 'background';
}
export type ImportFeedbackPublisher = (request: ImportRequest, result: ImportResult) => void | Promise<void>;
