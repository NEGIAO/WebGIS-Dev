/**
 * 矢量导入管线（从 useLayerDataImport 拆出）
 *
 * 负责「已上传文件 → 解析 → 重投影 → 组装图层记录」与「dispatch 结果 → 逐包入库」
 * 两个阶段；图层树登记与栅格链路通过依赖注入复用主入口实现。
 */

import type { ImportContext } from '@common/data-import/pipeline';
import { readGeoJsonCooperatively } from './cooperativeGeoJson';
import { parseShpPartsToGeoJSON } from '@common/data-import/parsers/shpParser';
import { parseCsvToGeoJSON, parseWktToGeoJSON } from '@common/data-import/parsers/tabularParser';
import { rememberSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { decodeTextContent } from '@common/data-import/archiveProcessor';
import {
    getNormalizedUploadType,
    getLayerNameFromEntry,
    pickFeatureLabelField,
} from '@common/data-import/vectorUtils';
import {
    detectGeoJSONProjection,
    createUnsupportedProjectedCrsError,
} from '@common/map-view/geo/index';
import {
    detectGeoJSONProjectionDetailed,
    detectSridHeader,
} from '@common/data-import/crs/crsUtils';
import { confirmNonNativeCrs } from '@common/data-import/crs/crsConfirm';
import { translate } from '@common/app/useLocale';
import { takeKmlPresentation } from '@common/portrayal/kmlStyleExchange';
import { createImportPresentation, extractGeoJsonPresentation, mergePresentation } from '@common/portrayal';
import { readImportJson } from '@common/data-import/jsonReader';
import {
    createThreeDOnlyError,
    describeTilesetHint,
    THREE_D_ONLY_ERROR_CODE,
} from '@common/data-import/threeDOnlyData';

export interface VectorImportPipelineDeps {
    createManagedVectorLayer: (...args: any[]) => any;
    /** 主入口的图层项构造与投影识别 */
    buildStandardLayerItem: (args: any) => any;
    resolveSupportedProjection: (...args: any[]) => Promise<any>;
    reportImportProgress: (state?: any) => void;
    /** KML 文本工具（vector/kmlTextHelpers） */
    parseKmlTextToFeatures: (...args: any[]) => Promise<any>;
    /** 栅格图层工厂 */
    createManagedRasterLayer: (...args: any[]) => Promise<any>;
    /** GIS 加载器（shp/geojson 解析包装） */
    /** 本次导入人工声明的源坐标系（空串=自动识别），由主入口串行闸门持有 */
    getActiveOverrideCrs: () => string;
    getImportContext?: () => ImportContext | undefined;
    /** 随机样式（导入数据视觉区分） */
    getRandomStyle: () => any;
    adoptDispatchResources: () => void;
    commitLayer: (id: unknown) => void;
    withContext: <T>(context: ImportContext, operation: () => Promise<T>) => Promise<T>;
    gisInlet: any;
    message: any;
}

/**
 * 创建矢量导入管线
 * @param deps 依赖注入（见 VectorImportPipelineDeps）
 * @returns 单文件解析入库 / dispatch 逐包入库
 */
export function createVectorImportPipeline(deps: VectorImportPipelineDeps) {
    const {
        message,
        createManagedVectorLayer,
        buildStandardLayerItem,
        resolveSupportedProjection,
        reportImportProgress,
        parseKmlTextToFeatures,
        createManagedRasterLayer,
        gisInlet,
        getActiveOverrideCrs,
        getRandomStyle,
        commitLayer,
        withContext,
        adoptDispatchResources,
        getImportContext,
    } = deps;
    async function parseUploadedVector({ content, type, name = '' }: Record<string, any>) {
        const normalizedType = getNormalizedUploadType(type, name);

        if (normalizedType === 'kml') {
            const kmlText = decodeTextContent(content);
            const features = await parseKmlTextToFeatures(kmlText, 'KML', getActiveOverrideCrs() || null, {
                importContext: getImportContext?.(),
                datasetName: name || 'KML',
                skipOverrideConfirm: !!getActiveOverrideCrs(),
            });
            return { features, snapshot: null };
        }

        if (normalizedType === 'kmz' || normalizedType === 'zip') {
            const context = getImportContext?.();
            const dispatched = await gisInlet.dispatch({ content, type: normalizedType, name, overrideCrs: getActiveOverrideCrs() }, {
                message: context?.message,
                signal: context?.signal,
                onProgress: context?.reportProgress,
                itemId: context?.itemId,
                waitForInput: context?.waitForInput,
                yieldToMain: context?.yieldToMain,
            });
            adoptDispatchResources();
            const vectorPacket = (dispatched.packets || []).find(
                (item: any) => item.kind === 'kml' || item.kind === 'geojson' || item.kind === 'shp',
            );

            if (!vectorPacket) {
                const threeDError = (dispatched.errors || []).find(
                    (item: any) => item?.code === THREE_D_ONLY_ERROR_CODE,
                );
                if (threeDError?.message) {
                    throw Object.assign(new Error(threeDError.message), { code: THREE_D_ONLY_ERROR_CODE });
                }
                throw new Error('压缩包中未找到可用矢量数据');
            }

            if (vectorPacket.kind === 'kml') {
                const features = await parseKmlTextToFeatures(
                    vectorPacket.kmlString,
                    normalizedType === 'kmz' ? 'KMZ/KML' : 'ZIP/KML',
                    getActiveOverrideCrs() || vectorPacket.dataProjection || 'EPSG:4326',
                    {
                        importContext: context,
                        datasetName: vectorPacket.entryName || name || 'KML',
                        skipOverrideConfirm: !!getActiveOverrideCrs(),
                    },
                );
                return { features, snapshot: null };
            }

            if (vectorPacket.kind === 'shp') {
                let sourceGeometry: any = null;
                let sourceCrs = '';
                const geojson = await parseShpPartsToGeoJSON(vectorPacket.shpParts, {
                    message,
                    overrideCrs: getActiveOverrideCrs(),
                    datasetName: vectorPacket.entryName || name || 'Shapefile',
                    importContext: context,
                    onSourceGeometry: (rawGeoJSON, crs) => {
                        sourceGeometry = rawGeoJSON;
                        sourceCrs = crs;
                    },
                });
                const featureCollection = Array.isArray(geojson)
                    ? {
                          type: 'FeatureCollection',
                          features: geojson.flatMap((item) => item.features || []),
                      }
                    : geojson;
                const features = await readGeoJsonCooperatively(featureCollection, {
                    dataProjection: 'EPSG:4326',
                    featureProjection: 'EPSG:3857',
                }, getImportContext?.());
                return {
                    features,
                    snapshot: sourceGeometry ? { geojson: sourceGeometry, sourceCrs } : null,
                };
            }

            if (vectorPacket.kind === 'geojson') {
                const geojsonData = vectorPacket.geojsonData;
                const dataProjection = await resolveSupportedProjection(
                    vectorPacket.dataProjection || 'EPSG:4326',
                    'EPSG:4326',
                    'GeoJSON',
                );
                await confirmNonNativeCrs(context, {
                    code: dataProjection,
                    datasetName: vectorPacket.entryName || name || 'GeoJSON',
                    confidence: getActiveOverrideCrs() ? 'override' : 'declared',
                    skipIfOverride: !!getActiveOverrideCrs(),
                    featureCount: Array.isArray(geojsonData?.features) ? geojsonData.features.length : undefined,
                });
                const features = await readGeoJsonCooperatively(geojsonData, {
                    dataProjection,
                    featureProjection: 'EPSG:3857',
                }, getImportContext?.());
                return { features, snapshot: { geojson: geojsonData, sourceCrs: dataProjection } };
            }

            throw new Error('不支持的文件格式：压缩包中未找到可用矢量数据');
        }

        if (normalizedType === 'geojson' || normalizedType === 'json') {
            const geojsonData = await readImportJson(content instanceof ArrayBuffer ? new Blob([content]) : content, { signal: getImportContext?.()?.signal });
            const tilesetHint = describeTilesetHint(geojsonData, name);
            if (tilesetHint) throw createThreeDOnlyError(tilesetHint);
            // 歧义坐标（如带号前缀投影 / 无带号高斯平面）不得静默按 EPSG:4326 加载：
            // 与 SHP 一致直接阻断，提示在导入区手动指定源坐标系
            const detectedDetail = detectGeoJSONProjectionDetailed(geojsonData);
            if (detectedDetail.confidence === 'ambiguous' && !getActiveOverrideCrs()) {
                const hintText = detectedDetail.hint || '坐标像平面坐标（米），无法自动判定';
                throw createUnsupportedProjectedCrsError(`${hintText}。请在导入区「源坐标系」指定带号或 EPSG 后重试。`, false);
            }
            const detectedProjection = detectGeoJSONProjection(geojsonData);
            const dataProjection = await resolveSupportedProjection(
                detectedProjection,
                'EPSG:4326',
                'GeoJSON',
            );
            await confirmNonNativeCrs(getImportContext?.(), {
                code: dataProjection,
                datasetName: name || 'GeoJSON',
                confidence: getActiveOverrideCrs() ? 'override' : geojsonData?.crs ? 'declared' : 'inferred',
                skipIfOverride: !!getActiveOverrideCrs(),
                featureCount: Array.isArray(geojsonData?.features) ? geojsonData.features.length : undefined,
                fileSizeBytes: content instanceof ArrayBuffer ? content.byteLength : undefined,
            });
            const features = await readGeoJsonCooperatively(geojsonData, {
                dataProjection,
                featureProjection: 'EPSG:3857',
            }, getImportContext?.(), content instanceof ArrayBuffer ? content.byteLength : undefined);
            return { features, snapshot: { geojson: geojsonData, sourceCrs: dataProjection } };
        }

        // 本系统导出的 CSV / WKT：解析成 GeoJSON 后复用同一条读入与快照链路，
        // 保证「导出 → 导入」能原样回读（含几何类型与全部属性）。
        if (normalizedType === 'csv' || normalizedType === 'wkt') {
            const text = decodeTextContent(content);
            let geojsonData;
            try {
                geojsonData =
                    normalizedType === 'csv' ? parseCsvToGeoJSON(text) : parseWktToGeoJSON(text);
            } catch (error: any) {
                throw new Error(`文件解析失败：${error?.message || error}`, { cause: error });
            }
            if (!geojsonData?.features?.length) {
                throw new Error(
                    normalizedType === 'csv'
                        ? 'CSV 中没有可识别的坐标数据（需包含 lng/lat 或 经度/纬度 列）'
                        : 'TXT 中没有可识别的 WKT 几何（应为 POINT / LINESTRING / POLYGON 等）',
                );
            }
            const headerCrs = detectSridHeader(text);
            const detected = headerCrs ? null : detectGeoJSONProjectionDetailed(geojsonData);
            if (!getActiveOverrideCrs() && !headerCrs && detected?.confidence === 'ambiguous') {
                // 与 GeoJSON / SHP / useGisLoader 一致：歧义坐标阻断并提示手动指定源坐标系
                const hintText = detected.hint || '坐标像平面坐标（米），无法自动判定';
                throw createUnsupportedProjectedCrsError(`${hintText}。请在导入区「源坐标系」指定带号或 EPSG 后重试。`, false);
            }
            const dataProjection = await resolveSupportedProjection(
                getActiveOverrideCrs() || headerCrs || detected?.code || 'EPSG:4326',
                'EPSG:4326',
                normalizedType.toUpperCase(),
            );
            await confirmNonNativeCrs(getImportContext?.(), {
                code: dataProjection,
                datasetName: name || normalizedType.toUpperCase(),
                confidence: getActiveOverrideCrs() ? 'override' : headerCrs ? 'declared' : 'inferred',
                sourceLabel: headerCrs ? translate('importCrs.sourceSridHeader') : undefined,
                skipIfOverride: !!getActiveOverrideCrs(),
                featureCount: geojsonData.features.length,
                fileSizeBytes: content instanceof ArrayBuffer ? content.byteLength : undefined,
            });
            const features = await readGeoJsonCooperatively(geojsonData, {
                dataProjection,
                featureProjection: 'EPSG:3857',
            }, getImportContext?.(), content instanceof ArrayBuffer ? content.byteLength : undefined);
            return {
                features,
                snapshot: { geojson: geojsonData, sourceCrs: dataProjection },
            };
        }

        if (normalizedType === 'shp') {
            console.warn(
                '[SHP] 检测到单个 .shp 文件上传，属性信息可能不完整。\n' +
                '建议：请将 .shp, .dbf, .shx, .prj, .cpg 等同名文件一起上传或打包成 ZIP。'
            );
            let sourceGeometry: any = null;
            let sourceCrs = '';
            const geojson = await parseShpPartsToGeoJSON(
                { shp: content },
                {
                    message,
                    overrideCrs: getActiveOverrideCrs(),
                    datasetName: name || 'Shapefile',
                    importContext: getImportContext?.(),
                    onSourceGeometry: (rawGeoJSON, crs) => {
                        sourceGeometry = rawGeoJSON;
                        sourceCrs = crs;
                    },
                },
            );
            // parseShpPartsToGeoJSON 已按 .prj / override / 量级推断完成重投影并输出 EPSG:4326，
            // 这里不再重复探测，避免二次误判。
            const features = await readGeoJsonCooperatively(geojson, {
                dataProjection: 'EPSG:4326',
                featureProjection: 'EPSG:3857',
            }, getImportContext?.(), content instanceof ArrayBuffer ? content.byteLength : undefined);
            return {
                features,
                snapshot: sourceGeometry ? { geojson: sourceGeometry, sourceCrs } : null,
            };
        }

        throw new Error(`不支持的文件类型: ${normalizedType || type}`);
    }

    async function importDispatchedPackets(
        dispatched: any,
        normalizedType: any,
        name: any,
        batchLabel: any,
        tifFile: any = null,
        context: ImportContext,
    ) {
        const packets = Array.isArray(dispatched.packets)
            ? dispatched.packets
            : dispatched.packet
              ? [dispatched.packet]
              : [];

        // 导入进度与取消由导入任务管线在全局 loading 遮罩呈现（见 useImportActivity），这里不再弹 message 轻提示

        if (!packets.length && !dispatched.errors?.length) throw new Error('未找到可用 GIS 数据');

        const importErrors = [];
        let importedCount = 0;
        // 用户在数据集确认卡片上选择「跳过 / 取消」不算失败：单列计数，不进入错误汇总
        let skippedCount = 0;
        const total = packets.length;
        void batchLabel;
        const dispatcherErrors = Array.isArray(dispatched.errors) ? dispatched.errors : [];
        for (const [index, error] of dispatcherErrors.entries()) {
            await context.runItem(`parse:${index}:${error.entryName || error.kind || 'dataset'}`, () => { throw Object.assign(new Error(error.message || '数据解析失败'), error); });
        }
        for (const warning of dispatched.warnings || []) context.warning(warning);

        // 叠放顺序（对标 QGIS 图层列表）：先创建的图层 zIndex 更高（见 refreshUserLayerZIndex），
        // 即先建=顶部；包内首个条目对应 QGIS 图层列表顶部。层内 Folder 压盖另由
        // applyKmlDrawOrder 分组定序 + 图层 renderOrder 处理，此处保持包原序创建。
        reportImportProgress({
            phase: 'importing',
            total,
            current: 0,
            success: 0,
            failed: 0,
            warnings: Array.isArray(dispatched.warnings) ? dispatched.warnings.length : 0,
            errors: Array.isArray(dispatched.errors) ? dispatched.errors.length : 0,
            message: `准备导入 ${total} 个数据集...`,
        });

        for (const [index, packet] of packets.entries()) {
            const result = await context.runItem(`dataset:${index}:${packet.entryName || packet.kind}`, (itemContext) => withContext(itemContext, async () => {
                itemContext.setStage('parsing');
                itemContext.assertCurrent();
                const layerName = getLayerNameFromEntry(packet.entryName, name || '上传图层');

                if (packet.kind === 'tiff') {
                    const rasterId = await createManagedRasterLayer({
                        name: layerName,
                        type: 'tiff',
                        sourceType: 'upload',
                        data: packet.arrayBuffer,
                        fitView: importedCount === 0,
                        packet,
                        file: tifFile,
                        overrideCrs: getActiveOverrideCrs() || undefined,
                    });
                    commitLayer(rasterId);
                    return;
                }

                let features;
                let layerType;
                // 源几何快照：只在「原始数值尚未被变换」时非空
                let sourceGeometry: any = null;
                let sourceGeometryCrs = '';

                if (packet.kind === 'kml') {
                    features = await parseKmlTextToFeatures(
                        packet.kmlString,
                        normalizedType === 'kmz' ? 'KMZ/KML' : 'ZIP/KML',
                        // 人工指定优先于包内声明：KML 的 srsName 常与真实数值不符
                        getActiveOverrideCrs() || packet.dataProjection || 'EPSG:4326',
                        {
                            importContext: itemContext,
                            datasetName: layerName,
                            skipOverrideConfirm: !!getActiveOverrideCrs(),
                        },
                    );
                    layerType = normalizedType === 'kmz' ? 'kmz' : 'kml';
                } else if (packet.kind === 'geojson') {
                    const dataProjection = await resolveSupportedProjection(
                        packet.dataProjection || 'EPSG:4326',
                        'EPSG:4326',
                        'GeoJSON',
                    );
                    await confirmNonNativeCrs(itemContext, {
                        code: dataProjection,
                        datasetName: layerName,
                        confidence: getActiveOverrideCrs() ? 'override' : 'declared',
                        skipIfOverride: !!getActiveOverrideCrs(),
                        featureCount: Array.isArray(packet.geojsonData?.features) ? packet.geojsonData.features.length : undefined,
                    });
                    features = await readGeoJsonCooperatively(packet.geojsonData, {
                        dataProjection,
                        featureProjection: 'EPSG:3857',
                    }, itemContext);
                    // GeoJSON 的原始数值可直接留作快照（dataProjection 即其真实归属）
                    sourceGeometry = packet.geojsonData;
                    sourceGeometryCrs = dataProjection;
                    layerType = 'geojson';
                } else if (packet.kind === 'shp') {
                    // 交出重投影前的几何，供「重设源坐标系」复用（见 crs/sourceSnapshot）
                    const geojson = await parseShpPartsToGeoJSON(packet.shpParts, {
                        message,
                        overrideCrs: getActiveOverrideCrs(),
                        datasetName: layerName,
                        importContext: itemContext,
                        onSourceGeometry: (sourceGeoJSON, sourceCrs) => {
                            sourceGeometry = sourceGeoJSON;
                            sourceGeometryCrs = sourceCrs;
                        },
                    });
                    const featureCollection = Array.isArray(geojson)
                        ? {
                              type: 'FeatureCollection',
                              features: geojson.flatMap((item) => item.features || []),
                          }
                        : geojson;
                    features = await readGeoJsonCooperatively(featureCollection, {
                        dataProjection: 'EPSG:4326',
                        featureProjection: 'EPSG:3857',
                    }, itemContext);
                    layerType = 'shp';
                } else {
                    throw new Error(`不支持的 packet 类型: ${packet.kind}`);
                }

                if (!features.length) throw new Error('无有效要素');

                const labelField = pickFeatureLabelField(features);
                const standardTocItem = buildStandardLayerItem({
                    name: layerName,
                    layerType,
                    sourceType: 'upload',
                    featureCount: features.length,
                    packet,
                    metadata: {
                        labelField,
                        dispatchEntry: packet.entryName || '',
                        // 优先用引擎实际判定结果（可能是 WKT: 别名），packet 里的只是文件声明
                        sourceCrs:
                            sourceGeometryCrs || packet.sourceCrs || packet.dataProjection || '',
                    },
                });
                const isKmlOrKmz = layerType === 'kml' || layerType === 'kmz';
                // 本系统导出件携带 StyleDocument sidecar：优先注入精确符号文档，
                // 无 sidecar 的普通 KML/KMZ 仍走既有来源样式保留路径。
                const sidecarPresentation = isKmlOrKmz ? takeKmlPresentation(features) : null;
                // 无 sidecar 时把实际有值的标注字段写入表达：preset 的 field='name' 在名称
                // 位于 ExtendedData 其它键的 KML 上恒空（表现为「开了标注没有文字」）。
                // 有 sidecar（导出件再导入）时必须尊重 sidecar，保证样式往返可复现。
                const kmlPresentation = sidecarPresentation ?? (isKmlOrKmz && labelField
                    ? mergePresentation(createImportPresentation(layerType, layerName), { label: { field: labelField } })
                    : null);
                const geojsonPresentation = layerType === 'geojson' && sourceGeometry
                    ? extractGeoJsonPresentation(sourceGeometry)
                    : null;
                if (geojsonPresentation?.sourcePolicy === 'preserve' && geojsonPresentation.sourceStyles) {
                    features.forEach((feature: any, idx: number) => {
                        const key = String(feature.getId?.() ?? feature.get?.('id') ?? feature.get?.('ID') ?? `f-${idx + 1}`);
                        if (!feature.get?.('_sourcePresentation') && geojsonPresentation.sourceStyles?.[key]?.symbol) {
                            feature.set?.('_sourcePresentation', geojsonPresentation.sourceStyles[key], true);
                        }
                    });
                }
                itemContext.assertCurrent();
                const newLayerId = await createManagedVectorLayer({
                    name: layerName,
                    type: layerType,
                    sourceType: 'upload',
                    features,
                    styleConfig: geojsonPresentation
                        ? { presentation: geojsonPresentation }
                        : kmlPresentation
                          ? { presentation: kmlPresentation }
                          : isKmlOrKmz
                            ? undefined
                            : getRandomStyle(),
                    autoLabel: true,
                    metadata: {
                        labelField,
                        dispatchEntry: packet.entryName || '',
                        sourceCrs:
                            sourceGeometryCrs || packet.sourceCrs || packet.dataProjection || '',
                        standardTocItem,
                    },
                    fitView: importedCount === 0,
                });

                // 快照在图层 id 确定后才能登记；超限（要素过多）时静默跳过，
                // 属性面板的「重设源坐标系」入口自然不出现
                if (newLayerId && sourceGeometry) {
                    rememberSourceSnapshot(newLayerId, {
                        geojson: sourceGeometry,
                        sourceCrs: sourceGeometryCrs || packet.sourceCrs || 'EPSG:4326',
                        targetCrs: 'EPSG:4326',
                        featureCount: features.length,
                    });
                }

                commitLayer(newLayerId);
                return;
            }));
            if (result.status === 'succeeded') importedCount += 1;
            else if (result.status === 'cancelled') skippedCount += 1;
            else importErrors.push(...result.diagnostics.map((item) => item.message));
            reportImportProgress({
                    phase: 'importing',
                    total,
                    current: importedCount + skippedCount + importErrors.length,
                    success: importedCount,
                    failed: importErrors.length,
                    warnings: Array.isArray(dispatched.warnings) ? dispatched.warnings.length : 0,
                    errors:
                        (Array.isArray(dispatched.errors) ? dispatched.errors.length : 0) +
                        importErrors.length,
                    message: `${result.status === 'succeeded' ? '已导入' : result.status === 'cancelled' ? '已跳过' : '导入失败'}：${packet.entryName || packet.kind}`,
                });
        }
        const mergedErrors = [...dispatcherErrors, ...importErrors];
        const warningCount = gisInlet.warnings.value?.length || 0;

        reportImportProgress({
            phase: 'done',
            total,
            current: total,
            success: importedCount,
            failed: mergedErrors.length,
            warnings: warningCount,
            errors: mergedErrors.length,
            message: skippedCount > 0
                ? `导入完成：成功 ${importedCount}，失败 ${mergedErrors.length}，跳过 ${skippedCount}`
                : `导入完成：成功 ${importedCount}，失败 ${mergedErrors.length}`,
        });
    }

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
    return { parseUploadedVector, importDispatchedPackets };
}
