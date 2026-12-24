/** 可序列化地图表达契约；单位：CSS px、米、角度 degree。这里不持有引擎对象。 */
export type SourcePolicy = 'preserve' | 'merge' | 'replace';
export type LabelVisibility = 'inherit' | 'on' | 'off';
export type VisualState = 'normal' | 'hover' | 'selected' | 'editing' | 'sketch' | 'invalid';
export type LineDash = 'solid' | 'dash' | 'dot' | 'dash-dot';

export interface SymbolSpec {
    fillColor: string;
    fillOpacity: number;
    strokeColor: string;
    strokeOpacity: number;
    strokeWidth: number;
    pointRadius: number;
    pointShape: 'circle' | 'square' | 'triangle' | 'diamond' | 'star';
    iconUrl: string;
    iconSize: number;
    rotation: number;
    lineDash: LineDash;
    lineCap: 'round' | 'butt' | 'square';
    lineJoin: 'round' | 'bevel' | 'miter';
    casingColor: string;
    casingWidth: number;
    fillPattern: 'solid' | 'hatch' | 'crosshatch' | 'dots';
    pointArchetype?: 'dot' | 'pin' | 'diamond' | 'badge';
    pointEmblem?: 'none' | 'leaf' | 'alert' | 'node';
}

export interface LabelSpec {
    enabled: boolean;
    field: string;
    text: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: 'normal' | 'bold';
    color: string;
    haloColor: string;
    haloWidth: number;
    backgroundColor: string;
    backgroundEnabled: boolean;
    padding: number;
    offsetX: number;
    offsetY: number;
    placement: 'point' | 'line';
    repeat: number;
    maxLength: number;
    declutter: boolean;
    priority: number;
    maxLabels: number;
    minResolution: number;
    maxResolution: number;
    nearDistance: number;
    farDistance: number;
    depthTest: boolean;
    scaleByDistance: boolean;
    borderColor?: string;
    borderWidth?: number;
    /** 底板圆角半径（px）；0/缺省为直角矩形，>= 底板半高时按全胶囊绘制。 */
    borderRadius?: number;
    paddingX?: number;
    paddingY?: number;
    expression?: Expression;
}

export type Literal = string | number | boolean | null;
/** 有界安全表达式，不接受函数、脚本或任意属性遍历。 */
export type Expression =
    | { op: 'literal'; value: Literal }
    | { op: 'get'; field: string }
    | { op: 'has'; field: string }
    | { op: 'not'; arg: Expression }
    | { op: 'all' | 'any' | 'concat' | 'coalesce'; args: Expression[] }
    | { op: '==' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | '/'; left: Expression; right: Expression }
    | { op: 'format'; value: Expression; decimals: number; suffix?: string };

export interface PresentationOverride {
    symbol?: Partial<SymbolSpec>;
    label?: Partial<LabelSpec>;
    labelVisibility?: LabelVisibility;
}
export interface RendererRule extends PresentationOverride {
    id: string;
    title?: string;
    filter: Expression;
}
export type RendererSpec =
    | { type: 'single' }
    | { type: 'unique'; field: string; values: Array<PresentationOverride & { value: Literal; title?: string }>; defaultSymbol?: Partial<SymbolSpec> }
    | { type: 'class-breaks'; field: string; breaks: Array<PresentationOverride & { min: number; max: number; title?: string }>; defaultSymbol?: Partial<SymbolSpec> }
    | { type: 'rules'; rules: RendererRule[]; defaultSymbol?: Partial<SymbolSpec> };

export interface StyleDocument {
    schemaVersion: 1;
    preset: { id: string; version: number; mode: 'follow' | 'pinned' };
    sourcePolicy: SourcePolicy;
    renderer: RendererSpec;
    symbolOverrides: Partial<SymbolSpec>;
    label: Partial<LabelSpec>;
    featureOverrides: Record<string, PresentationOverride>;
    /** 仅包含可移植字段的逐要素来源样式；动态材质留在引擎内部。 */
    sourceStyles?: Record<string, PresentationOverride>;
}

export interface ResolveContext {
    properties?: Record<string, unknown>;
    featureId?: string;
    state?: VisualState;
    sourceSymbol?: Partial<SymbolSpec>;
    sourceLabel?: Partial<LabelSpec>;
}
export interface ResolvedPresentation {
    symbol: SymbolSpec;
    label: LabelSpec;
    sourcePolicy: SourcePolicy;
    ruleId?: string;
}
export type LegacyStyleConfig = Partial<SymbolSpec> & {
    fillOpacityPct?: number;
    label?: Partial<LabelSpec>;
    labelVisible?: boolean;
    renderer?: RendererSpec;
    sourcePolicy?: SourcePolicy;
    presentation?: StyleDocument;
};
export interface PortrayalPreset {
    id: string;
    version: number;
    title: string;
    symbol: SymbolSpec;
    label: LabelSpec;
}

export type CapabilitySupport = 'native' | 'emulated' | 'unsupported';
export interface CapabilityEntry {
    support: CapabilitySupport;
    reason?: string;
}
export interface TargetCapabilities {
    renderer: 'ol-canvas' | 'ol-webgl' | 'cesium-entity' | 'cesium-tiles' | 'raster' | 'remote';
    symbol: CapabilityEntry;
    label: CapabilityEntry;
    linePlacement: CapabilityEntry;
    declutter: CapabilityEntry;
    fillPattern: CapabilityEntry;
    rules: CapabilityEntry;
    fields?: string[];
}
export interface TargetRef {
    sceneId: string;
    engine: 'openlayers' | 'cesium';
    layerId: string;
    featureId?: string;
}
export interface PresentationDiagnostic {
    field: string;
    code: string;
    message: string;
    support?: CapabilitySupport;
}
export interface ApplyResult {
    status: 'applied' | 'queued' | 'rejected';
    success: boolean;
    code: string;
    revision: number;
    diagnostics: PresentationDiagnostic[];
    message?: string;
}
export interface PresentationSnapshot {
    document: StyleDocument;
    resolved: ResolvedPresentation;
    revision: number;
    appliedRevision: number;
    /** 当前owner注册代次，同名图层重建后改变，供异步调用校验归属。 */
    bindingEpoch: number;
    capabilities: TargetCapabilities;
}
export interface PresentationPort {
    target: TargetRef;
    capabilities: TargetCapabilities;
    exists: () => boolean;
    hasFeature?: (featureId: string) => boolean;
    isReady?: () => boolean;
    read: () => unknown;
    resolveContext?: (featureId?: string) => ResolveContext;
    /** 读取指定字段在图层各要素中的原始取值数组（用于分类与规则统计/自动分级）。 */
    readFieldValues?: (field: string) => unknown[];
    /** 应用完整文档；成功后才更新元数据。返回 false / throw 均视为失败。 */
    apply: (document: StyleDocument, context: { revision: number; sceneEpoch: number; preview: boolean }) => boolean | void | Promise<boolean | void>;
    prepare?: (document: StyleDocument) => void | Promise<void>;
    getDiagnostics?: () => PresentationDiagnostic[];
    setFeatureState?: (featureId: string, state: VisualState) => void;
    dispose?: () => void;
}
export interface UpdatePresentationRequest {
    target: TargetRef;
    patch: unknown;
    expectedRevision?: number;
    expectedBindingEpoch?: number;
    queueIfNotReady?: boolean;
}
export interface PreviewSession {
    update: (patch: unknown) => Promise<ApplyResult>;
    commit: () => Promise<ApplyResult>;
    cancel: () => Promise<ApplyResult>;
}

/** 独立于SDK的标签候选，可供二维/三维适配器共享屏幕布局。 */
export interface LabelCandidate {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    priority: number;
    ownerId?: string;
    occluded?: boolean;
}
export interface LegendEntry {
    id: string;
    title: string;
    symbol: SymbolSpec;
}
