import { ref, shallowRef } from 'vue';
import { dispatchGisData } from '@common/data-import/dataDispatcher';
import { flattenUploadInput, measureUploadPayload } from '@common/data-import/decompressor';
import { loadJsZip } from '@common/data-import/loadJsZip';
import { groupShpDatasets } from '@common/data-import/parsers/shpParser';
import { parseKmlBuffer } from '@common/data-import/parsers/kmlParser';
import { parseCsvToGeoJSON, parseWktToGeoJSON } from '@common/data-import/parsers/tabularParser';
import { loadTifBuffer } from '@common/data-import/parsers/tifLoader';
import type { FlattenedResource } from '@common/data-import/decompressor';
import {
    createUnsupportedProjectedCrsError,
    reprojectGeoJSON,
    resolveDatasetProjection,
} from '@common/map-view/geo/index';
import type { ImportMessageCollector, ImportProgressUpdate } from './pipeline/types';
import { yieldSlice } from './yieldUi';
import { readImportJson } from './jsonReader';
import {
    createThreeDOnlyError,
    describe3DModelHint,
    describeTilesetHint,
    is3DModelExtension,
    isTilesetJsonName,
} from './threeDOnlyData';
import {
    detectGeoJSONProjectionDetailed,
    detectSridHeader,
    ensureProjectionAvailable,
} from '@common/data-import/crs/crsUtils';
import { confirmNonNativeCrs } from '@common/data-import/crs/crsConfirm';
import {
    CRITICAL_FILE_WARN_BYTES,
    LARGE_FILE_WARN_BYTES,
    confirmLargeFileImport,
} from '@common/data-import/largeFileConfirm';
import type { ImportContext } from './pipeline/types';
import {
    createUploadPayloadFromEntries,
    createUploadPayloadFromFolder,
    createUploadPayloadsFromFiles,
    type GisDispatchInput,
} from '@common/data-import/gisUploadPayload';

type PacketSummary = {
    detectedDatasets: number;
    preparedDatasets: number;
    failedDatasets: number;
    byType: {
        kml: number;
        kmz: number;
        shp: number;
        tiff: number;
        geojson: number;
    };
};

import { getNameStem } from '@common/utils/pathUtils';

const SHP_SIDECAR_EXTENSIONS = new Set(['shx', 'dbf', 'prj', 'cpg']);

// 向后兼容的别名
const stemOf = getNameStem;

function decodeMaybeText(buffer?: ArrayBuffer): string {
    if (!(buffer instanceof ArrayBuffer)) return '';
    const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
        return new TextDecoder('gbk', { fatal: false }).decode(buffer);
    } catch {
        return utf8;
    }
}

function isSupportedExt(ext = ''): boolean {
    const normalized = String(ext || '').toLowerCase();
    return [
        'kml',
        'geojson',
        'json',
        'shp',
        'shx',
        'dbf',
        'prj',
        'cpg',
        'tif',
        'tiff',
        'zip',
        'kmz',
        // 本系统导出的表格 / WKT 文本（导出→导入闭环）
        'csv',
        'txt',
        'wkt',
    ].includes(normalized);
}

function summarizePackets(packets: any[], errors: any[]): PacketSummary {
    const byType = { kml: 0, kmz: 0, shp: 0, tiff: 0, geojson: 0 };
    packets.forEach((packet) => {
        if (!packet?.kind) return;
        if (packet.kind in byType) byType[packet.kind as keyof typeof byType] += 1;
    });

    return {
        detectedDatasets: packets.length + errors.length,
        preparedDatasets: packets.length,
        failedDatasets: errors.length,
        byType,
    };
}

/**
 * 功能：把单个资源构建成可下发的载荷（KML / GeoJSON / TIF / 压缩包）。
 * 参数：resource —— 扁平化后的资源
 *       overrideCrs —— 人工指定的源坐标系（空串=自动识别）
 *       warningSink —— 告警收集数组（坐标系歧义 / 推断提示写入这里）
 * 返回：载荷对象；不支持的扩展名返回 null。
 * 说明：GeoJSON 在此处完成「探测 → 重投影到 WGS84」——3D 管线只认 4326；
 *       2D 管线另有 dataProjection 机制，互不影响。
 */
type GisLoaderContext = {
    signal?: AbortSignal;
    onProgress?: (progress: ImportProgressUpdate) => void;
    message?: Partial<ImportMessageCollector>;
    itemId?: string;
    waitForInput?: ImportContext['waitForInput'];
    yieldToMain?: ImportContext['yieldToMain'];
};

async function buildSingleUploadPayload(
    resource: FlattenedResource,
    overrideCrs = '',
    warningSink?: string[],
    context: GisLoaderContext = {},
): Promise<{ content: unknown; type: string; name: string } | null> {
    const ext = String(resource.ext || '').toLowerCase();

    // 三维模型仅 Cesium 场景可加载：二维链路直接给出切换三维视图的提示，不落入通用「不支持文件」
    if (is3DModelExtension(ext)) {
        throw createThreeDOnlyError(describe3DModelHint());
    }

    if (ext === 'kml') {
        const parsed = parseKmlBuffer(resource.content);
        // KML 只透传文本：坐标重投影发生在消费端（2D 的 parseKmlTextToFeatures /
        // 3D 的 prepareKmlText），那边会以人工指定优先于 srsName，故此处无需改写内容，
        // 也不再误报「手动指定未生效」——该告警在 KML 支持 override 之后已不成立。
        return { content: parsed.content, type: 'kml', name: resource.path };
    }

    if (ext === 'geojson' || ext === 'json') {
        const raw = await readImportJson(new Blob([resource.content]), { signal: context.signal });
        // 3D Tiles 根文件（含坐标重建 ZIP 内的 tileset.json）不是 GeoJSON，提前给出三维视图提示
        const tilesetHint = describeTilesetHint(raw, resource.path);
        if (tilesetHint) throw createThreeDOnlyError(tilesetHint);
        const detected = detectGeoJSONProjectionDetailed(raw);
        const projection = resolveDatasetProjection({
            overrideCrs,
            sourceCrs: detected.code || '',
            sourceConfidence:
                detected.confidence === 'declared'
                    ? 'declared'
                    : detected.confidence === 'high' || detected.confidence === 'medium'
                      ? 'inferred'
                      : detected.confidence === 'ambiguous'
                        ? 'ambiguous'
                        : 'none',
            sourceHint: detected.hint,
            targetCrs: 'EPSG:4326',
        });

        if (projection.ambiguous) {
            // 歧义坐标（无带号平面 / 带号前缀重叠区间等）不得静默按 EPSG:4326 加载（会落到错误位置且无提示）：
            // 与 SHP 一致阻断该数据集，提示在导入区手动指定源坐标系
            const hintText = projection.hint || '缺少坐标系声明，且坐标像平面坐标（米），无法自动判定';
            throw createUnsupportedProjectedCrsError(`${hintText}。请在导入区「源坐标系」指定带号或 EPSG 后重试。`, false);
        } else if (projection.confidence === 'inferred' && projection.sourceCrs !== 'EPSG:4326') {
            warningSink?.push(
                `${resource.path}: ${projection.hint || `按量级推断为 ${projection.sourceCrs}`}，如位置不符请手动指定。`,
            );
        }
        if (projection.datumWarning && projection.needsTransform) {
            warningSink?.push(`${resource.path}: ${projection.datumWarning}`);
        }

        let projected = raw;
        if (projection.needsTransform) {
            await confirmNonNativeCrs(
                context.waitForInput
                    ? {
                          itemId: context.itemId || resource.path,
                          waitForInput: context.waitForInput,
                          yieldToMain: context.yieldToMain || yieldSlice,
                      }
                    : undefined,
                {
                    code: overrideCrs || projection.sourceCrs,
                    datasetName: resource.path,
                    confidence: projection.confidence,
                    datumWarning: projection.datumWarning,
                    skipIfOverride: !!overrideCrs,
                    featureCount: Array.isArray(raw?.features) ? raw.features.length : undefined,
                    fileSizeBytes: resource.content instanceof ArrayBuffer ? resource.content.byteLength : undefined,
                },
            );
            // 先异步注册定义（本地公式表未命中时自动查后端 pyproj），再执行重投影
            const resolvedSource = await ensureProjectionAvailable(overrideCrs || projection.sourceCrs);
            if (!resolvedSource) {
                throw new Error(`${resource.path}: 无法解析源坐标系 ${overrideCrs || projection.sourceCrs}`);
            }
            // Reproject bounded feature batches instead of cloning the full collection a second time.
            if (raw?.type === 'FeatureCollection' && Array.isArray(raw.features) && raw.features.length > 256) {
                const features: any[] = [];
                const sourceBytes = resource.content instanceof ArrayBuffer ? resource.content.byteLength : undefined;
                for (let offset = 0; offset < raw.features.length; offset += 256) {
                    await yieldSlice();
                    context.signal?.throwIfAborted();
                    const part = reprojectGeoJSON({ ...raw, features: raw.features.slice(offset, offset + 256) }, resolvedSource, projection.targetCrs);
                    for (const feature of part.features) features.push(feature);
                    const done = Math.min(offset + 256, raw.features.length);
                    context.onProgress?.(sourceBytes
                        ? { stage: 'parsing', loaded: Math.round(sourceBytes * done / raw.features.length), total: sourceBytes, unit: 'bytes', message: '正在转换源坐标系…' }
                        : { stage: 'parsing', message: '正在转换源坐标系…' });
                }
                projected = { ...raw, features };
            } else projected = reprojectGeoJSON(raw, resolvedSource, projection.targetCrs);
            if (projected && typeof projected === 'object' && 'crs' in projected) {
                const { crs: _droppedCrs, ...rest } = projected;
                projected = rest;
            }
        }
        return {
            content: projected,
            type: ext,
            name: resource.path,
        };
    }

    if (ext === 'tif' || ext === 'tiff') {
        const parsed = loadTifBuffer(resource.content);
        return { content: parsed.arrayBuffer, type: ext, name: resource.path };
    }

    // 本系统导出的 CSV / WKT：解析成 GeoJSON 后再交给统一分派，
    // 保证「导出 → 导入」闭环（原实现此处返回 null，文件被静默丢弃）。
    if (ext === 'csv' || ext === 'txt' || ext === 'wkt') {
        const text = decodeMaybeText(resource.content as ArrayBuffer);
        const geojson = ext === 'csv' ? parseCsvToGeoJSON(text) : parseWktToGeoJSON(text);
        if (!geojson.features.length) {
            throw new Error(`${resource.path}: 未识别到坐标数据（CSV 需含 lng/lat 列，TXT 需为 WKT）`);
        }
        const headerCrs = detectSridHeader(text);
        const detected = detectGeoJSONProjectionDetailed(geojson);
        const projection = resolveDatasetProjection({
            overrideCrs,
            sourceCrs: headerCrs || detected.code || '',
            sourceConfidence: headerCrs
                ? 'declared'
                : detected.confidence === 'ambiguous'
                  ? 'ambiguous'
                  : detected.confidence === 'none'
                    ? 'none'
                    : 'inferred',
            sourceHint: detected.hint,
            targetCrs: 'EPSG:4326',
        });
        let output: any = geojson;
        if (projection.ambiguous) {
            // 与 GeoJSON / SHP 一致：歧义坐标（无带号平面坐标 / 带号前缀重叠区间）不得静默按 EPSG:4326 加载
            const hintText = projection.hint || '缺少坐标系声明，且坐标像平面坐标（米），无法自动判定';
            throw createUnsupportedProjectedCrsError(`${hintText}。请在导入区「源坐标系」指定带号或 EPSG 后重试。`, false);
        }
        if (projection.datumWarning && projection.needsTransform) {
            warningSink?.push(`${resource.path}: ${projection.datumWarning}`);
        }
        if (projection.needsTransform) {
            await confirmNonNativeCrs(
                context.waitForInput
                    ? {
                          itemId: context.itemId || resource.path,
                          waitForInput: context.waitForInput,
                          yieldToMain: context.yieldToMain || yieldSlice,
                      }
                    : undefined,
                {
                    code: overrideCrs || projection.sourceCrs,
                    datasetName: resource.path,
                    confidence: projection.confidence,
                    sourceLabel: headerCrs ? 'SRID / 文件头声明' : undefined,
                    datumWarning: projection.datumWarning,
                    skipIfOverride: !!overrideCrs,
                    featureCount: geojson.features.length,
                    fileSizeBytes: resource.content instanceof ArrayBuffer ? resource.content.byteLength : undefined,
                },
            );
            const resolvedSource = await ensureProjectionAvailable(overrideCrs || projection.sourceCrs);
            if (!resolvedSource) {
                throw new Error(`${resource.path}: 无法解析源坐标系 ${overrideCrs || projection.sourceCrs}`);
            }
            output = reprojectGeoJSON(geojson, resolvedSource, 'EPSG:4326');
        }
        return {
            content: output,
            type: 'geojson',
            name: resource.path,
        };
    }

    if (ext === 'zip' || ext === 'kmz') {
        return { content: resource.content, type: ext, name: resource.path };
    }

    return null;
}

async function buildShpArchivePayload(
    group: ReturnType<typeof groupShpDatasets>[number],
    overrideCrs = '',
    warningSink?: string[],
): Promise<{ content: ArrayBuffer; type: string; name: string }> {
    const JSZip = await loadJsZip();
    const zip = new JSZip();
    const baseName = stemOf(group.shp.path);

    zip.file(`${baseName}.shp`, group.shp.content);
    if (group.shx) zip.file(`${baseName}.shx`, group.shx.content);
    if (group.dbf) zip.file(`${baseName}.dbf`, group.dbf.content);
    if (group.prj) zip.file(`${baseName}.prj`, group.prj.content);
    if (group.cpg) zip.file(`${baseName}.cpg`, group.cpg.content);

    const prjText = decodeMaybeText(group.prj?.content);
    const projection = resolveDatasetProjection({ prjText, overrideCrs, targetCrs: 'EPSG:4326' });

    // Warn if PRJ exists but could not be resolved, but allow import to continue
    // The actual reproject will happen during parsing
    if (group.prj && !projection.prjResolved && prjText.trim()) {
        warningSink?.push(`数据 "${baseName}" 使用了未识别的投影坐标系: ${projection.prjName || '未知'}。将尝试自动转换为 WGS84，如有偏差请重新配置。`);
    }

    const zipped = await zip.generateAsync({ type: 'arraybuffer' });
    return {
        content: zipped,
        type: 'zip',
        name: `${group.key}.zip`,
    };
}

export function useGisLoader(options: { message?: Partial<ImportMessageCollector> } = {}) {
    const isLoading = ref(false);
    const lastError = ref<unknown>(null);
    const warnings = ref<string[]>([]);
    const errors = ref<any[]>([]);
    const summary = shallowRef<PacketSummary | null>(null);
    const lastPackets = shallowRef<any[]>([]);
    const lastPacket = shallowRef<any>(null);
    const blobUrls = ref<string[]>([]);

    function revokeBlobUrls(): void {
        blobUrls.value.forEach((url) => {
            try {
                URL.revokeObjectURL(url);
            } catch {
                // ignore revoke failures
            }
        });
        blobUrls.value = [];
    }

    /** Transfer parsed resources to the layer-owner lease so the next dispatch cannot revoke them. */
    function takeBlobUrls(): string[] {
        const ownedUrls = [...blobUrls.value];
        blobUrls.value = [];
        return ownedUrls;
    }

    async function dispatch(input: GisDispatchInput = {}, context: GisLoaderContext = {}): Promise<any> {
        if (isLoading.value) throw Object.assign(new Error('上一次解析尚未完成，请稍候再试'), { code: 'IMPORT_BUSY' });
        isLoading.value = true;
        lastError.value = null;
        warnings.value = [];
        errors.value = [];
        summary.value = null;
        lastPackets.value = [];
        lastPacket.value = null;
        revokeBlobUrls();
        // 人工指定的源坐标系（上传区下拉），空串表示自动识别
        const overrideCrs = String(input?.overrideCrs || '').trim();

        const mergedBlobUrls: string[] = [];
        try {
            const preparationErrors: any[] = [];
            const seenPreparationErrorKeys = new Set<string>();
            const recordPreparationError = (entryName: string, error: any) => {
                const message = error?.message || error?.userMessage || String(error);
                const key = `${entryName}::${message}`;
                if (seenPreparationErrorKeys.has(key)) return;
                seenPreparationErrorKeys.add(key);
                preparationErrors.push({
                    entryName, kind: 'prepare', message, code: error?.code,
                });
            };
            // 大体积确认必须发生在读取 / 解压之前：拖拽目录（FileSystemEntry）先只枚举 File 元数据（entry.file() 不读内容）。
            // 旧实现等 flattenUploadInput 读完才量体积：GB 级文件会先读取失败，50MB–1GB 文件内容已进内存才被询问。
            const sizeItems = await measureUploadPayload(input, { signal: context.signal, onError: recordPreparationError });
            context.signal?.throwIfAborted();
            if (context.waitForInput && sizeItems.length) {
                await confirmLargeFileImport(
                    {
                        itemId: context.itemId || input.name || 'upload',
                        waitForInput: context.waitForInput,
                        yieldToMain: context.yieldToMain || yieldSlice,
                    },
                    {
                        name: input.name || '文件夹导入',
                        resources: sizeItems,
                    },
                );
            }
            const flattened = await flattenUploadInput(input, { signal: context.signal, onError: recordPreparationError, onProgress: context.onProgress });
            context.signal?.throwIfAborted();
            // 兜底：前置阶段没能量到体积，或压缩包解压后体积跨过警告/高危阈值时，补一次大体积遮罩确认
            const preMeasuredBytes = sizeItems.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
            const preMaxFileBytes = sizeItems.reduce((max, item) => Math.max(max, Number(item.size) || 0), 0);
            const expandedBytes = flattened.reduce(
                (sum, item) => sum + (item.content instanceof ArrayBuffer ? item.content.byteLength : 0),
                0,
            );
            const expandedMaxFileBytes = flattened.reduce(
                (max, item) => Math.max(max, item.content instanceof ArrayBuffer ? item.content.byteLength : 0),
                0,
            );
            const needsPostFlattenConfirm =
                preMeasuredBytes === 0 ||
                (expandedBytes >= LARGE_FILE_WARN_BYTES && preMeasuredBytes < LARGE_FILE_WARN_BYTES) ||
                (expandedMaxFileBytes >= CRITICAL_FILE_WARN_BYTES && preMaxFileBytes < CRITICAL_FILE_WARN_BYTES);
            if (context.waitForInput && needsPostFlattenConfirm && flattened.length) {
                await confirmLargeFileImport(
                    {
                        itemId: context.itemId || input.name || 'upload',
                        waitForInput: context.waitForInput,
                        yieldToMain: context.yieldToMain || yieldSlice,
                    },
                    {
                        name: input.name || '文件夹导入',
                        resources: flattened.map((item) => ({ path: item.path, content: item.content })),
                    },
                );
            }
            // 顶层 .glb/.gltf 也纳入处理以给出「请切换三维视图」提示；包内嵌套模型仍静默跳过。
            // 同批含 tileset.json 时由 tileset 提示统一代表整个三维数据包，避免重复报错。
            const hasTilesetResource = flattened.some((item) => isTilesetJsonName(item.path));
            const isSupportedResource = (item: FlattenedResource) =>
                isSupportedExt(item.ext)
                || (!item.nested && !hasTilesetResource && is3DModelExtension(item.ext));
            const supported = flattened.filter(isSupportedResource);
            const ignored = flattened.filter((item) => !isSupportedResource(item));
            // 包内附带资源（如 KMZ 里的 ArcGIS 弹窗 .xsl 模板/图标）非用户数据，静默跳过；
            // 仅用户直接选择的不支持文件才告警，避免“成功导入却报错”的困惑
            const ignoredTopLevel = ignored.filter((item) => !item.nested);

            if (ignoredTopLevel.length) {
                warnings.value.push(`已跳过 ${ignoredTopLevel.length} 个不支持的数据文件`);
            }

            const shpGroups = groupShpDatasets(supported);

            // 已被某个 .shp 组认领的 sidecar（含 groupShpDatasets 内部的「单 .shp 兜底合并」）
            const attachedSidecarPaths = new Set<string>();
            shpGroups.forEach((group) => {
                [group.shx, group.dbf, group.prj, group.cpg].forEach((item) => {
                    if (item?.path) attachedSidecarPaths.add(item.path);
                });
            });

            const orphanSidecars = supported.filter((resource) => {
                const ext = String(resource.ext || '').toLowerCase();
                if (!SHP_SIDECAR_EXTENSIONS.has(ext)) return false;
                return !attachedSidecarPaths.has(resource.path);
            });

            if (orphanSidecars.length) {
                const names = orphanSidecars
                    .slice(0, 5)
                    .map((item) => item.path)
                    .join('、');
                const suffix =
                    orphanSidecars.length > 5 ? ` 等 ${orphanSidecars.length} 个` : '';
                warnings.value.push(
                    `以下 sidecar 未匹配到同名 .shp，已跳过：${names}${suffix}。若同属一个数据集，请保持文件名一致或打包为 ZIP。`,
                );
            }

            shpGroups
                .filter((group) => !group.dbf)
                .forEach((group) => {
                    warnings.value.push(
                        `${group.shp.path}: 缺少同名 .dbf，将按几何数据继续解析（属性字段可能为空）。`,
                    );
                });

            const nonShpResources = supported.filter((resource) => {
                const ext = String(resource.ext || '').toLowerCase();
                if (ext === 'shp') return false;
                if (!SHP_SIDECAR_EXTENSIONS.has(ext)) return true;
                return !attachedSidecarPaths.has(resource.path);
            });

            const mergedPackets: any[] = [];
            const mergedWarnings: string[] = [...warnings.value];
            const mergedErrors: any[] = preparationErrors;
            const sizeOfResource = (item: any): number => {
                const content = item?.content;
                if (content instanceof ArrayBuffer) return content.byteLength;
                if (typeof Blob !== 'undefined' && content instanceof Blob) return content.size;
                return Number(item?.size) || 0;
            };
            const shpGroupBytes = (group: any): number =>
                [group?.shp, group?.shx, group?.dbf, group?.prj, group?.cpg]
                    .filter(Boolean)
                    .reduce((sum, item) => sum + sizeOfResource(item), 0);
            const totalBytes =
                nonShpResources.reduce((sum, item) => sum + sizeOfResource(item), 0) +
                shpGroups.reduce((sum, group) => sum + shpGroupBytes(group), 0);
            let processedBytes = 0;
            const progressFields = (loadedBytes: number) =>
                totalBytes > 0
                    ? { loaded: Math.min(totalBytes, Math.max(0, loadedBytes)), total: totalBytes, unit: 'bytes' as const }
                    : {};

            /** Consume each prepared payload before starting the next to bound transient parse memory. */
            const consume = async (name: string, bytes: number, prepare: () => Promise<{ content: unknown; type: string; name: string } | null>) => {
                await yieldSlice();
                context.signal?.throwIfAborted();
                context.onProgress?.({ stage: 'parsing', ...progressFields(processedBytes), message: `正在解析：${name}` });
                let payload: Awaited<ReturnType<typeof prepare>>;
                try { payload = await prepare(); }
                catch (error) {
                    context.signal?.throwIfAborted();
                    recordPreparationError(name, error);
                    processedBytes += bytes;
                    return;
                }
                context.signal?.throwIfAborted();
                if (payload) {
                    try {
                        const dispatched = await dispatchGisData(payload, { signal: context.signal, onProgress: context.onProgress });
                        // Adopt ownership before checking cancellation so an already finished sibling is reclaimable.
                        for (const url of dispatched?.blobUrls || []) mergedBlobUrls.push(url);
                        context.signal?.throwIfAborted();
                        for (const packet of dispatched?.packets || []) mergedPackets.push(packet);
                        for (const warning of dispatched?.warnings || []) mergedWarnings.push(warning);
                        for (const error of dispatched?.errors || []) mergedErrors.push(error);
                    } catch (error: any) {
                        context.signal?.throwIfAborted();
                        mergedErrors.push({ entryName: payload.name, kind: payload.type,
                            message: error?.message || String(error), code: error?.code,
                            userMessage: error?.userMessage, notified: !!error?.notified });
                    }
                }
                processedBytes += bytes;
                context.onProgress?.({ stage: 'parsing', ...progressFields(processedBytes), message: `已解析：${name}` });
            };
            for (const resource of nonShpResources) {
                await consume(resource.path, sizeOfResource(resource), () => buildSingleUploadPayload(resource, overrideCrs, mergedWarnings, context));
            }
            for (const group of shpGroups) {
                await consume(group.shp.path, shpGroupBytes(group), () => buildShpArchivePayload(group, overrideCrs, mergedWarnings));
            }
            context.signal?.throwIfAborted();
            if (!mergedPackets.length && !mergedErrors.length) {
                // 仅含三维模型（如只打包了 model.glb 的压缩包）时同样给出三维视图提示
                if (flattened.some((item) => is3DModelExtension(item.ext))) {
                    throw createThreeDOnlyError(describe3DModelHint());
                }
                throw new Error('未识别到可导入的数据集');
            }

            warnings.value = mergedWarnings;
            errors.value = mergedErrors;

            const diagnostics = context.message || options.message;
            mergedWarnings.forEach((warning) => diagnostics?.warning?.(warning));

            blobUrls.value = mergedBlobUrls;
            lastPackets.value = mergedPackets;
            lastPacket.value = mergedPackets[0] || null;
            summary.value = summarizePackets(mergedPackets, mergedErrors);

            return {
                packet: lastPacket.value,
                packets: mergedPackets,
                warnings: warnings.value,
                errors: errors.value,
                summary: summary.value,
                blobUrls: blobUrls.value,
            };
        } catch (error) {
            for (const url of mergedBlobUrls) URL.revokeObjectURL(url);
            lastError.value = error;
            throw error;
        } finally {
            isLoading.value = false;
        }
    }

    /** Drop parser references after registration; transferred URLs remain under layer-owner leases. */
    function clearPackets(): void {
        lastPackets.value = [];
        lastPacket.value = null;
    }

    return {
        isLoading,
        lastError,
        warnings,
        errors,
        summary,
        lastPackets,
        lastPacket,
        blobUrls,
        dispatch,
        revokeBlobUrls,
        takeBlobUrls,
        clearPackets,
        createUploadPayloadsFromFiles,
        createUploadPayloadFromFolder,
        createUploadPayloadFromEntries,
    };
}
