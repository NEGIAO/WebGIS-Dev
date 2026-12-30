/**
 * useCesiumDataImport.js
 * Cesium 3D 场景数据导入 composable（主入口）
 *
 * 管理数据源生命周期，按格式分发到对应 loader 模块。
 * 各格式的具体加载逻辑已拆分至 loaders/ 目录下。
 */

import { getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { getExtension } from './loaders/utils';
import {
    applyOnImport,
    reapplyAllOnTerrainChange,
} from '../terrain/groundPlacementService';
import {
    clearPendingGroundFits,
    dropPendingGroundFit,
    isTerrainReady,
} from '../terrain/terrainReadiness';
import { evaluateImportTerrainFallback } from '../terrain/importTerrainFallback';
import { MATERIAL_MODES, applyTilesetMaterial } from './loaders/tileset/tilesetMaterial';
import { createCesiumImportResources } from './cesiumImportResources';
import { observeCesiumImportHealth } from './cesiumImportHealth';
import { registerImportPort, executeImport, ImportPipelineError, submitImportInput, cancelImportTask, type ImportContext, type ImportRequest, type ImportResult, type ImportFeedback, type LayerRef } from '@common/data-import/pipeline';
import type { GisDispatchInput } from '@common/data-import/gisUploadPayload';
import { createGltfRepositionTools } from './gltfReposition';
import { createRasterHeightMeshBuilder } from './rasterHeightMesh';
import { createRasterNoDataSetter } from './rasterNoData';
import { createDataSourceLifecycle, createDynamicSourceRenderLeaseTracker } from './dataSourceLifecycle';
import { createDataSourceOps } from './dataSourceOps';
import { useCesiumLayersStore } from '@cesium-domain/stores/cesiumLayers';
import { WEB_MERCATOR_WKIDS, registerI3SProjectionAdapter } from '../layers/i3sWebMercator';
import { withCesiumTilesetResourceBudget } from '../resourceBudget';
import { ASSET_BASE_URL } from '@/config/publicRuntime';

const TILESET_JSON_INDICATOR = 'tileset.json';

let importSceneSequence = 0;
/**
 * @param {Object} options
 * @param {Function} options.getViewer - 获取 Cesium Viewer 实例的闭包
 * @param {Function} options.getCesium - 获取 Cesium 命名空间的闭包
 * @param {Object}  options.message - useMessage() 返回的消息实例
 * @param {Object}  [options.heightSampler] - useCesiumHeightSampler 返回的采样器
 * @returns {{ getViewer, loadDataFile, loadDataFiles, loadedDataSources, removeDataSource, clearAllDataSources,
 *    flyToDataSource, pendingGltfFile, repositionTarget, loadGltfWithUserCoords,
 *    cancelPendingGltf, startGltfReposition, confirmGltfReposition, cancelGltfReposition,
 *    stretchRasterToHeight, importTilesetFromDirectory, setTilesetHeight,
 *    MATERIAL_MODES, applyTilesetMaterial, fitTilesetToTerrain, loadSampleTileset }}
 */
export function useCesiumDataImport({
    getViewer,
    getCesium,
    message,
    heightSampler,
    isActive = () => true,
    disableTerrain,
}: {
    getViewer: any;
    getCesium: any;
    message: any;
    heightSampler?: any;
    isActive?: () => boolean;
    /** 导入贴地失败 / 高度异常为 0 时主动关闭真实地形；返回是否实际触发切换 */
    disableTerrain?: () => boolean;
}) {
    /** @type {import('vue').Ref<Array>} */
    // shallowRef：记录内持有 Cesium DataSource/tileset/entity 原生句柄，
    // 深代理会让同一对象在场景与 Vue 侧出现双身份（下游被迫处处 toRaw），
    // 且所有写入点均为整组替换（loaders/filter/同步），无深度响应依赖
    const loadedDataSources = shallowRef<any[]>([]);
    const sceneId = `cesium-scene-${++importSceneSequence}`;
    let disposed = false;
    const isSceneCurrent = () => !disposed && isActive();
    const healthDisposers = new Map<string, () => void>();
    const pendingModels = new Map<string, any>();
    const dynamicLeases = createDynamicSourceRenderLeaseTracker({ getViewer, isActive, loadedDataSources });
    let registrationValidator: ((records: any[]) => void | Promise<void>) | undefined;
    /**
     * Engine TOC binding supplies the commit acknowledgement.
     * 允许返回 Promise：管理能力（adapter）与元数据店存在装配时序，
     * 校验方需要一两个微任务来吸收该时序，否则会误判「未进入 TOC」。
     */
    function setRegistrationValidator(validate?: (records: any[]) => void | Promise<void>) { registrationValidator = validate; }
    const pendingGltfFile = ref<any>(null);
    const repositionTarget = ref<any>(null);

    const nextId: { current: number } = { current: 0 };
    /** @type {Map<string, { data: Float32Array, width: number, height: number, bbox: object, heightMesh?: any, canvas?: HTMLCanvasElement }>} */
    const rasterCache = new Map();

    /**
     * 提示文案统一取 TOC 当前显示名：导入记录里的 `name` 是导入期快照，
     * 用户在 TOC 重命名后仍是旧值（曾出现「已定位到 旧文件名」）。
     */
    const getLayerName = (id: any, fallback: any) => {
        try {
            const name = useCesiumLayersStore().getRecord?.(String(id))?.name;
            return name || fallback;
        } catch {
            return fallback;
        }
    };

    // GLTF 坐标弹窗状态：busy=坐标提交后的加载中；error=上次提交的失败信息（保留在弹窗内展示）
    const gltfLoading = ref(false);
    const gltfLoadError = ref('');

    // ============================================================
    // 构建各 loader 共享的上下文
    // ============================================================

    const loaderCtx = () => {
        ensureTerrainRefitWatcher();
        return {
            getCesium,
            getViewer,
            message,
            loadedDataSources,
            nextId,
            heightSampler,
        };
    };
    // ============================================================
    // 子模块装配（依赖注入，闭包状态仍由本 composable 唯一持有）
    // ============================================================

    const {
        loadGltfWithUserCoords: legacyLoadGltfWithUserCoords,
        cancelPendingGltf: legacyCancelPendingGltf,
        startGltfReposition,
        confirmGltfReposition,
        cancelGltfReposition,
    } = createGltfRepositionTools({
        getCesium,
        getViewer,
        message,
        loadedDataSources,
        nextId,
        pendingGltfFile,
        repositionTarget,
        gltfLoading,
        gltfLoadError,
    });

    const { stretchRasterToHeight } = createRasterHeightMeshBuilder({
        getCesium,
        getViewer,
        message,
        loadedDataSources,
        rasterCache,
    });

    const { setRasterNoData, setRasterColorRamp } = createRasterNoDataSetter({
        getCesium,
        getViewer,
        message,
        loadedDataSources,
        rasterCache,
    });

    const { registerExternalDataSource, flyToDataSource, setTilesetHeight } =
        createDataSourceOps({ getCesium, getViewer, message, loadedDataSources, nextId, loaderCtx, getLayerName });

    const { removeDataSource, clearAllDataSources: clearDataSourcesInternal } = createDataSourceLifecycle({
        getCesium,
        getViewer,
        message,
        loadedDataSources,
        rasterCache,
        cancelPendingGltf,
        getLayerName,
    });

    // ============================================================
    // 地形切换 → 矢量补齐高度参考 / 3D Tiles 重配准（关闭时恢复原始位姿）
    // ============================================================

    let terrainWatcherInstalled = false;
    let terrainWatcherViewer: any = null;
    let refitEpoch = 0;
    let removeTerrainWatcher: (() => void) | undefined;

    /** 幂等挂载 terrainProviderChanged 监听；viewer 未就绪时静默，等下次加载再试 */
    function ensureTerrainRefitWatcher() {
        const viewer = getViewer();
        // 按 viewer 身份判重：token 重试会重建 viewer，旧监听已随旧 viewer 失效，
        // 必须对新 viewer 重新挂载（而不是布尔守卫直接 return）
        if (terrainWatcherInstalled && terrainWatcherViewer === viewer) return;
        const changed = viewer?.scene?.terrainProviderChanged;
        if (!changed?.addEventListener) return;

        removeTerrainWatcher?.();
        terrainWatcherInstalled = false;

        const onTerrainChanged = async () => {
            const epoch = ++refitEpoch;
            const Cesium = getCesium();
            const v = getViewer();
            if (!Cesium || !v) return;

            /**
             * 统一门面接管「地形切换后的重贴」：
             * 3D Tiles 重配准、矢量补 clamp、glTF 相对地形，全在策略里分派，
             * 调用方不再按类型写分支（这正是过去「只重贴 3D Tiles、矢量漏掉」的根因）。
             */
            const summary = await reapplyAllOnTerrainChange({
                records: loadedDataSources.value,
                viewer: v,
                Cesium,
            });
            // 期间用户又切了一次地形：本轮作废，让最新一轮接管
            if (epoch !== refitEpoch || disposed || !v || v.isDestroyed?.()) return;
            // 队列里的待补做请求已被本轮覆盖（记录都在 loadedDataSources 内），直接清空
            if (!summary.skipped) clearPendingGroundFits();

            if (summary.fitted > 0) {
                loadedDataSources.value = [...loadedDataSources.value];
                message?.info?.(summary.skipped
                    ? `地形已关闭，${summary.fitted} 个图层已恢复原始高程`
                    : `地形已切换，${summary.fitted} 个图层已重新贴合地形`);
            }
            if (summary.failed > 0) {
                message?.warning?.(`${summary.failed} 个图层贴合地形失败，可在图层目录右键「贴合地形」重试`);
            }
        };
        const remove = changed.addEventListener(onTerrainChanged);
        removeTerrainWatcher = typeof remove === 'function'
            ? remove
            : () => changed.removeEventListener?.(onTerrainChanged);
        terrainWatcherInstalled = true;
        terrainWatcherViewer = viewer;
    }

    if (getCurrentScope()) onScopeDispose(() => {
        disposed = true;
        stopActiveWatch();
        unregisterImportPort();
        for (const dispose of healthDisposers.values()) dispose();
        healthDisposers.clear();
        dynamicLeases.dispose();
        refitEpoch += 1;
        removeTerrainWatcher?.();
        terrainWatcherInstalled = false;
        terrainWatcherViewer = null;
        for (const record of loadedDataSources.value) dropPendingGroundFit(record.id);
    });

    /**
     * 导入即贴地：**唯一入口**。
     * 监听 loadedDataSources 的新增记录，交给门面按类型分派；
     * 地形未就绪时门面会自动入队，等地形就绪后由 terrainProviderChanged 统一补做。
     */
    const groundAppliedIds = new Set<string>();

    /**
     * 导入贴地异常兜底：真实地形开启时若贴地失败或高度异常为 0，
     * 主动关闭真实地形（切回平面地形）并在消息中提醒，避免数据落到 0 m 或被地形遮挡。
     * @param record 本次导入记录
     * @param result applyOnImport 结果（异常时传失败结果）
     * @param provider 贴地开始时的 terrainProvider，用于丢弃过期结果
     */
    function handleImportGroundResult(record: any, result: any, provider: any) {
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || viewer.isDestroyed?.()) return;
        if (viewer.terrainProvider !== provider) return;
        if (!isTerrainReady(viewer, Cesium)) return;
        if (!loadedDataSources.value.some((item) => item?.id === record?.id)) return;
        const verdict = evaluateImportTerrainFallback(record, result);
        if (!verdict.disableTerrain) return;
        if (disableTerrain?.() !== true) return;
        const name = getLayerName(record.id, record.name) || record.id;
        const text = verdict.reason === 'zero-height'
            ? `图层「${name}」高度异常为 0 m，已自动关闭真实地形并切换为平面地形（可在工具栏重新开启地形）`
            : `图层「${name}」贴地失败，已自动关闭真实地形并切换为平面地形（可在工具栏重新开启地形）`;
        message?.warning?.(text, { closable: true, duration: 8000 });
        console.warn('[贴地] 导入贴地异常，已自动关闭真实地形:', record?.id, verdict);
    }

    watch(
        loadedDataSources,
        (list) => {
            // 外部注册的数据源不会经过 loaderCtx，也需要监听后续地形切换。
            ensureTerrainRefitWatcher();
            const Cesium = getCesium();
            const viewer = getViewer();
            if (!Cesium || !viewer) return;

            const provider = viewer.terrainProvider;
            const alive = new Set<string>();
            for (const record of list || []) {
                alive.add(record.id);
                if (groundAppliedIds.has(record.id)) continue;
                groundAppliedIds.add(record.id);
                void applyOnImport({ record, viewer, Cesium })
                    .then((result) => handleImportGroundResult(record, result, provider))
                    .catch((error) => {
                        console.warn('[贴地] 导入贴地执行异常:', record?.id, error);
                        handleImportGroundResult(record, { ok: false, reason: 'sample-failed' }, provider);
                    });
            }
            // 记录被移除：清理去重表与待补做队列，避免持有已销毁句柄
            [...groundAppliedIds].forEach((id) => {
                if (alive.has(id)) return;
                groundAppliedIds.delete(id);
                dropPendingGroundFit(id);
            });
        },
        // 优先于 useCesiumLayerAdapter 的 presentation.sync()（同为 pre flush，本 watcher 注册更早），
        // 让贴地状态先就绪再进行符号编译，避免先编非贴地轮廓再翻贴地的双倍重建。
        { flush: 'pre' },
    );
    // ============================================================
    // 主入口：按扩展名分发
    // ============================================================

    /** Parse/load one file inside an existing pipeline item; never starts another task. */
    async function loadDataFileInternal(file: File, baseCtx: any, overrideCrs = ''): Promise<any> {
        const ext = getExtension(file.name);
        switch (ext) {
            case 'geojson':
            case 'json':
                return file.name.toLowerCase().includes(TILESET_JSON_INDICATOR)
                    ? (await import('./loaders/tilesetLoader')).loadTilesetJSON({ file, ...baseCtx })
                    : (await import('./loaders/geojsonLoader')).loadGeoJSON({ file, overrideCrs, ...baseCtx });
            case 'csv': case 'txt': case 'wkt': {
                const [text, { parseCsvToGeoJSON, parseWktToGeoJSON }, { detectSridHeader }, { loadGeoJSON }] = await Promise.all([
                    file.text(), import('@common/data-import/parsers/tabularParser'),
                    import('@common/data-import/crs/crsUtils'), import('./loaders/geojsonLoader'),
                ]);
                const data = ext === 'csv' ? parseCsvToGeoJSON(text) : parseWktToGeoJSON(text);
                if (!data?.features?.length) throw new Error('没有可识别的坐标或 WKT 几何数据');
                const rawBytes = file.size || new TextEncoder().encode(text).byteLength;
                return loadGeoJSON({ file: new File([], `${file.name}.geojson`, { type: 'application/geo+json' }), geojsonData: data, rawBytes, overrideCrs: overrideCrs || detectSridHeader(text), ...baseCtx });
            }
            case 'kml': return (await import('./loaders/kmlLoader')).loadKML({ file, overrideCrs, ...baseCtx });
            case 'kmz': return (await import('./loaders/kmlLoader')).loadKMZ({ file, overrideCrs, ...baseCtx });
            case 'shp': return (await import('./loaders/shpLoader')).loadSHP({ file, overrideCrs, ...baseCtx });
            case 'glb': case 'gltf': return (await import('./loaders/gltfLoader')).loadGLTF({ file, ...baseCtx, heightSampler });
            case 'tif': case 'tiff': return (await import('./loaders/geotiffLoader')).loadGeoTIFF({ file, overrideCrs, ...baseCtx, rasterCache });
            case 'czml': return (await import('./loaders/czmlLoader')).loadCZML({ file, ...baseCtx });
            case 'zip': return (await import('./loaders/tilesetLoader')).loadTilesetFromZip({ zipFile: file, ...baseCtx });
            default: throw new ImportPipelineError('UNSUPPORTED_FORMAT', `不支持的文件格式：.${ext}`);
        }
    }

    /** Coordinate retries retain the original item and Blob; each request has a fresh identity. */
    async function completePendingModel(result: any, context: ImportContext, baseCtx: any) {
        if (!result?.needsCoordInput) return result;
        let attempt = 0;
        const pending: any = { ...result, name: result.file.name, taskId: context.taskId, itemId: context.itemId };
        const queueKey = `${context.taskId}:${context.itemId}`;
        pendingModels.set(queueKey, pending);
        pendingGltfFile.value ||= pending;
        try {
            while (true) {
                context.assertCurrent();
                const requestId = `${queueKey}:coordinates:${++attempt}`;
                pending.requestId = requestId;
                const input = context.waitForInput<any>({ requestId, prompt: `设置 ${pending.name} 的坐标`, validate(value) {
                    const coords = value as any;
                    return Number.isFinite(coords?.lng) && Math.abs(coords.lng) <= 180 && Number.isFinite(coords?.lat) && Math.abs(coords.lat) <= 90
                        ? undefined : '请输入有效经纬度';
                } });
                const coords = await input;
                gltfLoading.value = true; gltfLoadError.value = '';
                pending.position = { ...coords };
                try {
                    const { loadGltfWithCoords } = await import('./loaders/gltfLoader');
                    const model = await loadGltfWithCoords(baseCtx.getCesium(), baseCtx.getViewer(), result.blobUrl, pending.name, coords, context.signal, context);
                    const record = { id: `gltf_${++nextId.current}`, type: 'gltf', name: pending.name, entity: model,
                        blobUrl: result.blobUrl, position: { ...coords }, modelBaseHeight: Number(coords.height) || 0, modelHeightOffset: Number(coords.height) || 0 };
                    baseCtx.loadedDataSources.value = [...baseCtx.loadedDataSources.value, record];
                    return record;
                } catch (error) {
                    context.assertCurrent();
                    gltfLoadError.value = error instanceof Error ? error.message : String(error);
                } finally { gltfLoading.value = false; }
            }
        } finally {
            pendingModels.delete(queueKey);
            if (pendingGltfFile.value?.taskId === pending.taskId && pendingGltfFile.value?.itemId === pending.itemId)
                pendingGltfFile.value = pendingModels.values().next().value || null;
        }
    }

    /** Publish the existing registry only after all loader side effects have an owned rollback. */
    async function importItem(context: ImportContext, loader: (baseCtx: any) => Promise<any>) {
        const viewer = getViewer(); const Cesium = getCesium();
        if (!viewer || !Cesium || viewer.isDestroyed?.()) throw new ImportPipelineError('ENGINE_NOT_READY', 'Cesium 3D 场景未就绪，请稍后重试');
        const owned = createCesiumImportResources(context, viewer, Cesium);
        const baseCtx = { ...owned, nextId, heightSampler };
        context.reportProgress({ stage: 'preparing', message: '正在准备三维数据…' });
        await context.yieldToMain();
        const result = await completePendingModel(await loader(baseCtx), context, baseCtx);
        if (!result) throw new ImportPipelineError('CANCELLED', '已取消数据选择');
        const records = owned.loadedDataSources.value;
        if (!records.length || records.some((record) => !record.id || !record.entity)) throw new ImportPipelineError('REGISTER_FAILED', '未获得有效的三维图层');
        const ids = new Set(records.map((record) => record.id));
        context.defer(() => {
            for (const id of ids) { healthDisposers.get(id)?.(); healthDisposers.delete(id); rasterCache.delete(id); }
            loadedDataSources.value = loadedDataSources.value.filter((record) => !ids.has(record.id));
        });
        context.assertCurrent();
        context.setStage('committing');
        for (const record of records) healthDisposers.set(record.id, observeCesiumImportHealth(record, sceneId));
        loadedDataSources.value = [...loadedDataSources.value, ...records];
        const refs: LayerRef[] = records.map((record) => ({ sceneId, engine: 'cesium', layerId: record.id, tocNodeId: `cesium:${record.id}` }));
        if (!registrationValidator) throw new ImportPipelineError('ENGINE_NOT_READY', '三维图层管理尚未就绪，请稍后重试');
        await registrationValidator(records);
        context.commit(refs);
        await owned.afterCommit();
        viewer.scene?.requestRender?.();
        return refs;
    }

    /** Group SHP companions without bypassing per-item failure handling. */
    async function importFilesInContext(context: ImportContext, files: File[], overrideCrs = '') {
        const groups = new Map<string, { file?: File; sidecars: File[] }>();
        const standalone: File[] = [];
        for (const file of files) {
            const ext = getExtension(file.name);
            if (['shp', 'dbf', 'shx', 'prj', 'cpg'].includes(ext)) {
                const key = String((file as any).webkitRelativePath || file.name).replace(/\.[^.]+$/, '').toLowerCase();
                const group = groups.get(key) || { sidecars: [] };
                if (ext === 'shp') group.file = file; else group.sidecars.push(file);
                groups.set(key, group);
            } else standalone.push(file);
        }
        const jobs: Array<{ id: string; bytes: number; load: (item: ImportContext) => Promise<any> }> = [];
        for (const [key, group] of groups) {
            const members = [group.file, ...group.sidecars].filter(Boolean) as File[];
            jobs.push({
                id: `shp:${key}`,
                bytes: members.reduce((sum, file) => sum + (Number(file.size) || 0), 0),
                load: (item) => importItem(item, async (baseCtx) => {
                    if (!group.file) throw new ImportPipelineError('MISSING_COMPANION', '缺少配套的 .shp 主文件');
                    return (await import('./loaders/shpLoader')).loadSHP({ file: group.file, sidecarFiles: group.sidecars, overrideCrs, ...baseCtx });
                }),
            });
        }
        for (const [index, file] of standalone.entries()) jobs.push({
            id: `file:${index}:${file.name}`,
            bytes: Number(file.size) || 0,
            load: (item) => importItem(item, (baseCtx) => loadDataFileInternal(file, baseCtx, overrideCrs)),
        });
        if (!jobs.length) throw new ImportPipelineError('EMPTY_INPUT', '未选择可导入的数据');
        const totalBytes = jobs.reduce((sum, job) => sum + job.bytes, 0);
        let processedBytes = 0;
        // Bound peak CPU/GPU allocations: a failed sibling still leaves later datasets importable.
        for (const [index, job] of jobs.entries()) {
            context.assertCurrent();
            context.reportProgress({
                stage: 'preparing',
                message: `正在导入第 ${index + 1}/${jobs.length} 项`,
                ...(totalBytes > 0
                    ? { loaded: Math.min(totalBytes, processedBytes), total: totalBytes, unit: 'bytes' as const }
                    : {}),
            });
            await context.runItem(job.id, job.load);
            processedBytes += job.bytes;
        }
    }

    /** Registered engine port is also used by shared upload/fetch/Agent entry points. */
    async function executeRequest(request: ImportRequest, context: ImportContext) {
        const source = request.source;
        if (source.kind === 'upload') {
            const payload = source.payload as GisDispatchInput;
            const files: File[] = [];
            /** Preserve File objects for 3D Tiles/KMZ, while reading every drag directory batch. */
            async function collect(resource: any, parent = ''): Promise<void> {
                context.assertCurrent();
                if (resource.isDirectory) {
                    const reader = resource.createReader();
                    while (true) {
                        const entries: any[] = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
                        if (!entries.length) break;
                        for (const child of entries) await collect(child, `${parent}${resource.name}/`);
                    }
                } else if (resource.isFile) {
                    const file = await new Promise<File>((resolve, reject) => resource.file(resolve, reject));
                    Object.defineProperty(file, 'webkitRelativePath', { value: `${parent}${file.name}`, configurable: true });
                    files.push(file);
                } else files.push(resource as File);
            }
            for (const [index, resource] of (payload?.resources || []).filter(Boolean).entries()) {
                try { await collect(resource); }
                catch (error) { await context.runItem(`read:${index}`, () => { throw error; }); }
            }
            if (!files.length && payload?.content && typeof payload.content === 'object' && !(payload.content instanceof Blob) && !(payload.content instanceof ArrayBuffer) && !ArrayBuffer.isView(payload.content) && typeof (payload.content as any).type === 'string' && /\.(geo)?json$/i.test(String(payload.name || 'data.geojson'))) {
                return importItem(context, async (baseCtx) => (await import('./loaders/geojsonLoader')).loadGeoJSON({
                    file: new File([], payload.name || 'data.geojson', { type: 'application/geo+json' }),
                    geojsonData: payload.content, overrideCrs: payload?.overrideCrs || '', ...baseCtx,
                }));
            }
            if (!files.length && payload?.content !== undefined) files.push(new File([typeof payload.content === 'string' ? payload.content : JSON.stringify(payload.content)], payload.name || 'data.geojson'));
            if (!files.length) return; // Individual read failures already have explicit receipts.
            // 在解析 3D Tiles 或任意数据前检测体积，超过阈值则在遮罩内提醒崩溃风险并尊重用户选择
            const { confirmLargeFileImport } = await import('@common/data-import/largeFileConfirm');
            await confirmLargeFileImport(context, {
                name: payload?.name || files[0]?.name || '导入数据',
                files,
            });
            if (files.length > 1 && files.some((file) => /(^|[/\\])tileset\.json$/i.test((file as any).webkitRelativePath || file.name))) {
                const fileMap: Record<string, Blob> = {};
                for (const file of files) fileMap[(file as any).webkitRelativePath || file.name] = file;
                return importItem(context, async (baseCtx) => (await import('./loaders/tilesetLoader')).loadTilesetFromFileMap({ fileMap, sourceName: payload.name || '3D Tiles', ...baseCtx }));
            }
            return importFilesInContext(context, files, payload?.overrideCrs || '');
        }
        if (source.kind === 'sample') {
            const modelSamples: Record<string, { path: string; name: string }> = {
                drone: { path: 'glb/drone.glb', name: '无人机模型' },
                player: { path: 'glb/player/UAL1_Standard.glb', name: '人物模型' },
            };
            const localModel = modelSamples[String(source.sample)];
            if (localModel) return importItem(context, async (baseCtx) => (await import('./loaders/gltfLoader')).loadGltfFromUrl({
                url: new URL(`${ASSET_BASE_URL}${localModel.path}`, document.baseURI).href,
                name: localModel.name, ...baseCtx,
            }));
            const zipSamples: Record<string, { path: string; name: string }> = {
                henuJinming: { path: 'ShareData/河南大学金明校区/HENU_三维建模GLB.zip', name: '河南大学金明校区 1:1 三维建模' },
            };
            const localZip = zipSamples[String(source.sample)];
            if (localZip) return importItem(context, async (baseCtx) => {
                const url = new URL(`${ASSET_BASE_URL}${localZip.path}`, document.baseURI).href;
                context.reportProgress({ stage: 'fetching', message: `正在下载「${localZip.name}」…` });
                const response = await fetch(url, { signal: context.signal });
                if (!response.ok) {
                    throw new ImportPipelineError(`HTTP_${response.status}`, `样例「${localZip.name}」加载失败：HTTP ${response.status} — ${url}`, response.status);
                }
                const blob = await response.blob();
                const zipFile = new File([blob], localZip.name, { type: 'application/zip' });
                return (await import('./loaders/tilesetLoader')).loadTilesetFromZip({ zipFile, ...baseCtx });
            });
            const sampleKey = String(source.sample || 'city');
            return importItem(context, async (baseCtx) => {
                const m = await import('./loaders/tilesetLoader');
                const loaders: Record<string, (options: any) => Promise<any>> = { city: m.loadSampleTileset, baimo: m.loadSampleBaimoTileset, ion: m.loadSampleIonTileset, i3s: m.loadSampleI3sTileset, discreteLOD: m.loadSampleDiscreteLODTileset };
                const loader = loaders[sampleKey];
                if (!loader) throw new ImportPipelineError('INVALID_SOURCE', '未知的样例数据');
                return loader(baseCtx);
            });
        }
        if (source.kind === 'url-model') return importItem(context, async (baseCtx) => (await import('./loaders/gltfLoader')).loadGltfFromUrl({ url: String(source.url || ''), name: source.name, ...baseCtx }));
        if (source.kind === 'directory') return importItem(context, async (baseCtx) => (await import('./loaders/tilesetLoader')).importTilesetFromDirectory(baseCtx));
        if (source.kind === 'url-tileset') return importItem(context, async (baseCtx) => {
            const C = baseCtx.getCesium(); const viewer = baseCtx.getViewer();
            const url = String(source.url || '').trim();
            if (!/^https?:\/\//i.test(url)) throw new ImportPipelineError('INVALID_SOURCE', '请输入完整的 http(s) 数据地址');
            let handle: any; let tileset: any;
            let projection: ReturnType<typeof registerI3SProjectionAdapter> | undefined;
            if (source.protocol === 'i3s') {
                projection = registerI3SProjectionAdapter(C, url);
                context.defer(() => projection?.release());
                handle = await C.I3SDataProvider.fromUrl(url, { cesium3dTilesetOptions: withCesiumTilesetResourceBudget({ maximumScreenSpaceError: 4, enableCollision: true }) });
                if (projection.wkid != null && projection.wkid !== 4326 && !WEB_MERCATOR_WKIDS.has(projection.wkid)) throw new Error(`I3S 空间参考 EPSG:${projection.wkid} 暂不支持`);
                tileset = handle.layers?.[0]?._tileset;
                if (!tileset) throw new Error('I3S 数据未提供可管理的 tileset');
            } else { handle = await C.Cesium3DTileset.fromUrl(url, withCesiumTilesetResourceBudget({ maximumScreenSpaceError: 4 })); tileset = handle; }
            viewer.scene.primitives.add(handle);
            const { fitTilesetToTerrain } = await import('./loaders/tileset/tilesetTerrainFit');
            const fit = await fitTilesetToTerrain({ tileset, viewer, Cesium: C, rootJsonUrl: source.protocol === 'i3s' ? null : url, message: baseCtx.message });
            const record = { id: `tileset_${++nextId.current}`, name: source.name || (source.protocol === 'i3s' ? '远程 I3S' : '远程 3D Tiles'), type: '3dtiles',
                entity: handle, ...(handle !== tileset ? { tileset } : {}), ...fit, terrainFitSamples: fit.baseSamples, materialMode: 'none',
                ...(projection ? { disposeImport: () => projection?.release() } : {}) };
            baseCtx.loadedDataSources.value = [record];
            await viewer.flyTo(tileset);
            return record;
        });
        if (source.kind === 'ion-asset') return importItem(context, async (baseCtx) => {
            const C = baseCtx.getCesium(); const viewer = baseCtx.getViewer();
            const assetId = Number(source.assetId);
            if (!Number.isSafeInteger(assetId) || assetId < 1) throw new ImportPipelineError('INVALID_SOURCE', 'Ion Asset ID 必须为正整数');
            const failures: unknown[] = [];
            let tileset: any;
            try { tileset = await C.Cesium3DTileset.fromIonAssetId(assetId, withCesiumTilesetResourceBudget({ maximumScreenSpaceError: 4 })); }
            catch (error) { context.assertCurrent(); failures.push(error); }
            if (tileset) {
                viewer.scene.primitives.add(tileset);
                const { fitTilesetToTerrain } = await import('./loaders/tileset/tilesetTerrainFit');
                const fit = await fitTilesetToTerrain({ tileset, viewer, Cesium: C, message: baseCtx.message });
                const record = { id: `tileset_${++nextId.current}`, name: `Ion Asset ${assetId}`, type: '3dtiles', entity: tileset,
                    ...fit, terrainFitSamples: fit.baseSamples, materialMode: 'none' };
                baseCtx.loadedDataSources.value = [record];
                await viewer.flyTo(tileset);
                return record;
            }
            try {
                const provider = await C.CesiumTerrainProvider.fromIonAssetId(assetId);
                context.assertCurrent();
                if (!getViewer() || getViewer().isDestroyed?.()) throw new Error('Viewer destroyed');
                const previous = getViewer().terrainProvider;
                context.defer(() => { if (getViewer()?.terrainProvider === provider) getViewer().terrainProvider = previous; });
                viewer.terrainProvider = provider;
                const record = { id: `terrain_${++nextId.current}`, name: `Ion 地形 ${assetId}`, type: 'terrain', entity: provider };
                baseCtx.loadedDataSources.value = [record]; return record;
            } catch (error) { context.assertCurrent(); failures.push(error); }
            try {
                const provider = await C.IonImageryProvider.fromIonAssetId(assetId);
                context.assertCurrent();
                if (!getViewer() || getViewer().isDestroyed?.()) throw new Error('Viewer destroyed');
                const layer = viewer.imageryLayers.addImageryProvider(provider);
                const record = { id: `imagery_${++nextId.current}`, name: `Ion 影像 ${assetId}`, type: 'imagery', entity: layer };
                baseCtx.loadedDataSources.value = [record]; return record;
            } catch (error) { context.assertCurrent(); failures.push(error); }
            throw new ImportPipelineError('RESOURCE_FAILED', `Ion 资产 ${assetId} 无法加载，请检查资产类型、网络与账户授权`, undefined, { cause: failures[0] });
        });
        throw new ImportPipelineError('UNSUPPORTED_SOURCE', '当前三维场景不支持此数据来源');
    }
    let unregisterImportPort: () => void = () => {};
    const registerActiveImportPort = () => isSceneCurrent()
        ? registerImportPort({ engine: 'cesium', sceneId, execute: executeRequest })
        : () => undefined;
    unregisterImportPort = registerActiveImportPort();
    const stopActiveWatch = watch(isActive, (active) => {
        unregisterImportPort();
        unregisterImportPort = active ? registerActiveImportPort() : () => undefined;
        dynamicLeases.sync();
    }, { flush: 'sync' });
    /** Clearing a scene also invalidates its pending SDK work, preventing late reappearance. */
    function clearAllDataSources(options: { silent?: boolean } = {}) {
        unregisterImportPort();
        clearDataSourcesInternal(options);
        unregisterImportPort = registerActiveImportPort();
    }

    /** Every public import returns the shared final receipt; loaders remain internal. */
    function loadDataFiles(files: File[], options: { overrideCrs?: string; silent?: boolean; signal?: AbortSignal; feedback?: ImportFeedback } = {}): Promise<ImportResult> {
        const run = () => executeImport({ engine: 'cesium', sceneId, source: { kind: 'upload', payload: { resources: files, overrideCrs: options.overrideCrs } },
            displayName: files.length === 1 ? files[0].name : `${files.length} 个文件`, feedback: options.feedback || 'toast',
            signal: options.signal, isCurrent: isSceneCurrent });
        return run();
    }
    const loadDataFile = (file: File, options: { overrideCrs?: string; silent?: boolean } = {}) => loadDataFiles([file], options);
    const loadStructuredContent = (content: unknown, options: { name?: string; overrideCrs?: string; silent?: boolean; signal?: AbortSignal; feedback?: ImportFeedback } = {}): Promise<ImportResult> =>
        executeImport({ engine: 'cesium', sceneId, source: { kind: 'upload', payload: { content, name: options.name, overrideCrs: options.overrideCrs } },
            displayName: options.name || 'data.geojson', feedback: options.feedback || 'toast', signal: options.signal, isCurrent: isSceneCurrent });
    const loadSample = (sample: string) => executeImport({ engine: 'cesium', sceneId, source: { kind: 'sample', sample }, displayName: '三维样例数据', isCurrent: isSceneCurrent });
    const loadRemoteGlb = (url: string, name?: string) => executeImport({ engine: 'cesium', sceneId, source: { kind: 'url-model', url, name }, displayName: name || '远程三维模型', isCurrent: isSceneCurrent });
    const loadRemoteTileset = (protocol: string, url: string) => executeImport({ engine: 'cesium', sceneId, source: { kind: 'url-tileset', protocol, url }, displayName: '远程三维数据', isCurrent: isSceneCurrent });
    const loadIonAsset = (assetId: string | number) => executeImport({ engine: 'cesium', sceneId, source: { kind: 'ion-asset', assetId }, displayName: `Ion 资产 ${assetId}`, isCurrent: isSceneCurrent });
    const importDirectory = () => executeImport({ engine: 'cesium', sceneId, source: { kind: 'directory' }, displayName: '3D Tiles 文件夹', isCurrent: isSceneCurrent });
    async function loadGltfWithUserCoords(coords: any): Promise<void> {
        const pending = pendingGltfFile.value;
        if (!pending?.requestId) { await legacyLoadGltfWithUserCoords(coords); return; }
        gltfLoadError.value = '';
        try { await submitImportInput(pending.taskId, { itemId: pending.itemId, requestId: pending.requestId, value: coords }); }
        catch (error) { gltfLoadError.value = error instanceof Error ? error.message : String(error); throw error; }
    }
    function cancelPendingGltf() {
        const pending = pendingGltfFile.value;
        if (pending?.taskId) cancelImportTask(pending.taskId);
        else legacyCancelPendingGltf();
        pendingGltfFile.value = null;
    }
    watch(loadedDataSources, (records) => {
        const alive = new Set(records.map((record) => record.id));
        for (const [id, dispose] of healthDisposers) if (!alive.has(id)) { dispose(); healthDisposers.delete(id); }
        dynamicLeases.sync();
    }, { flush: 'sync' });

    // ============================================================
    // 导出（数据源管理：移除 / 清空 / 定位已下沉 dataSourceOps / dataSourceLifecycle）
    // ============================================================
    return {
        getViewer, loadDataFile, loadDataFiles, loadStructuredContent, sceneId, setRegistrationValidator,
        syncDynamicRenderLeases: dynamicLeases.sync,
        importTilesetFromDirectory: importDirectory, loadedDataSources, nextId,
        removeDataSource, clearAllDataSources, flyToDataSource, pendingGltfFile,
        gltfLoading, gltfLoadError, repositionTarget, loadGltfWithUserCoords,
        cancelPendingGltf, startGltfReposition, confirmGltfReposition, cancelGltfReposition,
        stretchRasterToHeight, setRasterNoData, setRasterColorRamp, setTilesetHeight,
        MATERIAL_MODES, applyTilesetMaterial,
        loadSampleTileset: () => loadSample('city'),
        loadSampleBaimoTileset: () => loadSample('drone'),
        loadSampleDroneModel: () => loadSample('drone'),
        loadSamplePlayerModel: () => loadSample('player'),
        loadSampleIonTileset: () => loadSample('ion'),
        loadSampleI3sTileset: () => loadSample('i3s'),
        loadSampleDiscreteLODTileset: () => loadSample('discreteLOD'),
        loadSampleHenuJinmingTileset: () => loadSample('henuJinming'),
        loadRemoteGlb, loadRemoteTileset, loadIonAsset, registerExternalDataSource,
    };
}
