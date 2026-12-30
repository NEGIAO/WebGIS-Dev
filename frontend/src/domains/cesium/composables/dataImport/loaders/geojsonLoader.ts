/**
 * geojsonLoader.js
 * GeoJSON/JSON 格式加载器
 */

import { flyToEntity, applyGroundStackingZIndex, raiseClampedBillboards } from './utils';
import { frameBoundingSphere } from '../../camera/blenderFrameCamera';
import { VECTOR_SOURCE_LOAD_OPTIONS } from '../../terrain/groundPlacementCapabilities';
import {
    createImportPresentation,
    deterministicColor,
    extractGeoJsonPresentation,
    mergePresentation,
    resolvePresentation,
} from '@common/portrayal';
import { presentationColor } from '../../../services/portrayal/cesiumMaterialPool';
import { setPolygonOutlineSyncSuspended } from '../../../services/portrayal/cesiumEntityCompiler';
import {
    detectGeoJSONProjectionDetailed,
    ensureProjectionAvailable,
} from '@common/data-import/crs/crsUtils';
import { rememberSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { confirmNonNativeCrs } from '@common/data-import/crs/crsConfirm';
import { resolveDatasetProjection, reprojectGeoJSON } from '@common/data-import/crs-engine';
import { importContext } from '../cesiumImportResources';
import { readImportJson } from '@common/data-import/jsonReader';
import { isViewerAlive } from '../../../utils/viewerGuard';
import {
    applyVectorExtrusionField,
    detectExtrusionFields,
    hasExtrudableHeight,
    pickDefaultExtrusionField,
} from '../vectorExtrusion';
import {
    formatVectorStatsDetail,
    inspectGeoJsonStats,
    preflightCesiumVectorData,
} from '../vectorPreflight';
import { resolveCesiumVectorRenderStrategy } from '../vectorBatchGeometry';
import { mountCesiumVectorData } from '../vectorRenderPipeline';

export { hasExtrudableHeight };

/**
 * 建筑白模表达：拉伸体必须用实体样式（不透明随机色），半透明会让相邻体块互相透色、
 * 读不出体块边界（V3.6.45 口径，V3.7.33 统一符号化曾误回退为半透明模板）。
 * 仅对含高度属性的建筑数据生效；普通面数据保留统一符号化的模板配方。
 * 颜色按文件名确定性随机（同名重复导入稳定），fill/stroke 同色且 alpha=1。
 * 保留 presentation 文档结构，使 TOC 样式页仍可编辑。
 * @returns {object} 调整后的 presentation 与是否建筑白模
 */
export function resolveBuildingImportPresentation(presentation: any, fileName: string, geojsonData: any) {
    if (!hasExtrudableHeight(geojsonData)) return { presentation, isBuilding: false };
    const hex = deterministicColor(String(fileName || 'building'));
    const buildingDoc = mergePresentation(presentation, {
        fillColor: hex,
        strokeColor: hex,
        fillOpacity: 1,
        strokeOpacity: 1,
        fillPattern: 'solid',
    });
    return { presentation: buildingDoc, isBuilding: true };
}

/**
 * 白模拔高：优先按默认高度属性（height_m / height / h / elevation / altitude）把面拉成体。
 * 两端都使用相对地形高度，让整个建筑随地形更新，保持属性给出的楼高。
 * 无默认高度字段的要素保持贴地原样；用户可在右键菜单中切换其他数值字段或关闭拉伸。
 */
function extrudePolygonsByDefaultField(dataSource: any, Cesium: any): {
    extrudedCount: number;
    extrusionField: string;
    extrusionFields: string[];
} {
    const extrusionFields = detectExtrusionFields(dataSource, Cesium);
    const defaultField = pickDefaultExtrusionField(extrusionFields);
    if (!defaultField) {
        return { extrudedCount: 0, extrusionField: '', extrusionFields };
    }
    // 批量写入期间挂起派生轮廓同步：polygon.definitionChanged 不受 suspendEvents 抑制，
    // 逐属性写入会让每个面重复重建轮廓折线；导入期尚无派生轮廓时为幂等空操作。
    const extrudedCount = (() => {
        setPolygonOutlineSyncSuspended(true);
        try {
            return applyVectorExtrusionField(dataSource, Cesium, defaultField, {
                skipAlreadyExtruded: true,
            });
        } finally {
            setPolygonOutlineSyncSuspended(false);
        }
    })();
    return {
        extrudedCount,
        extrusionField: extrudedCount > 0 ? defaultField : '',
        extrusionFields,
    };
}

/**
 * 加载 GeoJSON/JSON 文件到 Cesium
 *
 * @param {Object} ctx
 * @param {File} ctx.file
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 * @returns {Promise<{id: string, name: string, type: string, entity: Cesium.GeoJsonDataSource}>}
 */
export interface GeoJsonLoadOptions {
    file: File;
    /** 已在内存中解析的结构化 GeoJSON 对象（跨引擎直传时跳过重复 JSON.parse） */
    geojsonData?: any;
    /** 原始数据字节数（当 file 为空壳 File 时用于大文件预检与进度报告） */
    rawBytes?: number;
    overrideCrs?: string;
    rememberSnapshot?: boolean;
    silent?: boolean;
    getCesium: () => any;
    getViewer: () => any;
    message?: {
        success?: (msg: string) => any;
        warning?: (msg: string, opts?: any) => any;
        error?: (msg: string, opts?: any) => any;
    };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
}

export async function loadGeoJSON({
    file,
    geojsonData: preParsedGeojson,
    rawBytes,
    overrideCrs = '',
    /**
     * 是否登记「源几何快照」。默认 true；三维侧「重设源坐标系」会带着快照重建一次，
     * 那次必须传 false —— 否则临时 id 会占掉快照注册表的 LRU 名额。
     */
    rememberSnapshot = true,
    /**
     * 静默模式：不弹「加载成功」、不飞相机。默认 false。
     * 供「重设源坐标系」重建时复用 —— 那条链路自己会给出一次提示与一次定位，
     * 否则用户会看到两条成功提示，且相机被同一个动作拽两次。
     */
    silent = false,
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: GeoJsonLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');
    const effectiveBytes = typeof rawBytes === 'number' && Number.isFinite(rawBytes) && rawBytes >= 0 ? rawBytes : file.size;
    const context = importContext(getViewer);
    context?.reportProgress({
        stage: 'parsing',
        message: '正在解析 GeoJSON…',
        ...(effectiveBytes > 0 ? { loaded: 0, total: effectiveBytes, unit: 'bytes' as const } : {}),
    });
    await context?.yieldToMain();

    let geojsonData: any;
    if (preParsedGeojson && typeof preParsedGeojson === 'object') {
        geojsonData = preParsedGeojson;
    } else {
        try {
            geojsonData = await readImportJson(file, { signal: context?.signal });
        } catch {
            context?.assertCurrent();
            throw new Error('GeoJSON 文件格式无效，无法解析为 JSON');
        }
    }
    context?.reportProgress({
        stage: 'parsing',
        message: 'GeoJSON 解析完成，准备预检数据规模…',
        ...(effectiveBytes > 0 ? { loaded: effectiveBytes, total: effectiveBytes, unit: 'bytes' as const } : {}),
    });
    await context?.yieldToMain();

    // 预检必须在创建任何 Cesium 实体前完成：按要素数/顶点数拦住会导致卡死或崩溃的超大矢量。
    context?.reportProgress({
        stage: 'validating',
        message: '正在预检要素数量与几何规模…',
        loaded: 25,
        total: 100,
        unit: 'items',
    });
    await context?.yieldToMain();
    const preStats = inspectGeoJsonStats(geojsonData);
    const { strategy: preStrategy } = resolveCesiumVectorRenderStrategy(geojsonData, Cesium, preStats);
    const preflight = await preflightCesiumVectorData(context, {
        name: file.name,
        bytes: effectiveBytes,
        rawBytes: effectiveBytes,
        geojsonData,
        stats: preStats,
        pipeline: preStrategy,
    });
    const statsDetail = formatVectorStatsDetail(preflight.stats);
    context?.reportProgress({
        stage: 'validating',
        message: `预检通过：${statsDetail}`,
        loaded: 70,
        total: 100,
        unit: 'items',
    });
    await context?.yieldToMain();

    // 入口统一兼容：抓取器输出的裸字符串顶层 crs（如 'WGS84'）会使
    // Cesium 以 "crs.properties is undefined" 抛错（OL 则忽略）。
    // 数据本就是 WGS-84（两引擎默认），此处直接剥离（对象形式保留）——
    // 面板打包侧的 toSpecGeoJSON 只覆盖面板链路，文件拖放/2D 转 3D/Node 落盘
    // 都走这里，一处管所有来源。
    if (
        geojsonData &&
        typeof geojsonData === 'object' &&
        geojsonData.crs !== undefined &&
        (typeof geojsonData.crs !== 'object' || geojsonData.crs === null)
    ) {
        const { crs: _dropped, ...rest } = geojsonData;
        geojsonData = rest;
    }

    // 源坐标系判定：人工指定 > 文件 crs 声明 > 坐标量级推断。
    // Cesium 只认 WGS84 经纬度，非 4326 必须先重投影；转换后剥离 crs 成员，
    // 否则 Cesium 仍会按声明再解释一次（3857 数据会二次错位）。
    const detected = detectGeoJSONProjectionDetailed(geojsonData);
    const projection = resolveDatasetProjection({
        overrideCrs,
        sourceCrs: detected.code || '',
        sourceConfidence:
            detected.confidence === 'declared'
                ? 'declared'
                : detected.confidence === 'ambiguous'
                  ? 'ambiguous'
                  : detected.confidence === 'none'
                    ? 'none'
                    : 'inferred',
        sourceHint: detected.hint,
        targetCrs: 'EPSG:4326',
    });

    if (projection.ambiguous && !overrideCrs && typeof message?.warning === 'function') {
        message.warning(
            `"${file.name}" ${projection.hint}；可在导入区「源坐标系」中指定带号或 EPSG`,
            { duration: 6000 },
        );
    }

    // 重投影之前留存原始数值：三维侧「重设源坐标系」只认快照，没有它就只能重传。
    // reprojectGeoJSON 内部会 clone，不会就地改写入参，故此引用即原始几何。
    const rawGeojson = geojsonData;

    if (projection.needsTransform) {
        await confirmNonNativeCrs(context, {
            code: projection.sourceCrs,
            datasetName: file.name,
            confidence: projection.confidence,
            skipIfOverride: !!overrideCrs,
            datumWarning: projection.datumWarning,
            featureCount: Array.isArray(rawGeojson?.features) ? rawGeojson.features.length : undefined,
            fileSizeBytes: effectiveBytes,
        });
        // 与 2D 管线能力对齐：本地生成表只覆盖 CGCS2000 分带 / UTM / 少数基准面，
        // 任意 EPSG（如 2154）必须先经 ensureProjectionAvailable 注册 —— 它内部会走
        // 后端 /api/proxy/geo/epsg 兜底；否则 reprojectGeoJSON 会直接抛 UNSUPPORTED_PROJECTED_CRS。
        const available = await ensureProjectionAvailable(projection.sourceCrs);
        if (!available) {
            message?.error?.(
                `"${file.name}" 的源坐标系 ${projection.sourceCrs} 无法解析，请在导入区「源坐标系」中手动指定后重试`,
                { closable: true, duration: 0 },
            );
            throw new Error(`无法解析源坐标系 ${projection.sourceCrs}`);
        }

        let dropped = 0;
        geojsonData = reprojectGeoJSON(geojsonData, available, 'EPSG:4326', {
            onInvalid: (stats) => {
                dropped = stats.droppedFeatures;
            },
        });

        // 转换后必须还有要素：否则 Cesium 会安静地加载一个空数据源，用户只看到「什么都没发生」。
        // 单要素（非 FeatureCollection）转换失败时几何会原样保留，故用 dropped 判定而非要素数。
        const isCollection = Array.isArray(geojsonData?.features);
        const remain = isCollection
            ? geojsonData.features.length
            : geojsonData?.geometry
              ? 1
              : 0;
        const allDropped = isCollection ? remain === 0 : dropped > 0;
        if (!remain || allDropped) {
            message?.error?.(
                `"${file.name}" 按 ${available} 转换后没有有效要素，已放弃导入（未加载任何数据）`,
                { closable: true, duration: 0 },
            );
            throw new Error('投影转换后无有效要素');
        }
        if (dropped > 0) {
            message?.warning?.(
                `"${file.name}" 有 ${dropped} 个要素落在有效范围外，已跳过（其余 ${remain} 个已导入）`,
                { duration: 5200 },
            );
        }
    }
    if (geojsonData && typeof geojsonData === 'object' && geojsonData.crs !== undefined) {
        const { crs: _crsAfterReproject, ...rest } = geojsonData;
        geojsonData = rest;
    }

    // 优先读取 GeoJSON 内嵌 webgisPresentation sidecar 或 simplestyle / source_color 符号信息；
    // 无自带样式时再按建筑白模或统一模板配方处理。
    const importedPresentation = extractGeoJsonPresentation(rawGeojson);
    const { presentation, isBuilding } = importedPresentation
        ? { presentation: importedPresentation, isBuilding: false }
        : resolveBuildingImportPresentation(createImportPresentation('geojson', file.name), file.name, geojsonData);
    const importedSymbol = resolvePresentation(presentation).symbol;
    const isSolidBuilding = isBuilding || hasExtrudableHeight(geojsonData);
    const fill = presentationColor(Cesium, importedSymbol.fillColor, isSolidBuilding ? 1 : importedSymbol.fillOpacity);
    const stroke = presentationColor(Cesium, importedSymbol.strokeColor, importedSymbol.strokeOpacity);
    // 建筑点要素与拉伸体同色，保持"一次导入共用一色"的白模口径。
    const markerColor = presentationColor(Cesium, importedSymbol.fillColor, 1);

    // 大规模矢量统一走 GPU 合批管线（零 Entity）：
    // - 纯建筑面 ≥200 栋 + 默认高度键 → extrudedBuildingBatch（u_extrudeScale 秒切拉伸）
    // - 静态点/线/面/混合 ≥200 要素或 ≥5,000 顶点 → vectorPrimitiveBatch（Point/Billboard/GroundPrimitive）
    // - 小图层返回 null，继续走 GeoJsonDataSource
    const idCandidate = `geojson_${nextId.current + 1}`;
    const mounted = mountCesiumVectorData({
        id: idCandidate,
        fileName: file.name,
        geojsonData,
        presentation,
        Cesium,
        viewer,
        stats: preflight.stats,
        allowAutoExtrude: !preflight.unconfirmed && preflight.allowAutoExtrude,
        autoThematicBuilding: !importedPresentation,
        opacity: 1,
    });
    if (mounted) {
        nextId.current += 1;
        if (!isViewerAlive(viewer)) {
            mounted.buildingBatch?.dispose?.();
            mounted.vectorBatch?.dispose?.();
            return null;
        }
        if (preflight.unconfirmed) {
            message?.warning?.(preflight.unconfirmedReason || '数据量较大，已跳过自动高度拉伸以防卡死', { duration: 8000 });
        }
        if (mounted.recommendTileset) {
            message?.warning?.(
                `数据规模极大（${statsDetail}），建议升级为 3D Tiles 1.1 切片（POST /api/georef/baimo-tiles 或 Scripts/geojson_to_3dtiles.py）以获得最佳流式加载性能`,
                { duration: 9000 },
            );
        }
        context?.reportProgress({
            stage: 'preparing',
            message: mounted.backend === 'building-batch' ? 'GPU 合批建筑体准备完成' : 'GPU 合批矢量图元准备完成',
            loaded: 100,
            total: 100,
            unit: 'items',
        });
        if (!silent && mounted.boundingSphere) {
            frameBoundingSphere(viewer, Cesium, mounted.boundingSphere, {
                duration: 1.2,
                is3D: mounted.backend === 'building-batch',
                minRadius: 20,
            });
        }
        const record = {
            id: idCandidate,
            name: file.name,
            type: 'geojson',
            entity: mounted.entity,
            ...(mounted.buildingBatch ? { buildingBatch: mounted.buildingBatch } : {}),
            ...(mounted.vectorBatch ? { vectorBatch: mounted.vectorBatch } : {}),
            presentation: mounted.presentation ?? presentation,
            extrusionField: mounted.extrusionField,
            extrusionFields: mounted.extrusionFields,
        };
        loadedDataSources.value = [...loadedDataSources.value, record];
        if (rememberSnapshot && rawGeojson) {
            const rawCount = Array.isArray(rawGeojson?.features) ? rawGeojson.features.length : 1;
            rememberSourceSnapshot(idCandidate, {
                geojson: rawGeojson,
                sourceCrs: projection.sourceCrs,
                targetCrs: 'EPSG:4326',
                featureCount: rawCount,
            });
        }
        if (!silent) {
            message?.success?.(
                mounted.backend === 'building-batch'
                    ? (mounted.extrudedCount > 0
                        ? `GeoJSON "${file.name}" 加载成功（GPU 合批渲染 ${mounted.extrudedCount} 栋）`
                        : `GeoJSON "${file.name}" 加载成功（GPU 合批渲染 ${mounted.featureCount} 栋）`)
                    : `GeoJSON "${file.name}" 加载成功（GPU 合批渲染 ${mounted.featureCount} 个要素）`,
            );
        }
        return record;
    }

    context?.reportProgress({
        stage: 'preparing',
        message: `正在创建三维矢量实体（${statsDetail}）…`,
        loaded: 20,
        total: 100,
        unit: 'items',
    });
    await context?.yieldToMain();
    const dataSource = await Cesium.GeoJsonDataSource.load(geojsonData, {
        // Preserve parsed source placement; registered strategy applies reversible clamp after TOC registration.
        ...VECTOR_SOURCE_LOAD_OPTIONS,
        stroke,
        fill,
        markerColor,
        strokeWidth: importedSymbol.strokeWidth,
        markerSize: importedSymbol.iconSize,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `geojson_${++nextId.current}`;
    dataSource.name = file.name;

    context?.reportProgress({
        stage: 'preparing',
        message: '正在挂载三维图层并处理贴地叠放…',
        loaded: 65,
        total: 100,
        unit: 'items',
    });
    await context?.yieldToMain();
    await viewer.dataSources.add(dataSource);
    if (!isViewerAlive(viewer)) return null;
    // 贴地兜底：加载期选项之外再强制实体级钳制（防文件语义绕过）
    // 贴地由 groundPlacementService.applyOnImport → vector 策略统一承担，loader 不再各自兜底
    // 多面图层叠放定序：GeoJSON 无 Folder 结构，按文档中等分位给递进 zIndex，
    // 避免后写入的面覆盖先写入的面（GroundPrimitive 桶内先写入者胜出）
    applyGroundStackingZIndex(dataSource);
    // 白模拔高（须在贴地兜底之后）：超过自动拉伸安全阈值则跳过自动拉伸，避免卡死
    const extrusionFields = detectExtrusionFields(dataSource, Cesium);
    let extrudedCount = 0;
    let extrusionField = '';
    if (preflight.unconfirmed) {
        // 需要风险确认但当前入口无法弹窗：预检已强制不自动拉伸，必须给出可见告警（不静默放行）
        message?.warning?.(preflight.unconfirmedReason || '数据量较大，已跳过自动高度拉伸以防卡死', { duration: 8000 });
    }
    if (preflight.allowAutoExtrude) {
        context?.reportProgress({
            stage: 'preparing',
            message: '正在处理高度拉伸与符号化…',
            loaded: 85,
            total: 100,
            unit: 'items',
        });
        await context?.yieldToMain();
        const extruded = extrudePolygonsByDefaultField(dataSource, Cesium);
        extrudedCount = extruded.extrudedCount;
        extrusionField = extruded.extrusionField;
    } else if (!preflight.unconfirmed && pickDefaultExtrusionField(extrusionFields)) {
        message?.warning?.(preflight.skipExtrudeReason || '面要素过多，已跳过自动高度拉伸以防卡死', { duration: 7000 });
    }
    // 点要素被 Cesium 造成贴地 billboard（不是 point），斜视时下半截会被地形深度裁掉
    raiseClampedBillboards(dataSource, Cesium);
    context?.reportProgress({
        stage: 'preparing',
        message: '三维矢量实体准备完成',
        loaded: 100,
        total: 100,
        unit: 'items',
    });
    // 面/线走 GroundPrimitive，点自动 heightReference=CLAMP；地形切换由 Cesium 自动跟随
    // 静默模式由调用方负责定位（重设坐标系重建时，位置要等句柄换完才有意义）
    if (!silent) flyToEntity(viewer, Cesium, dataSource, 'geojson');

    const record = {
        id,
        name: file.name,
        type: 'geojson',
        entity: dataSource,
        presentation,
        extrusionField,
        extrusionFields,
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    // 快照登记在图层 id 确定之后：三维侧属性弹窗据此决定是否出现「重设源坐标系」。
    // 要素数超限时 rememberSourceSnapshot 返回 false（静默跳过），入口自然不出现。
    if (rememberSnapshot && rawGeojson) {
        const rawCount = Array.isArray(rawGeojson?.features) ? rawGeojson.features.length : 1;
        rememberSourceSnapshot(id, {
            geojson: rawGeojson,
            sourceCrs: projection.sourceCrs,
            targetCrs: 'EPSG:4326',
            featureCount: rawCount,
        });
    }

    if (!silent) {
        message?.success?.(
            extrudedCount > 0
                ? `GeoJSON "${file.name}" 加载成功，已按高度拉伸 ${extrudedCount} 栋`
                : `GeoJSON "${file.name}" 加载成功`,
        );
    }
    return record;
}
