/**
 * Layer Export Service
 * 图层数据导出服务（CSV / TXT / GeoJSON / KML）
 * 只负责：定位图层 → 取要素 → 按格式分支 → 交格式化工具与下载；
 * 顶点展开、文本格式、下载等纯函数见 `exportFormatting.ts`。
 */

import WKT from 'ol/format/WKT';
import { fromCircle } from 'ol/geom/Polygon';
import {
    applyPresentationToGeoJsonFeatureCollection,
    findPresentationTarget,
    getPresentation,
    type StyleDocument,
} from '@common/portrayal';
import { getFeatureIdFromFeature } from '@common/data-protocol/featureKey';
import { exportFeaturesAsStyledKml, exportFeaturesAsStyledKmz, type StyledExportFeature } from './styledKmlExport';
import {
    FIXED_EXPORT_COLUMNS,
    collectAttributeColumns,
    collectFeatureVertices,
    formatAttributeValue,
    formatBytes,
    getFeatureNameForExport,
    sanitizeExportFileName,
    stripGeometryFromProperties,
    toCsvCell,
    toGeoJsonGeometry,
    triggerTextDownload,
} from './exportFormatting';
import { exportRasterLayerAsTif } from './rasterExportService';
import { isVectorManagedLayer } from '../utils/vectorLayerGuard';
export { isVectorManagedLayer };

/**
 * 功能：读取图层权威符号文档（portrayal 服务快照优先，回退图层记录）。
 * 参数：layerData —— OL 托管图层记录。
 * 返回：StyleDocument；无绑定且无记录返回 null（导出器按导入预设解析）。
 */
function resolveLayerPresentation(layerData: any): StyleDocument | null {
    const target = findPresentationTarget(String(layerData?.id || ''), 'openlayers');
    const snapshot = target ? getPresentation(target) : null;
    if (snapshot?.document) return snapshot.document;
    return (layerData?.presentation as StyleDocument) ?? null;
}

/**
 * 功能：把 OL 要素归一为带样式导出器的输入（WGS-84 GeoJSON 几何 + featureId + 属性）。
 * 参数：features —— OL 要素数组；layerData —— 图层记录（取名与兜底 id）。
 * 返回：StyledExportFeature[]；无效几何跳过。
 */
function buildStyledExportFeatures(features: any[], layerData: any): StyledExportFeature[] {
    const out: StyledExportFeature[] = [];
    features.forEach((feature: any, index: number) => {
        const geometry = toGeoJsonGeometry(feature?.getGeometry?.(), {
            featureProjection: 'EPSG:3857',
            dataProjection: 'EPSG:4326',
            decimals: 6,
        });
        if (!geometry) return;
        out.push({
            id: getFeatureIdFromFeature(feature) || `f-${index + 1}`,
            name: getFeatureNameForExport(feature, `${layerData.name || 'layer'}_${index + 1}`),
            geometry,
            properties: stripGeometryFromProperties(feature),
        });
    });
    return out;
}

/**
 * 导出图层坐标
 * CSV/TXT：折点导出（每条顶点一行）
 * GeoJSON/KML：保持原始几何导出（Point/LineString/Polygon等）
 */
export interface LayerExporterDeps {
    message: any;
    gcj02ToWgs84?: (...args: any[]) => any;
    wgs84ToGcj02?: (...args: any[]) => any;
}

export function createLayerExporter({ message }: LayerExporterDeps) {
    return function exportLayerCoordinates(payload: any, { userDataLayers }: { userDataLayers: any[] }) {
        if (!payload?.layerId) return;

        const layerData = userDataLayers.find((item: any) => item.id === payload.layerId);
        if (!layerData) {
            message.warning('未找到目标图层');
            return;
        }

        const rawFormat = String(payload.format || 'csv').toLowerCase();
        if (rawFormat === 'tif') {
            const isRaster = /^(tiff?)$/i.test(String(layerData.type || ''));
            if (!isRaster) {
                message.warning('矢量图层不支持导出为 GeoTIFF，请选择 GeoJSON / KML / CSV');
                return;
            }
            const meta = layerData.metadata || {};
            void exportRasterLayerAsTif({
                name: layerData.name || 'raster',
                file: meta.transferFile || null,
                data: meta.transferData || null,
                blob: meta.transferBlob || null,
                url: meta.transferUrl || null,
                message,
            });
            return;
        }

        if (!isVectorManagedLayer(layerData)) {
            message.warning('该图层不是矢量图层，无法导出坐标');
            return;
        }

        const source = layerData.layer?.getSource?.();
        const features = source?.getFeatures?.() || [];
        if (!features.length) {
            message.warning('图层中没有可导出的要素');
            return;
        }

        const format = ['csv', 'txt', 'geojson', 'kml', 'kmz'].includes(rawFormat) ? rawFormat : 'csv';
        const currentCrs = String(layerData.metadata?.crs || 'wgs84').toLowerCase();
        const safeName = sanitizeExportFileName(layerData.name || 'layer');
        let content = '';
        let fileName = '';
        let mimeType = '';

        if (format === 'kml' || format === 'kmz') {
            // 带符号系统导出：标准 KML 样式（第三方可读）+ StyleDocument sidecar（本系统无损往返）；
            // KMZ 另打包点符号 PNG。几何统一重投影到 WGS-84（KML 规范坐标系）。
            const styledFeatures = buildStyledExportFeatures(features, layerData);
            if (!styledFeatures.length) {
                message.warning('图层中没有可导出的有效几何');
                return;
            }
            const exportOptions = {
                layerName: layerData.name || 'layer',
                features: styledFeatures,
                presentation: resolveLayerPresentation(layerData),
                fileName: safeName,
            };

            if (format === 'kml') {
                const kmlResult = exportFeaturesAsStyledKml(exportOptions);
                if (!kmlResult.featureCount) {
                    message.warning('图层中没有可导出的有效几何');
                    return;
                }
                const fileSize = Number(kmlResult.sizeBytes) || 0;
                if (fileSize > 2 * 1024 * 1024) {
                    message.warning(
                        `导出文件较大：${formatBytes(fileSize)}，若浏览器卡顿可先筛选图层或减少要素后再导出`,
                    );
                }
                message.success(
                    `已导出 ${kmlResult.featureCount} 个要素（KML 含样式 / WGS84 / ${formatBytes(fileSize)}）`,
                );
                return;
            }

            // KMZ 为异步打包（JSZip + 图标渲染），失败显式提示，不静默降级。
            void exportFeaturesAsStyledKmz(exportOptions)
                .then((kmzResult) => {
                    if (!kmzResult.featureCount) {
                        message.warning('图层中没有可导出的有效几何');
                        return;
                    }
                    const fileSize = Number(kmzResult.sizeBytes) || 0;
                    if (fileSize > 2 * 1024 * 1024) {
                        message.warning(
                            `导出文件较大：${formatBytes(fileSize)}，若浏览器卡顿可先筛选图层或减少要素后再导出`,
                        );
                    }
                    message.success(
                        `已导出 ${kmzResult.featureCount} 个要素（KMZ 含样式与 ${kmzResult.iconCount} 个图标 / WGS84 / ${formatBytes(fileSize)}）`,
                    );
                })
                .catch((error: unknown) => {
                    console.error('[layerExportService] KMZ 导出失败', error);
                    message.error('KMZ 导出失败，请重试或改用 KML');
                });
            return;
        }

        // GeoJSON 严格按 RFC 7946 输出，并写入 simplestyle 逐要素样式与 webgisPresentation sidecar
        if (format === 'geojson') {
            const geojsonFeatures: any[] = [];
            features.forEach((feature: any, index: number) => {
                const featureId = index + 1;
                const stableId = getFeatureIdFromFeature(feature) || `f-${featureId}`;
                const name = getFeatureNameForExport(feature, `${layerData.name}_${featureId}`);
                const geometry = feature?.getGeometry?.();
                if (!geometry) return;

                const geojsonGeometry = toGeoJsonGeometry(geometry);
                // 不支持的几何直接跳过，绝不兜底成 {type:'Point', coordinates:[]}
                if (!geojsonGeometry) return;

                const cleanedProps = Object.fromEntries(
                    Object.entries(stripGeometryFromProperties(feature)).filter(
                        ([key]) => !key.startsWith('_') && !key.startsWith('$') && !key.startsWith('portrayal_'),
                    ),
                );
                geojsonFeatures.push({
                    type: 'Feature',
                    id: stableId,
                    properties: {
                        // 原要素属性优先带出（如 height_m/tile/class/source_color），缺了 Cesium 侧白模就没高度
                        ...cleanedProps,
                        ID: featureId,
                        名称: name,
                        几何类型: geojsonGeometry.type,
                        坐标系: currentCrs,
                    },
                    geometry: geojsonGeometry,
                });
            });

            if (!geojsonFeatures.length) {
                message.warning('图层中没有可导出的有效几何');
                return;
            }

            const presentation = resolveLayerPresentation(layerData);
            const geojson = applyPresentationToGeoJsonFeatureCollection(
                {
                    type: 'FeatureCollection',
                    features: geojsonFeatures,
                },
                presentation,
            );

            content = JSON.stringify(geojson, null, 2);
            fileName = `${safeName}_${currentCrs}.geojson`;
            mimeType = 'application/geo+json;charset=utf-8';

            const fileSize = triggerTextDownload(fileName, content, mimeType);

            if (fileSize > 2 * 1024 * 1024) {
                message.warning(
                    `导出文件较大：${formatBytes(fileSize)}，若浏览器卡顿可先筛选图层或减少要素后再导出`,
                );
            }

            message.success(
                `已导出 ${geojsonFeatures.length} 个要素（${format.toUpperCase()} / ${currentCrs.toUpperCase()} / ${formatBytes(fileSize)}）`,
            );
            return;
        }

        // CSV 和 TXT 使用折点导出：固定列（几何定位）+ 属性列（图层已有字段的并集）。
        // 原实现只写固定 8 列，建筑的高度 / 楼层等业务属性全部丢失。
        const attributeColumns = collectAttributeColumns(features);
        const exportRows: any[] = [];
        features.forEach((feature: any, index: number) => {
            const rowId = index + 1;
            const name = getFeatureNameForExport(feature, `${layerData.name}_${rowId}`);
            const vertices = collectFeatureVertices(feature);

            if (!vertices.length) return;
            // 同一要素的所有顶点共享一份属性快照（折点行只是几何展开）
            const attributes = stripGeometryFromProperties(feature);
            vertices.forEach((vertex) => {
                exportRows.push({
                    id: rowId,
                    lon: vertex.lon,
                    lat: vertex.lat,
                    name,
                    geometryType: vertex.geometryType,
                    partIndex: vertex.partIndex,
                    ringIndex: vertex.ringIndex,
                    vertexIndex: vertex.vertexIndex,
                    attributes,
                });
            });
        });

        if (!exportRows.length) {
            message.warning('图层中没有可导出的有效坐标');
            return;
        }

        if (format === 'csv') {
            const header = [...FIXED_EXPORT_COLUMNS, ...attributeColumns];
            const lines = [header.map(toCsvCell).join(',')];
            exportRows.forEach((row) => {
                lines.push(
                    [
                        row.id,
                        row.lon,
                        row.lat,
                        row.name,
                        row.geometryType,
                        row.partIndex,
                        row.ringIndex,
                        row.vertexIndex,
                        ...attributeColumns.map((key) => formatAttributeValue(row.attributes?.[key])),
                    ]
                        .map(toCsvCell)
                        .join(','),
                );
            });
            content = `\uFEFF${lines.join('\n')}`;
            fileName = `${safeName}_${currentCrs}.csv`;
            mimeType = 'text/csv;charset=utf-8';
        } else if (format === 'txt') {
            // TXT 输出标准 WKT（OGC 文本格式，QGIS / ArcGIS / PostGIS 可直接识别），
            // 不再输出纯坐标 —— 纯坐标没有几何类型与属性，外部工具与本系统都无法回读。
            const wktFormat = new WKT();
            const lines: string[] = [];
            features.forEach((feature: any, index: number) => {
                const geometry = feature?.getGeometry?.();
                if (!geometry) return;
                let wkt: string;
                try {
                    const normalizedGeom =
                        typeof geometry.getType === 'function' && geometry.getType() === 'Circle'
                            ? fromCircle(geometry, 64)
                            : geometry;
                    wkt = wktFormat.writeGeometry(normalizedGeom, {
                        dataProjection: 'EPSG:4326',
                        featureProjection: 'EPSG:3857',
                    });
                } catch {
                    return;
                }
                const name = getFeatureNameForExport(feature, `${layerData.name}_${index + 1}`);
                lines.push(`# @name=${String(name).replace(/[\r\n]+/g, ' ')}`);
                const attrs = stripGeometryFromProperties(feature);
                Object.entries(attrs).forEach(([key, value]) => {
                    if (/^(name|Name|NAME|名称)$/.test(key)) return; // 已作为 # @name 输出
                    lines.push(`# @${key}=${formatAttributeValue(value).replace(/[\r\n]+/g, ' ')}`);
                });
                lines.push(wkt, '');
            });
            if (!lines.length) {
                message.warning('图层中没有可导出的有效几何');
                return;
            }
            content = lines.join('\n');
            fileName = `${safeName}_${currentCrs}.txt`;
            mimeType = 'text/plain;charset=utf-8';
        }

        const fileSize = triggerTextDownload(fileName, content, mimeType);

        if (fileSize > 2 * 1024 * 1024) {
            message.warning(
                `导出文件较大：${formatBytes(fileSize)}，若浏览器卡顿可先筛选图层或减少要素后再导出`,
            );
        }

        message.success(
            `已导出 ${exportRows.length} 条折点记录（${format.toUpperCase()} / ${currentCrs.toUpperCase()} / ${formatBytes(fileSize)}）`,
        );
    };
}
