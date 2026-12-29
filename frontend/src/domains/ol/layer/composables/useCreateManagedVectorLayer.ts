import { rollbackOlImportLayer } from '@ol/data-import/importTransaction';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { Z_BAND } from '../zIndexBands';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import { registerManagedVectorQuerySource } from './useManagedLayerRegistry';
import { createImportPresentation, createStyleDocument, mergePresentation, resolvePresentation } from '@common/portrayal';
import { compileOlWebGLStyle, extractOlSourcePresentation, nativeOlStylesToSymbol } from '@ol/services/portrayal/olPresentationCompiler';
import { bindOlPresentation } from '@ol/services/portrayal/olPresentationBinding';
import { createManagedLayerStyleFeature, requiresOlCanvas } from '../style/useManagedLayerStyle';

// GPU 渲染阈值：要素量达到该值且样式可等价表达时，几何改由 OL WebGL 通道批量绘制，
// 避免 Canvas 逐要素 CPU 样式求值与栅格化（大疆限飞区 4207 面/限行区域 1065 要素）。
const WEBGL_RENDER_THRESHOLD = 1000;

/**
 * [Phase 19]: Managed Vector Layer Creation Composable
 *
 * 提取创建托管矢量图层的生命周期逻辑
 * 职责：图层创建、要素规范化、样式应用、数据登记
 *
 * 架构说明：
 * - 数据层：DataManager 管理所有数据（GeoJSON），支持导出/查询
 * - 渲染层：OL VectorLayer/WebGLVectorLayer 负责可视化
 * - TOC 管理：基于 DataManager，不依赖渲染方式
 *
 * @param {Object} config - Configuration object
 * @param {Ref} config.mapInstanceRef - Map instance reference
 * @param {Array} config.userDataLayers - User data layers registry
 * @param {Object} config.styleHelpers - Style processing functions
 * @param {Object} config.featureHelpers - Feature serialization functions
 * @param {Object} config.metadataHelpers - Metadata normalization functions
 * @param {Object} config.registryHelpers - Layer registry functions
 * @param {Object} config.styleTemplates - Predefined style templates
 * @param {Object} [config.dataManager] - DataManager instance (optional, for data/render separation)
 * @returns {Object} Contains createManagedVectorLayer function
 */
export function useCreateManagedVectorLayer({
    mapInstanceRef,
    userDataLayers,
    styleHelpers,
    featureHelpers,
    metadataHelpers,
    registryHelpers,
    dataManager = null, // 可选的 DataManager 实例
}: Record<string, any>) {
    const {
        normalizeStyleConfig,
        buildManagedLayerStyle,
        buildGeometryStyle,
        buildLabelOnlyStyle,
    } = styleHelpers;
    // 防御：调用方未注入拆分样式时，回落单层样式，避免导入数据整批失败
    const geometryStyleBuilder = typeof buildGeometryStyle === 'function'
        ? buildGeometryStyle
        : buildManagedLayerStyle;
    const labelStyleBuilder = typeof buildLabelOnlyStyle === 'function'
        ? buildLabelOnlyStyle
        : ((): ((...args: any[]) => undefined) => () => undefined);

    const { serializeManagedFeatures, ensureFeatureId } = featureHelpers;

    const { normalizeLayerMetadata } = metadataHelpers;

    const {
        createManagedLayerId,
        emitUserLayersChange,
        emitGraphicsOverview,
        refreshUserLayerZIndex,
    } = registryHelpers;

    /**
     * 创建并登记托管矢量图层
     *
     * [流程]:
     * 1. 验证 map 实例和要素数据
     * 2. 规范化样式配置和元数据
     * 3. 创建 VectorLayer 和 VectorSource（大数据量自动使用 WebGL）
     * 4. 序列化要素并注册 ID
     * 5. 将图层添加到地图
     * 6. 创建层数据记录并登记到 userDataLayers
     * 7. 刷新 zIndex 索引
     * 8. 触发外部事件同步（UI 面板）
     * 9. 可选执行 fitView 操作
     *
     * @param {Object} params - Layer creation parameters
     * @param {string} params.name - Layer display name
     * @param {string} params.type - Layer type (e.g., 'shape', 'route')
     * @param {string} params.sourceType - Data source type
     * @param {Array} params.features - OL Feature array
     * @param {Object} params.styleConfig - Style configuration
     * @param {boolean} [params.autoLabel=true] - Whether to enable label capability (menu toggle availability)
     * @param {boolean} [params.labelVisible=false] - Label initial visibility (default off, manual open)
     * @param {Object} params.metadata - Layer metadata
     * @param {boolean} params.fitView - Whether to fit map view to layer extent
     * @returns {Promise<string|null>} Layer ID if created, null if creation failed
     */
    async function createManagedVectorLayer({
        name,
        type,
        sourceType,
        features,
        styleConfig,
        labelVisible,
        metadata = null,
        fitView = false,
        importContext,
    }: Record<string, any>) {
        if (!mapInstanceRef.value || !features?.length) return null;

        // 1. 规范化样式配置
        const isFileImport = sourceType === 'upload' || sourceType === 'shared';
        const baseDocument = styleConfig?.presentation ? createStyleDocument(styleConfig.presentation)
            : isFileImport ? createImportPresentation(String(type || ''), String(name || ''))
                : createStyleDocument(styleConfig, sourceType === 'draw' ? 'draw' : 'default');
        const normalizedStyle = normalizeStyleConfig(baseDocument);
        // 标注能力（autoLabel）与初始可见（labelVisible）解耦：
        // 默认能力开（保证 TOC 菜单可手动打开）、默认不可见（首屏无压盖）。
        // 大批量 KML/KMZ 若沿用来源标签会在导入时逐要素生成标签（如 4000+ 限飞区面），
        // 统一默认关闭：仅显式 labelVisible / 表达文档明确开启时可见，由用户在 TOC 按需开启。
        const isKml = /^(kml|kmz)$/i.test(String(type));
        const rawPresentation = typeof labelVisible === 'boolean'
            ? mergePresentation(baseDocument, { label: { enabled: labelVisible } })
            : baseDocument;
        if (!styleConfig?.presentation && isKml) rawPresentation.sourcePolicy = 'preserve';
        const presentation = isKml && rawPresentation.label.enabled === undefined
            ? mergePresentation(rawPresentation, { label: { enabled: false } })
            : rawPresentation;
        const initialLabelVisible = resolvePresentation(presentation).label.enabled;

        // 2. 规范化元数据
        const normalizedMetadata = normalizeLayerMetadata(metadata, features);

        // 3. 构建样式应用函数
        const managedLayerState = {
            name,
            autoLabel: true,
            labelVisible: initialLabelVisible,
            metadata: normalizedMetadata,
            styleConfig: normalizedStyle,
            labelStyleCache: new globalThis.Map(),
            /** 逐要素原始样式备份（WeakMap：Feature → Style） */
            originalFeatureStyles: null as WeakMap<any, any> | null,
            /** 大图层 GPU 通道逐要素符号字段（WebGL 分支在备份循环写入） */
            nativeWebGLStyles: null as WeakMap<object, Record<string, any>> | null,
            presentation,
            _portrayalMap: mapInstanceRef.value,
            _disposeImportResources: () => { if (dataManagerId) dataManager?.removeLayer?.(dataManagerId); },
        };

        const id = createManagedLayerId();
        features.forEach((feature: any, index: number) => ensureFeatureId(feature, name, index));

        // 4. 备份 feature 级样式 → 再 setStyle(null)
        //    OL：feature 有具体 Style 时会**绕过** layer style，导致标注层永不绘制。
        //    仅备份进 WeakMap（随要素 GC 自动释放；不再写入未消费的 FeatureStyleStore 避免泄漏）。
        //    大批量图层不再逐要素提取中立 sidecar（曾拖慢 4207 限飞区面导入），
        //    改为一次性转换 WebGL flat 字段；未覆盖的 sidecar 留待视口首次编译/导出时按需提取。
        const candidateWebGL = features.length >= WEBGL_RENDER_THRESHOLD;
        const nativeWebGLStyles = new WeakMap<object, Record<string, any>>();
        let nativeWebGLSupported = candidateWebGL;
        const originalFeatureStyles = new WeakMap();
        try {
            features.forEach((f: any) => {
                const native = f.getStyle?.() ?? null;
                const s = typeof native === 'function' ? native(f, mapInstanceRef.value.getView()?.getResolution() || 1) : native;
                if (s && !(Array.isArray(s) && s.length === 0) && typeof s !== 'function') {
                    originalFeatureStyles.set(f, s);
                    if (candidateWebGL) {
                        const flat = nativeOlStylesToSymbol(s, f.getGeometry?.()?.getType?.());
                        if (flat === null) nativeWebGLSupported = false;
                        else nativeWebGLStyles.set(f, flat);
                        if (isKml) f.set?.('_kmlSource', true, true);
                    } else if (!f.get?.('_sourcePresentation')) {
                        f.set?.('_sourcePresentation', extractOlSourcePresentation(s), true);
                        if (isKml) f.set?.('_kmlSource', true, true);
                    }
                }
                try {
                    f.setStyle(null);
                } catch {
                    /* ignore */
                }
            });
        } catch (error) {
            console.warn('[useCreateManagedVectorLayer] backup/clear feature styles failed:', error);
            features.forEach((f: any) => {
                try {
                    f.setStyle(null);
                } catch {
                    /* ignore */
                }
            });
        }

        managedLayerState.originalFeatureStyles = originalFeatureStyles;
        managedLayerState.nativeWebGLStyles = nativeWebGLStyles;
        if (!candidateWebGL) {
            managedLayerState.presentation.sourceStyles = { ...Object.fromEntries(features
                .filter((feature: any) => feature.get?.('_sourcePresentation'))
                .map((feature: any) => [getFeatureIdFromFeature(feature), feature.get('_sourcePresentation')])), ...managedLayerState.presentation.sourceStyles };
        }
        // 5. 创建双层：几何层（DATA）+ 标注层（DATA_LABEL）——层序：注记瓦片 < 数据几何 < 数据标注
        // 绘制顺序：OL VectorSource 迭代是 RBush 空间序（getFeatures 注明 random order），
        // 数组顺序对 Canvas 渲染无效；KML 导入会在要素上写 _drawRank（对象自有属性，
        // 不进 getProperties），此处经 renderOrder 生效（序号小先画垫底）。无序号图层
        // 保持 undefined，走默认 RBush 顺序（现状不变）。
        const rankOf = (feature: any) => {
            const rank = feature?._drawRank;
            return typeof rank === 'number' && Number.isFinite(rank)
                ? rank
                : Number.MAX_SAFE_INTEGER;
        };
        const drawRankComparator =
            features.some((feature: any) => Number.isFinite(feature?._drawRank))
                ? (first: any, second: any) => rankOf(first) - rankOf(second)
                : undefined;
        if (drawRankComparator) {
            console.warn(
                `[图层创建] "${name}" 已启用绘制顺序（${features.length} 个要素，序号小先画）`,
            );
        }
        const useWebGL = candidateWebGL && nativeWebGLSupported
            && !requiresOlCanvas(managedLayerState.presentation)
            && !drawRankComparator
            && !features.some((feature: any) => feature.get?.('drawType'));
        let layer;

        if (useWebGL) {
            const { default: WebGLVectorLayer } = await import('ol/layer/WebGLVector');
            // WebGL仅绘制几何；文字仍由共用source的Canvas伴随层负责。
            layer = new WebGLVectorLayer({
                source: new VectorSource({ features }),
                zIndex: Z_BAND.DATA,
                style: compileOlWebGLStyle(),
                properties: { name, _useWebGL: true },
            });
        } else {
            const sharedSource = new VectorSource({ features });
            layer = new VectorLayer({
                source: sharedSource,
                zIndex: Z_BAND.DATA,
                // 几何层：还原备份的 KML 样式（去 Text）
                style: geometryStyleBuilder(managedLayerState),
                properties: { name },
                ...(drawRankComparator ? { renderOrder: drawRankComparator } : null),
            });
        }
        const labelLayer = new VectorLayer({ source: layer.getSource() || undefined, zIndex: Z_BAND.DATA_LABEL,
            declutter: 'portrayal-labels', style: labelStyleBuilder(managedLayerState),
            properties: { name: `${name} · 标注`, isLabelLayer: true },
            ...(drawRankComparator ? { renderOrder: drawRankComparator } : {}) });

        // 6. 惰性序列化：不在导入期全量深克隆要素与坐标，仅在打开属性表/导出等消费点按需物化
        const sharedLayerSource = layer.getSource();
        let cachedSourceRev = -1;
        let cachedRecordRev = -1;
        let cachedLayerName = '';
        let cachedSerializedFeatures: any[] | null = null;
        const resolveFeatures = (): any[] => {
            if (Array.isArray(record?.features)) return record.features;
            const sourceRev = Number(sharedLayerSource?.getRevision?.() ?? 0);
            const recordRev = Number(record?.revision ?? 0);
            const currentName = String(record?.name ?? name);
            if (
                cachedSerializedFeatures &&
                cachedSourceRev === sourceRev &&
                cachedRecordRev === recordRev &&
                cachedLayerName === currentName
            ) {
                return cachedSerializedFeatures;
            }
            const currentFeatures = sharedLayerSource?.getFeatures?.() || [];
            cachedSerializedFeatures = serializeManagedFeatures(currentFeatures, currentName);
            cachedSourceRev = sourceRev;
            cachedRecordRev = recordRev;
            cachedLayerName = currentName;
            return cachedSerializedFeatures!;
        };

        // 7. 将图层添加到地图
        layer.set?.('managedLayerId', id);
        layer.set?.('sourceType', sourceType);
        const ownerMap = mapInstanceRef.value;
        let record: any;
        let dataManagerId: any = null;
        importContext?.defer(() => rollbackOlImportLayer(ownerMap, userDataLayers, id, [layer, labelLayer]));
        importContext?.assertCurrent();
        try {
        ownerMap.addLayer(layer);
        if (labelLayer) {
            labelLayer.set?.('managedLayerId', id);
            labelLayer.set?.('sourceType', sourceType);
            labelLayer.setVisible?.(initialLabelVisible);
            mapInstanceRef.value.addLayer(labelLayer);
        }

        // 同时更新 DataManager（数据与渲染分离架构）
        if (dataManager) {
            dataManagerId = dataManager.addLayer({
                name,
                type,
                sourceType,
                features,
                metadata: normalizedMetadata,
            });
        }

        record = {
            id,
            name,
            type,
            sourceType,
            order: userDataLayers.length,
            visible: true,
            opacity: 1,
            featureCount: features.length,
            features: null as any[] | null,
            revision: 0,
            resolveFeatures,
            autoLabel: managedLayerState.autoLabel,
            labelVisible: initialLabelVisible,
            metadata: normalizedMetadata,
            styleConfig: normalizedStyle,
            labelStyleCache: managedLayerState.labelStyleCache,
            /** feature → 导入时备份的原 Style（几何层还原 KML 样式用） */
            originalFeatureStyles,
            /** 大图层 GPU 通道：feature → 原生样式转换出的中立符号字段 */
            _nativeWebGLStyles: managedLayerState.nativeWebGLStyles,
            layer,
            /** 数据标注层（DATA_LABEL 带），Canvas/WebGL均共享同一个source。 */
            labelLayer,
            dataManagerId,
            presentation: managedLayerState.presentation,
            _portrayalMap: mapInstanceRef.value,
            _disposeImportResources: () => { if (dataManagerId) dataManager?.removeLayer?.(dataManagerId); },
        };
        userDataLayers.push(record);
        const applyPresentation = createManagedLayerStyleFeature().applyManagedLayerStyle;
        applyPresentation(record);
        bindOlPresentation(record, () => userDataLayers.includes(record), applyPresentation, emitUserLayersChange);

        // 8. 注册查询能力：共享资源/上传/绘制矢量图层全部走这条建档路径
        registerManagedVectorQuerySource({ id, name, layer, labelLayer, getName: () => record.name });

        // 9. 触发层索引刷新和外部事件
        refreshUserLayerZIndex();
        emitUserLayersChange();
        emitGraphicsOverview();

        // 9. 可选执行视图适配
        try {
        if (fitView && mapInstanceRef.value) {
            const source = layer.getSource();
            const view = mapInstanceRef.value.getView?.();
            if (source && view) {
                view.fit(source.getExtent(), {
                    padding: [50, 50, 50, 50],
                    duration: 1000,
                });
            }
        }

        } catch (viewError) { importContext?.warning(viewError); }
        return id;
        } catch (error) {
            try {
                rollbackOlImportLayer(ownerMap, userDataLayers, id, [layer, labelLayer]);
                if (!record && dataManagerId) dataManager?.removeLayer?.(dataManagerId);
                refreshUserLayerZIndex();
                emitUserLayersChange();
                emitGraphicsOverview();
            } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], '图层注册失败，回滚发生异常', { cause: cleanupError });
            }
            throw error;
        }
    }

    return {
        createManagedVectorLayer,
    };
}
