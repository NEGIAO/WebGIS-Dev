/** Entity 表达编译器：保留原始动态属性、生成归属同一要素的标签/描边、回收派生部件。 */
import type * as Cesium from 'cesium';
import {
    createStyleDocument, forgePointSymbol, getLabelText, hasLabelableAttribute, resolvePresentation,
    type StyleDocument, type SymbolSpec, type LabelSpec, type PresentationOverride,
    type TargetCapabilities, type PresentationDiagnostic, type VisualState,
} from '@common/portrayal';
import { entityLabelAnchor, isPolygonExtruded, polygonOutlineRing, polygonOutlineRings, polygonTopSurface } from './cesiumPortrayalGeometry';
import { cesiumLabelOptions, cesiumPillBillboard, validateCesiumLabelDistance } from './cesiumLabelStyle';
import { isSameConstantColorMaterial, pooledCesiumMaterial, pooledCesiumPatternMaterial, presentationColor as color } from './cesiumMaterialPool';
import {
    generatedPositions, markerImage, patternImage, propertyValue as value, remember, restore,
    type SourceGraphics,
} from './cesiumEntitySnapshot';

interface CompiledState {
    sources: Map<Cesium.Entity, SourceGraphics>;
    derived: Set<Cesium.Entity>;
    outlineParts: Map<Cesium.Entity, Cesium.Entity[]>;
    cleanups: Array<() => void>;
    document: StyleDocument;
    states: Map<string, VisualState>;
    compileEpoch: number;
    pendingRafId: number | null;
    pendingTimerId: ReturnType<typeof setTimeout> | null;
}

const COMPILE_BATCH_SIZE = 1500;
const LARGE_EXTRUDE_OUTLINE_THRESHOLD = 300;

function isPlainObj(v: unknown): v is Record<string, any> {
    return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function valuesEqual(va: unknown, vb: unknown): boolean {
    if (Object.is(va, vb)) return true;
    if (Array.isArray(va) && Array.isArray(vb)) {
        if (va.length !== vb.length) return false;
        for (let i = 0; i < va.length; i += 1) {
            if (!valuesEqual(va[i], vb[i])) return false;
        }
        return true;
    }
    if (isPlainObj(va) && isPlainObj(vb)) return symbolsEqual(va, vb);
    return false;
}

/** 零分配符号对象比较，忽略 undefined 键并支持嵌套数组/普通对象，替代逐要素 JSON.stringify */
export function symbolsEqual(a: Record<string, any> | undefined, b: Record<string, any> | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
        const key = keysA[i];
        if (!Object.prototype.hasOwnProperty.call(b, key) || b[key] === undefined) return false;
        if (!valuesEqual(a[key], b[key])) return false;
    }
    return true;
}

function cancelPendingCompile(state: CompiledState | undefined): void {
    if (!state) return;
    if (state.pendingRafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.pendingRafId);
    if (state.pendingTimerId !== null) clearTimeout(state.pendingTimerId);
    state.pendingRafId = null; state.pendingTimerId = null;
}
export interface EntityCompileResult {
    applied: boolean;
    /** 分帧编译尚未完成时为 true，调用方不得将截断的 sourceStyles 持久化。 */
    partial?: boolean;
    diagnostics: PresentationDiagnostic[];
    sourceStyles: Record<string, PresentationOverride>;
    labels: Array<{ entity: Cesium.Entity; spec: LabelSpec; sourceShow?: Cesium.Property; text?: string; pill?: { width: number; height: number } }>;
    parts: Cesium.Entity[];
}

const compiled = new WeakMap<object, CompiledState>();
const generated = new WeakSet<Cesium.Entity>();

/** 判断实体是否为本编译器生成的派生表达部件（描边/外衬/胶囊标注），供贴地等业务策略跳过。 */
export function isGeneratedPortrayalEntity(entity: Cesium.Entity): boolean {
    return generated.has(entity);
}

/** 支持矩阵按 Entity 实际呈现路径声明；沿线排字明确不支持。 */
export function cesiumEntityCapabilities(fields: string[] = []): TargetCapabilities {
    return {
        renderer: 'cesium-entity', symbol: { support: 'native' }, label: { support: 'native' },
        linePlacement: { support: 'unsupported', reason: 'Cesium LabelGraphics 不提供沿线排字；使用点锚点。' },
        declutter: { support: 'emulated', reason: '优先级、视口预算及屏幕包围盒过滤，独立于聚类。' },
        fillPattern: { support: 'emulated', reason: '静态 SVG 纹理，不保证地面图案尺寸。' },
        rules: { support: 'native' }, fields,
    };
}

/** 共享线型语义映射为 Cesium 16 位模式；不把 OL 任意数组当无损格式。 */
function lineMaterial(C: typeof Cesium, symbol: SymbolSpec): Cesium.MaterialProperty {
    return pooledCesiumMaterial(C, { color: symbol.strokeColor, opacity: symbol.strokeOpacity, dash: symbol.lineDash });
}

/** 创建派生部件并标记原始 owner；移除、拾取与显隐共用同一对象归属。 */
function addPart(C: typeof Cesium, collection: Cesium.EntityCollection, state: CompiledState, owner: Cesium.Entity, name: string, options: Cesium.Entity.ConstructorOptions): Cesium.Entity {
    const entity = collection.add(new C.Entity({ ...options, id: `${owner.id}:portrayal:${name}`, parent: owner }));
    generated.add(entity); state.derived.add(entity);
    return entity;
}

/** 确认业务实体仍在当前集合中，避免异步回调往已移除实体挂载派生部件。 */
function ownerIsAlive(collection: Cesium.EntityCollection, owner: Cesium.Entity): boolean {
    return typeof collection.contains === 'function' ? collection.contains(owner) : collection.values.includes(owner);
}

/** 影响面轮廓高程/贴地判定的属性名（其余属性如 material/outline 变更不触发重建）。 */
const OUTLINE_SYNC_PROPERTIES = new Set([
    'hierarchy', 'height', 'extrudedHeight', 'perPositionHeight',
    'heightReference', 'extrudedHeightReference', 'classificationType',
]);

interface PendingOutlineSyncEntry {
    C: typeof Cesium; collection: Cesium.EntityCollection; state: CompiledState;
    owner: Cesium.Entity; symbol: SymbolSpec; time: Cesium.JulianDate;
}

interface PendingCasingSyncEntry {
    collection: Cesium.EntityCollection;
    state: CompiledState;
    owner: Cesium.Entity;
    rebuild: () => void;
}

/** 可重入挂起深度计数（嵌套 batch 仅在归零时统一 flush）。 */
let outlineSyncSuspendDepth = 0;
const pendingOutlineSyncs = new Map<Cesium.Entity, PendingOutlineSyncEntry>();
const pendingCasingSyncs = new Map<Cesium.Entity, PendingCasingSyncEntry>();

export function setPolygonOutlineSyncSuspended(suspended: boolean, options?: { flush?: boolean }): void {
    if (suspended) {
        outlineSyncSuspendDepth += 1;
        return;
    }
    if (outlineSyncSuspendDepth > 0) outlineSyncSuspendDepth -= 1;
    if (outlineSyncSuspendDepth > 0) return;

    const outlineEntries = [...pendingOutlineSyncs.values()];
    const casingEntries = [...pendingCasingSyncs.values()];
    pendingOutlineSyncs.clear();
    pendingCasingSyncs.clear();
    if (!options?.flush || (!outlineEntries.length && !casingEntries.length)) return;

    const byCollection = new Map<Cesium.EntityCollection, { outlines: PendingOutlineSyncEntry[]; casings: PendingCasingSyncEntry[] }>();
    const ensure = (collection: Cesium.EntityCollection) => {
        let bucket = byCollection.get(collection);
        if (!bucket) { bucket = { outlines: [], casings: [] }; byCollection.set(collection, bucket); }
        return bucket;
    };
    for (const entry of outlineEntries) ensure(entry.collection).outlines.push(entry);
    for (const entry of casingEntries) ensure(entry.collection).casings.push(entry);

    for (const [collection, bucket] of byCollection) {
        collection.suspendEvents?.();
        try {
            for (const e of bucket.outlines) {
                if (ownerIsAlive(collection, e.owner)) syncPolygonOutlineParts(e.C, collection, e.state, e.owner, e.symbol, e.time);
            }
            for (const c of bucket.casings) {
                if (ownerIsAlive(collection, c.owner)) c.rebuild();
            }
        } finally {
            collection.resumeEvents?.();
        }
    }
}

export function isPolygonOutlineSyncSuspended(): boolean {
    return outlineSyncSuspendDepth > 0;
}

/** 回收某业务实体的既有面轮廓派生部件。 */
function removeEntityOutlineParts(collection: Cesium.EntityCollection, state: CompiledState, owner: Cesium.Entity): void {
    const existing = state.outlineParts.get(owner);
    if (!existing) return;
    for (const part of existing) {
        if (!collection.contains || collection.contains(part)) collection.remove(part);
        state.derived.delete(part);
    }
    state.outlineParts.delete(owner);
}

/**
 * 同步面的派生轮廓线与当前填充所在表面：
 * - 静态面直接写具体 `positions` / `clampToGround`；
 * - 贴地面自动对齐 `classificationType` 并设 `zIndex: 2`，确保轮廓稳压在填充上方；
 * - 切入地形相对高程时自动移除派生折线并回退原生细描边。
 */
function syncPolygonOutlineParts(
    C: typeof Cesium,
    collection: Cesium.EntityCollection,
    state: CompiledState,
    owner: Cesium.Entity,
    symbol: SymbolSpec,
    time: Cesium.JulianDate,
    diagnostics?: PresentationDiagnostic[],
): void {
    const polygon = owner.polygon;
    if (!polygon) return;
    const hierarchy = polygon.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
    if (!hierarchy || symbol.strokeWidth <= 0) {
        removeEntityOutlineParts(collection, state, owner);
        polygon.outline = new C.ConstantProperty(false);
        return;
    }

    const constant = [
        polygon.hierarchy, polygon.height, polygon.extrudedHeight,
        polygon.perPositionHeight, polygon.heightReference, polygon.extrudedHeightReference,
    ].every((property) => property?.isConstant !== false);

    const outlineResult = polygonOutlineRings(C, polygon, time);
    if (outlineResult.terrainReference) {
        const hadParts = state.outlineParts.has(owner);
        if (hadParts) removeEntityOutlineParts(collection, state, owner);
        const alreadyNativeOutline = !hadParts && polygon.outline?.getValue?.(time) === true;
        if (!alreadyNativeOutline) {
            polygon.outline = new C.ConstantProperty(true);
            polygon.outlineColor = new C.ConstantProperty(color(C, symbol.strokeColor, symbol.strokeOpacity));
            polygon.outlineWidth = new C.ConstantProperty(symbol.strokeWidth);
        }
        diagnostics?.push({
            field: 'symbol.strokeWidth',
            code: 'POLYGON_OUTLINE_TERRAIN_REFERENCE',
            message: '地形相对高程面的宽描边需地形采样，当前保留原生面描边；Windows 可能限制为 1px。',
            support: 'unsupported',
        });
        return;
    }

    polygon.outline = new C.ConstantProperty(false);
    const rings = outlineResult.rings;
    const rawPolyZ = polygon.zIndex?.getValue?.(time);
    const outlineZIndex = typeof rawPolyZ === 'number' && Number.isFinite(rawPolyZ) ? rawPolyZ + 1 : 2;
    const targetClassification = outlineResult.ground
        ? (polygon.classificationType?.getValue?.(time) ?? C.ClassificationType.BOTH)
        : undefined;
    const existing = state.outlineParts.get(owner);

    const canUpdateInPlace = constant && existing && existing.length === rings.length
        && existing.every((part) => {
            if (!part?.polyline) return false;
            const prevGround = part.polyline.clampToGround?.getValue?.(time) === true;
            if (prevGround !== outlineResult.ground) return false;
            if (!outlineResult.ground) return true;
            const prevClassification = part.polyline.classificationType?.getValue?.(time) ?? C.ClassificationType.BOTH;
            return prevClassification === targetClassification;
        });
    if (canUpdateInPlace) {
        for (let ringIndex = 0; ringIndex < rings.length; ringIndex += 1) {
            const part = existing[ringIndex];
            if (!part?.polyline) continue;
            part.polyline.positions = new C.ConstantProperty(rings[ringIndex]);
            part.polyline.zIndex = outlineResult.ground ? new C.ConstantProperty(outlineZIndex) : undefined;
        }
        return;
    }

    removeEntityOutlineParts(collection, state, owner);
    const created: Cesium.Entity[] = [];
    for (let ringIndex = 0; ringIndex < rings.length; ringIndex += 1) {
        const positions = constant
            ? rings[ringIndex]
            : new C.CallbackProperty((at: Cesium.JulianDate | undefined) => polygonOutlineRing(C, polygon, at || time, ringIndex).positions, false);
        const part = addPart(C, collection, state, owner, `outline:${ringIndex}`, {
            polyline: {
                positions,
                width: symbol.strokeWidth,
                material: lineMaterial(C, symbol),
                clampToGround: outlineResult.ground,
                ...(outlineResult.ground ? { classificationType: targetClassification } : {}),
                ...(outlineResult.ground ? { zIndex: outlineZIndex } : {}),
            },
        });
        created.push(part);
    }
    state.outlineParts.set(owner, created);
}

/** 删除旧派生部件与属性监听，原业务 Entity 保持原 ID 和集合归属。 */
function clearParts(collection: Cesium.EntityCollection, state: CompiledState): void {
    for (const [owner, entry] of pendingOutlineSyncs) {
        if (entry.state === state) pendingOutlineSyncs.delete(owner);
    }
    for (const [owner, entry] of pendingCasingSyncs) {
        if (entry.state === state) pendingCasingSyncs.delete(owner);
    }
    for (const cleanup of state.cleanups) {
        try { cleanup(); } catch { /* 销毁阶段忽略 */ }
    }
    state.cleanups = [];
    state.outlineParts.clear();
    for (const entity of state.derived) {
        if (!collection.contains || collection.contains(entity)) collection.remove(entity);
    }
    state.derived.clear();
}

/** 应用完整中立文档；渲染结果始终由原来源与当前文档计算。 */
export function applyCesiumEntityPresentation(C: typeof Cesium, collection: Cesium.EntityCollection, document: StyleDocument, options: { time?: Cesium.JulianDate; labelsVisible?: boolean; scope?: object; entities?: Cesium.Entity[]; geometryLabels?: boolean; polygonOutlines?: boolean; layerName?: string; omitDisabledLabels?: boolean; isAlive?: () => boolean; onAsyncBatchComplete?: (result: EntityCompileResult) => void } = {}): EntityCompileResult {
    const scope = options.scope || collection;
    let state = compiled.get(scope);
    if (!state) { state = { sources: new Map(), derived: new Set(), outlineParts: new Map(), cleanups: [], document: createStyleDocument(), states: new Map(), compileEpoch: 0, pendingRafId: null, pendingTimerId: null }; compiled.set(scope, state); }
    cancelPendingCompile(state);
    const activeEpoch = ++state.compileEpoch;
    const time = options.time || C.JulianDate.now();
    const entities = (options.entities || collection.values).filter((entity) => !generated.has(entity));
    const hasFeatureOverrides = Object.keys(document.featureOverrides).length > 0;
    const needsProperties = document.renderer.type !== 'single' || hasFeatureOverrides || document.label.enabled === true || !options.omitDisabledLabels;
    let extrudedPolygonCount = 0;
    const prepared = entities.map((entity) => {
        const source = state!.sources.get(entity) || remember(C, entity, time);
        const extruded = !!entity.polygon && isPolygonExtruded(entity.polygon, time);
        if (extruded) extrudedPolygonCount += 1;
        let properties: Record<string, unknown> = {};
        if (needsProperties) {
            const rawProperties = (entity.properties?.getValue(time) || {}) as Record<string, unknown>;
            const entityName = typeof entity.name === 'string' ? entity.name : undefined;
            properties = entityName !== undefined && entityName !== '' && rawProperties.name === undefined ? { ...rawProperties, name: entityName } : rawProperties;
        }
        const resolved = resolvePresentation(document, { properties, featureId: entity.id, sourceSymbol: source.portable.symbol,
            sourceLabel: source.portable.label, state: state!.states.get(entity.id) });
        validateCesiumLabelDistance(resolved.label);
        return { entity, source, properties, resolved, extruded };
    });
    const skipLargeExtrudeOutline = extrudedPolygonCount >= LARGE_EXTRUDE_OUTLINE_THRESHOLD;
    let layerHasAttributesCache: boolean | undefined;
    const hasLayerLabelAttributes = () => (layerHasAttributesCache ??= prepared.some(({ properties }) => hasLabelableAttribute(properties)));
    const alive = new Set(entities);
    for (const entity of state.sources.keys()) if (!alive.has(entity)) state.sources.delete(entity);
    const sourceStyles: Record<string, PresentationOverride> = {};
    const labels: EntityCompileResult['labels'] = [];
    const diagnostics: PresentationDiagnostic[] = [];
    const compileItem = ({ entity, source, properties, resolved, extruded: extrudedPolygon }: typeof prepared[number]) => {
            const replacement = document.sourcePolicy === 'replace';
            const portableBaseline = document.sourceStyles?.[entity.id]?.symbol;
            const restoredBaseline = portableBaseline && !symbolsEqual(portableBaseline, source.portable.symbol);
            const modified = replacement || !!restoredBaseline || !!document.featureOverrides[entity.id]?.symbol || document.sourcePolicy === 'merge' && (Object.keys(document.symbolOverrides).length > 0 || document.renderer.type !== 'single') || !!state!.states.get(entity.id);
            const { symbol, label } = resolved;
            const pure = source.polygon?.material instanceof C.ColorMaterialProperty;
            const featureSymbol = document.featureOverrides[entity.id]?.symbol || {};
            const replaceFill = replacement || document.sourcePolicy === 'merge' && (document.symbolOverrides.fillColor !== undefined || document.symbolOverrides.fillOpacity !== undefined || document.symbolOverrides.fillPattern !== undefined || document.renderer.type !== 'single') || ['fillColor', 'fillOpacity', 'fillPattern'].some((key) => Object.hasOwn(featureSymbol, key));
            const solidExtrudeFill = extrudedPolygon && (replaceFill || source.polygon?.material instanceof C.ImageMaterialProperty || pure && source.polygon?.material?.isConstant !== false);
            const skipPolygonMaterial = modified
                ? (solidExtrudeFill || replaceFill || (pure && source.polygon?.material?.isConstant !== false))
                : (extrudedPolygon && entity.polygon?.material instanceof C.ImageMaterialProperty);
            if (state!.sources.has(entity)) restore(C, entity, source, skipPolygonMaterial);
            else state!.sources.set(entity, source);
            sourceStyles[entity.id] = source.portable;
            if (!modified && extrudedPolygon && entity.polygon!.material instanceof C.ImageMaterialProperty) entity.polygon!.material = pooledCesiumMaterial(C, { color: symbol.fillColor, opacity: 1 });
            if (modified) {
                if (entity.polygon) {
                    const effectiveSymbol = extrudedPolygon ? { ...symbol, fillPattern: 'solid' as const, fillOpacity: 1, lineDash: 'solid' as const, casingWidth: 0 } : symbol;
                    if (solidExtrudeFill || pure && source.polygon?.material?.isConstant !== false || replaceFill) {
                        if (effectiveSymbol.fillPattern !== 'solid') entity.polygon.material = pooledCesiumPatternMaterial(C, { fillColor: effectiveSymbol.fillColor, fillOpacity: effectiveSymbol.fillOpacity, strokeColor: effectiveSymbol.strokeColor, fillPattern: effectiveSymbol.fillPattern, buildImage: () => patternImage(effectiveSymbol) });
                        else if (!isSameConstantColorMaterial(C, entity.polygon.material, effectiveSymbol.fillColor, effectiveSymbol.fillOpacity, time)) entity.polygon.material = pooledCesiumMaterial(C, { color: effectiveSymbol.fillColor, opacity: effectiveSymbol.fillOpacity });
                    }
                    if (entity.polygon.outline?.getValue?.(time) !== false) entity.polygon.outline = new C.ConstantProperty(false);
                    if (effectiveSymbol.strokeWidth > 0 && options.polygonOutlines !== false && !(extrudedPolygon && skipLargeExtrudeOutline)) {
                        const polygon = entity.polygon;
                        syncPolygonOutlineParts(C, collection, state!, entity, effectiveSymbol, time, diagnostics);
                        const addListener = polygon.definitionChanged?.addEventListener;
                        if (typeof addListener === 'function') {
                            let syncing = false;
                            const activeState = state!;
                            const onPolygonChanged = (_source: unknown, propertyName: string) => {
                                if (syncing || !OUTLINE_SYNC_PROPERTIES.has(propertyName) || !ownerIsAlive(collection, entity)) return;
                                if (outlineSyncSuspendDepth > 0) { pendingOutlineSyncs.set(entity, { C, collection, state: activeState, owner: entity, symbol: effectiveSymbol, time }); return; }
                                syncing = true;
                                try { syncPolygonOutlineParts(C, collection, activeState, entity, effectiveSymbol, time); } finally { syncing = false; }
                            };
                            const remove = addListener.call(polygon.definitionChanged, onPolygonChanged);
                            if (typeof remove === 'function') activeState.cleanups.push(remove);
                        }
                    }
                }
                if (entity.polyline) {
                    const polyline = entity.polyline;
                    const lineFeatureSymbol = document.featureOverrides[entity.id]?.symbol || {};
                    if (source.polyline?.material instanceof C.ColorMaterialProperty && source.polyline.material.isConstant || replacement || document.sourcePolicy === 'merge' && (document.symbolOverrides.strokeColor !== undefined || document.symbolOverrides.strokeOpacity !== undefined || document.symbolOverrides.lineDash !== undefined || document.renderer.type !== 'single') || ['strokeColor', 'strokeOpacity', 'lineDash'].some((key) => Object.hasOwn(lineFeatureSymbol, key)) || state.states.has(entity.id)) polyline.material = lineMaterial(C, symbol);
                    polyline.width = new C.ConstantProperty(symbol.strokeWidth);
                    if (symbol.casingWidth > 0) {
                        const activeState = state!;
                        let casingPart: Cesium.Entity | undefined;
                        const rebuildCasing = () => {
                            if (casingPart) {
                                if (!collection.contains || collection.contains(casingPart)) collection.remove(casingPart);
                                activeState.derived.delete(casingPart);
                                casingPart = undefined;
                            }
                            if (!ownerIsAlive(collection, entity)) return;
                            const isGround = polyline.clampToGround?.getValue?.(time) === true;
                            const classification = isGround ? (polyline.classificationType?.getValue?.(time) ?? C.ClassificationType.BOTH) : undefined;
                            const rawZ = polyline.zIndex?.getValue?.(time);
                            const casingZ = typeof rawZ === 'number' && Number.isFinite(rawZ) ? rawZ - 1 : -1;
                            casingPart = addPart(C, collection, activeState, entity, 'casing', {
                                polyline: {
                                    positions: polyline.positions,
                                    clampToGround: isGround,
                                    ...(isGround ? { classificationType: classification, zIndex: casingZ } : {}),
                                    width: symbol.strokeWidth + symbol.casingWidth * 2,
                                    material: color(C, symbol.casingColor, symbol.strokeOpacity),
                                },
                            });
                        };
                        rebuildCasing();
                        const addLineListener = polyline.definitionChanged?.addEventListener;
                        if (typeof addLineListener === 'function') {
                            let syncingCasing = false;
                            const onLineChanged = (_source: unknown, propertyName: string) => {
                                if (syncingCasing || !['clampToGround', 'classificationType', 'zIndex'].includes(propertyName) || !ownerIsAlive(collection, entity)) return;
                                if (outlineSyncSuspendDepth > 0) {
                                    pendingCasingSyncs.set(entity, { collection, state: activeState, owner: entity, rebuild: rebuildCasing });
                                    return;
                                }
                                syncingCasing = true;
                                try { rebuildCasing(); } finally { syncingCasing = false; }
                            };
                            const removeLine = addLineListener.call(polyline.definitionChanged, onLineChanged);
                            if (typeof removeLine === 'function') activeState.cleanups.push(removeLine);
                        }
                    }
                }
                if (entity.point || entity.billboard) {
                    const heightReference = entity.point?.heightReference || entity.billboard?.heightReference;
                    const isClamped = heightReference?.getValue?.(time) === C.HeightReference.CLAMP_TO_GROUND;
                    const depthOpt = isClamped ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : {};
                    const forged = !symbol.iconUrl && symbol.pointArchetype
                        ? forgePointSymbol({
                            archetype: symbol.pointArchetype, emblem: symbol.pointEmblem ?? 'none',
                            fillColor: symbol.fillColor, strokeColor: '#FFFFFF',
                            strokeWidth: Math.min(3, Math.max(1.5, symbol.strokeWidth || 2)),
                            haloColor: color(C, symbol.fillColor, 0.28).toCssColorString(),
                            sizePx: symbol.iconSize || Math.max(18, symbol.pointRadius * 3.5),
                        }) : null;
                    const hasCustomFill = document.symbolOverrides.fillColor !== undefined
                        || document.featureOverrides[entity.id]?.symbol?.fillColor !== undefined;
                    if (symbol.iconUrl) {
                        entity.billboard = new C.BillboardGraphics({
                            image: symbol.iconUrl, width: symbol.iconSize, height: symbol.iconSize,
                            color: hasCustomFill ? color(C, symbol.fillColor, symbol.fillOpacity) : C.Color.WHITE.withAlpha(symbol.fillOpacity),
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference, verticalOrigin: C.VerticalOrigin.CENTER, ...depthOpt,
                        });
                        entity.point = undefined;
                    } else if (forged?.dataUrl) {
                        entity.billboard = new C.BillboardGraphics({
                            image: forged.dataUrl, width: forged.width, height: forged.height,
                            color: C.Color.WHITE.withAlpha(symbol.strokeOpacity),
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference,
                            verticalOrigin: symbol.pointArchetype === 'pin' ? C.VerticalOrigin.BOTTOM : C.VerticalOrigin.CENTER, ...depthOpt,
                        });
                        entity.point = undefined;
                    } else if (symbol.pointShape !== 'circle') {
                        entity.billboard = new C.BillboardGraphics({
                            image: markerImage(symbol), color: C.Color.WHITE,
                            width: symbol.pointRadius * 2, height: symbol.pointRadius * 2,
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference, verticalOrigin: C.VerticalOrigin.CENTER, ...depthOpt,
                        });
                        entity.point = undefined;
                    } else {
                        entity.point = new C.PointGraphics({
                            pixelSize: symbol.pointRadius * 2, color: color(C, symbol.fillColor, symbol.fillOpacity),
                            outlineColor: color(C, symbol.strokeColor, symbol.strokeOpacity), outlineWidth: symbol.strokeWidth,
                            heightReference, ...depthOpt,
                        });
                        entity.billboard = undefined;
                    }
                }
            }
            const featureIntent = document.featureOverrides[entity.id];
            const labelsRequested = label.enabled || featureIntent?.labelVisibility === 'on' || featureIntent?.label?.enabled === true;
            if (options.omitDisabledLabels && !labelsRequested) {
                entity.label = undefined;
            } else {
                const configuredLabel = { ...document.label, ...featureIntent?.label };
                const explicitTextSource = !!(configuredLabel.text || configuredLabel.field || configuredLabel.expression
                    || label.text && label.text !== source.portable.label?.text
                    || label.field && label.field !== source.portable.label?.field || label.expression);
                const attributeText = getLabelText({ ...label, text: '' }, properties);
                const textLabel = (configuredLabel.field || configuredLabel.expression
                    || label.field && label.field !== source.portable.label?.field || label.expression
                    || !explicitTextSource && attributeText)
                    ? { ...label, text: configuredLabel.text || '' } : label;
                const text = getLabelText(textLabel, properties, options.layerName, { hasLabelAttributes: hasLayerLabelAttributes() });
                const shouldLabel = label.enabled && (options.labelsVisible !== false || featureIntent?.labelVisibility === 'on' || featureIntent?.label?.enabled === true);
                if (options.geometryLabels !== false && (text || source.label)) {
                    const area = entity.polygon || entity.rectangle;
                    const constantAnchor = [entity.polygon?.hierarchy, entity.rectangle?.coordinates, area?.height, area?.extrudedHeight,
                        entity.polygon?.perPositionHeight, area?.heightReference, area?.extrudedHeightReference, entity.polyline?.positions]
                        .every((property) => property?.isConstant !== false);
                    if (!source.position && !entity.position) {
                        entity.position = new C.CallbackPositionProperty((at) => entityLabelAnchor(C, entity, at || time, true), constantAnchor);
                        generatedPositions.add(entity.position);
                    }
                    const existingText = source.label?.text;
                    const preserveDynamicText = existingText?.isConstant === false && !explicitTextSource && !attributeText;
                    const clamp = (!!area && polygonTopSurface(C, area, time).ground)
                        || entity.polyline?.clampToGround?.getValue(time) === true
                        || entity.point?.heightReference?.getValue(time) === C.HeightReference.CLAMP_TO_GROUND
                        || entity.billboard?.heightReference?.getValue(time) === C.HeightReference.CLAMP_TO_GROUND
                        || source.label?.heightReference?.getValue(time) === C.HeightReference.CLAMP_TO_GROUND;
                    const explicitLabel = [document.label, featureIntent?.label].some((spec) => spec && Object.keys(spec).some((key) => key !== 'enabled'));
                    const preserveSourceLabel = document.sourcePolicy === 'preserve' && source.label && !explicitLabel;
                    const pill = preserveSourceLabel ? null : cesiumPillBillboard(C, { ...label, enabled: shouldLabel }, text, clamp);
                    if (pill) {
                        entity.label = undefined;
                        const part = addPart(C, collection, state!, entity, 'pill', {
                            position: entity.position || new C.CallbackPositionProperty((at) => entityLabelAnchor(C, entity, at || time, true), constantAnchor),
                            billboard: pill.options,
                        });
                        if (area) part.billboard!.heightReference = new C.CallbackProperty((at: Cesium.JulianDate | undefined) => polygonTopSurface(C, area, at || time).reference, constantAnchor);
                        labels.push({ entity: part, spec: { ...label, enabled: shouldLabel }, text, pill: { width: pill.width, height: pill.height } });
                    } else {
                        entity.label = preserveSourceLabel ? source.label!.clone() : new C.LabelGraphics(cesiumLabelOptions(C, { ...label, enabled: shouldLabel }, text, clamp));
                        if (preserveSourceLabel && clamp && entity.label.disableDepthTestDistance?.isConstant !== false) {
                            const existingDdt = value<number>(entity.label.disableDepthTestDistance, time);
                            if (existingDdt === undefined || existingDdt === 0) {
                                entity.label.disableDepthTestDistance = new C.ConstantProperty(Number.POSITIVE_INFINITY);
                            }
                        }
                        if (preserveSourceLabel && !preserveDynamicText) entity.label.text = new C.ConstantProperty(text);
                        if (!preserveSourceLabel && area) {
                            entity.label.heightReference = new C.CallbackProperty((at: Cesium.JulianDate | undefined) => polygonTopSurface(C, area, at || time).reference, constantAnchor);
                            if (polygonTopSurface(C, area, time).terrainReference) diagnostics.push({ field: 'label.placement', code: 'LABEL_TERRAIN_ANCHOR',
                                message: '标注高度参考由 Cesium 原生执行；屏幕避让与距离估算使用未采样的地形高程。', support: 'emulated' });
                        }
                        if (!preserveSourceLabel && preserveDynamicText) entity.label.text = existingText;
                        if (preserveSourceLabel && (!shouldLabel || document.label.enabled !== undefined || featureIntent?.label?.enabled !== undefined || featureIntent?.labelVisibility !== undefined)) entity.label.show = new C.ConstantProperty(shouldLabel);
                        const explicitVisibility = document.label.enabled !== undefined || featureIntent?.label?.enabled !== undefined || featureIntent?.labelVisibility !== undefined;
                        labels.push({ entity, spec: { ...label, enabled: shouldLabel },
                            sourceShow: preserveSourceLabel && !explicitVisibility ? source.label?.show : undefined });
                    }
                }
                if (label.enabled && label.placement === 'line') diagnostics.push({ field: 'label.placement', code: 'LINE_LABEL_ANCHOR', message: '沿线排字在 Cesium 不可用，已使用线中点标签。', support: 'emulated' });
            }
    };
    const buildResult = (partial = false): EntityCompileResult => ({
        applied: entities.length > 0,
        ...(partial ? { partial: true } : {}),
        diagnostics: [...new Map(diagnostics.map((d) => [d.code, d])).values()],
        sourceStyles,
        labels,
        parts: [...state!.derived],
    });
    const shouldSlice = Boolean(options.onAsyncBatchComplete) && prepared.length > COMPILE_BATCH_SIZE;
    const initialEnd = shouldSlice ? COMPILE_BATCH_SIZE : prepared.length;
    collection.suspendEvents();
    try {
        clearParts(collection, state);
        for (let i = 0; i < initialEnd; i += 1) compileItem(prepared[i]);
        state.document = document;
    } finally { collection.resumeEvents(); }
    if (shouldSlice && state.compileEpoch === activeEpoch) {
        let offset = initialEnd;
        const schedule = (fn: () => void) => {
            if (typeof requestAnimationFrame === 'function') state!.pendingRafId = requestAnimationFrame(fn);
            else state!.pendingTimerId = setTimeout(fn, 0);
        };
        const step = () => {
            const current = compiled.get(scope);
            if (!current || current !== state || current.compileEpoch !== activeEpoch) return;
            current.pendingRafId = null;
            current.pendingTimerId = null;
            if (options.isAlive && !options.isAlive()) return;
            const end = Math.min(prepared.length, offset + COMPILE_BATCH_SIZE);
            collection.suspendEvents();
            try {
                for (; offset < end; offset += 1) {
                    const item = prepared[offset];
                    if (ownerIsAlive(collection, item.entity)) compileItem(item);
                }
            } catch (error) {
                console.warn('[cesiumEntityCompiler] deferred batch compile failed:', error);
                return;
            } finally {
                try { collection.resumeEvents(); } catch { /* viewer destroyed */ }
            }
            if (offset < prepared.length) {
                schedule(step);
                return;
            }
            options.onAsyncBatchComplete?.(buildResult());
        };
        schedule(step);
        return buildResult(true);
    }
    return buildResult(false);
}

/** 设置临时要素状态；下一次编译使用当前文档，不恢复过时快照。 */
export function setCesiumEntityState(scope: object, featureId: string, state: VisualState): void {
    const current = compiled.get(scope);
    if (!current) return;
    if (state === 'normal') current.states.delete(featureId); else current.states.set(featureId, state);
}

/** 当前纯业务实体列表，排除同 owner 的派生描边/标签辅助对象。 */
export function cesiumBusinessEntities(collection: Cesium.EntityCollection): Cesium.Entity[] {
    return collection.values.filter((entity) => !generated.has(entity));
}

/** 回收派生部件与来源引用；销毁图层或撤销表达绑定时调用。 */
export function disposeCesiumEntityPresentation(collection: Cesium.EntityCollection, scope: object = collection): void {
    const state = compiled.get(scope);
    if (!state) return;
    state.compileEpoch += 1;
    cancelPendingCompile(state);
    clearParts(collection, state);
    compiled.delete(scope);
}
