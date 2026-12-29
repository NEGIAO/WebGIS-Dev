/** Entity 表达编译器：保留原始动态属性、生成归属同一要素的标签/描边、回收派生部件。 */
import type * as Cesium from 'cesium';
import {
    createStyleDocument, forgePointSymbol, getLabelText, hasLabelableAttribute, resolvePresentation, isSafeIconUrl, isValidColor,
    type StyleDocument, type SymbolSpec, type LabelSpec, type PresentationOverride,
    type TargetCapabilities, type PresentationDiagnostic, type VisualState,
} from '@common/portrayal';
import { entityLabelAnchor, polygonRings, polygonOutlineRing, polygonTopSurface } from './cesiumPortrayalGeometry';
import { cesiumLabelOptions, cesiumPillBillboard, validateCesiumLabelDistance } from './cesiumLabelStyle';
import { pooledCesiumMaterial, presentationColor as color } from './cesiumMaterialPool';

interface SourceGraphics {
    point?: Cesium.PointGraphics;
    billboard?: Cesium.BillboardGraphics;
    polygon?: Cesium.PolygonGraphics;
    polyline?: Cesium.PolylineGraphics;
    label?: Cesium.LabelGraphics;
    position?: Cesium.PositionProperty;
    portable: PresentationOverride;
}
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

const COMPILE_BATCH_SIZE = 250;

function isPlainObj(v: unknown): v is Record<string, any> {
    return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/** 零分配符号对象比较，忽略 undefined 键并支持数组/嵌套普通对象，替代逐要素 JSON.stringify */
export function symbolsEqual(a: Record<string, any> | undefined, b: Record<string, any> | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
        const key = keysA[i];
        if (!Object.prototype.hasOwnProperty.call(b, key) || b[key] === undefined) return false;
        const va = a[key];
        const vb = b[key];
        if (Object.is(va, vb)) continue;
        if (Array.isArray(va) && Array.isArray(vb)) {
            if (va.length !== vb.length) return false;
            for (let j = 0; j < va.length; j += 1) {
                if (!Object.is(va[j], vb[j])) return false;
            }
            continue;
        }
        if (isPlainObj(va) && isPlainObj(vb) && symbolsEqual(va, vb)) continue;
        return false;
    }
    return true;
}

function cancelPendingCompile(state: CompiledState | undefined): void {
    if (!state) return;
    if (state.pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(state.pendingRafId);
    }
    if (state.pendingTimerId !== null) clearTimeout(state.pendingTimerId);
    state.pendingRafId = null;
    state.pendingTimerId = null;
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
const generatedPositions = new WeakSet<Cesium.PositionProperty>();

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

/** 从 Property 取当前值仅用于可移植基线；原始动态 Property 另行保留。 */
function value<T>(property: { getValue: (time: Cesium.JulianDate) => T } | undefined, time: Cesium.JulianDate): T | undefined {
    return property?.getValue(time);
}

/** 摘取可移植纯色/线宽；不将动态材质强行改成静态。 */
function portableSource(C: typeof Cesium, entity: Cesium.Entity, time: Cesium.JulianDate): PresentationOverride {
    /** 限幅便携副本；原生 Property 继续保留，非有限数值不进入 sidecar。 */
    const bounded = (number: unknown, min: number, max: number): number | undefined => typeof number === 'number' && Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : undefined;
    /** 只复制协议支持的 CSS 颜色，SDK 原始色不受影响。 */
    const portableColor = (color: Cesium.Color | undefined): string | undefined => {
        const css = color?.toCssColorString();
        return isValidColor(css) ? css : undefined;
    };
    const symbol: Partial<SymbolSpec> = {};
    const fill = entity.polygon?.material;
    if (fill instanceof C.ColorMaterialProperty && fill.isConstant) {
        const fillColor = value<Cesium.Color>(fill.color, time);
        if (fillColor) { symbol.fillColor = portableColor(fillColor); symbol.fillOpacity = 1; }
    }
    const stroke = entity.polyline?.material;
    if (stroke instanceof C.ColorMaterialProperty && stroke.isConstant) {
        const strokeColor = value<Cesium.Color>(stroke.color, time);
        if (strokeColor) symbol.strokeColor = portableColor(strokeColor);
    }
    const width = bounded(value<number>(entity.polyline?.width, time), 0, 64);
    if (width !== undefined) symbol.strokeWidth = width;
    if (entity.point) {
        const c = value<Cesium.Color>(entity.point.color, time);
        const size = value<number>(entity.point.pixelSize, time);
        if (c) symbol.fillColor = portableColor(c);
        if (size !== undefined) symbol.pointRadius = bounded(size / 2, 0, 128);
    }
    if (entity.billboard) {
        const image = entity.billboard.image?.getValue(time);
        if (typeof image === 'string' && isSafeIconUrl(image)) symbol.iconUrl = image;
        const width = value<number>(entity.billboard.width, time);
        const scale = value<number>(entity.billboard.scale, time) ?? 1;
        if (width !== undefined) symbol.iconSize = bounded(width * scale, 1, 256);
        const rotation = value<number>(entity.billboard.rotation, time);
        if (rotation !== undefined) symbol.rotation = bounded(-rotation * 180 / Math.PI, -360000, 360000);
    }
    const label: Partial<LabelSpec> = {};
    if (entity.label) {
        const c = value<Cesium.Color>(entity.label.fillColor, time);
        const text = value<string>(entity.label.text, time);
        if (c) label.color = portableColor(c);
        if (typeof text === 'string') label.text = text.slice(0, 4096);
        label.enabled = entity.label.show?.isConstant === false || value<boolean>(entity.label.show, time) !== false;
        const font = value<string>(entity.label.font, time);
        const match = font?.match(/([\d.]+)px\s+(.+)$/);
        const scale = value<number>(entity.label.scale, time) ?? 1;
        if (match) {
            label.fontSize = bounded(Number(match[1]) * scale, 6, 96);
            const family = match[2].slice(0, 256);
            if (!['__proto__', 'prototype', 'constructor'].includes(family)) label.fontFamily = family;
            label.fontWeight = /(?:bold|[6-9]00)/.test(font || '') ? 'bold' : 'normal';
        }
        const halo = value<Cesium.Color>(entity.label.outlineColor, time);
        if (halo) label.haloColor = portableColor(halo);
        const haloWidth = value<number>(entity.label.outlineWidth, time);
        if (haloWidth !== undefined) label.haloWidth = bounded(haloWidth, 0, 16);
        const offset = value<Cesium.Cartesian2>(entity.label.pixelOffset, time);
        if (offset) { label.offsetX = bounded(offset.x, -1024, 1024); label.offsetY = bounded(offset.y, -1024, 1024); }
        const background = value<Cesium.Color>(entity.label.backgroundColor, time);
        if (background) label.backgroundColor = portableColor(background);
        const showBackground = value<boolean>(entity.label.showBackground, time);
        if (showBackground !== undefined) label.backgroundEnabled = showBackground;
    }
    return { symbol, label };
}

/** 保留原图形对象副本；重新编译从原始属性开始，避免 opacity 或状态反复累乘。 */
function remember(C: typeof Cesium, entity: Cesium.Entity, time: Cesium.JulianDate): SourceGraphics {
    const result = {
        point: entity.point?.clone(), billboard: entity.billboard?.clone(), polygon: entity.polygon?.clone(),
        polyline: entity.polyline?.clone(), label: entity.label?.clone(), position: entity.position,
        portable: portableSource(C, entity, time),
    };
    if (result.polygon?.material) result.polygon.material = cloneMaterial(C, result.polygon.material);
    if (result.polyline?.material) result.polyline.material = cloneMaterial(C, result.polyline.material);
    return result;
}

/** 复制常见材质容器而保留原始动态颜色 Property，避免 opacity 改写来源容器。 */
function cloneMaterial(C: typeof Cesium, material: Cesium.MaterialProperty): Cesium.MaterialProperty {
    if (material instanceof C.ColorMaterialProperty) return new C.ColorMaterialProperty(material.color);
    if (material instanceof C.PolylineDashMaterialProperty) return new C.PolylineDashMaterialProperty({ color: material.color, gapColor: material.gapColor, dashLength: material.dashLength, dashPattern: material.dashPattern });
    if (material instanceof C.PolylineOutlineMaterialProperty) return new C.PolylineOutlineMaterialProperty({ color: material.color, outlineColor: material.outlineColor, outlineWidth: material.outlineWidth });
    if (material instanceof C.ImageMaterialProperty) return new C.ImageMaterialProperty({ image: material.image, color: material.color, repeat: material.repeat, transparent: material.transparent });
    return material;
}

/** 只恢复表达属性；几何与贴地由业务/地形策略维护，不能被首次样式快照回滚。 */
function restore(C: typeof Cesium, entity: Cesium.Entity, source: SourceGraphics): void {
    const marker = entity.point || entity.billboard;
    const heightReference = marker?.heightReference;
    const disableDepthTestDistance = marker?.disableDepthTestDistance;
    const labelHeightReference = entity.label?.heightReference;
    entity.point = source.point?.clone(); entity.billboard = source.billboard?.clone();
    for (const graphics of [entity.point, entity.billboard]) if (graphics && marker) {
        graphics.heightReference = heightReference;
        graphics.disableDepthTestDistance = disableDepthTestDistance;
    }
    if (entity.polygon && source.polygon) {
        entity.polygon.material = source.polygon.material ? cloneMaterial(C, source.polygon.material) : new C.ColorMaterialProperty(C.Color.WHITE);
        entity.polygon.outline = source.polygon.outline;
        entity.polygon.outlineColor = source.polygon.outlineColor;
        entity.polygon.outlineWidth = source.polygon.outlineWidth;
    }
    if (entity.polyline && source.polyline) {
        entity.polyline.material = source.polyline.material ? cloneMaterial(C, source.polyline.material) : new C.ColorMaterialProperty(C.Color.WHITE);
        entity.polyline.width = source.polyline.width;
    }
    entity.label = source.label?.clone();
    if (entity.label) entity.label.heightReference = labelHeightReference;
    // 仅移除本编译器生成的标签锚点，保留外部更新的点位和动态 PositionProperty。
    if (entity.position && generatedPositions.has(entity.position)) entity.position = undefined;
}

/** SVG 属性转义，颜色和 URL 仍须通过共同协议校验。 */
function xml(value: string): string { return value.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] || c); }

/** 非圆点形使用静态矢量广告牌，避免引入额外符号库。 */
function markerImage(symbol: SymbolSpec): string {
    const shapes: Record<SymbolSpec['pointShape'], string> = {
        circle: '<circle cx="16" cy="16" r="12"/>', square: '<rect x="4" y="4" width="24" height="24"/>',
        triangle: '<path d="M16 3L30 29H2Z"/>', diamond: '<path d="M16 2L30 16L16 30L2 16Z"/>',
        star: '<path d="M16 2L20 11L30 12L23 19L25 29L16 24L7 29L9 19L2 12L12 11Z"/>',
    };
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><g fill="${xml(symbol.fillColor)}" fill-opacity="${symbol.fillOpacity}" stroke="${xml(symbol.strokeColor)}" stroke-width="${symbol.strokeWidth}" stroke-opacity="${symbol.strokeOpacity}">${shapes[symbol.pointShape]}</g></svg>`)}`;
}

/** 填充图案由图片材质平铺；图案不宣称具有固定地面米制间隔。 */
function patternImage(symbol: SymbolSpec): string {
    const marks = symbol.fillPattern === 'dots' ? '<circle cx="8" cy="8" r="2"/>' : `<path d="M-4 4L4-4M0 16L16 0M12 20L20 12" fill="none"/>${symbol.fillPattern === 'crosshatch' ? '<path d="M0 0L16 16" fill="none"/>' : ''}`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${xml(symbol.fillColor)}" fill-opacity="${symbol.fillOpacity}"/><g fill="${xml(symbol.strokeColor)}" stroke="${xml(symbol.strokeColor)}" stroke-width="1">${marks}</g></svg>`)}`;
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
    'hierarchy',
    'height',
    'extrudedHeight',
    'perPositionHeight',
    'heightReference',
    'extrudedHeightReference',
    'classificationType',
]);

/**
 * 批量几何改写期间挂起派生轮廓同步。
 *
 * `entityCollection.suspendEvents()` 只抑制集合级事件，**不抑制** `polygon.definitionChanged`；
 * 而按 `polygonTopSurface` 的判据，拉伸写入顺序的前几步（heightReference / extrudedHeightReference /
 * perPositionHeight）时 `height` 与 `extrudedHeight` 仍为 undefined，`terrainReference` 仍为 false，
 * 于是每个面都会重复触发派生折线重建（每次对所有环做 `Cartographic.fromCartesian`）。
 * 调用方在批量写入期间置 true、结束后置 false 并统一重编译一次（`presentation.sync()`）即可。
 * 编译入口 `syncPolygonOutlineParts` 不受本开关影响，始终按当前属性权威重建。
 */
let outlineSyncSuspended = false;

export function setPolygonOutlineSyncSuspended(suspended: boolean): void {
    outlineSyncSuspended = suspended;
}

export function isPolygonOutlineSyncSuspended(): boolean {
    return outlineSyncSuspended;
}

/** 回收某业务实体的既有面轮廓派生部件。 */
function removeEntityOutlineParts(collection: Cesium.EntityCollection, state: CompiledState, owner: Cesium.Entity): void {
    const existing = state.outlineParts.get(owner);
    if (!existing) return;
    for (const part of existing) {
        collection.remove(part);
        state.derived.delete(part);
    }
    state.outlineParts.delete(owner);
}

/**
 * 同步面的派生轮廓线与当前填充所在表面：
 * - 静态面直接写具体 `positions` / `clampToGround`（不再用不会触发 `definitionChanged` 的 `CallbackProperty(..., true)`）；
 * - 贴地面自动对齐 `classificationType` 并设 `zIndex: 2`，确保轮廓稳压在填充上方；
 * - 切入地形相对高程（如 `RELATIVE_TO_GROUND` 拉伸）时自动移除派生折线并回退原生细描边。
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
        polygon.hierarchy,
        polygon.height,
        polygon.extrudedHeight,
        polygon.perPositionHeight,
        polygon.heightReference,
        polygon.extrudedHeightReference,
    ].every((property) => property?.isConstant !== false);

    const topRing = polygonOutlineRing(C, polygon, time, 0);
    if (topRing.terrainReference) {
        const hadParts = state.outlineParts.has(owner);
        if (hadParts) removeEntityOutlineParts(collection, state, owner);
        const alreadyNativeOutline = !hadParts && polygon.outline?.getValue?.(time) === true;
        if (!alreadyNativeOutline) {
            // 原生面可取得地形偏移，而普通 Polyline 无相对地形高度契约；保留原生细描边并报告。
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
    const rings = polygonRings(hierarchy);
    const existing = state.outlineParts.get(owner);

    // 静态面环数不变时就地更新属性，避免贴地批处理过程中频繁增删实体。
    if (constant && existing && existing.length === rings.length) {
        rings.forEach((_ring, ringIndex) => {
            const part = existing[ringIndex];
            const ringData = polygonOutlineRing(C, polygon, time, ringIndex);
            if (!part?.polyline) return;
            part.polyline.positions = new C.ConstantProperty(ringData.positions);
            part.polyline.clampToGround = new C.ConstantProperty(ringData.ground);
            part.polyline.classificationType = ringData.ground ? polygon.classificationType : undefined;
            part.polyline.zIndex = ringData.ground ? new C.ConstantProperty(2) : undefined;
        });
        return;
    }

    removeEntityOutlineParts(collection, state, owner);
    const created: Cesium.Entity[] = [];
    rings.forEach((_ring, ringIndex) => {
        const ringData = polygonOutlineRing(C, polygon, time, ringIndex);
        const positions = constant
            ? ringData.positions
            : new C.CallbackProperty((at: Cesium.JulianDate | undefined) => polygonOutlineRing(C, polygon, at || time, ringIndex).positions, false);
        const part = addPart(C, collection, state, owner, `outline:${ringIndex}`, {
            polyline: {
                positions,
                width: symbol.strokeWidth,
                material: lineMaterial(C, symbol),
                // Cesium PolylineGeometryUpdater 仅对常量 clampToGround 开启贴地。
                clampToGround: ringData.ground,
                ...(ringData.ground && polygon.classificationType ? { classificationType: polygon.classificationType } : {}),
                ...(ringData.ground ? { zIndex: 2 } : {}),
            },
        });
        created.push(part);
    });
    state.outlineParts.set(owner, created);
}

/** 删除旧派生部件与属性监听，原业务 Entity 保持原 ID 和集合归属。 */
function clearParts(collection: Cesium.EntityCollection, state: CompiledState): void {
    for (const cleanup of state.cleanups) {
        try { cleanup(); } catch { /* 销毁阶段忽略 */ }
    }
    state.cleanups = [];
    state.outlineParts.clear();
    for (const entity of state.derived) collection.remove(entity);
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
    // 先校验所有要素的最终范围，失败时保留上一帧原生图形和派生部件，交由事务层报告/恢复。
    const prepared = entities.map((entity) => {
        const source = state!.sources.get(entity) || remember(C, entity, time);
        // KML 名称存放在 Entity 而非 PropertyBag；解析预检与实际编译使用同一属性上下文。
        const rawProperties = (entity.properties?.getValue(time) || {}) as Record<string, unknown>;
        const entityName = typeof entity.name === 'string' ? entity.name : undefined;
        const properties: Record<string, unknown> = entityName !== undefined && entityName !== '' && rawProperties.name === undefined
            ? { ...rawProperties, name: entityName } : rawProperties;
        const resolved = resolvePresentation(document, { properties, featureId: entity.id, sourceSymbol: source.portable.symbol,
            sourceLabel: source.portable.label, state: state!.states.get(entity.id) });
        validateCesiumLabelDistance(resolved.label);
        return { entity, source, properties, resolved };
    });
    clearParts(collection, state);
    // 图层级兜底判据：混合数据（部分要素有标注属性）时，缺失要素留空，不得回退图层名。
    // 仅在确有要素需要显示标注时按需计算一次（首个含标注属性要素即短路返回）。
    let layerHasAttributesCache: boolean | undefined;
    const hasLayerLabelAttributes = () => (layerHasAttributesCache ??= prepared.some(({ properties }) => hasLabelableAttribute(properties)));
    const alive = new Set(entities);
    for (const entity of state.sources.keys()) if (!alive.has(entity)) state.sources.delete(entity);
    const sourceStyles: Record<string, PresentationOverride> = {};
    const labels: EntityCompileResult['labels'] = [];
    const diagnostics: PresentationDiagnostic[] = [];
    const compileItem = ({ entity, source, properties, resolved }: typeof prepared[number]) => {
            if (state!.sources.has(entity)) restore(C, entity, source);
            else state!.sources.set(entity, source);
            sourceStyles[entity.id] = source.portable;
            const { symbol, label } = resolved;
            const replacement = document.sourcePolicy === 'replace';
            const portableBaseline = document.sourceStyles?.[entity.id]?.symbol;
            const restoredBaseline = portableBaseline && !symbolsEqual(portableBaseline, source.portable.symbol);
            const modified = replacement || !!restoredBaseline || !!document.featureOverrides[entity.id]?.symbol || document.sourcePolicy === 'merge' && (Object.keys(document.symbolOverrides).length > 0 || document.renderer.type !== 'single') || !!state!.states.get(entity.id);
            if (modified) {
                if (entity.polygon) {
                    const pure = source.polygon?.material instanceof C.ColorMaterialProperty;
                    const featureSymbol = document.featureOverrides[entity.id]?.symbol || {};
                    const replaceFill = replacement || document.sourcePolicy === 'merge' && (document.symbolOverrides.fillColor !== undefined || document.symbolOverrides.fillOpacity !== undefined || document.symbolOverrides.fillPattern !== undefined || document.renderer.type !== 'single') || ['fillColor', 'fillOpacity', 'fillPattern'].some((key) => Object.hasOwn(featureSymbol, key));
                    if (pure && source.polygon?.material?.isConstant !== false || replaceFill) entity.polygon.material = symbol.fillPattern === 'solid' ? pooledCesiumMaterial(C, { color: symbol.fillColor, opacity: symbol.fillOpacity }) : new C.ImageMaterialProperty({ image: patternImage(symbol), repeat: new C.Cartesian2(20, 20), transparent: true });
                    entity.polygon.outline = new C.ConstantProperty(false);
                    if (symbol.strokeWidth > 0 && options.polygonOutlines !== false) {
                        const polygon = entity.polygon;
                        syncPolygonOutlineParts(C, collection, state!, entity, symbol, time, diagnostics);
                        const addListener = polygon.definitionChanged?.addEventListener;
                        if (typeof addListener === 'function') {
                            let syncing = false;
                            const activeState = state!;
                            const onPolygonChanged = (_source: unknown, propertyName: string) => {
                                if (syncing || outlineSyncSuspended || !OUTLINE_SYNC_PROPERTIES.has(propertyName) || !ownerIsAlive(collection, entity)) return;
                                syncing = true;
                                try {
                                    syncPolygonOutlineParts(C, collection, activeState, entity, symbol, time);
                                } finally {
                                    syncing = false;
                                }
                            };
                            const remove = addListener.call(polygon.definitionChanged, onPolygonChanged);
                            if (typeof remove === 'function') activeState.cleanups.push(remove);
                        }
                    }
                }
                if (entity.polyline) {
                    const featureSymbol = document.featureOverrides[entity.id]?.symbol || {};
                    if (source.polyline?.material instanceof C.ColorMaterialProperty && source.polyline.material.isConstant || replacement || document.sourcePolicy === 'merge' && (document.symbolOverrides.strokeColor !== undefined || document.symbolOverrides.strokeOpacity !== undefined || document.symbolOverrides.lineDash !== undefined || document.renderer.type !== 'single') || ['strokeColor', 'strokeOpacity', 'lineDash'].some((key) => Object.hasOwn(featureSymbol, key)) || state.states.has(entity.id)) entity.polyline.material = lineMaterial(C, symbol);
                    entity.polyline.width = new C.ConstantProperty(symbol.strokeWidth);
                    if (symbol.casingWidth > 0) addPart(C, collection, state, entity, 'casing', { polyline: { positions: entity.polyline.positions, clampToGround: entity.polyline.clampToGround, width: symbol.strokeWidth + symbol.casingWidth * 2, material: color(C, symbol.casingColor, symbol.strokeOpacity), zIndex: -1 } });
                }
                if (entity.point || entity.billboard) {
                    const heightReference = entity.point?.heightReference || entity.billboard?.heightReference;
                    const isClamped = heightReference?.getValue?.(time) === C.HeightReference.CLAMP_TO_GROUND;
                    const depthOpt = isClamped ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : {};
                    const forged = !symbol.iconUrl && symbol.pointArchetype
                        ? forgePointSymbol({
                            archetype: symbol.pointArchetype,
                            emblem: symbol.pointEmblem ?? 'none',
                            fillColor: symbol.fillColor,
                            strokeColor: '#FFFFFF',
                            strokeWidth: Math.min(3, Math.max(1.5, symbol.strokeWidth || 2)),
                            haloColor: color(C, symbol.fillColor, 0.28).toCssColorString(),
                            sizePx: symbol.iconSize || Math.max(18, symbol.pointRadius * 3.5),
                        })
                        : null;
                    const hasCustomFill = document.symbolOverrides.fillColor !== undefined
                        || document.featureOverrides[entity.id]?.symbol?.fillColor !== undefined;
                    if (symbol.iconUrl) {
                        entity.billboard = new C.BillboardGraphics({
                            image: symbol.iconUrl,
                            color: hasCustomFill ? color(C, symbol.fillColor, symbol.fillOpacity) : C.Color.WHITE.withAlpha(symbol.fillOpacity),
                            width: symbol.iconSize, height: symbol.iconSize,
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference,
                            verticalOrigin: C.VerticalOrigin.CENTER, ...depthOpt,
                        });
                        entity.point = undefined;
                    } else if (forged?.dataUrl) {
                        entity.billboard = new C.BillboardGraphics({
                            image: forged.dataUrl,
                            color: C.Color.WHITE.withAlpha(symbol.strokeOpacity),
                            width: forged.width, height: forged.height,
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference,
                            verticalOrigin: symbol.pointArchetype === 'pin' ? C.VerticalOrigin.BOTTOM : C.VerticalOrigin.CENTER,
                            ...depthOpt,
                        });
                        entity.point = undefined;
                    } else if (symbol.pointShape !== 'circle') {
                        entity.billboard = new C.BillboardGraphics({
                            image: markerImage(symbol),
                            color: C.Color.WHITE,
                            width: symbol.pointRadius * 2, height: symbol.pointRadius * 2,
                            rotation: -C.Math.toRadians(symbol.rotation), heightReference,
                            verticalOrigin: C.VerticalOrigin.CENTER, ...depthOpt,
                        });
                        entity.point = undefined;
                    } else {
                        entity.point = new C.PointGraphics({
                            pixelSize: symbol.pointRadius * 2,
                            color: color(C, symbol.fillColor, symbol.fillOpacity),
                            outlineColor: color(C, symbol.strokeColor, symbol.strokeOpacity),
                            outlineWidth: symbol.strokeWidth,
                            heightReference,
                            ...depthOpt,
                        });
                        entity.billboard = undefined;
                    }
                }
            }
            const featureIntent = document.featureOverrides[entity.id];
            const labelsRequested = label.enabled || featureIntent?.labelVisibility === 'on' || featureIntent?.label?.enabled === true;
            if (options.omitDisabledLabels && !labelsRequested) {
                // 关闭态不计算文字、不创建标签实体与布局候选；来源标签快照仍在 state.sources，可随时开启重建。
                entity.label = undefined;
            } else {
            const configuredLabel = { ...document.label, ...featureIntent?.label };
            const explicitTextSource = !!(configuredLabel.text || configuredLabel.field || configuredLabel.expression
                || label.text && label.text !== source.portable.label?.text
                || label.field && label.field !== source.portable.label?.field || label.expression);
            const attributeText = getLabelText({ ...label, text: '' }, properties);
            // KML 原生文字属于来源；自动模式优先业务属性，用户明确选择字段时也不能被旧文字盖住。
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
                // 圆角胶囊：派生同 owner 的 Billboard 承载底板+文字，主 Entity 不再挂直角 LabelGraphics。
                const pill = preserveSourceLabel ? null : cesiumPillBillboard(C, { ...label, enabled: shouldLabel }, text, clamp);
                if (pill) {
                    entity.label = undefined;
                    // 锚点与原生标注一致：主 Entity 已有 position 时直接复用，否则按几何锚点回调。
                    const part = addPart(C, collection, state!, entity, 'pill', {
                        position: entity.position || new C.CallbackPositionProperty((at) => entityLabelAnchor(C, entity, at || time, true),
                            constantAnchor),
                        billboard: pill.options,
                    });
                    if (area) part.billboard!.heightReference = new C.CallbackProperty((at: Cesium.JulianDate | undefined) => polygonTopSurface(C, area, at || time).reference, constantAnchor);
                    labels.push({ entity: part, spec: { ...label, enabled: shouldLabel }, text, pill: { width: pill.width, height: pill.height } });
                } else {
                    entity.label = preserveSourceLabel ? source.label!.clone() : new C.LabelGraphics(cesiumLabelOptions(C, { ...label, enabled: shouldLabel }, text, clamp));
                    // 保留 KML/KMZ 源贴地标注时补齐关闭深度测试，避免 Cesium 1.132 曲率/地形裁切字符。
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
                for (; offset < end; offset += 1) compileItem(prepared[offset]);
            } catch {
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
