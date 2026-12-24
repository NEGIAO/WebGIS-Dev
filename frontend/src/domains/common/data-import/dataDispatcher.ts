/**
 * GIS 数据格式分发器
 *
 * 根据输入格式（ZIP/KMZ/KML/SHP/GeoJSON/TIFF）路由到对应的解析流程。
 * 原 696 行已拆分：
 *   archiveProcessor.js — 归档解包、SHP 分组、资源 URL 管理
 *   shpPacketBuilder.js — 浏览器文件列表的 SHP 包构建
 */

import { decompressBuffer, detectMagicType, type DecompressOptions } from './decompressFile';
import { detectGeoJsonProjection, detectKmlProjectionHint, resolveProjectionOrDefault } from './crsAware';
import { buildArchivePackets, decodeBufferToText, setDispatchGisData } from './archiveProcessor';
import { parseCsvToGeoJSON, parseWktToGeoJSON } from './parsers/tabularParser';
import { readImportJson } from './jsonReader';
import {
    createThreeDOnlyError,
    describe3DModelHint,
    describeTilesetHint,
    is3DModelExtension,
} from './threeDOnlyData';

export { revokeAllBlobUrls } from './archiveProcessor';
export { buildShpPacketsFromBrowserFiles } from './shpPacketBuilder';

function normalizeType(type: any, name = '', content?: any) {
    const normalizedType = String(type || '').toLowerCase();
    // 预解析的 GeoJSON 对象（如 useGisLoader 先将 .csv/.txt/.wkt 解析后传入）不可按后缀重判
    if (
        normalizedType === 'geojson' &&
        typeof content === 'object' &&
        content !== null &&
        !(content instanceof ArrayBuffer) &&
        !ArrayBuffer.isView(content)
    ) {
        return 'geojson';
    }
    const filename = String(name || '')
        .trim()
        .toLowerCase();
    const ext = filename.includes('.') ? filename.split('.').pop() : '';

    if (ext === 'kmz') return 'kmz';
    if (ext === 'kml') return 'kml';
    if (ext === 'zip') return 'zip';
    if (ext === 'shp') return 'shp';
    if (ext === 'tif' || ext === 'tiff') return ext;
    if (ext === 'geojson' || ext === 'json') return ext;
    // 本系统导出的表格 / WKT 文本
    if (ext === 'csv') return 'csv';
    if (ext === 'txt' || ext === 'wkt') return 'wkt';
    return normalizedType;
}

export interface GisDispatchInput {
    /** 文件内容（二进制或文本） */
    content?: any;
    /** 声明的数据格式（缺省按文件名/魔数推断） */
    type?: string;
    /** 文件名（含扩展名） */
    name?: string;
    [key: string]: any;
}

export async function dispatchGisData(input: GisDispatchInput = {}, options: DecompressOptions = {}) {
    options.signal?.throwIfAborted();
    const { content, type, name = '' } = input;
    const warnings: any[] = [];
    const blobUrls: any[] = [];
    const errors: any[] = [];

    const normalizedType = normalizeType(type, name, content);
    const topMagic = content instanceof ArrayBuffer ? detectMagicType(content) : 'unknown';
    const shouldDecompress =
        normalizedType === 'zip' || normalizedType === 'kmz' || topMagic === 'zip';

    if (shouldDecompress) {
        if (!(content instanceof ArrayBuffer)) {
            throw new Error('压缩包解析失败：请上传 ArrayBuffer 类型数据');
        }

        const archiveBudget = options._archiveBudget ?? { totalBytes: 0 };
        const archiveDepth = options._archiveDepth ?? 0;
        const archiveOptions: DecompressOptions = {
            ...options,
            _archiveDepth: archiveDepth,
            _archiveBudget: archiveBudget,
        };
        const archive = await decompressBuffer(content, archiveOptions);
        const batchResult = await buildArchivePackets({
            archive,
            sourceType: normalizedType,
            sourceName: name,
            options: archiveOptions,
        });

        warnings.push(...batchResult.warnings);
        blobUrls.push(...batchResult.blobUrls);
        errors.push(...batchResult.errors);

        if (!batchResult.packets.length) {
            for (const url of batchResult.blobUrls) URL.revokeObjectURL(url);
            if (errors.length) {
                const detail = errors
                    .map((item) => `${item.entryName}: ${item.message}`)
                    .join('; ');
                throw new Error(`压缩包中未导入任何有效数据集。${detail}`);
            }
            throw new Error('压缩包中未识别到有效 GIS 数据集');
        }

        return {
            packet: batchResult.packets[0],
            packets: batchResult.packets,
            warnings,
            errors,
            blobUrls,
            resourcePool: batchResult.resourcePool,
            summary: batchResult.summary,
        };
    }

    if (normalizedType === 'kml') {
        const kmlText = typeof content === 'string' ? content : decodeBufferToText(content);
        const projectionResolved = await resolveProjectionOrDefault(
            detectKmlProjectionHint(kmlText),
            'KML',
        );
        if (projectionResolved.warning) warnings.push(projectionResolved.warning);

        const packet = {
            kind: 'kml',
            sourceType: normalizedType,
            entryName: name,
            kmlString: kmlText,
            dataProjection: projectionResolved.projection,
            needsReprojection: !['EPSG:4326', 'EPSG:3857'].includes(
                String(projectionResolved.projection || '').toUpperCase(),
            ),
        };
        return {
            packet,
            packets: [packet],
            warnings,
            errors,
            blobUrls,
            summary: {
                detectedDatasets: 1,
                preparedDatasets: 1,
                failedDatasets: 0,
                byType: { kml: 1, kmz: 0, shp: 0, tiff: 0, geojson: 0 },
            },
        };
    }

    if (normalizedType === 'shp') {
        throw new Error(
            '检测到单独 .shp 文件。请按同名文件组上传（至少 .shp，可选 .dbf/.shx/.prj/.cpg）或使用 ZIP。',
        );
    }

    // CSV / WKT：本系统导出的产物，解析成 GeoJSON 后走同一条入库链路
    if (normalizedType === 'csv' || normalizedType === 'wkt') {
        const text = typeof content === 'string' ? content : decodeBufferToText(content);
        const geojsonData =
            normalizedType === 'csv' ? parseCsvToGeoJSON(text) : parseWktToGeoJSON(text);
        if (!geojsonData?.features?.length) {
            throw new Error(
                normalizedType === 'csv'
                    ? 'CSV 中没有可识别的坐标数据（需包含 lng/lat 或 经度/纬度 列）'
                    : 'TXT 中没有可识别的 WKT 几何（应为 POINT / LINESTRING / POLYGON 等）',
            );
        }
        const packet = {
            kind: 'geojson',
            sourceType: normalizedType,
            entryName: name,
            geojsonData,
            dataProjection: 'EPSG:4326',
            needsReprojection: false,
        };
        return {
            packet,
            packets: [packet],
            warnings,
            errors,
            blobUrls,
            summary: {
                detectedDatasets: 1,
                preparedDatasets: 1,
                failedDatasets: 0,
                byType: { kml: 0, kmz: 0, shp: 0, tiff: 0, geojson: 1 },
            },
        };
    }

    if (normalizedType === 'geojson' || normalizedType === 'json') {
        const geojsonData = await readImportJson(content instanceof ArrayBuffer ? new Blob([content]) : content, { signal: options.signal });
        // 3D Tiles 根文件（含坐标重建产物）不是 GeoJSON：明确提示切换三维视图
        const tilesetHint = describeTilesetHint(geojsonData, name);
        if (tilesetHint) throw createThreeDOnlyError(tilesetHint);
        const projectionResolved = await detectGeoJsonProjection(geojsonData);
        if (projectionResolved.warning) warnings.push(projectionResolved.warning);

        const packet = {
            kind: 'geojson',
            sourceType: normalizedType,
            entryName: name,
            geojsonData,
            dataProjection: projectionResolved.projection,
            needsReprojection: !['EPSG:4326', 'EPSG:3857'].includes(
                String(projectionResolved.projection || '').toUpperCase(),
            ),
        };
        return {
            packet,
            packets: [packet],
            warnings,
            errors,
            blobUrls,
            summary: {
                detectedDatasets: 1,
                preparedDatasets: 1,
                failedDatasets: 0,
                byType: { kml: 0, kmz: 0, shp: 0, tiff: 0, geojson: 1 },
            },
        };
    }

    if (
        (normalizedType === 'tif' || normalizedType === 'tiff' || topMagic === 'tiff') &&
        content instanceof ArrayBuffer
    ) {
        const blob = new Blob([content], { type: 'image/tiff' });
        const blobUrl = URL.createObjectURL(blob);
        blobUrls.push(blobUrl);

        const packet = {
            kind: 'tiff',
            sourceType: normalizedType || 'tiff',
            entryName: name,
            arrayBuffer: content,
            blob,
            blobUrl,
        };
        return {
            packet,
            packets: [packet],
            warnings,
            errors,
            blobUrls,
            summary: {
                detectedDatasets: 1,
                preparedDatasets: 1,
                failedDatasets: 0,
                byType: { kml: 0, kmz: 0, shp: 0, tiff: 1, geojson: 0 },
            },
        };
    }

    if (is3DModelExtension(normalizedType) || is3DModelExtension(name)) {
        throw createThreeDOnlyError(describe3DModelHint());
    }

    throw new Error('不支持的文件格式');
}

// 延迟注入递归引用，避免循环依赖（函数声明已提升，此处赋值安全）
setDispatchGisData(dispatchGisData);
