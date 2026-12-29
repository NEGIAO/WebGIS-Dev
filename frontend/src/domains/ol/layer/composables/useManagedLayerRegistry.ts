import { markRaw } from 'vue';
import { rollbackOlImportLayer } from '@ol/data-import/importTransaction';
import { toLonLat } from 'ol/proj';
import VectorLayer from 'ol/layer/Vector';
import { createStyleDocument } from '@common/portrayal';
import { bindOlPresentation } from '@ol/services/portrayal/olPresentationBinding';
import { extractOlSourcePresentation } from '@ol/services/portrayal/olPresentationCompiler';
import { createManagedLayerStyleFeature } from '../style/useManagedLayerStyle';
import { createOlLayerLabelOverlay } from '@ol/services/portrayal/olLayerLabelOverlay';
import { Z_BAND } from '../zIndexBands';
import { normalizeHtmlAttributes } from '@common/attribute/useLayerMetadataNormalization';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import {
    buildQueryEnvelope,
    registerQuerySource,
    type QueryField,
    type QueryResultEnvelope,
    type QuerySourceRegistration,
} from '@common/data-protocol/querySource';

/**
 * 矢量图层查询解析：优先用要素业务属性，无属性时用要素 ID/图层名/坐标兜底
 * @param source 注册项（提供 id/name/kind）
 * @param ctx 点击上下文
 * @param layerId TOC 图层 id
 * @param name 图层名
 * @returns 查询信封
 */
function resolveVectorQuery(
    source: QuerySourceRegistration,
    ctx: { feature?: any; layer?: any; coordinate?: [number, number] },
    layerId: string,
    name: string,
): QueryResultEnvelope | null {
    const feature = ctx.feature;
    if (!feature) return null;
    const { geometry: _geometry, style: _style, ...props } = feature.getProperties();
    const normalized = normalizeHtmlAttributes(
        Object.fromEntries(Object.entries(props).filter(([key]) => !key.startsWith('_') && !key.startsWith('$') && !key.startsWith('portrayal_'))),
    ) as Record<string, any>;
    const fields: QueryField[] = Object.entries(normalized)
        .filter(([key, value]) => key !== 'tileGridInfo' && value !== null && value !== undefined && value !== '')
        .map(([key, value]): QueryField => ({
            key,
            label: key,
            value,
            kind: typeof value === 'string' && /^https?:\/\//.test(value) ? ('url' as const) : ('text' as const),
        }));
    if (!fields.length) {
        const featureId = getFeatureIdFromFeature(feature) || feature.getId?.() || '—';
        fields.push({ key: '要素ID', label: '要素ID', value: String(featureId), kind: 'text' });
        fields.push({ key: '图层名称', label: '图层名称', value: name, kind: 'text' });
        if (ctx.coordinate?.every(Number.isFinite)) {
            const [lon, lat] = toLonLat(ctx.coordinate);
            fields.push({ key: '经度', label: '经度', value: Number(lon.toFixed(6)), kind: 'coordinate' });
            fields.push({ key: '纬度', label: '纬度', value: Number(lat.toFixed(6)), kind: 'coordinate' });
        }
    }
    return buildQueryEnvelope(source, fields, {
        meta: { layerId, featureId: getFeatureIdFromFeature(feature) },
    });
}

/**
 * 栅格图层查询解析：调注册期持有的 sampler 取波段值
 * @param source 注册项
 * @param ctx 点击上下文
 * @param layerId TOC 图层 id
 * @param name 图层名
 * @param metadata 图层元数据（含 rasterSampler）
 * @returns 查询信封
 */
async function resolveRasterQuery(
    source: QuerySourceRegistration,
    ctx: { coordinate?: [number, number]; projection?: any },
    layerId: string,
    name: string,
    metadata: Record<string, any> | null,
): Promise<QueryResultEnvelope | null> {
    const sampler = metadata?.rasterSampler;
    if (!sampler || !ctx.coordinate?.every(Number.isFinite)) return null;
    try {
        const sampled = await sampler(ctx.coordinate, ctx.projection);
        if (!sampled || sampled.allNoData) return null;
        const [lon, lat] = toLonLat(ctx.coordinate);
        const fields = [
            { key: '图层名称', label: '图层名称', value: name, kind: 'text' as const },
            { key: '图层类型', label: '图层类型', value: '栅格', kind: 'text' as const },
            { key: '像元列行', label: '像元列行', value: `${sampled.pixel?.[0]}, ${sampled.pixel?.[1]}`, kind: 'text' as const },
            { key: '经度', label: '点击经度', value: Number(lon.toFixed(6)), kind: 'coordinate' as const },
            { key: '纬度', label: '点击纬度', value: Number(lat.toFixed(6)), kind: 'coordinate' as const },
            ...(sampled.values || []).map((value: any, index: number) => ({
                key: `波段${index + 1}`,
                label: `波段${index + 1}`,
                value: Number.isFinite(value) ? Number(value.toFixed(6)) : String(value),
                kind: 'number' as const,
            })),
        ];
        return buildQueryEnvelope(source, fields, { meta: { layerId } });
    } catch (error) {
        console.warn('[QuerySource] 栅格采样失败：', layerId, error);
        return null;
    }
}

/**
 * 注册用户矢量图层的查询源（供两条建档路径共用）：
 * - addManagedLayerRecord：栅格/路线等
 * - createManagedVectorLayer：共享资源/上传/绘制的普通矢量图层
 *
 * @param options 图层身份与渲染句柄
 */
const managedVectorQueryDescriptors = new Map<string, QuerySourceRegistration>();

/** 更新已注册矢量查询源的显示名称（重命名时同步，避免来源标签滞后） */
export function updateManagedVectorQuerySourceName(id: string, name: string): void {
    const key = String(id || '').trim();
    const nextName = String(name || '').trim();
    if (!key || !nextName) return;
    const descriptor = managedVectorQueryDescriptors.get(key);
    if (descriptor) descriptor.name = nextName;
}

/** 清理已卸载图层的矢量查询源描述缓存 */
export function clearManagedVectorQueryDescriptor(id: string): void {
    const key = String(id || '').trim();
    if (key) managedVectorQueryDescriptors.delete(key);
}

export function registerManagedVectorQuerySource({
    id,
    name,
    layer,
    labelLayer = null,
    getName,
}: {
    id: string;
    name: string;
    layer: any;
    labelLayer?: any;
    getName?: () => string;
}): void {
    const descriptor: QuerySourceRegistration = {
        id,
        nodeId: id,
        kind: 'vector',
        engine: 'ol',
        name,
        queryable: true,
        matcher: (ctx) => ctx.nodeId === id
            || ctx.layer === layer
            || ctx.layer === labelLayer
            || ctx.layer?.get?.('managedLayerId') === id
            || ctx.layer?.getSource?.() === layer?.getSource?.(),
        resolve: () => null,
        capabilities: { attributeTable: true },
    };
    managedVectorQueryDescriptors.set(id, descriptor);
    registerQuerySource({
        ...descriptor,
        resolve: (ctx) => {
            const liveName = String(getName?.() || descriptor.name || name);
            descriptor.name = liveName;
            return resolveVectorQuery(descriptor, ctx as any, id, liveName);
        },
    });
}

export interface ManagedLayerRegistryDeps {
    emit: (event: string, ...args: any[]) => void;
    userDataLayers: any[];
    drawSource: any;
    styleTemplates: Record<string, any>;
    mapInstanceRef?: { value: any };
}

export interface AddManagedLayerRecordOptions {
    name: string;
    type: string;
    sourceType?: string;
    layer: any;
    featureCount?: number;
    features?: any[];
    styleConfig?: any;
    metadata?: Record<string, any> | null;
    standardTocItem?: any;
    disposeResources?: () => void;
}

export function useManagedLayerRegistry({ emit, userDataLayers, drawSource, styleTemplates, mapInstanceRef }: ManagedLayerRegistryDeps) {
    let userLayerSeed = 1;

    /**
     * 图层内容修订戳（layerId → { featuresRef, featureCount, name, revision }）。
     *
     * 契约：所有内容级变更（几何编辑/坐标转换/搜索聚合/路线等）都会整体重新赋值
     * item.features 数组（serializeManagedFeatures 返回新数组），因此在唯一出站漏斗
     * emitUserLayersChange 处比较「features 引用 + featureCount + name」即可单点判定
     * 内容是否变化，变化则 revision 递增。下游（属性表 attrStore 等）据此跳过
     * 未变图层的全量快照重建。
     *
     * 注意：若未来新增"就地修改 feature 属性而不重建数组"的逻辑，必须改为重新赋值
     * features 数组（或在此扩展比较维度），否则修订号不会递增、下游将读到旧数据。
     */
    const layerContentStamps = new Map();
    /** 查询源运行时状态：与注册项共享引用，供点击期按可见性/叠序筛选栅格源 */
    const queryRuntimeStates = new Map<string, { visible: boolean; order: number }>();
    /** 本 composable 创建的查询源描述：重命名时同步 sourceName */
    const queryDescriptors = new Map<string, QuerySourceRegistration>();

    function resolveLayerRevision(item: any) {
        const id = String(item?.id || '');
        if (!id) return 0;
        const featuresRef = Array.isArray(item.features) ? item.features : null;
        const featureCount = Number(item.featureCount) || 0;
        const name = String(item.name || '');
        const explicitRevision = Number(item?.revision) || 0;
        const sourceRevision = Number(item?.layer?.getSource?.()?.getRevision?.() ?? 0);
        const prev = layerContentStamps.get(id);
        if (!prev) {
            layerContentStamps.set(id, {
                featuresRef,
                featureCount,
                name,
                explicitRevision,
                sourceRevision,
                revision: 0,
            });
            return 0;
        }
        if (
            prev.featuresRef !== featuresRef ||
            prev.featureCount !== featureCount ||
            prev.name !== name ||
            prev.explicitRevision !== explicitRevision ||
            prev.sourceRevision !== sourceRevision
        ) {
            prev.featuresRef = featuresRef;
            prev.featureCount = featureCount;
            prev.name = name;
            prev.explicitRevision = explicitRevision;
            prev.sourceRevision = sourceRevision;
            prev.revision += 1;
        }
        return prev.revision;
    }

    /** 清理已移除图层的修订戳，防止 Map 随会话增长 */
    function pruneLayerContentStamps() {
        const liveIds = new Set(userDataLayers.map((item: any) => String(item?.id || '')));
        layerContentStamps.forEach((_value, id) => {
            if (!liveIds.has(id)) layerContentStamps.delete(id);
        });
        queryRuntimeStates.forEach((_value, id) => {
            if (!liveIds.has(id)) queryRuntimeStates.delete(id);
        });
        queryDescriptors.forEach((_value, id) => {
            if (!liveIds.has(id)) queryDescriptors.delete(id);
        });
    }

    function normalizeEmittedStandardTocItem(item: any) {
        const candidate = item?.standardTocItem || item?.metadata?.standardTocItem;
        if (!candidate || typeof candidate !== 'object') return null;

        return {
            ...candidate,
            id: String(item?.id || candidate.id || ''),
            name: String(item?.name || candidate.name || ''),
        };
    }

    function createManagedLayerId() {
        return `layer_${userLayerSeed++}`;
    }

    function emitUserLayersChange() {
        pruneLayerContentStamps();
        // 同步查询源运行时状态：隐藏图层不参与栅格兜底，多源按 TOC 叠序取最上层
        userDataLayers.forEach((item: any) => {
            const key = String(item.id);
            const state = queryRuntimeStates.get(key);
            if (state) {
                state.visible = item.visible !== false;
                state.order = Number(item.order) || 0;
            }
            const descriptor = queryDescriptors.get(key);
            if (descriptor && item.name) descriptor.name = String(item.name);
        });
        emit(
            'user-layers-change',
            userDataLayers.map((item: any) => ({
                standardTocItem: normalizeEmittedStandardTocItem(item),
                id: item.id,
                // 内容修订号：features 引用/数量/名称未变则保持不变，下游可据此跳过重建
                revision: resolveLayerRevision(item),
                name: item.name,
                type: item.type,
                sourceType: item.sourceType || 'upload',
                order: item.order ?? 0,
                visible: item.visible,
                featureCount: item.featureCount,
                features: Array.isArray(item.features) ? item.features : [],
                ...(typeof item.resolveFeatures === 'function'
                    ? { resolveFeatures: markRaw(item.resolveFeatures) }
                    : {}),
                opacity: item.opacity ?? 1,
                autoLabel: item.autoLabel !== false,
                labelVisible: item.labelVisible === true,
                category: item.metadata?.category,
                crs: item.metadata?.crs ? String(item.metadata.crs).toLowerCase() : undefined,
                longitude: Number.isFinite(item.metadata?.longitude)
                    ? item.metadata.longitude
                    : undefined,
                latitude: Number.isFinite(item.metadata?.latitude)
                    ? item.metadata.latitude
                    : undefined,
                styleConfig: item.styleConfig || { ...styleTemplates.eco_forest },
                presentation: item.presentation ? markRaw(item.presentation) : item.presentation,
                metadata: item.metadata ? markRaw(item.metadata) : item.metadata,
            })),
        );
    }

    function emitGraphicsOverview() {
        emit('graphics-overview', {
            drawCount: drawSource.getFeatures().length,
            uploadCount: userDataLayers.filter((item: any) => item?.sourceType === 'upload').length,
            layers: userDataLayers.map((item: any) => ({
                id: item.id,
                name: item.name,
                visible: item.visible,
                featureCount: item.featureCount,
            })),
        });
    }

    /**
     * 刷新全部托管图层的 zIndex（见 @ol/layer/zIndexBands）。
     *
     * TOC 拖拽顺序覆写默认层级（TOC 顶部 = 带内最高 zIndex）：
     * - 几何层 → Z_BAND.DATA + offset
     * - 标注层 → Z_BAND.DATA_LABEL + offset（同序，高于数据几何与注记瓦片）
     */
    function refreshUserLayerZIndex() {
        const total = userDataLayers.length;
        userDataLayers.forEach((item: any, index) => {
            item.order = index;
            const offset = total - 1 - index;
            item.layer?.setZIndex?.(Z_BAND.DATA + offset);
            if (item.labelLayer) {
                item.labelLayer?.setZIndex?.(Z_BAND.DATA_LABEL + offset);
            }
        });
    }

    function addManagedLayerRecord({
        name,
        type,
        sourceType,
        layer,
        featureCount = 1,
        features = [],
        styleConfig = null,
        metadata = null,
        standardTocItem = null,
        disposeResources,
    }: AddManagedLayerRecordOptions) {
        const id = createManagedLayerId();
        layer?.set?.('managedLayerId', id);
        layer?.set?.('sourceType', sourceType);
        // 优先使用顶层参数，回退到 metadata 内嵌的 standardTocItem
        const resolvedStandardTocItem = standardTocItem || metadata?.standardTocItem || null;
        const record: any = {
            id,
            name,
            type,
            sourceType,
            order: userDataLayers.length,
            visible: true,
            opacity: 1,
            featureCount,
            features,
            styleConfig,
            metadata,
            standardTocItem: resolvedStandardTocItem,
            _disposeImportResources: disposeResources,
            layer,
        };
        try {
        userDataLayers.push(record);
        const vectorSource = layer?.getSource?.();
        const isRouteLayer =
            sourceType === 'route' ||
            metadata?.category === 'route' ||
            /_route$/i.test(String(type || ''));
        if (isRouteLayer && !styleConfig?.presentation && mapInstanceRef?.value) {
            // 仅当调用方未提供显式 StyleDocument 时保留原生动态样式；传入 presentation 的路线图层走统一表达管线
            Object.assign(record, {
                presentation: createStyleDocument(styleConfig, 'route'),
                _portrayalMap: mapInstanceRef.value,
                autoLabel: true,
                labelVisible: false,
            });
        } else if (vectorSource?.getFeatures && mapInstanceRef?.value) {
            const originalFeatureStyles = new WeakMap();
            const nativeStyle = layer.getStyleFunction?.();
            for (const feature of vectorSource.getFeatures()) {
                const original = feature.getStyle?.() || nativeStyle?.(feature, mapInstanceRef.value.getView()?.getResolution() || 1);
                if (original && typeof original !== 'function') {
                    originalFeatureStyles.set(feature, original);
                    if (!feature.get('_sourcePresentation')) feature.set('_sourcePresentation', extractOlSourcePresentation(original), true);
                }
                feature.setStyle(null);
            }
            const presentation = createStyleDocument(styleConfig, 'default');
            presentation.sourceStyles = { ...Object.fromEntries(vectorSource.getFeatures()
                .map((feature: any) => [getFeatureIdFromFeature(feature), feature.get('_sourcePresentation') || {}])), ...presentation.sourceStyles };
            if (!styleConfig?.presentation) presentation.sourcePolicy = 'preserve';
            Object.assign(record, { presentation, originalFeatureStyles, _portrayalMap: mapInstanceRef.value, autoLabel: true, labelVisible: false });
            record.labelLayer = new VectorLayer({ source: vectorSource, zIndex: Z_BAND.DATA_LABEL, declutter: 'portrayal-labels',
                properties: { managedLayerId: id, isLabelLayer: true, name: `${name} · 标注` } });
            mapInstanceRef.value.addLayer(record.labelLayer);
            const apply = createManagedLayerStyleFeature().applyManagedLayerStyle;
            apply(record);
            bindOlPresentation(record, () => userDataLayers.includes(record), apply, emitUserLayersChange);
        } else if (mapInstanceRef?.value) {
            Object.assign(record, { presentation: createStyleDocument(styleConfig), autoLabel: true,
                labelVisible: false, _portrayalMap: mapInstanceRef.value });
            createOlLayerLabelOverlay(record, mapInstanceRef.value);
            const apply = createManagedLayerStyleFeature().applyManagedLayerStyle;
            apply(record);
            bindOlPresentation(record, () => userDataLayers.includes(record), apply, emitUserLayersChange);
        }
        refreshUserLayerZIndex();
        emitUserLayersChange();
        emitGraphicsOverview();

        // 注册期声明查询能力：点击期只需按 nodeId/matcher 命中并 resolve
        const isRaster = typeof metadata?.rasterSampler === 'function';
        const runtimeState = { visible: true, order: userDataLayers.length - 1 };
        queryRuntimeStates.set(id, runtimeState);
        const descriptor: QuerySourceRegistration = {
            id: isRaster ? `raster_${id}` : id,
            nodeId: id,
            kind: isRaster ? 'raster' : 'vector',
            engine: 'ol',
            name,
            queryable: true,
            matcher: (ctx) => ctx.nodeId === id
                || ctx.layer?.get?.('managedLayerId') === id
                || ctx.layer?.getSource?.() === layer?.getSource?.(),
            resolve: () => null,
            capabilities: { attributeTable: !isRaster },
            state: runtimeState,
        };
        queryDescriptors.set(id, descriptor);
        const registration: QuerySourceRegistration = {
            ...descriptor,
            // 名称在 resolve 期读取：重命名后 panels 的来源标签与兜底字段同步更新
            resolve: (ctx) => isRaster
                ? resolveRasterQuery(descriptor, ctx as any, id, descriptor.name, metadata)
                : resolveVectorQuery(descriptor, ctx as any, id, descriptor.name),
        };
        registerQuerySource(registration);

        return id;
        } catch (error) {
            try {
                rollbackOlImportLayer(mapInstanceRef?.value, userDataLayers, id, [layer]);
                queryRuntimeStates.delete(id);
                queryDescriptors.delete(id);
                layerContentStamps.delete(id);
                refreshUserLayerZIndex();
                emitUserLayersChange();
                emitGraphicsOverview();
            } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], '图层建档失败，回滚发生异常', { cause: cleanupError });
            }
            throw error;
        }
    }

    return {
        createManagedLayerId,
        emitUserLayersChange,
        emitGraphicsOverview,
        refreshUserLayerZIndex,
        addManagedLayerRecord,
    };
}
