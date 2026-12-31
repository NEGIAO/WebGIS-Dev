/**
 * 功能名称：Cesium 场景适配器、三维属性表与数据源管理 Composable
 * 说    明：统一承载 cesiumLayersStore.registerAdapter 场景句柄回调、loadedDataSources 差量同步、
 *           三维属性表数据集生命周期管理（build/open/drop/focusAttributeFeature）、坐标系重设与 Action Router。
 */
import { ref, toRaw, watch } from 'vue';
import { frameBoundingSphere, frameEntities } from '../camera/blenderFrameCamera';
import { translate as t } from '@common/app/useLocale';
import { ImportPipelineError } from '@common/data-import/pipeline/errors';
import { registerEngineHandlers, unregisterEngineHandlers } from '@common/layer-tree/actions/unifiedActionRouter';
import { useAttrStore } from '@common/attribute/stores/useAttrStore';
import { confirm } from '@common/ui/confirm';
import { nextPaint, withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgress, setLoadingProgressDetail } from '@common/ui/loading';
import { isTerrainReady } from '../terrain/terrainReadiness';
import { createCesiumCrsRedeclareFeature } from '../dataImport/useCesiumCrsRedeclare';
import {
    setRecordOpacity,
    setRecordVisible,
} from '../dataImport/dataSourceDisplay';
import {
    applyVectorExtrusionFieldAsync,
    checkInteractiveExtrusionScale,
    countExtrudablePolygons,
    detectExtrusionFields,
    MAX_EXTRUDE_METERS,
} from '../dataImport/vectorExtrusion';
import { createExtrudedBuildingBatch } from '../dataImport/extrudedBuildingBatch';
import { convertGeoJsonToLayerShapes } from '../dataImport/vectorBatchGeometry';
import { createCesiumPresentationBridge } from '../../services/portrayal/cesiumPresentationBridge';
import { cesiumBusinessEntities, setPolygonOutlineSyncSuspended } from '../../services/portrayal/cesiumEntityCompiler';
import { registerPresentationProjectCodec, findPresentationTarget, getPresentation, resolvePresentation, setFeatureState, type TargetRef, type StyleDocument } from '@common/portrayal';
import { createCesiumProjectCodec } from '../../services/portrayal/cesiumProjectCodec';
import { isViewerAlive } from '../../utils/viewerGuard';
import { registerCesiumTemplateShowcase } from '../../services/portrayal/cesiumTemplateShowcase';
import {
    fitGroundPlacement,
    resetGroundPlacement,
    setGroundOffset,
} from '../terrain/groundPlacementService';
import {
    buildGeoJSONFeatureCollection,
    collectEntityShapes,
    serializeShapes,
    type LayerShape,
} from '../../utils/cesiumLayerSerialization';
import { isCesiumVectorType } from '@cesium-domain/stores/cesiumLayerTypes';
import type { StyledExportFeature } from '@common/layer-tree/actions/styledKmlExport';
import { exportCesiumRasterAsTif } from '../../utils/cesiumRasterExport';
import { copyTextToClipboard, downloadTextFile, sanitizeFileName } from '../../utils/browserIo';
import {
    buildCesiumAttrDataset,
    CESIUM_ATTR_DATASET_PREFIX,
} from '../../layers/toc-adapters/cesiumAttrDataset';

export const PLANAR_SOURCE_ID = 'planar_route_working';
export const ROUTE_FLY_SOURCE_ID = 'route_fly_working';

export interface UseCesiumLayerAdapterDeps {
    getCesium: () => any;
    getViewer: () => any;
    isActive?: () => boolean;
    message: any;
    dataImport: any;
    cesiumLayersStore: any;
    drawMeasureFeature: any;
    routeFeature: any;
    zoomToRemoteService: (serviceId: string) => any;
    getRsvcHandlers: () => {
        setMaterial?: (payload: any) => void;
        setBrightness?: (payload: any) => void;
        reposition?: (payload: any) => void;
        stretchHeight?: (payload: any) => void;
    };
    getDetachCallbacks: () => {
        detachPlanarWorkingSet?: () => void;
        detachRouteFlyWorkingSet?: () => void;
    };
}

/**
 * 贴地成功提示：区分「刚性整体配准」与「逐顶点贴合」。
 * 后者说明数据底部本身平坦、地形崎岖，位移量已由顶点着色器承担，
 * 用户需要看到网格精度与位移区间才能判断是否达到预期。
 * @param result fitGroundPlacement 的结果
 * @param record loadedDataSources 记录
 */
function describeFitSuccess(result: any, record: any) {
    const conform = result?.detail?.conform;
    if (!conform) return t('cesium.terrainFitDone', { name: record?.name ?? '' });
    return t('cesium.terrainFitConform', {
        name: record?.name ?? '',
        spacing: Math.round(Number(conform.spacing) || 0),
        min: Math.round(Number(conform.minDelta) || 0),
        max: Math.round(Number(conform.maxDelta) || 0),
    });
}

export function useCesiumLayerAdapter(deps: UseCesiumLayerAdapterDeps) {
    const {
        getCesium,
        getViewer,
        isActive,
        message,
        dataImport,
        cesiumLayersStore,
        drawMeasureFeature,
        routeFeature,
        zoomToRemoteService,
        getRsvcHandlers,
        getDetachCallbacks,
    } = deps;

    const attrStore = useAttrStore();
    const attrTableRecordId = ref('');
    const openedAttrDatasetIds = new Set<string>();
    let lastSelectedTarget: TargetRef | null = null;

    /** 剥离 TOC 节点 id 的 cesium: 前缀（无前缀原样返回） */
    function stripCesiumPrefix(layerId: string): string {
        const raw = String(layerId || '');
        return raw.startsWith('cesium:') ? raw.slice(7) : raw;
    }

    /** 按 id 查 loadedDataSources 句柄记录 */
    function findImportRecord(id: string): any {
        return (dataImport.loadedDataSources.value || []).find((item: any) => item.id === id) || null;
    }

    const presentation = createCesiumPresentationBridge({
        getCesium, getViewer, isActive,
        listRecords: () => cesiumLayersStore.records,
        findImport: (id) => { const record = findImportRecord(id); return record ? { ...record, entity: toRaw(record.entity) } : null; },
        commit: (id, document) => {
            cesiumLayersStore.setPresentation(id, document);
            const source = findImportRecord(id);
            if (source) {
                source.presentation = document;
                if (source.buildingBatch?.primitive) source.entity = source.buildingBatch.primitive;
            }
        },
        draw: drawMeasureFeature, route: routeFeature,
    });
    let lastStructuralFingerprint = '';
    let lastVisibilityFingerprint = '';
    const lastEntityCollections = new Map<string, any>();
    const sourceIdentityToken = (s: any) => toRaw(s?.buildingBatch || s?.vectorBatch || s?.entity?.entities || s?.entity);
    const stopPresentationSync = watch(
        () => [cesiumLayersStore.records, dataImport.loadedDataSources.value],
        () => {
            const recs = cesiumLayersStore.records || [];
            const srcs = dataImport.loadedDataSources.value || [];
            const structuralFingerprint = `${recs.map((r: any) => `${r.id}|${r.type}|${r.name || ''}`).join(';')}##${srcs.map((s: any) => s.id).join(';')}`;
            const visibilityFingerprint = recs.map((r: any) => `${r.id}:${r.visible !== false ? 1 : 0}`).join(';');

            let collectionChanged = srcs.length !== lastEntityCollections.size;
            if (!collectionChanged) {
                for (const s of srcs) {
                    if (lastEntityCollections.get(String(s.id)) !== sourceIdentityToken(s)) {
                        collectionChanged = true;
                        break;
                    }
                }
            }

            const structuralChanged = structuralFingerprint !== lastStructuralFingerprint || collectionChanged;
            const visibilityChanged = visibilityFingerprint !== lastVisibilityFingerprint;
            if (!structuralChanged && !visibilityChanged) return;

            if (structuralChanged) {
                lastStructuralFingerprint = structuralFingerprint;
                lastVisibilityFingerprint = visibilityFingerprint;
                lastEntityCollections.clear();
                for (const s of srcs) lastEntityCollections.set(String(s.id), sourceIdentityToken(s));
                presentation.sync();
                const aliveIds = new Set<string>([
                    ...srcs.map((item: any) => String(item.id)),
                    ...recs.map((item: any) => String(item.id)),
                ]);
                [...openedAttrDatasetIds].forEach((key) => {
                    const layerId = key.slice(CESIUM_ATTR_DATASET_PREFIX.length);
                    if (!aliveIds.has(layerId)) dropAttrDataset(layerId);
                });
            } else if (visibilityChanged) {
                lastVisibilityFingerprint = visibilityFingerprint;
                presentation.scheduleLayout();
            }
        },
        { immediate: true, deep: false },
    );
    const unregisterProjectCodec = registerPresentationProjectCodec('cesium', createCesiumProjectCodec({
        getCesium, getViewer, findImport: findImportRecord, draw: drawMeasureFeature,
        loadDataFile: async (file, options) => {
            const result = await dataImport.loadDataFile(file, options);
            const id = result.layers?.[0]?.layerId;
            return id ? { id } : undefined;
        },
        sync: () => presentation.sync(),
        getRecord: (id) => cesiumLayersStore.getRecord(id),
        restoreOwnerState: (id, state) => {
            cesiumLayersStore.setVisible(id, state.visible);
            cesiumLayersStore.setOpacity(id, state.opacity);
            if (state.labelVisible !== undefined) cesiumLayersStore.setLabelVisible(id, state.labelVisible);
        },
    }));
    const unregisterTemplateShowcase = registerCesiumTemplateShowcase({
        getCesium,
        getViewer,
        loadedDataSources: dataImport.loadedDataSources,
        nextId: dataImport.nextId,
        removeDataSource: (id: string) => dataImport.removeDataSource(id),
    });

    const { redeclareLayerCrs: redeclareCrsCore } = createCesiumCrsRedeclareFeature({
        getCesium,
        getViewer,
        message,
        loadedDataSources: dataImport.loadedDataSources,
        nextId: dataImport.nextId,
    });

    /**
     * TOC / 属性弹窗入口：按新源坐标系重建三维图层并恢复原显隐与透明度
     */
    async function redeclareLayerCrs({
        layerId,
        crs,
    }: { layerId?: string; crs?: string } = {}): Promise<boolean> {
        const id = stripCesiumPrefix(layerId || '');
        const before = (cesiumLayersStore.records || []).find((item: any) => item.id === id);
        const ok = await redeclareCrsCore({ layerId: id, crs });
        if (!ok || !before) return ok;
        cesiumLayersStore.setVisible(id, before.visible !== false);
        cesiumLayersStore.setOpacity(id, Number.isFinite(before.opacity) ? before.opacity : 1);
        return ok;
    }

    function resolveLayerEntities(id: string): { entities: any[]; name: string } | null {
        if (routeFeature.isManaged(id)) {
            return {
                entities: routeFeature.getEntitiesById?.(id) || [],
                name: cesiumLayersStore.getRecord(id)?.name || id,
            };
        }
        if (drawMeasureFeature.isManaged(id)) {
            return {
                entities: drawMeasureFeature.getEntitiesById?.(id)?.entities || [],
                name: cesiumLayersStore.getRecord(id)?.name || id,
            };
        }
        const record = findImportRecord(id);
        const collection = toRaw(record?.entity)?.entities;
        const entities = collection ? cesiumBusinessEntities(collection) : undefined;
        return record && Array.isArray(entities) ? { entities, name: record.name } : null;
    }

    const getBatchHandle = (record: any): any => record?.buildingBatch || record?.vectorBatch || null;

    function collectLayerShapes(id: string) {
        if (drawMeasureFeature.isManaged(id)) return drawMeasureFeature.getShapesById(id);
        if (routeFeature.isManaged(id)) {
            return routeFeature.getShapesById
                ? routeFeature.getShapesById(id)
                : collectEntityShapes(getCesium(), routeFeature.getEntitiesById?.(id) || []);
        }
        const record = findImportRecord(id);
        const batch = getBatchHandle(record);
        if (batch && typeof batch.getGeoJson === 'function') {
            return convertGeoJsonToLayerShapes(batch.getGeoJson());
        }
        const collection = toRaw(record?.entity)?.entities;
        const entities = collection ? cesiumBusinessEntities(collection) : undefined;
        return Array.isArray(entities) ? collectEntityShapes(getCesium(), entities) : [];
    }

    /**
     * 功能：把三维几何形状归一为带样式导出器输入（复用 buildGeoJSONFeatureCollection 避免重复几何构造）。
     * 参数：shapes —— collectLayerShapes 结果；layerName —— 取名兜底。
     * 返回：StyledExportFeature[]。
     */
    function shapesToStyledFeatures(shapes: LayerShape[], layerName: string): StyledExportFeature[] {
        const valid = (shapes || []).filter((shape) =>
            (shape.type === 'point' && shape.lonLats.length >= 1)
            || (shape.type === 'line' && shape.lonLats.length >= 2)
            || (shape.type === 'polygon' && shape.lonLats.length >= 3),
        );
        const fc = buildGeoJSONFeatureCollection(valid, { id: 'f' }, { preserveFeatureIds: true, includeMetaProperties: false });
        return fc.features.map((f: any, index: number) => {
            const props = f.properties || {};
            return {
                id: String(f.id || `f-${index + 1}`),
                name: String(props.name ?? props.Name ?? props['名称'] ?? `${layerName}_${index + 1}`),
                geometry: f.geometry,
                properties: props,
            };
        });
    }

    /**
     * 功能：读取三维图层权威符号文档（portrayal 快照优先，回退记录 presentation）。
     * 参数：id —— 图层 id；record —— 元数据记录。
     * 返回：StyleDocument | null。
     */
    function resolveCesiumPresentation(id: string, record: any): StyleDocument | null {
        const target = findPresentationTarget(id, 'cesium');
        const snapshot = target ? getPresentation(target) : null;
        if (snapshot?.document) return snapshot.document;
        return (record?.presentation as StyleDocument) ?? null;
    }

    function dropAttrDataset(layerId: string): void {
        const key = `${CESIUM_ATTR_DATASET_PREFIX}${String(layerId || '').trim()}`;
        if (!openedAttrDatasetIds.has(key)) return;
        openedAttrDatasetIds.delete(key);
        attrStore.dropExternalDataset(key);
    }

    function showAttributeTable(id: string): boolean {
        const batch = getBatchHandle(findImportRecord(id));
        if (batch && typeof batch.buildAttrDataset === 'function') {
            const recordName = cesiumLayersStore.getRecord(id)?.name || findImportRecord(id)?.name || id;
            const { dataset, truncated, rowCount } = batch.buildAttrDataset(id, recordName);
            if (!dataset || !rowCount) {
                message.warning(t('cesium.attributeTable.empty'));
                return false;
            }
            attrStore.setExternalDataset(dataset as any);
            attrStore.openTable(dataset.id, dataset.layerName);
            openedAttrDatasetIds.add(dataset.id);
            attrTableRecordId.value = id;
            if (truncated) message.info(t('cesium.attributeTable.truncated'));
            return true;
        }
        const resolved = resolveLayerEntities(id);
        if (!resolved || !resolved.entities.length) {
            message.warning(t('cesium.attributeTable.empty'));
            return false;
        }
        const { dataset, truncated, rowCount } = buildCesiumAttrDataset({
            Cesium: getCesium(),
            entities: resolved.entities,
            layerId: id,
            layerName: resolved.name,
        });
        if (!dataset || !rowCount) {
            message.warning(t('cesium.attributeTable.empty'));
            return false;
        }
        attrStore.setExternalDataset(dataset as any);
        attrStore.openTable(dataset.id, dataset.layerName);
        openedAttrDatasetIds.add(dataset.id);
        attrTableRecordId.value = id;
        if (truncated) message.info(t('cesium.attributeTable.truncated'));
        return true;
    }

    function focusAttributeFeature(entityId: string): void {
        const batch = getBatchHandle(findImportRecord(attrTableRecordId.value));
        if (batch && typeof batch.getFeatureBoundingSphere === 'function') {
            const sphere = batch.getFeatureBoundingSphere(entityId);
            const viewer = getViewer();
            const C = getCesium();
            if (sphere && viewer && C) {
                frameBoundingSphere(viewer, C, sphere, { duration: 0.85, fillFactor: 1.45, is3D: true, minRadius: 25 });
            }
            return;
        }
        const resolved = resolveLayerEntities(attrTableRecordId.value);
        const entity = resolved?.entities.find((item: any) => String(item?.id || '') === String(entityId || ''));
        if (!entity) return;
        const target = findPresentationTarget(attrTableRecordId.value, 'cesium');
        if (target) {
            if (lastSelectedTarget) setFeatureState(lastSelectedTarget, 'normal');
            lastSelectedTarget = { ...target, featureId: String(entityId) };
            setFeatureState(lastSelectedTarget, 'selected');
        }
        const viewer = getViewer();
        const C = getCesium();
        if (viewer && C && frameEntities(viewer, C, [entity], { duration: 0.85, fillFactor: 1.45, minRadius: 25 })) {
            return;
        }
        viewer?.flyTo(entity, { duration: 0.8 });
    }

    // 统一 Action Router：注册 Cesium 引擎处理器
    registerEngineHandlers('cesium', {
        setUserLayerVisibility: ({ layerId, visible }: { layerId: string; visible: boolean }) => {
            cesiumLayersStore.setVisible(stripCesiumPrefix(layerId), !!visible);
        },
        setUserLayerOpacity: ({ layerId, opacity }: { layerId: string; opacity: number }) => {
            cesiumLayersStore.setOpacity(stripCesiumPrefix(layerId), Number(opacity));
        },
        removeUserLayer: ({ layerId }: { layerId: string }) => {
            cesiumLayersStore.remove(stripCesiumPrefix(layerId));
        },
        zoomToUserLayer: ({ layerId }: { layerId: string }) => {
            cesiumLayersStore.flyTo(stripCesiumPrefix(layerId));
        },
        zoomToRemoteService: ({ serviceId }: { serviceId: string }) =>
            zoomToRemoteService(serviceId),
        redeclareLayerCrs: ({ layerId, crs }: { layerId: string; crs: string }) =>
            redeclareLayerCrs({ layerId, crs }),
        /**
         * 标注开关（V3.7.21 纳入统一路由）
         *
         * 此前标注开关绕过本路由直调二维容器，三维节点因处理表中无此方法而静默失效。
         * 现由元数据店 `setLabelVisible` 统一改写记录并广播 adapter。
         */
        setUserLayerLabelVisibility: ({ layerId, visible }: { layerId: string; visible: boolean }) =>
            cesiumLayersStore.setLabelVisible(stripCesiumPrefix(layerId), !!visible),
    });

    /**
     * 导入提交前的 TOC 回执校验。
     *
     * 历史实现把「记录缺失」与「adapter 未装配」合并成一句「三维图层尚未进入可管理的 TOC」，
     * 既无法区分原因，也无法吸收装配时序——实测系统自产 GeoJSON 回导 3D 时即报此错。
     * 现在：先同步元数据店 → 若 adapter 尚未就绪则让出一个微任务重试一次 → 仍不满足时
     * 按**具体原因**抛出可操作错误（并带上记录名与店内条数，便于定位）。
     */
    /** 正在执行批量拉伸/取消拉伸的图层 ID，防重复点击触发并发重编译 */
    const activeExtrusionIds = new Set<string>();

    const projectImportSource = (item: any): Record<string, any> => {
        const base: Record<string, any> = {
            id: String(item.id),
            name: item.name,
            type: item.type,
        };
        if (typeof item.presentation?.label?.enabled === 'boolean') {
            base.labelVisible = item.presentation.label.enabled;
        }
        const batch = getBatchHandle(item);
        if (batch) {
            base.featureCount = batch.featureCount;
            if (Array.isArray(batch.extrusionFields) && batch.extrusionFields.length > 0) {
                base.extrusionFields = [...batch.extrusionFields];
                base.extrusionField = typeof item.extrusionField === 'string' ? item.extrusionField : '';
            }
            return base;
        }
        const collection = toRaw(item.entity)?.entities;
        const entityValues = collection ? cesiumBusinessEntities(collection) : undefined;
        if (Array.isArray(entityValues)) base.featureCount = entityValues.length;
        if (isCesiumVectorType(item.type)) {
            const rawSource = toRaw(item.entity);
            const detectedFields = detectExtrusionFields(rawSource, getCesium());
            if (detectedFields.length > 0) {
                base.extrusionFields = detectedFields;
                base.extrusionField = typeof item.extrusionField === 'string' ? item.extrusionField : '';
            }
            if (item.buildingBatch) {
                base.materialMode = String(item.materialMode || item.buildingBatch.materialMode || 'gradient');
            }
        }
        if (item.type === '3dtiles') {
            const rawInitial = Number.isFinite(item.currentBaseHeight)
                ? item.currentBaseHeight
                : Number(item.tilesetGeo?.initialBaseHeight ?? item.tilesetGeo?.bottomH);
            const center = Number.isFinite(rawInitial) ? rawInitial : 0;
            base.baseHeight = center;
            base.heightRange = {
                min: Math.max(Math.floor(center - 100), -10),
                max: Math.max(Math.ceil(center + 100), Math.floor(center - 100) + 1),
            };
            base.materialMode = String(item.materialMode || 'gradient');
            base.brightness = Number.isFinite(Number(item.brightness)) ? Number(item.brightness) : 1.0;
        } else if (item.type === 'gltf') {
            base.baseHeight = Number(item.modelHeightOffset) || 0;
        } else if (item.type === 'tif') {
            // 栅格背景透明：TOC 菜单要显示当前 NoData 值、波段数与 alpha 勾选态
            const nodataText =
                item.nodataValue === null || item.nodataValue === undefined
                    ? ''
                    : String(item.nodataValue).trim();
            base.nodataValue = nodataText || null;
            base.rasterBandCount = Number(item.samplesPerPixel) || 0;
            base.rasterColorRamp = item.rasterColorRamp ?? null;
            base.canTransferTo2D = item.file instanceof Blob;
        }
        return base;
    };

    dataImport.setRegistrationValidator?.(async (records: any[]) => {
        const syncFromImportList = () => cesiumLayersStore.syncFromImport(
            (dataImport.loadedDataSources.value || []).map(projectImportSource),
        );
        syncFromImportList();

        // adapter 装配存在一两个微任务的时序窗口：重试一次再判定。
        if (!cesiumLayersStore.hasAdapter()) {
            await Promise.resolve();
            syncFromImportList();
        }
        if (!cesiumLayersStore.hasAdapter()) {
            throw new ImportPipelineError(
                'ENGINE_NOT_READY',
                `三维图层管理尚未就绪（当前 ${cesiumLayersStore.records.length} 条记录），请稍后重试`,
            );
        }

        const missing = records.filter((record) => !cesiumLayersStore.getRecord(String(record.id)));
        if (missing.length) {
            throw new ImportPipelineError(
                'REGISTER_FAILED',
                `三维图层未能进入 TOC：${missing.map((record) => record.name || record.id).join('、')}` +
                    `（id=${missing.map((record) => record.id).join(',')}，店内 ${cesiumLayersStore.records.length} 条）`,
            );
        }
    });

    // 导入列表 → 元数据店差量同步
    const stopImportSync = watch(
        () => dataImport.loadedDataSources.value,
        (list: any[]) => {
            cesiumLayersStore.syncFromImport((list || []).map(projectImportSource));
        },
        { immediate: true, deep: false },
    );

    // 注册场景操作 adapter
    cesiumLayersStore.registerAdapter({
        setVisible(id: string, visible: boolean) {
            if (drawMeasureFeature.isManaged(id)) {
                drawMeasureFeature.setVisible(id, visible);
                presentation.scheduleLayout();
                return;
            }
            if (routeFeature.isManaged(id)) {
                routeFeature.setVisible(id, visible);
                presentation.scheduleLayout();
                return;
            }
            const record = findImportRecord(id);
            if (!record) {
                console.warn('[CesiumContainer] setVisible 找不到句柄记录', { id, visible });
                return;
            }
            setRecordVisible(getCesium(), record, visible);
            dataImport.syncDynamicRenderLeases?.();
            presentation.scheduleLayout();
            getViewer()?.scene?.requestRender?.();
        },
        setOpacity(id: string, opacity: number) {
            if (drawMeasureFeature.isManaged(id)) {
                drawMeasureFeature.setOpacity(id, opacity);
                return;
            }
            if (routeFeature.isManaged(id)) {
                routeFeature.setOpacity(id, opacity);
                return;
            }
            const record = findImportRecord(id);
            if (!record) {
                console.warn('[CesiumContainer] setOpacity 找不到句柄记录', { id, opacity });
                return;
            }
            const Cesium = getCesium();
            if (!Cesium) {
                console.warn('[CesiumContainer] setOpacity 场景未就绪（Cesium 命名空间缺失）', {
                    id,
                    opacity,
                });
                return;
            }
            setRecordOpacity(Cesium, record, opacity, () => {
                getViewer()?.scene?.requestRender?.();
            });
            getViewer()?.scene?.requestRender?.();
        },
        flyTo(id: string) {
            if (drawMeasureFeature.isManaged(id)) {
                drawMeasureFeature.flyTo(id);
                return;
            }
            if (routeFeature.isManaged(id)) {
                routeFeature.flyTo(id);
                return;
            }
            const batchSphere = getBatchHandle(findImportRecord(id))?.boundingSphere;
            if (batchSphere && getViewer() && getCesium()) {
                frameBoundingSphere(getViewer(), getCesium(), batchSphere, { duration: 1.2, is3D: true, minRadius: 20 });
                return;
            }
            dataImport.flyToDataSource(id);
        },
        remove(id: string) {
            dropAttrDataset(id);
            if (drawMeasureFeature.isManaged(id)) {
                drawMeasureFeature.removeHandle(id);
                return;
            }
            if (routeFeature.isManaged(id)) {
                routeFeature.removeHandle(id);
                return;
            }
            const { detachPlanarWorkingSet, detachRouteFlyWorkingSet } = getDetachCallbacks();
            if (id === PLANAR_SOURCE_ID) {
                detachPlanarWorkingSet?.();
            } else if (id === ROUTE_FLY_SOURCE_ID) {
                detachRouteFlyWorkingSet?.();
            }
            dataImport.removeDataSource(id);
            getViewer()?.scene?.requestRender?.();
        },
        setBaseHeight(id: string, height: number) {
            const record = findImportRecord(id);
            if (!record) {
                console.warn(
                    '[CesiumContainer] setBaseHeight 找不到句柄记录（loadedDataSources 中无此 id）',
                    { id, height },
                );
                return;
            }
            const result = setGroundOffset(
                { record, viewer: getViewer(), Cesium: getCesium(), dataImport },
                Number(height) || 0,
            );
            if (!result.ok) message.warning(t('cesium.terrainOffsetUnsupported'));
            getViewer()?.scene?.requestRender?.();
        },
        async fitToTerrain(id: string) {
            const record = findImportRecord(id);
            const Cesium = getCesium();
            const viewer = getViewer();
            if (!record || !Cesium || !isViewerAlive(viewer)) return { ok: false, reason: 'no-handle' };
            const result = await fitGroundPlacement({
                record,
                viewer,
                Cesium,
                dataImport,
            });
            if (!isViewerAlive(viewer)) return result;
            if (result.ok) {
                message.success(describeFitSuccess(result, record));
            } else if (result.reason === 'terrain-off') {
                message.warning(t('cesium.terrainFitNeedTerrain'));
            } else if (result.reason === 'georeferenced') {
                message.info(t('cesium.terrainFitGeoreferenced'));
            } else if (result.reason === 'unsupported') {
                message.info(t('cesium.terrainFitUnsupported'));
            } else if (result.reason === 'terrain-relief') {
                message.warning(t('cesium.terrainFitSourceRelief', { span: Math.round(record.fitResidual?.span ?? 0) }));
            } else if (result.reason === 'insufficient-region-samples' || result.reason === 'insufficient-terrain-samples') {
                message.warning(t('cesium.terrainFitInsufficientSamples'));
            } else if (result.reason === 'offset-out-of-range') {
                message.warning(t('cesium.terrainFitOffsetOutOfRange'));
            } else {
                message.warning(t('cesium.terrainFitFailed'));
            }
            getViewer()?.scene?.requestRender?.();
            return result;
        },
        async fitToTerrainInView(id: string) {
            const record = findImportRecord(id);
            const Cesium = getCesium();
            const viewer = getViewer();
            if (!record || !Cesium || !isViewerAlive(viewer)) return { ok: false, reason: 'no-handle' };

            const rect = viewer.camera?.computeViewRectangle?.(viewer.scene.globe.ellipsoid);
            if (!rect) {
                message.warning(t('cesium.terrainFitNoView'));
                return { ok: false, reason: 'no-region' };
            }
            const region = {
                west: Cesium.Math.toDegrees(rect.west),
                south: Cesium.Math.toDegrees(rect.south),
                east: Cesium.Math.toDegrees(rect.east),
                north: Cesium.Math.toDegrees(rect.north),
            };
            const result = await fitGroundPlacement({
                record,
                viewer,
                Cesium,
                dataImport,
                region,
            });
            if (!isViewerAlive(viewer)) return result;
            if (result.ok) {
                message.success(describeFitSuccess(result, record));
            } else if (result.reason === 'terrain-off') {
                message.warning(t('cesium.terrainFitNeedTerrain'));
            } else if (result.reason === 'georeferenced') {
                message.info(t('cesium.terrainFitGeoreferenced'));
            } else if (result.reason === 'terrain-relief') {
                message.warning(t('cesium.terrainFitSourceRelief', { span: Math.round(record.fitResidual?.span ?? 0) }));
            } else if (result.reason === 'insufficient-region-samples' || result.reason === 'insufficient-terrain-samples') {
                message.warning(t('cesium.terrainFitInsufficientSamples'));
            } else if (result.reason === 'offset-out-of-range') {
                message.warning(t('cesium.terrainFitOffsetOutOfRange'));
            } else {
                message.warning(t('cesium.terrainFitFailed'));
            }
            viewer.scene?.requestRender?.();
            return result;
        },
        async resetTerrainFit(id: string) {
            const record = findImportRecord(id);
            const Cesium = getCesium();
            const viewer = getViewer();
            if (!record || !Cesium || !isViewerAlive(viewer)) return { ok: false, reason: 'no-handle' };
            const result = await resetGroundPlacement({
                record,
                viewer,
                Cesium,
                dataImport,
            });
            if (!isViewerAlive(viewer)) return result;
            if (result.ok) message.success(t('cesium.terrainResetDone', { name: record.name }));
            else message.warning(t('cesium.terrainResetFailed'));
            viewer.scene?.requestRender?.();
            return result;
        },
        setMaterialMode(id: string, mode: string) {
            getRsvcHandlers().setMaterial?.({ id, mode });
        },
        setBrightness(id: string, brightness: number) {
            getRsvcHandlers().setBrightness?.({ id, brightness });
        },
        async setExtrusionField(id: string, field: string) {
            const record = findImportRecord(id);
            const Cesium = getCesium();
            const viewer = getViewer();
            const batch = record?.buildingBatch;
            if (batch && typeof batch.setExtrusionField === 'function') {
                if (!isViewerAlive(viewer)) {
                    message.warning('三维场景已销毁，无法切换拉伸字段');
                    return false;
                }
                const normalizedField = String(field ?? '').trim();
                if (normalizedField && !batch.extrusionFields.includes(normalizedField)) {
                    message.warning(`字段「${normalizedField}」下未找到可拉伸的有效正高度值（0 < h ≤ ${MAX_EXTRUDE_METERS}m）`);
                    return false;
                }
                if (activeExtrusionIds.has(id)) return false;
                activeExtrusionIds.add(id);
                try {
                    const willRebuild = Boolean(normalizedField) && normalizedField !== batch.builtField;
                    const result = willRebuild
                        ? await withImportMask(
                            `正在按字段「${normalizedField}」切换拉伸高度…`,
                            async () => {
                                const res = batch.setExtrusionField(normalizedField);
                                await nextPaint();
                                return res;
                            },
                            { owner: `cesium-extrusion:${id}`, cancelable: false },
                        )
                        : batch.setExtrusionField(normalizedField);
                    record.entity = batch.primitive;
                    record.extrusionField = normalizedField;
                    record.materialMode = String(record.materialMode || batch.materialMode || 'gradient');
                    viewer?.scene?.requestRender?.();
                    message.success(
                        normalizedField
                            ? `已按字段「${normalizedField}」拉伸 ${result.extrudedCount} 个面要素`
                            : '已取消高度拉伸并恢复贴地',
                    );
                    return true;
                } finally {
                    activeExtrusionIds.delete(id);
                }
            }
            // vectorBatch（纯面但非默认高度键）：手动选择高度字段时原地升格为 buildingBatch
            const vectorBatch = record?.vectorBatch;
            if (vectorBatch && typeof vectorBatch.getGeoJson === 'function'
                && vectorBatch.pointCount === 0 && vectorBatch.lineCount === 0 && vectorBatch.polygonCount > 0) {
                if (!isViewerAlive(viewer)) {
                    message.warning('三维场景已销毁，无法切换拉伸字段');
                    return false;
                }
                const normalizedField = String(field ?? '').trim();
                if (!normalizedField) return true;
                if (!Cesium || !vectorBatch.extrusionFields?.includes(normalizedField)) {
                    message.warning(`字段「${normalizedField}」下未找到可拉伸的有效正高度值（0 < h ≤ ${MAX_EXTRUDE_METERS}m）`);
                    return false;
                }
                if (activeExtrusionIds.has(id)) return false;
                activeExtrusionIds.add(id);
                try {
                    const geojsonData = vectorBatch.getGeoJson();
                    const existingDoc = resolveCesiumPresentation(id, record);
                    const fillColor = existingDoc ? resolvePresentation(existingDoc).symbol.fillColor : 'rgb(110, 130, 150)';
                    const upgraded = await withImportMask(
                        `正在按字段「${normalizedField}」升格为 GPU 拉伸建筑体…`,
                        async () => {
                            const nextBatch = createExtrudedBuildingBatch({
                                geojsonData,
                                Cesium,
                                viewer,
                                fillColor,
                                opacity: cesiumLayersStore.getRecord(id)?.opacity ?? 1,
                                initialField: normalizedField,
                                primitiveName: id,
                                presentation: existingDoc,
                            });
                            if (isTerrainReady(viewer, Cesium) && typeof nextBatch.fitToTerrain === 'function') {
                                await nextBatch.fitToTerrain(viewer, Cesium);
                            }
                            await nextPaint();
                            return nextBatch;
                        },
                        { owner: `cesium-extrusion:${id}`, cancelable: false },
                    );
                    if (!isViewerAlive(viewer) || findImportRecord(id) !== record) {
                        upgraded.dispose?.();
                        return false;
                    }
                    const wasVisible = cesiumLayersStore.getRecord(id)?.visible !== false;
                    upgraded.setVisible(wasVisible);
                    vectorBatch.dispose?.();
                    record.buildingBatch = upgraded;
                    delete record.vectorBatch;
                    record.entity = upgraded.primitive;
                    record.extrusionField = normalizedField;
                    record.extrusionFields = upgraded.extrusionFields;
                    record.materialMode = upgraded.materialMode || 'gradient';
                    presentation.sync();
                    viewer?.scene?.requestRender?.();
                    message.success(`已按字段「${normalizedField}」拉伸 ${upgraded.extrudedCount} 个面要素`);
                    return true;
                } finally {
                    activeExtrusionIds.delete(id);
                }
            }
            const dataSource = toRaw(record?.entity);
            if (!record || !Cesium || !dataSource?.entities) {
                console.warn('[useCesiumLayerAdapter] setExtrusionField 缺少有效图层句柄', {
                    id,
                    field,
                    hasRecord: !!record,
                    hasCesium: !!Cesium,
                    hasEntities: !!dataSource?.entities,
                });
                message.warning('当前图层句柄未就绪，无法切换拉伸字段');
                return false;
            }
            if (!isViewerAlive(viewer)) {
                console.warn('[useCesiumLayerAdapter] setExtrusionField 场景已销毁', { id, field });
                message.warning('三维场景已销毁，无法切换拉伸字段');
                return false;
            }
            const normalizedField = String(field ?? '').trim();
            if (normalizedField) {
                // 先只读探测：applyVectorExtrusionField 的写入不可回滚（无有效值的面会被回落贴地），
                // 若先写入再判 count === 0，失败时图层已被整体拔掉拉伸而 record 仍留着旧字段。
                const eligible = countExtrudablePolygons(dataSource, Cesium, normalizedField);
                if (eligible === 0) {
                    message.warning(`字段「${normalizedField}」下未找到可拉伸的有效正高度值（0 < h ≤ ${MAX_EXTRUDE_METERS}m）`);
                    return false;
                }
                const scale = checkInteractiveExtrusionScale(dataSource, Cesium);
                if (scale.needsConfirm) {
                    const agreed = await confirm({
                        title: '大数据量拉伸风险提示',
                        message: scale.reason || '当前面要素规模较大，继续拉伸可能导致浏览器卡顿或崩溃。是否仍要继续拉伸？',
                        confirmText: '继续拉伸',
                        cancelText: '取消',
                        danger: true,
                    });
                    if (!agreed) return false;
                }
            }
            if (activeExtrusionIds.has(id)) return false;
            activeExtrusionIds.add(id);
            const owner = `cesium-extrusion:${id}`;
            const maskText = normalizedField
                ? `正在按字段「${normalizedField}」拉伸三维要素…`
                : '正在取消高度拉伸并恢复贴地…';
            const totalEntities = Array.isArray(dataSource.entities?.values) ? dataSource.entities.values.length : 0;
            const useGroundReference = isTerrainReady(viewer, Cesium);
            let outcome: { count: number; cancelled: boolean };
            try {
                // 复用全局 loading 遮罩：真实取消按钮 + 实时分片进度；取消时逆序回滚已改写面要素。
                outcome = await withImportMask(
                    maskText,
                    async (signal) => {
                        if (!isViewerAlive(viewer)) return { count: -1, cancelled: false };
                        setPolygonOutlineSyncSuspended(true);
                        let res: { count: number; cancelled: boolean };
                        try {
                            res = await applyVectorExtrusionFieldAsync(dataSource, Cesium, normalizedField, {
                                signal,
                                useGroundReference,
                                onProgress: (done, total) => {
                                    const fraction = total > 0 ? done / total : 1;
                                    setLoadingProgress(fraction, owner);
                                    setLoadingProgressDetail({
                                        loaded: done,
                                        total,
                                        unit: 'items',
                                        label: normalizedField ? '拉伸' : '恢复',
                                        message: `已处理 ${done.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} 个要素`,
                                    }, owner);
                                },
                            });
                        } finally {
                            setPolygonOutlineSyncSuspended(false);
                        }
                        if (res.cancelled) {
                            viewer?.scene?.requestRender?.();
                            return res;
                        }
                        record.extrusionField = normalizedField;
                        presentation.sync();
                        // 切换拉伸态后按原 StyleDocument 预览重编译（不覆写源文档）：
                        // 开启拉伸时自动降级为不透明纯色，关闭拉伸时恢复原 2D 复合符号。
                        presentation.apply(id, presentation.read(id), true);
                        viewer?.scene?.requestRender?.();
                        await nextPaint();
                        return res;
                    },
                    {
                        owner,
                        cancelable: true,
                        progress: totalEntities > 0 ? 0 : null,
                        progressDetail: totalEntities > 0
                            ? { loaded: 0, total: totalEntities, unit: 'items', label: normalizedField ? '拉伸' : '恢复' }
                            : null,
                    },
                );
            } catch (error: unknown) {
                if ((error as { name?: string })?.name === 'AbortError') {
                    message.info('已取消拉伸操作并恢复原状');
                    return false;
                }
                throw error;
            } finally {
                activeExtrusionIds.delete(id);
            }
            if (outcome.cancelled) {
                message.info('已取消拉伸操作并恢复原状');
                return false;
            }
            if (outcome.count < 0) return false;
            const count = outcome.count;
            if (normalizedField) {
                message.success(`已按字段「${normalizedField}」拉伸 ${count} 个面要素`);
            } else {
                message.success('已取消高度拉伸并恢复贴地');
            }
            return true;
        },
        reposition(id: string) {
            getRsvcHandlers().reposition?.({ id });
        },
        stretchToHeight(id: string) {
            getRsvcHandlers().stretchHeight?.({ id });
        },
        setNoData(id: string, nodataValue: string | null) {
            // 重算渲染由 dataImport 侧持有原始文件句柄；返回 promise 让调用方判读失败，不静默吞掉
            return dataImport.setRasterNoData?.(id, nodataValue);
        },
        setColorRamp(id: string, colorRamp: string) {
            return dataImport.setRasterColorRamp?.(id, colorRamp);
        },
        setStyle(id: string, patch: any) {
            const applied = presentation.update(id, patch);
            if (!applied) message.info(t('cesium.styleNotApplicable'));
            return applied;
        },
        setLabelVisible(id: string, visible: boolean) {
            if (drawMeasureFeature.isManaged(id)) {
                const ok = drawMeasureFeature.setLabelVisible(id, visible);
                if (!ok) message.info(t('cesium.noLabelToToggle'));
                presentation.setLabelVisible(id, visible);
                getViewer()?.scene?.requestRender?.();
                return ok;
            }
            const applied = presentation.setLabelVisible(id, visible);
            if (!applied) message.info(t('cesium.noLabelToToggle'));
            getViewer()?.scene?.requestRender?.();
            return applied;
        },
        openAttributeTable(id: string) {
            return showAttributeTable(id);
        },
        editFeature(id: string) {
            if (!drawMeasureFeature.isManaged(id)) {
                message.info(t('cesium.editReadOnly'));
                return false;
            }
            if (drawMeasureFeature.isEditing(id)) {
                drawMeasureFeature.stopVertexEdit();
                message.info(t('cesium.editStopped'));
                return true;
            }
            const started = drawMeasureFeature.startVertexEdit(id);
            if (started) message.info(t('cesium.editStarted'));
            else message.warning(t('cesium.editUnsupported'));
            return started;
        },
        copyCoordinates(id: string) {
            const shapes = collectLayerShapes(id);
            if (!shapes.length) {
                message.warning(t('cesium.noCoordinates'));
                return false;
            }
            const text = shapes
                .map((shape: any) =>
                    shape.lonLats
                        .map(([lon, lat]: [number, number]) => `${lon.toFixed(6)},${lat.toFixed(6)}`)
                        .join('\n'),
                )
                .join('\n\n');
            void copyTextToClipboard(text).then((ok) => {
                if (ok) message.success(t('cesium.coordinatesCopied', { count: shapes.length }));
                else message.warning(t('cesium.copyCoordinatesFailed'));
            });
            return true;
        },
        serializeGeoJson(id: string) {
            const shapes = collectLayerShapes(id);
            const record = cesiumLayersStore.getRecord(id);
            const serialized = serializeShapes(shapes, 'geojson', { id, name: record?.name });
            if (!serialized?.text) return null;
            return { text: serialized.text, name: record?.name || id };
        },
        exportTo2D(id: string) {
            const record = cesiumLayersStore.getRecord(id);
            if (!record) return null;
            // 矢量类（含绘制 / 路线）：无头序列化为 WGS-84 GeoJSON，由二维引擎重建图层
            if (isCesiumVectorType(record.type)) {
                const batch = getBatchHandle(findImportRecord(id));
                if (batch && typeof batch.getGeoJson === 'function') {
                    const data = batch.getGeoJson();
                    if (!Array.isArray(data?.features) || !data.features.length) return null;
                    return { kind: 'geojson' as const, data, name: record.name || id };
                }
                const shapes = collectLayerShapes(id);
                // 跨引擎投递直传结构化 GeoJSON 对象（保留来源要素 ID 与纯业务属性），避免同步 stringify/parse 往返
                const fc = buildGeoJSONFeatureCollection(shapes, { id, name: record.name }, {
                    preserveFeatureIds: true,
                    includeMetaProperties: false,
                });
                if (!fc?.features?.length) return null;
                return { kind: 'geojson' as const, data: fc, name: record.name || id };
            }
            // GeoTIFF：回注导入时保留的原始文件（保留地理参考与像元精度）
            if (record.type === 'tif') {
                const source = findImportRecord(id);
                const file = source?.file;
                if (!(file instanceof Blob)) return null;
                const baseName = String(record.name || id);
                const fileName = /\.(tiff?)$/i.test(baseName) ? baseName : `${baseName}.tif`;
                const outFile =
                    typeof File !== 'undefined' && file instanceof File
                        ? file
                        : new File([file], fileName, { type: 'image/tiff' });
                return { kind: 'file' as const, file: outFile, name: baseName };
            }
            return null;
        },
        exportData(id: string, format: string) {
            const record = cesiumLayersStore.getRecord(id);
            const normalizedFormat = String(format || 'geojson').toLowerCase();
            if (normalizedFormat === 'tif') {
                void exportCesiumRasterAsTif(findImportRecord(id), record, message);
                return true;
            }
            const shapes = collectLayerShapes(id);
            const baseName = sanitizeFileName(record?.name || id, 'cesium-layer');
            const warnEmpty = (): false => {
                message.warning(t('cesium.noCoordinates'));
                return false;
            };

            // KML/KMZ：带符号系统导出（标准样式 + StyleDocument sidecar；KMZ 另打包点符号图标）。
            if (normalizedFormat === 'kml' || normalizedFormat === 'kmz') {
                const styledFeatures = shapesToStyledFeatures(shapes, record?.name || id);
                if (!styledFeatures.length) return warnEmpty();
                const exportOptions = {
                    layerName: record?.name || id,
                    features: styledFeatures,
                    presentation: resolveCesiumPresentation(id, record),
                    fileName: baseName,
                };
                void import('@common/layer-tree/actions/styledKmlExport')
                    .then(({ exportFeaturesAsStyledKml, exportFeaturesAsStyledKmz }) => {
                        if (normalizedFormat === 'kml') {
                            const result = exportFeaturesAsStyledKml(exportOptions);
                            if (!result.featureCount) {
                                warnEmpty();
                                return;
                            }
                            message.success(t('cesium.exported', { name: result.fileName }));
                            return;
                        }
                        return exportFeaturesAsStyledKmz(exportOptions).then((result) => {
                            if (!result.featureCount) {
                                warnEmpty();
                                return;
                            }
                            message.success(t('cesium.exported', { name: result.fileName }));
                        });
                    })
                    .catch((error: unknown) => {
                        console.error(
                            `[useCesiumLayerAdapter] ${normalizedFormat.toUpperCase()} 导出失败`,
                            error,
                        );
                        message.error(
                            normalizedFormat === 'kmz' ? 'KMZ 导出失败，请重试或改用 KML' : 'KML 导出失败，请重试',
                        );
                    });
                return true;
            }

            const serialized = serializeShapes(
                shapes,
                format,
                { id, name: record?.name },
                normalizedFormat === 'geojson'
                    ? { preserveFeatureIds: true, presentation: resolveCesiumPresentation(id, record) }
                    : undefined,
            );
            if (!serialized) return warnEmpty();
            downloadTextFile(
                serialized.text,
                `${baseName}.${serialized.extension}`,
                serialized.mime,
            );
            message.success(t('cesium.exported', { name: `${baseName}.${serialized.extension}` }));
            return true;
        },
    });

    function cleanupAdapter(): void {
        dataImport.setRegistrationValidator?.(undefined);
        if (lastSelectedTarget) setFeatureState(lastSelectedTarget, 'normal');
        lastSelectedTarget = null;
        stopImportSync();
        stopPresentationSync();
        presentation.dispose();
        unregisterProjectCodec();
        unregisterTemplateShowcase();
        unregisterEngineHandlers('cesium');
        try {
            cesiumLayersStore.unregisterAdapter();
        } catch {
            /* ignore */
        }
        [...openedAttrDatasetIds].forEach((key) => {
            openedAttrDatasetIds.delete(key);
            try {
                attrStore.dropExternalDataset(key);
            } catch {
                /* ignore */
            }
        });
    }

    return {
        redeclareLayerCrs,
        focusAttributeFeature,
        resetPresentationForRetry: () => presentation.resetViewerBindings(),
        cleanupAdapter,
    };
}
