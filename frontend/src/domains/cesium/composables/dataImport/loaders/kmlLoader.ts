import { ownImportBlob, importContext } from '../cesiumImportResources';
/**
 * kmlLoader.js
 * KML/KMZ 格式加载器
 * 设计要点(V3.5.24 重构):
 * - KML 是文本格式，直接交给 Cesium.KmlDataSource.load(blobUrl) 存在两个致命缺陷：
 *   ① Cesium内部固定按 UTF‑8 读取文本，GBK等编码的KML必然乱码、符号格式全部解析失败；
 *   ② blob URL无法加载相对路径资源(图标等)。
 *   因此本加载器统一先自行读取并多编码解码，再以文本 Blob 交给 Cesium。
 * - KMZ 统一手动解压流程(extractKmlFromKmz):doc.kml智能选择 + 多编码解码 +
 *   内嵌资源 href 重写为 blob URL，符号完整性不依赖 Cesium 原生 KMZ支持(其zip目录
 *   名称精确匹配策略对 ./ 前缀、大小写差异、URL编码等变体必然失配)。
 * - 重写产生的 blob URL记录到 record.blobUrls，由 useCesiumDataImport 的
 *   removeDataSource / clearAllDataSources 统一回收。
 *
 * 投影与命名空间(V3.5.24 修复):
 * - Cesium.KmlDataSource 只支持 WGS84(EPSG:4326)经纬度坐标；如果KML实际使用
 *   3857(Web Mercator)等其它投影，坐标会被误当成经纬度导致位置错误。
 *   本加载器复用 ol 管线同源的 crsAware 检测逻辑(detectKmlProjectionHint /
 *   resolveProjectionOrDefault)，对非 EPSG:4326 的KML 在XML层面把所有
 *   <coordinates> 重投影为 WGS84 之后再交给 Cesium。
 * - 部分KML使用 <kml:Placemark> 等带前缀标签，先统一归一化命名空间(移除 kml: 前缀)，
 *   再传给Cesium，保证要素格式可以被解析。
 */

import { decodeTextContent } from '@common/data-import/vectorUtils';
import { createImportPresentation, extractKmlPresentationDocument, mergePresentation } from '@common/portrayal';
import {
    detectKmlProjectionHint,
    resolveProjectionOrDefault,
} from '@common/data-import/crsAware';
import { confirmNonNativeCrs } from '@common/data-import/crs/crsConfirm';
import { ensureCrsDef } from '@common/data-import/crs/crs-engine';
import { normalizeProjectionCode } from '@common/data-import/crs/crsUtils';
import type { ImportContext } from '@common/data-import/pipeline/types';
import proj4 from 'proj4';
import { isViewerAlive } from '../../../utils/viewerGuard';
import {
    flyToEntity,
    revokeBlobUrl,
    applyGroundStackingZIndex,
    parseKmlPolygonStackingRanks,
    raiseClampedBillboards,
} from './utils';
import { VECTOR_SOURCE_LOAD_OPTIONS } from '../../terrain/groundPlacementCapabilities';


const KML_MIME = 'application/vnd.google-earth.kml+xml';
const WGS84 = 'EPSG:4326';


function parseKmlDocument(kmlText: string): Blob {
    return new Blob([kmlText], { type: KML_MIME });
}

/**
 * 归一化 KML 文本中的 kml: 前缀命名空间
 * 部分 KML 文件使用 <kml:Placemark> 等带前缀的标签，需要移除前缀
 * 以保证 DOMParser / Cesium 能够正确匹配元素。
 *
 * @param {string} kmlText - 原始 KML 文本
 * @returns {string} 归一化后的 KML 文本
 */
function normalizeKmlNamespace(kmlText: string): string {
    if (/<\s*\/?\s*kml:/i.test(kmlText)) {
        return String(kmlText)
            .replace(/<(\/?)(\s*)kml:/gi, '<$1$2')
            .replace(/\s+xmlns:kml\s*=\s*(['"]).*?\1/gi, '');
    }
    return kmlText;
}

/**
 * 将 KML 文本中全部 <coordinates> 的坐标从源投影重投影到 WGS84(EPSG:4326)。
 * KML规范要求坐标为 WGS84 经纬度，但是现实中很多KML直接使用投影坐标
 * (3857、CGCS2000 等)。Cesium.KmlDataSource 只按经纬度解析，
 * 因此需要先在 XML 层面完成重投影。
 *
 * @param {string} kmlText - KML 文本
 * @param {string|null} sourceProjection - 源投影编码(例如 EPSG:3857)
 * @returns {Promise<string>} 重投影后的KML文本(解析失败原样返回)
 */
async function reprojectKmlToWgs84(
    kmlText: string,
    sourceProjection: string | null,
    existingDoc?: Document | null,
): Promise<{ kmlText: string; xmlDoc: Document | null }> {
    const normalizedSource = String(normalizeProjectionCode(sourceProjection) || '').trim();
    if (!normalizedSource || normalizedSource.toUpperCase() === WGS84) {
        return { kmlText, xmlDoc: existingDoc ?? null };
    }

    if (existingDoc === null) return { kmlText, xmlDoc: null };
    const xml = existingDoc ?? (typeof DOMParser === 'function' ? new DOMParser().parseFromString(kmlText, 'text/xml') : null);
    if (!xml || xml.documentElement.tagName === 'parsererror' || xml.getElementsByTagName('parsererror').length > 0) {
        return { kmlText, xmlDoc: null };
    }

    const coordinateNodes = Array.from(xml.getElementsByTagName('coordinates'));
    if (!coordinateNodes.length) return { kmlText, xmlDoc: xml };

    ensureCrsDef(WGS84);
    const hasSource = ensureCrsDef(normalizedSource);
    if (!hasSource) return { kmlText, xmlDoc: xml };
    let converter: { forward: (coords: number[]) => number[] };
    try {
        converter = proj4(normalizedSource, WGS84);
    } catch (error) {
        console.warn(`[KML] 无法初始化投影转换器 (${normalizedSource} -> ${WGS84})，保留原始坐标:`, error);
        return { kmlText, xmlDoc: xml };
    }

    for (const node of coordinateNodes) {
        const raw = String(node.textContent || '').trim();
        if (!raw) continue;

        const lines = raw.split('\n');
        const converted = lines.map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;

            // KML coordinates 格式: lon,lat[,alt]，可用空格分隔多个点
            return trimmed
                .split(/\s+/)
                .map((chunk) => {
                    const parts = chunk.split(',').map((v) => Number(v.trim()));
                    if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
                        return chunk;
                    }
                    try {
                        const [lon, lat] = converter.forward([parts[0], parts[1]]);
                        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return chunk;
                        const out = [Number(lon.toFixed(10)), Number(lat.toFixed(10))];
                        if (Number.isFinite(parts[2])) out.push(parts[2]);
                        return out.join(',');
                    } catch {
                        return chunk; // 投影不可用或者转换失败，原样保留
                    }
                })
                .join(' ');
        });

        node.textContent = converted.join('\n');
    }

    return { kmlText: new XMLSerializer().serializeToString(xml), xmlDoc: xml };
}


/**
 * 准备 KML 文本:命名空间归一化 + 投影检测与重投影。
 * 复用 ol 管线同源的 crsAware 检测逻辑，保证与 ol 行为一致。
 *
 * @param {string} kmlText - 已经解码的 KML 文本
 * @param {string} label - 日志标签(KML / KMZ)
 * @returns {Promise<{ kmlText: string, projection: string|null }>}
 */
async function prepareKmlText(
    kmlText: string,
    label = 'KML',
    overrideCrs = '',
    context?: ImportContext,
    datasetName = '',
) {
    // 1. 归一化 kml: 前缀命名空间(就算不需要重投影也要做，保证要素可解析)
    const normalized = normalizeKmlNamespace(kmlText);
    // Preserve altitudeMode/extrude so the SDK creates the source placement we can later restore.

    // 2. 检测投影(与 ol 管线同源)
    // 人工指定优先：部分 KML 的 srsName 与实际数值不符（导出工具按投影坐标写入却仍写 WGS84）
    const hint = String(overrideCrs || '').trim() || detectKmlProjectionHint(normalized);
    const resolved = await resolveProjectionOrDefault(hint, label);
    if (resolved.warning) {
        console.warn(`[${label}] ${resolved.warning}`);
    }

    await confirmNonNativeCrs(context, {
        code: resolved.projection,
        datasetName: datasetName || label,
        confidence: overrideCrs ? 'override' : 'declared',
        skipIfOverride: !!overrideCrs,
        sourceLabel: 'KML srsName / 坐标推断',
        fileSizeBytes: normalized.length,
    });

    // 3. 全程仅解析 1 次 DOM：供坐标重投影与后续 Folder 叠放权重复用，避免大 KML 双倍解析开销
    const parsedDoc = typeof DOMParser === 'function' ? new DOMParser().parseFromString(normalized, 'text/xml') : null;
    const validDoc = parsedDoc && parsedDoc.documentElement.tagName !== 'parsererror' && parsedDoc.getElementsByTagName('parsererror').length === 0 ? parsedDoc : null;
    const { kmlText: finalText, xmlDoc } = await reprojectKmlToWgs84(normalized, resolved.projection, validDoc);

    return {
        kmlText: finalText,
        projection: resolved.projection,
        xmlDoc,
    };
}


/**
 * 用已经解码的KML文本加载 KmlDataSource
 * @param {Cesium} Cesium - Cesium 命名空间
 * @param {Cesium.Viewer} viewer - 场景
 * @param {string} kmlText - 已经解码并且归一化的 KML 文本
 * @returns {Promise<Cesium.KmlDataSource>}
 */
async function loadKmlDataSource(Cesium: any, viewer: any, kmlText: string) {
    const kmlDocument = parseKmlDocument(kmlText);

    return Cesium.KmlDataSource.load(kmlDocument, {
        camera: viewer.scene.camera,
        canvas: viewer.scene.canvas,
        // Keep source altitudeMode/positions intact here. The registered ground strategy
        // applies reversible clamp only after the source and its TOC record are owned.
        ...VECTOR_SOURCE_LOAD_OPTIONS,
    });
}

/**
 * 加载 KML 文件到 Cesium
 *
 * @param {Object} ctx
 * @param {File} ctx.file
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 */
export interface KmlLoadOptions {
    file: File;
    overrideCrs?: string;
    getCesium: () => any;
    getViewer: () => any;
    message: { success: (msg: string) => any };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
}

export async function loadKML({
    file,
    overrideCrs = '',
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: KmlLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const context = importContext(getViewer);
    context?.reportProgress({ stage: 'parsing', message: '正在解析 KML 坐标和样式…' });
    await context?.yieldToMain();
    if (!isViewerAlive(viewer)) return null;
    const buffer = await file.arrayBuffer();
    if (!isViewerAlive(viewer)) return null;
    const kmlText = decodeTextContent(buffer);

    // 投影检测 + 命名空间归一化 + 坐标重投影(和ol行为保持一致)
    const { kmlText: preparedText, xmlDoc } = await prepareKmlText(kmlText, 'KML', overrideCrs, context, file.name);
    if (!isViewerAlive(viewer)) return null;

    context?.reportProgress({ stage: 'preparing', message: '正在创建 KML 实体…' });
    await context?.yieldToMain();
    if (!isViewerAlive(viewer)) return null;
    const dataSource = await loadKmlDataSource(Cesium, viewer, preparedText);
    if (!isViewerAlive(viewer)) return null;

    const id = `kml_${++nextId.current}`;
    dataSource.name = file.name;

    await viewer.dataSources.add(dataSource);
    if (!isViewerAlive(viewer)) return null;
    // 贴地统一由 groundPlacementService.applyOnImport 接管：
    // 保留源 altitudeMode/拉伸语义；后置策略临时钳制并保存可恢复的源 Property。
    // 地面叠放定序（对标 QGIS 图例：文档在前的 Folder 在上）：线/面同体系递进 zIndex，
    // 文档首 Folder 最高在顶、末 Folder 最低垫底，避免末尾大面覆盖顶部图层
    applyGroundStackingZIndex(dataSource, 64, parseKmlPolygonStackingRanks(xmlDoc ?? preparedText));
    // 点要素图标（贴地 billboard）斜视时下半截会被地形深度裁掉，关闭其深度测试
    raiseClampedBillboards(dataSource, Cesium);
    flyToEntity(viewer, Cesium, dataSource, 'kml');

    const record = { id, name: file.name, type: 'kml', entity: dataSource,
        // 本系统导出件携带 StyleDocument sidecar：优先精确复现符号系统，否则保留来源样式。
        // 新增标注默认关闭：大 KML 逐要素标注会带来数万标签编译/布局开销，由 TOC 按需开启。
        presentation: extractKmlPresentationDocument(preparedText)
            ?? mergePresentation(createImportPresentation('kml', file.name), { label: { field: '', enabled: false } }) };
    loadedDataSources.value = [...loadedDataSources.value, record];

    message.success(`KML "${file.name}" 加载成功`);
    return record;
}


/**
 * 加载 KMZ 文件到 Cesium
 * 统一手动解压流程:doc.kml 智能选择 + 多编码解码 + 内嵌资源 href 重写为 blob URL
 * 解压之后再走和KML相同的投影检测 / 命名空间归一化 / 坐标重投影。
 *
 * @param {Object} ctx
 * @param {File} ctx.file
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 */
export async function loadKMZ({
    file,
    overrideCrs = '',
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: KmlLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const context = importContext(getViewer);
    context?.reportProgress({ stage: 'parsing', message: '正在解压 KMZ 资源…' });
    await context?.yieldToMain();
    if (!isViewerAlive(viewer)) return null;
    const { extractKmlFromKmz } = await import('@common/data-import/useKmzLoader');
    if (!isViewerAlive(viewer)) return null;
    const { kmlString, resourceBlobUrls } = await extractKmlFromKmz(file, {
        rewriteResourceBlobUrls: true,
        onBlobUrl: (url: string) => ownImportBlob(getViewer, url),
    });

    for (const url of resourceBlobUrls) ownImportBlob(getViewer, url);
    if (!isViewerAlive(viewer)) {
        for (const url of resourceBlobUrls) revokeBlobUrl(url);
        return null;
    }
    try {
        // 投影检测 + 命名空间归一化 + 坐标重投影
        const { kmlText: preparedText, xmlDoc } = await prepareKmlText(kmlString, 'KMZ', overrideCrs, context, file.name);
        if (!isViewerAlive(viewer)) {
            for (const url of resourceBlobUrls) revokeBlobUrl(url);
            return null;
        }

        context?.reportProgress({ stage: 'preparing', message: '正在创建 KMZ 实体…' });
        await context?.yieldToMain();
        if (!isViewerAlive(viewer)) {
            for (const url of resourceBlobUrls) revokeBlobUrl(url);
            return null;
        }
        const dataSource = await loadKmlDataSource(Cesium, viewer, preparedText);
        if (!isViewerAlive(viewer)) {
            for (const url of resourceBlobUrls) revokeBlobUrl(url);
            return null;
        }

        const id = `kmz_${++nextId.current}`;
        dataSource.name = file.name;

        await viewer.dataSources.add(dataSource);
        if (!isViewerAlive(viewer)) {
            for (const url of resourceBlobUrls) revokeBlobUrl(url);
            return null;
        }
        // 贴地双保险：同 loadKML，加载后实体级强制钳制
        // 地面叠放定序：同 loadKML（文档在前者在上，线/面同体系）
        applyGroundStackingZIndex(dataSource, 64, parseKmlPolygonStackingRanks(xmlDoc ?? preparedText));
        // 同 loadKML：贴地图标关闭深度测试，避免斜视被地形裁掉下半截
        raiseClampedBillboards(dataSource, Cesium);
        flyToEntity(viewer, Cesium, dataSource, 'kmz');

        const record = {
            id,
            name: file.name,
            type: 'kmz',
            entity: dataSource,
            blobUrls: resourceBlobUrls,
            // 本系统导出件携带 StyleDocument sidecar：优先精确复现符号系统，否则保留来源样式。
            // 新增标注默认关闭：大 KML/KMZ 由 TOC 按需开启。
            presentation: extractKmlPresentationDocument(preparedText)
                ?? mergePresentation(createImportPresentation('kmz', file.name), { label: { field: '', enabled: false } }),
        };
        loadedDataSources.value = [...loadedDataSources.value, record];

        message.success(`KMZ "${file.name}" 加载成功`);
        return record;
    } catch (error) {
        for (const url of resourceBlobUrls) revokeBlobUrl(url);
        throw error;
    }
}
