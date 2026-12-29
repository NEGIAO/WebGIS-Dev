/** 托管图层表达漏斗：来源、规则、图层/要素覆盖、临时状态统一解析。 */
import VectorLayer from 'ol/layer/Vector';
import { Style } from 'ol/style';
import { unByKey } from 'ol/Observable';
import { createStyleDocument, getLabelText, hasLabelableAttribute, mayHaveVisibleLabels, mergePresentation, resolvePresentation, toLegacyStyleConfig } from '@common/portrayal';
import type { LabelSpec, StyleDocument, SymbolSpec, VisualState } from '@common/portrayal/types';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import { applyDrawingFeatureStyle, createDrawingStyleFromParams, isDrawingStyledFeature } from '@ol/drawing/composables/useDrawingFeatureStyle';
import { isArrowTool } from '@ol/drawing/registry/drawingToolRegistry';
import { compileOlGeometry, compileOlLabel, compileOlLabelAuto, compileOlPillLabel, compileOlWebGLStyle, extractOlSourcePresentation, olColorWithOpacity, olLabelGeometry } from '@ol/services/portrayal/olPresentationCompiler';

/** KML 原生文字保留scale/rotation/align等扩展，明确编辑的字段从统一编译结果覆盖。 */
function nativeKmlLabel(styles: Style | Style[], label: LabelSpec, content: string, overrides: Partial<LabelSpec>): Style {
    // 圆角胶囊模板必须走位图分支：KML 来源 Text 恒为直角矩形，否则 z16 仍是白底方框。
    if (label.backgroundEnabled && Number(label.borderRadius) > 0) {
        return compileOlPillLabel(label, content) ?? compileOlLabel(label, content);
    }
    const source = (Array.isArray(styles) ? styles : [styles]).find((style) => style.getText());
    if (!source) return compileOlLabel(label, content);
    const text = source.getText()!.clone();
    const unified = compileOlLabel(label, content).getText()!;
    const has = (...fields: Array<keyof LabelSpec>) => fields.some((field) => Object.hasOwn(overrides, field));
    text.setText(content);
    if (has('fontFamily', 'fontSize', 'fontWeight')) { text.setFont(unified.getFont()); text.setScale(1); }
    if (has('color')) text.setFill(unified.getFill());
    if (has('haloColor', 'haloWidth')) text.setStroke(unified.getStroke());
    if (has('backgroundColor', 'backgroundEnabled')) text.setBackgroundFill(unified.getBackgroundFill());
    if (has('padding')) text.setPadding(unified.getPadding());
    if (has('offsetX')) text.setOffsetX(label.offsetX);
    if (has('offsetY')) text.setOffsetY(label.offsetY);
    if (has('placement')) text.setPlacement(label.placement);
    if (has('repeat')) text.setRepeat(label.repeat);
    const style = new Style({ text });
    style.setGeometry(source.getGeometry() || ((feature) => olLabelGeometry(feature as any, label.placement)));
    return style;
}

/** 数据源 → 整层标注属性缓存；避免在渲染热路径写回响应式 item（曾触发重复求值/全量扫描）。 */
const layerLabelAttributeCache = new WeakMap<object, { revision: number; value: boolean }>();

/** 不复制完整属性对象，仅按 OL 键集读出业务标量供统一判据使用。 */
function featureHasLabelableAttribute(feature: any): boolean {
    const keys = feature?.getKeys?.() || [];
    if (!keys.length) return false;
    const properties: Record<string, unknown> = {};
    for (const key of keys) {
        if (key === 'geometry' || key.startsWith('_') || key.startsWith('$') || key.startsWith('portrayal_')) continue;
        properties[key] = feature.get?.(key);
    }
    return hasLabelableAttribute(properties);
}

/**
 * 图层级兜底判据：导入阶段已判定过 labelField 的图层直接采用元数据结果（O(1)）；
 * 其余图层按数据源 revision 缓存扫描，避免逐要素渲染时反复全量扫描。
 */
function layerHasLabelAttributes(item: any): boolean {
    const metadata = item?.metadata;
    if (typeof metadata?.labelField === 'string' && metadata.labelField) return true;
    const source = item?.layer?.getSource?.();
    if (!source) return false;
    const revision = source.getRevision?.() ?? 0;
    const cached = layerLabelAttributeCache.get(source);
    if (cached && cached.revision === revision) return cached.value;
    let value = false;
    for (const feature of source.getFeatures?.() || []) {
        if (featureHasLabelableAttribute(feature)) { value = true; break; }
    }
    layerLabelAttributeCache.set(source, { revision, value });
    return value;
}

/** OpenLayers Canvas 要素级置顶绘制层级（仅作用于单图层 Style 排序，不影响图层 zIndex 带） */
const HOVER_FEATURE_Z_INDEX = 9000;
const SELECTED_FEATURE_Z_INDEX = 10000;

/** 维持旧依赖注入签名；默认值最终由 common presets 单一维护。 */
export interface ManagedLayerStyleOptions { styleTemplates?: Record<string, any>; maxLabelLength?: number }

/** 去掉来源文字，避免同一 Feature 在几何层和标签层重复画字。 */
function withoutText(source: Style | Style[]): Style[] {
    return (Array.isArray(source) ? source : [source]).map((style) => {
        const clone = style.clone();
        clone.setText(null);
        return clone;
    });
}

/** 高级符号不适合 WebGL 简化通道，切回 Canvas 保留完整语义而非静默丢参数。 */
export function requiresOlCanvas(document: StyleDocument): boolean {
    const complex = (symbol: Partial<ReturnType<typeof resolvePresentation>['symbol']>) =>
        symbol.pointShape !== undefined && symbol.pointShape !== 'circle' || !!symbol.iconUrl
        || !!symbol.pointArchetype
        || symbol.fillPattern !== undefined && symbol.fillPattern !== 'solid'
        || Number(symbol.casingWidth) > 0 || symbol.lineDash !== undefined && symbol.lineDash !== 'solid';
    if (complex(resolvePresentation(document).symbol)) return true;
    const renderer = document.renderer;
    const branches = renderer.type === 'single' ? [] : renderer.type === 'unique' ? renderer.values : renderer.type === 'class-breaks' ? renderer.breaks : renderer.rules;
    return branches.some((entry) => complex(entry.symbol || {}))
        || Object.values(document.featureOverrides).some((entry) => complex(entry.symbol || {}));
}

/** 创建样式帮助函数；实际 SDK 写入集中在此漏斗和编译器。 */
export function createManagedLayerStyleFeature(_options: ManagedLayerStyleOptions = {}) {
    /** 兼容旧配置读取；完整旧字段只是投影，presentation 仍保留稀疏文档。 */
    const normalizeStyleConfig = (input: unknown = {}) => {
        const document = createStyleDocument(input);
        const resolved = resolvePresentation(document);
        return { ...resolved.symbol, ...toLegacyStyleConfig(document), label: resolved.label, presentation: document };
    };
    /** 增量修改经共同迁移/合并规则处理，不再丢弃点形、标签和 renderer。 */
    const mergeStyleConfig = (current: unknown, patch: unknown) => normalizeStyleConfig({ presentation: mergePresentation(createStyleDocument(current), patch) });
    /** 基础绘制预览复用共同预设，返回兼容旧调用方的单个 Style。 */
    const createStyleFromConfig = (input: unknown = {}, options: { labelText?: string } = {}) => {
        const resolved = resolvePresentation(createStyleDocument(input));
        const style = compileOlGeometry(resolved).at(-1)!;
        if (options.labelText) style.setText(compileOlLabel(resolved.label, options.labelText).getText());
        return style;
    };

    /** 解析当前文档，兼容 labelField 与历史显隐元数据，不反写默认字段；同一呈现对象复用已规范化文档。 */
    function readDocument(item: any): StyleDocument {
        const raw = item.presentation || item.styleConfig;
        if (raw && item._readDocumentRaw === raw && item._readDocumentValue) return item._readDocumentValue;
        const document = createStyleDocument(raw);
        item._readDocumentRaw = raw;
        item._readDocumentValue = document;
        return document;
    }

    /** 读取来源表达和活Style；特殊绘制renderer留在原生对象中。 */
    function sourceFor(feature: any, item: any): { styles?: Style | Style[]; source: ReturnType<typeof extractOlSourcePresentation> } {
        let rawStyles = item.originalFeatureStyles?.get(feature) as Style | Style[] | any;
        if (!rawStyles && isDrawingStyledFeature(feature)) {
            rawStyles = applyDrawingFeatureStyle(feature) || undefined;
            feature.setStyle?.(null);
            if (rawStyles) item.originalFeatureStyles?.set(feature, rawStyles);
        }
        // OL 原生 KML 样式函数在备份阶段已求值为 Style/Style[]；此处兜底函数形态避免误读。
        const styles = typeof rawStyles === 'function' ? rawStyles(feature, 1) : rawStyles as Style | Style[] | undefined;
        // 大 KML 惰性来源：仅在要素真正进入视口样式编译时从原生样式提取并缓存，
        // 避免导入阶段对全部要素逐个构造来源表达（4207 个面时省去数百毫秒主线程阻塞）。
        let source = feature.get?.('_sourcePresentation');
        if (!source && styles) {
            source = extractOlSourcePresentation(styles);
            if (source) {
                try {
                    feature.set?.('_sourcePresentation', source, true);
                } catch { /* 只读要素忽略 */ }
            }
        }
        return { styles, source: source || {} };
    }

    /** 按属性与状态解析；Feature revision用于使几何/字段更新后的编译缓存失效。 */
    function resolveFeature(feature: any, item: any, document: StyleDocument) {
        const original = sourceFor(feature, item);
        const state = (feature.get?.('_portrayalState') || 'normal') as VisualState;
        const resolved = resolvePresentation(document, { properties: feature.getProperties?.() || {},
            featureId: getFeatureIdFromFeature(feature), state, sourceSymbol: original.source.symbol, sourceLabel: original.source.label });
        return { ...original, resolved, state };
    }

    /** 来源只有preserve才独占优先；merge显式覆盖生效，高级绘制几何部件保留。 */
    const buildGeometryStyle = (item: any) => {
        const document = readDocument(item);
        trackSourceChanges(item);
        const cache = new WeakMap<object, { revision: number; styles: Style[] }>();
        return (feature: any) => {
            const revision = (feature.getRevision?.() ?? 0) + (item._portrayalFeatureRevisions?.get(feature) ?? 0);
            const cached = cache.get(feature);
            if (cached && cached.revision === revision) return cached.styles;
            const { styles, resolved, state } = resolveFeature(feature, item, document);
            let compiled: Style[];
            const featureOverride = document.featureOverrides[getFeatureIdFromFeature(feature)];
            if (isArrowTool(feature.get?.('drawType'))) {
                // 箭头头部/渐宽轮廓是几何语义，replace 仅替换外观；每次几何变更从现坐标重建。
                const symbol = resolved.symbol;
                const arrow = createDrawingStyleFromParams(feature.get('drawType'), {
                    ...feature.get('styleParams'),
                    fillColor: symbol.fillColor, fillOpacity: symbol.fillOpacity,
                    strokeColor: symbol.strokeColor, strokeOpacity: symbol.strokeOpacity, strokeWidth: symbol.strokeWidth,
                    strokeDashType: symbol.lineDash === 'solid' ? 'solid' : 'dashed',
                }, feature);
                compiled = arrow ? withoutText(arrow) : compileOlGeometry(resolved);
            } else if (styles && document.sourcePolicy === 'preserve' && !featureOverride?.symbol) {
                compiled = withoutText(styles);
                if (state !== 'normal') compiled.push(...compileOlGeometry(resolved).map((style) => { style.setFill(null); return style; }));
            } else {
                compiled = compileOlGeometry(resolved);
                if (styles && isDrawingStyledFeature(feature) && document.sourcePolicy === 'merge') {
                    const replacement = compiled.at(-1)!;
                    const updateFill = Object.hasOwn(document.symbolOverrides, 'fillColor')
                        || Object.hasOwn(document.symbolOverrides, 'fillOpacity')
                        || document.preset.id.startsWith('template:');
                    compiled = withoutText(styles).map((style) => {
                        if (style.getStroke()) style.setStroke(replacement.getStroke()?.clone() || null);
                        if (style.getFill() && updateFill) style.setFill(replacement.getFill()?.clone() || null);
                        return style;
                    });
                }
            }
            if (state !== 'normal') {
                // 置顶选中/悬停要素整组 Style（保持底衬 < 主填充 < 高亮描边的内部叠序），防止被同层后画要素遮挡
                const baseZ = state === 'selected' ? SELECTED_FEATURE_Z_INDEX : HOVER_FEATURE_Z_INDEX;
                compiled.forEach((style, index) => {
                    style.setZIndex(baseZ + index);
                });
            }
            cache.set(feature, { revision: (feature.getRevision?.() ?? 0) + (item._portrayalFeatureRevisions?.get(feature) ?? 0), styles: compiled });
            return compiled;
        };
    };

    /** 只为当前视口候选分配预算，避免视口外要素消耗全部标签名额。 */
    function visibleCandidateIds(item: any, maximum: number): Set<string> | null {
        const map = item._portrayalMap;
        const source = item._labelAnchorSource || item.layer?.getSource?.();
        if (!source || maximum <= 0) return new Set();
        const view = map?.getView?.();
        const key = `${view?.getRevision?.()}:${source.getRevision?.()}:${maximum}`;
        if (item._labelBudgetKey === key) return item._labelBudgetIds;
        const extent = map?.getSize?.() && view?.calculateExtent(map.getSize());
        const features = extent ? source.getFeaturesInExtent(extent) : source.getFeatures();
        // 默认全部 priority=0 时无需 O(n log n) 全量排序与逐项 localeCompare，直接按要素顺序取预算名额。
        if (features.some((feature: any) => Number(feature.get?.('_labelPriority') || 0) !== 0)) {
            features.sort((first: any, second: any) => Number(second.get?.('_labelPriority') || 0) - Number(first.get?.('_labelPriority') || 0)
                || getFeatureIdFromFeature(first).localeCompare(getFeatureIdFromFeature(second)));
        }
        const selected = features.length > maximum ? features.slice(0, maximum) : features;
        item._labelBudgetKey = key;
        item._labelBudgetIds = new Set<string>(selected.map(getFeatureIdFromFeature));
        return item._labelBudgetIds;
    }

    /** 标签显隐独立于高亮；缓存键包含完整文字样式，且限制缓存容量。 */
    const buildLabelOnlyStyle = (item: any) => {
        const document = readDocument(item);
        // 明确关闭且无规则/要素开启时无需在每帧逐对象解析文字。
        if (document.label.enabled === false && !mayHaveVisibleLabels(document)) return () => undefined;
        const cache = new Map<string, Style>();
        const nativeCache = new WeakMap<object, { revision: number; text: string; style: Style }>();
        const featureLabelCache = new WeakMap<
            object,
            { revision: number; resolution: number; viewRev: number; sourceRev: number; name: string; style: Style | undefined }
        >();
        const metadataLabelAttributes = typeof item.metadata?.labelField === 'string' && item.metadata.labelField
            ? true : null;
        const layerMaxLabels = resolvePresentation(document).label.maxLabels;
        // 规则/要素覆盖可改变 maxLabels，此时不能先用图层级预算粗筛，否则会误拒高预算要素。
        const hasLabelOverrides = document.renderer.type !== 'single'
            || Object.keys(document.featureOverrides || {}).length > 0;
        return (feature: any, resolution = 0) => {
            if (item.visible === false) return undefined;
            const featureId = getFeatureIdFromFeature(feature);
            const revision = (feature.getRevision?.() ?? 0) + (item._portrayalFeatureRevisions?.get(feature) ?? 0);
            const viewRev = item._portrayalMap?.getView?.()?.getRevision?.() ?? 0;
            const sourceRev = (item._labelAnchorSource || item.layer?.getSource?.())?.getRevision?.() ?? 0;
            const layerName = String(item.name || '');
            const cachedFeatureStyle = featureLabelCache.get(feature);
            if (
                cachedFeatureStyle &&
                cachedFeatureStyle.revision === revision &&
                cachedFeatureStyle.resolution === resolution &&
                cachedFeatureStyle.viewRev === viewRev &&
                cachedFeatureStyle.sourceRev === sourceRev &&
                cachedFeatureStyle.name === layerName
            ) {
                return cachedFeatureStyle.style;
            }
            const remember = (style: Style | undefined) => {
                featureLabelCache.set(feature, { revision, resolution, viewRev, sourceRev, name: layerName, style });
                return style;
            };
            // 先用图层级预算粗筛，避免大量视口外/超预算要素逐条走完整 resolvePresentation。
            if (!hasLabelOverrides) {
                const coarse = visibleCandidateIds(item, layerMaxLabels);
                if (coarse && !coarse.has(featureId)) return remember(undefined);
            }
            const { resolved, styles } = resolveFeature(feature, item, document);
            const label = resolved.label;
            if (!label.enabled || resolution < label.minResolution || resolution > label.maxResolution) return remember(undefined);
            if (hasLabelOverrides || label.maxLabels !== layerMaxLabels) {
                const candidates = visibleCandidateIds(item, label.maxLabels);
                if (candidates && !candidates.has(featureId)) return remember(undefined);
            }
            const effective = !label.field && item.metadata?.labelField ? { ...label, field: item.metadata.labelField } : label;
            const hasLabelAttributes = metadataLabelAttributes ?? layerHasLabelAttributes(item);
            const labelProps =
                effective.field && !effective.expression
                    ? { [effective.field]: feature.get?.(effective.field) }
                    : feature.getProperties?.() || {};
            const text = getLabelText(effective, labelProps, String(item.name || ''), {
                hasLabelAttributes,
            });
            if (!text) return remember(undefined);
            if (styles && feature.get?.('_kmlSource') && document.sourcePolicy === 'preserve') {
                const native = nativeCache.get(feature);
                if (native && native.revision === revision && native.text === text) return remember(native.style);
                const featureLabel = document.featureOverrides[getFeatureIdFromFeature(feature)]?.label;
                const style = nativeKmlLabel(styles, effective, text, { ...document.label, ...featureLabel });
                nativeCache.set(feature, { revision, text, style });
                return remember(style);
            }
            const key = `${text}\u001f${effective.fontFamily}\u001f${effective.fontSize}\u001f${effective.fontWeight}\u001f${effective.color}\u001f${effective.haloColor}\u001f${effective.haloWidth}\u001f${effective.backgroundEnabled ? 1 : 0}\u001f${effective.backgroundColor}\u001f${effective.borderColor ?? ''}\u001f${effective.borderWidth ?? ''}\u001f${effective.borderRadius ?? ''}\u001f${effective.padding}\u001f${effective.paddingX ?? ''}\u001f${effective.paddingY ?? ''}\u001f${effective.offsetX}\u001f${effective.offsetY}\u001f${effective.placement}\u001f${effective.repeat}\u001f${effective.maxLength}\u001f${effective.declutter ? 1 : 0}`;
            if (cache.has(key)) return remember(cache.get(key));
            const style = compileOlLabelAuto(effective, text);
            if (cache.size >= 2048) cache.delete(cache.keys().next().value!);
            cache.set(key, style);
            return remember(style);
        };
    };

    /** 无独立文字层的旧矢量兼容路径，仍共用几何和文本解析。 */
    const buildManagedLayerStyle = (item: any) => {
        const geometry = buildGeometryStyle(item);
        const label = buildLabelOnlyStyle(item);
        return (feature: any, resolution: number) => { const text = label(feature, resolution); return [...geometry(feature), ...(text ? [text] : [])]; };
    };

    /** WebGL逐要素规则结果只更新预解析属性，图层alpha由OL原生层应用。 */
    function webglPropertiesFromSymbol(symbol: SymbolSpec): Record<string, string | number> {
        const fill = olColorWithOpacity(symbol.fillColor, symbol.fillOpacity);
        return { portrayal_Fill: fill, portrayal_Stroke: olColorWithOpacity(symbol.strokeColor, symbol.strokeOpacity),
            portrayal_Width: symbol.strokeWidth, portrayal_Radius: symbol.pointRadius, portrayal_PointFill: fill };
    }

    /** 大图层 preserve/merge 来源优先走原生样式快速转换，避免逐要素重建中立 sidecar；有覆盖/状态/replace 时回退统一解析。 */
    function webglPropertyResolver(item: any, document: StyleDocument): (feature: any) => Record<string, string | number> {
        const nativeStyles = item._nativeWebGLStyles as WeakMap<object, Partial<SymbolSpec>> | undefined;
        const baseSymbol = resolvePresentation(document).symbol;
        const hasLayerOverrides = document.renderer.type !== 'single' || Object.keys(document.symbolOverrides || {}).length > 0;
        // replace 策略忽略来源样式；存在 sourceStyles sidecar 时以统一解析（含 sidecar 覆盖）为准。
        const useNativeFastPath = document.sourcePolicy !== 'replace'
            && !hasLayerOverrides
            && !(document.sourceStyles && Object.keys(document.sourceStyles).length > 0);
        const overrides = document.featureOverrides || {};
        return (feature: any) => {
            const native = nativeStyles?.get?.(feature);
            if (native && useNativeFastPath) {
                const featureOverride = overrides[getFeatureIdFromFeature(feature)];
                const state = feature.get?.('_portrayalState') || 'normal';
                if (!featureOverride?.symbol && state === 'normal') {
                    return webglPropertiesFromSymbol({ ...baseSymbol, ...native } as SymbolSpec);
                }
            }
            const { symbol } = resolveFeature(feature, item, document).resolved;
            return webglPropertiesFromSymbol(symbol);
        };
    }

    function webglResolverFor(item: any, document: StyleDocument): (feature: any) => Record<string, string | number> {
        if (item._webglResolverDocument !== document || !item._webglResolver) {
            item._webglResolverDocument = document;
            item._webglResolver = webglPropertyResolver(item, document);
        }
        return item._webglResolver;
    }

    /** 一个owner只持有一组源监听；普通属性变化不会增加Feature revision，因此另记弱版本。 */
    function trackSourceChanges(item: any): void {
        const source = item.layer?.getSource?.();
        if (!source || item._disposePresentationSource) return;
        item._portrayalFeatureRevisions = new WeakMap();
        let updatingWebGL = false;
        const keys = ['changefeature', 'addfeature'].map((type) => source.on(type, (event: any) => {
            if (!event.feature || updatingWebGL) return;
            const versions = item._portrayalFeatureRevisions;
            versions.set(event.feature, (versions.get(event.feature) ?? 0) + 1);
            if (item.layer.get?.('_useWebGL')) {
                const resolver = webglResolverFor(item, readDocument(item));
                updatingWebGL = true;
                try {
                    event.feature.setProperties(resolver(event.feature), true);
                    event.feature.changed?.();
                } finally {
                    updatingWebGL = false;
                }
            }
        }));
        item._disposePresentationSource = () => { keys.forEach((key) => unByKey(key)); item._disposePresentationSource = undefined; item._portrayalFeatureRevisions = undefined; item._webglResolver = undefined; item._webglResolverDocument = undefined; };
    }

    /** 初次GPU编译填充全部属性；显式推进source revision触发WebGL重建绘制指令。 */
    function updateWebGLProperties(item: any, document: StyleDocument): void {
        const source = item.layer.getSource?.();
        const resolveProps = webglResolverFor(item, document);
        for (const feature of source?.getFeatures?.() || []) feature.setProperties(resolveProps(feature), true);
        source?.changed?.();
        trackSourceChanges(item);
    }

    /** 应用完整表达；复杂配置切回Canvas，保留同一source/ID/TOC/顺序及透明度；可只刷新单个要素。 */
    const applyManagedLayerStyle = (item: any, options: { feature?: any } = {}) => {
        if (!item?.layer || !item.layer.setStyle && !item._labelOnlyOverlay) return;
        const document = readDocument(item);
        item.presentation = document;
        item._readDocumentRaw = document;
        item._readDocumentValue = document;
        item.styleConfig = normalizeStyleConfig(document);
        item._labelBudgetKey = null;
        if (Object.hasOwn(document.label, 'enabled')) item.labelVisible = document.label.enabled;
        const resolved = resolvePresentation(document);
        if (!item._labelOnlyOverlay && item.layer.get?.('_useWebGL') && requiresOlCanvas(document)) {
            const old = item.layer;
            const replacement = new VectorLayer({ source: old.getSource(), properties: { ...old.getProperties(), _useWebGL: false },
                zIndex: old.getZIndex(), opacity: old.getOpacity(), visible: old.getVisible() });
            item._portrayalMap?.removeLayer(old);
            item._portrayalMap?.addLayer(replacement);
            item.layer = replacement;
            item._webglStyleKey = undefined;
            old.dispose?.();
        }
        if (item._labelOnlyOverlay) item._updateLabelAnchor?.();
        else if (item.layer.get?.('_useWebGL')) {
            const key = JSON.stringify([document.preset, document.sourcePolicy, document.renderer, document.symbolOverrides, document.featureOverrides]);
            if (options.feature && item._webglStyleKey === key) {
                // 悬停/选中只更新受影响要素，避免大图层每次状态变化都全量遍历属性。
                const resolver = webglResolverFor(item, document);
                options.feature.setProperties(resolver(options.feature), true);
                options.feature.changed?.();
            } else if (item._webglStyleKey !== key) {
                updateWebGLProperties(item, document);
                item._webglStyleKey = key;
                item.layer.setStyle(compileOlWebGLStyle());
            }
        } else item.layer.setStyle(item.labelLayer ? buildGeometryStyle(item) : buildManagedLayerStyle(item));
        if (item.labelLayer) {
            item.labelLayer.setDeclutter(resolved.label.declutter ? 'portrayal-labels' : false);
            item.labelLayer.setStyle(buildLabelOnlyStyle(item));
            const anyLabel = mayHaveVisibleLabels(document);
            item.labelLayer.setVisible(item.visible !== false && anyLabel);
        }
    };

    /** 配置/几何恢复时显式重建缓存。 */
    const forceRebuildStyle = (item: any) => { if (item) { item.labelStyleCache = new Map(); applyManagedLayerStyle(item); } };
    return { normalizeStyleConfig, createStyleFromConfig, mergeStyleConfig, buildManagedLayerStyle, buildGeometryStyle,
        buildLabelOnlyStyle, applyManagedLayerStyle, forceRebuildStyle };
}
