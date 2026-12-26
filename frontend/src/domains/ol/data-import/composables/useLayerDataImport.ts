import {
    ensureProjectionAvailable,
    normalizeProjectionCode,
} from '@common/map-view/geo/index';
import { executeImport, type ImportContext, type ImportResult, type ImportOutcome } from '@common/data-import/pipeline';
import { confirmLargeFileImport } from '@common/data-import/largeFileConfirm';
import { rollbackOlImportLayer, createOlImportResourceLease } from '../importTransaction';
import { rememberSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { createStandardItem } from '@common/layer-tree/factory';
import { useGisLoader } from '@common/data-import/useGisLoader';
import { useMessage } from '@common/shell/useMessage';
import { isTiffType } from '@common/data-import/rasterUtils';
import {
    createImportPresentation,
    createRandomTemplatePresentation,
    extractGeoJsonPresentation,
    mergePresentation,
    toLegacyStyleConfig,
} from '@common/portrayal';
import {
    getNormalizedUploadType,
    pickFeatureLabelField,
} from '@common/data-import/vectorUtils';
import { createRasterSamplers } from '../raster/rasterSamplers';
import { createNonGeorefTiffLayerFactory } from '../raster/nonGeorefTiffLayer';
import { createRasterLayerFactory } from '../raster/rasterLayerFactory';
import { createKmlTextHelpers } from '../vector/kmlTextHelpers';
import { createVectorImportPipeline } from '../vector/vectorImportPipeline';
import { takeKmlPresentation } from '@common/portrayal/kmlStyleExchange';


export interface LayerDataImportDeps {
    mapInstance: { value: any };
    initialView: any;
    userDataLayers: any[];
    addManagedLayerRecord: (record: any) => any;
    createManagedVectorLayer: (options: any) => any;
    styleTemplates: Record<string, any>;
    onImportProgress?: ((progress: any) => void) | null;
}

export function useLayerDataImport({
    mapInstance,
    initialView,
    userDataLayers,
    addManagedLayerRecord,
    createManagedVectorLayer: createVectorLayer,
    onImportProgress = null,
}: LayerDataImportDeps) {
    let currentContext: ImportContext | undefined;
    let currentLease: ReturnType<typeof createOlImportResourceLease> | undefined;
    const legacyMessage = useMessage();
    // 工厂的兼容提示进入当前任务诊断，终态提示只由公共管线发布。
    const message = new Proxy(legacyMessage, { get: (target, key) =>
        currentContext ? (currentContext.message as any)[key] : (target as any)[key] });
    const gisInlet = useGisLoader();
    const createManagedVectorLayer = (options: Record<string, any>) => createVectorLayer({ ...options, importContext: currentContext });

    /** 已解析归档的URL立即从dispatcher转交任务，后续导入不得撤销已提交图层资源。 */
    function adoptDispatchResources(): void {
        // 纯解析调用仍由dispatcher保有资源，只有管线任务才能转交给图层owner。
        if (!currentContext) return;
        currentLease = createOlImportResourceLease(gisInlet.takeBlobUrls());
        currentContext.defer(currentLease.release);
    }

    /** 在逐数据集的资源作用域内执行，保留投影覆盖的串行约束。 */
    async function withContext<T>(context: ImportContext, operation: () => Promise<T>): Promise<T> {
        const previous = currentContext;
        currentContext = context;
        try { return await operation(); } finally { currentContext = previous; }
    }

    /** 仅真实建档成功才提交；取消或旧地图的迟到结果精确回收本图层。 */
    function commitLayer(id: unknown): void {
        const context = currentContext!;
        if (typeof id !== 'string' || !id.trim()) throw Object.assign(new Error('图层注册未返回有效标识'), { code: 'REGISTRATION_FAILED' });
        const map = mapInstance.value;
        const record = userDataLayers.find((item) => item.id === id);
        if (record && currentLease) {
            const release = currentLease.retain();
            const previousCleanup = record._disposeImportResources;
            record._disposeImportResources = () => { try { previousCleanup?.(); } finally { release(); } };
        }
        context.defer(() => rollbackOlImportLayer(map, userDataLayers, id));
        context.assertCurrent();
        context.setStage('committing');
        context.commit({ sceneId: context.request.sceneId, engine: 'ol', layerId: id, tocNodeId: id });
    }

    /**
     * 随机分配一套图形符号模板 + 一套标注模板（统一委托 common/portrayal，含防连续重复与均匀权重）。
     * 旧实现只在 styleTemplates 键里随机，既无标注模板也无防重复，已移除。
     * @returns {Object} 含 presentation 的样式配置对象
     */
    function getRandomStyle() {
        const presentation = createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: false });
        return { ...toLegacyStyleConfig(presentation), presentation };
    }

    /**
     * 构建标准化的图层 TOC 条目
     * @param {Object} params
     * @param {string} params.id - 图层 ID
     * @param {string} params.name - 图层名称
     * @param {string} params.layerType - 图层类型（geojson/kml/shp/tif 等）
     * @param {string} params.sourceType - 数据来源（upload/shared 等）
     * @param {number} params.featureCount - 要素数量
     * @param {Object|null} params.packet - 原始数据包
     * @param {Object|null} params.metadata - 附加元数据
     * @param {Object|null} params.capabilities - 图层能力描述
     * @returns {Object} 标准化 TOC 条目对象
     */
    function buildStandardLayerItem({
        id = '',
        name = '',
        layerType = 'geojson',
        sourceType = 'upload',
        featureCount = 0,
        packet = null,
        metadata = null,
        capabilities = null,
    }: {
        id?: string;
        name?: string;
        layerType?: string;
        sourceType?: string;
        featureCount?: number;
        packet?: any;
        metadata?: any;
        capabilities?: any;
    } = {}) {
        return createStandardItem({
            id,
            name,
            layerType,
            sourceType,
            featureCount,
            parsedData: packet,
            metadata,
            capabilities,
        });
    }

    /**
     * 懒加载 geotiff 库的 fromBlob 函数（模块级缓存）
     * @returns {Function} geotiff.fromBlob
     */    /**
     * 本次导入人工指定的源坐标系（上传区下拉）。
     * 放在 composable 作用域而非逐层透传：2D 解析链有 7 处调用 resolveSupportedProjection，
     * 逐层加参会把签名污染到每个解析分支。
     *
     * ⚠️ 该变量只在「同一时刻仅有一次导入在跑」时成立，因此由 importInFlight 强制串行：
     * 旧实现只靠注释假设调用方不会并发，两个导入重叠时后者会覆盖该值、先结束者的
     * finally 又会把它清空，导致数据被按错的 CRS 解释。
     */
    let activeOverrideCrs = '';
    /** 导入串行闸门：true 表示有导入在跑，此时拒绝新导入而不是让两者共享 activeOverrideCrs */
    let importInFlight = false;

    async function resolveSupportedProjection(
        rawProjection: any,
        fallbackProjection = 'EPSG:4326',
        label = '数据',
    ) {
        // 人工指定优先级最高：直接支持 EPSG / +proj= / WKT 文本 / 别名，失败明确报错而不是回落
        const rawForced = String(activeOverrideCrs || '').trim();
        if (rawForced) {
            const supported = await ensureProjectionAvailable(rawForced);
            if (supported) return supported;
            throw new Error(
                `${label}指定的坐标系 ${rawForced} 无法解析，请核对 EPSG 编号（如 4547）或改回自动识别。`,
            );
        }

        const rawCandidate = String(typeof rawProjection === 'string' ? rawProjection : '').trim();
        if (rawCandidate && (/^(?:WKT|PROJ):/i.test(rawCandidate) || /^\s*\+proj\s*=/.test(rawCandidate))) {
            const supported = await ensureProjectionAvailable(rawCandidate);
            if (supported) return supported;
        }

        const normalized = normalizeProjectionCode(rawProjection);
        if (!normalized) return fallbackProjection;

        const supported = await ensureProjectionAvailable(normalized);
        if (supported) return supported;

        throw new Error(
            `${label}坐标系 ${normalized} 当前不支持，请提供可识别 EPSG 定义或先转换为 EPSG:4326 / EPSG:3857。`,
        );
    }

    function reportImportProgress(state: any = {}) {
        if (currentContext && state.message && state.phase !== 'done' && state.phase !== 'error') {
            currentContext.reportProgress({ message: state.message });
        }
        if (!onImportProgress || typeof onImportProgress !== 'function') return;
        onImportProgress({
            phase: 'idle',
            total: 0,
            current: 0,
            success: 0,
            failed: 0,
            message: '',
            warnings: 0,
            errors: 0,
            timestamp: Date.now(),
            ...state,
        });
    }

    // ============================================================
    // 子模块装配（依赖注入；activeOverrideCrs / importInFlight 仍由本入口独占）
    // ============================================================

    const samplers = createRasterSamplers({
        mapInstance,
        message,
        userDataLayers,
        reportImportProgress,
    });

    const { createNonGeorefTiffLayer } = createNonGeorefTiffLayerFactory({
        mapInstance,
        message,
        initialView,
        reportImportProgress,
        addManagedLayerRecord,
        buildStandardLayerItem,
        getGeotiffFromBlob: samplers.getGeotiffFromBlob,
        getPool: samplers.getPool,
        createExtentRasterSampler: samplers.createExtentRasterSampler,
        createRasterSampler: samplers.createRasterSampler,
        buildRgbaFromBands: samplers.buildRgbaFromBands,
        projectExtentToMapView: samplers.projectExtentToMapView,
    });

    const { createManagedRasterLayer: createRasterLayer } = createRasterLayerFactory({
        mapInstance,
        message,
        addManagedLayerRecord,
        createNonGeorefTiffLayer,
        buildStandardLayerItem,
        resolveSupportedProjection,
        getGeotiffFromBlob: samplers.getGeotiffFromBlob,
        getGeotiffFromUrl: samplers.getGeotiffFromUrl,
        getPool: samplers.getPool,
        getGeoTIFFSourceCtor: samplers.getGeoTIFFSourceCtor,
        createGeoTiffSampler: samplers.createGeoTiffSampler,
        projectExtentToMapView: samplers.projectExtentToMapView,
    });

    const createManagedRasterLayer = (options: import('../raster/rasterLayerFactory').CreateManagedRasterLayerParams) => createRasterLayer({ ...options, importContext: currentContext });

    const { parseKmlTextToFeatures } = createKmlTextHelpers({
        message,
        resolveSupportedProjection,
    });

    const { parseUploadedVector, importDispatchedPackets } = createVectorImportPipeline({
        message,
        createManagedVectorLayer,
        buildStandardLayerItem,
        resolveSupportedProjection,
        reportImportProgress,
        parseKmlTextToFeatures,
        createManagedRasterLayer,
        gisInlet,
        getActiveOverrideCrs: () => activeOverrideCrs,
        getImportContext: () => currentContext,
        getRandomStyle,
        commitLayer,
        withContext,
        adoptDispatchResources,
    });

    const { projectExtentToMapView } = samplers;

    /**
     * 用户数据导入主入口
     * 根据文件类型自动分发到对应的处理管线：
     * - 文件夹/ZIP/KMZ → gisInlet.dispatch 解析后批量导入
     * - TIF/TIFF → createManagedRasterLayer 栅格处理
     * - GeoJSON/KML/SHP → parseUploadedVector 矢量处理
     *
     * @param {Object} params
     * @param {string|ArrayBuffer|Object} params.content - 文件内容
     * @param {string} params.type - 文件类型/MIME
     * @param {string} params.name - 文件名
     * @param {Array|null} [params.resources=null] - 文件夹导入时的资源列表
     */
    async function addUserDataLayer(payload: Record<string, any>, context?: ImportContext): Promise<ImportResult | ImportOutcome> {
        if (context) return runImport(payload, context);
        const map = mapInstance.value;
        const result = await executeImport({
            sceneId: 'ol-main', engine: 'ol', source: { kind: 'upload', payload },
            displayName: String(payload.name || '数据导入'), feedback: 'batch',
            signal: payload.signal, isCurrent: () => !map || mapInstance.value === map,
        }, (task) => runImport(payload, task));
        const cancelled = result.status === 'cancelled';
        reportImportProgress({ phase: cancelled ? 'idle' : result.status === 'failed' ? 'error' : 'done',
            total: result.items.length, current: result.items.length,
            success: result.counts.committed, failed: result.counts.failed,
            message: cancelled ? '' : `导入完成：成功 ${result.counts.committed}，失败 ${result.counts.failed}` });
        return result;
    }

    /** 公共任务进入OL实现；异常保持向上，交由任务层归一化。 */
    async function runImport(payload: Record<string, any>, context: ImportContext): Promise<ImportOutcome> {
        if (!mapInstance.value) throw Object.assign(new Error('二维地图尚未就绪，请稍后重试'), { code: 'ENGINE_NOT_READY' });
        if (importInFlight) throw Object.assign(new Error('上一次导入尚未完成，请稍候再试'), { code: 'IMPORT_BUSY' });
        const map = mapInstance.value;
        importInFlight = true;
        activeOverrideCrs = String(payload.overrideCrs || '').trim();
        try {
            return await withContext(context, async () => {
                context.assertCurrent();
                if (mapInstance.value !== map) throw Object.assign(new Error('地图实例已切换'), { code: 'SCENE_CHANGED' });
                await context.yieldToMain();
                await importUploadInternal(payload);
                return {};
            });
        } finally {
            activeOverrideCrs = '';
            currentLease = undefined;
            gisInlet.clearPackets();
            importInFlight = false;
        }
    }

    async function importUploadInternal({
        content,
        type,
        name,
        resources,
        file = null,
        presentation = null,
    }: Record<string, any>) {
        const isFolderImport = Array.isArray(resources) && resources.length > 0;
        const normalizedType = isFolderImport
            ? 'directory'
            : getNormalizedUploadType(type, name);

        // 从 resources 中提取 TIF File 对象，用于大文件 Worker 解码路径
        let tifFile = file;

        if (!tifFile && isFolderImport && resources.length === 1) {
            const rName = resources[0]?.name || '';
            if (/\.(tiff?|tif)$/i.test(rName)) {
                tifFile = resources[0];
            }
        }

        try {
            reportImportProgress({
                phase: 'validating',
                message: `正在校验文件：${name || (isFolderImport ? '文件夹导入' : '未命名文件')}`,
            });

            const isArchiveOrFolder = isFolderImport || normalizedType === 'zip' || normalizedType === 'kmz';
            // 解压/分发路径由 gisInlet.dispatch 在展开前完成大体积确认，这里不重复弹窗
            if (!isArchiveOrFolder) {
                await confirmLargeFileImport(currentContext, {
                    name: name || '未命名文件',
                    content,
                    file,
                    resources,
                });
            }

            if (isArchiveOrFolder) {
                reportImportProgress({
                    phase: 'dispatching',
                    message: isFolderImport
                        ? '正在递归扫描文件夹并识别数据集...'
                        : '正在解析压缩包并识别数据集...',
                });

                const dispatched = await gisInlet.dispatch(
                    isFolderImport
                        ? { resources, type: normalizedType, name, overrideCrs: activeOverrideCrs }
                        : { content, type: normalizedType, name, overrideCrs: activeOverrideCrs },
                    {
                        message: currentContext!.message,
                        signal: currentContext!.signal,
                        onProgress: currentContext!.reportProgress,
                        itemId: currentContext!.itemId,
                        waitForInput: currentContext!.waitForInput,
                        yieldToMain: currentContext!.yieldToMain,
                    },
                );
                adoptDispatchResources();

                await importDispatchedPackets(
                    dispatched,
                    normalizedType,
                    name,
                    isFolderImport
                        ? '文件夹批量导入'
                        : normalizedType === 'kmz'
                          ? 'KMZ 批量导入'
                          : 'ZIP 批量导入',
                    tifFile,
                    currentContext!,
                );

                return;
            }

            if (isTiffType(normalizedType)) {
                const tifName = name || `栅格_${Date.now()}.tif`;
                const buffer = content instanceof ArrayBuffer ? content : null;
                if (!buffer) throw new Error('TIF 数据读取失败');

                currentContext!.setStage('preparing');
                const rasterId = await createManagedRasterLayer({
                    name: tifName,
                    type: normalizedType,
                    sourceType: 'upload',
                    data: buffer,
                    fitView: true,
                    file,
                    overrideCrs: activeOverrideCrs || undefined,
                });
                reportImportProgress({
                    phase: 'done',
                    total: 1,
                    current: 1,
                    success: 1,
                    failed: 0,
                    message: `导入完成：${tifName}`,
                });
                commitLayer(rasterId);
                return;
            }

            currentContext!.setStage('parsing');
            const { features, snapshot } = await parseUploadedVector({
                content,
                type: normalizedType,
                name,
            });
            if (!features.length) throw new Error('无有效数据');
            const labelField = pickFeatureLabelField(features);
            const standardTocItem = buildStandardLayerItem({
                name,
                layerType: normalizedType,
                sourceType: 'upload',
                featureCount: features.length,
                metadata: {
                    labelField,
                    // 直传路径同样要写 sourceCrs：属性面板据此显示「判成了什么」
                    sourceCrs: snapshot?.sourceCrs || '',
                },
            });

            const isKmlOrKmz = /^(kml|kmz)$/i.test(String(normalizedType || ''));
            // 本系统导出件携带 StyleDocument sidecar：优先注入精确符号文档；
            // 普通 KML/KMZ 无 sidecar 时交由 createImportPresentation 走 preserve，不随机覆盖。
            const sidecarPresentation = isKmlOrKmz ? takeKmlPresentation(features) : null;
            // 无 sidecar 时把实际有值的标注字段写入表达；sidecar（导出件再导入）优先，保证样式往返可复现。
            const kmlPresentation = sidecarPresentation ?? (isKmlOrKmz && labelField
                ? mergePresentation(createImportPresentation(String(normalizedType || ''), name), { label: { field: labelField } })
                : null);
            const isGeoJsonType = /^(geojson|json)$/i.test(String(normalizedType || ''));
            const geojsonPresentation = isGeoJsonType && snapshot?.geojson
                ? extractGeoJsonPresentation(snapshot.geojson)
                : null;
            if (geojsonPresentation?.sourcePolicy === 'preserve' && geojsonPresentation.sourceStyles) {
                features.forEach((feature: any, index: number) => {
                    const key = String(feature.getId?.() ?? feature.get?.('id') ?? feature.get?.('ID') ?? `f-${index + 1}`);
                    if (!feature.get?.('_sourcePresentation') && geojsonPresentation.sourceStyles?.[key]?.symbol) {
                        feature.set?.('_sourcePresentation', geojsonPresentation.sourceStyles[key], true);
                    }
                });
            }
            // 跨引擎投递（3D → 2D / 矢量化回流）> GeoJSON 自带样式/sidecar > KML 样式/sidecar > 随机模板。
            const incomingPresentation =
                presentation && typeof presentation === 'object' ? presentation : null;
            currentContext!.assertCurrent();
            currentContext!.setStage('preparing');
            const vectorLayerId = await createManagedVectorLayer({
                name,
                type: normalizedType,
                sourceType: 'upload',
                features,
                styleConfig: incomingPresentation
                    ? { presentation: incomingPresentation }
                    : geojsonPresentation
                      ? { presentation: geojsonPresentation }
                      : kmlPresentation
                        ? { presentation: kmlPresentation }
                        : isKmlOrKmz
                          ? undefined
                          : getRandomStyle(),
                autoLabel: true,
                metadata: {
                    labelField,
                    sourceCrs: snapshot?.sourceCrs || '',
                    standardTocItem,
                },
                fitView: true,
            });

            if (vectorLayerId && snapshot?.geojson) {
                rememberSourceSnapshot(vectorLayerId, {
                    geojson: snapshot.geojson,
                    sourceCrs: snapshot.sourceCrs || 'EPSG:4326',
                    targetCrs: 'EPSG:4326',
                    featureCount: features.length,
                });
            }
            reportImportProgress({
                phase: 'done',
                total: 1,
                current: 1,
                success: 1,
                failed: 0,
                message: `导入完成：${name || '上传图层'}`,
            });
            commitLayer(vectorLayerId);
        } catch (e: any) {
            // 用户提示统一由 addUserDataLayer 的公共任务收口，
            // 这里只负责面板进度条的反馈，并向上抛出便于识别不支持投影
            const cancelled = e?.code === 'CANCELLED';
            reportImportProgress({
                phase: cancelled ? 'idle' : 'error',
                message: cancelled ? '' : `导入失败：${e.message}`,
            });
            throw e;
        }
    }

    return {
        createManagedRasterLayer,
        projectExtentToMapView,
        addUserDataLayer,
        parseUploadedVector,
        isTiffType,
    };
}
