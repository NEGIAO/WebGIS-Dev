/**
 * shpLoader.js
 * Shapefile 格式加载器
 */

import { ensureGisParsers, getExtension, flyToEntity, applyGroundStackingZIndex, raiseClampedBillboards } from './utils';
import { isViewerAlive } from '../../../utils/viewerGuard';
import { VECTOR_SOURCE_LOAD_OPTIONS } from '../../terrain/groundPlacementCapabilities';
import { createImportPresentation, resolvePresentation } from '@common/portrayal';
import { presentationColor } from '../../../services/portrayal/cesiumMaterialPool';
import { importContext } from '../cesiumImportResources';

/**
 * 加载 Shapefile 到 Cesium
 *
 * @param {Object} ctx
 * @param {File} ctx.file - .shp 主文件
 * @param {File[]} [ctx.sidecarFiles] - 配套的 .dbf/.shx/.prj/.cpg 文件
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 */
export interface ShpLoadOptions {
    file: File;
    sidecarFiles?: File[];
    overrideCrs?: string;
    getCesium: () => any;
    getViewer: () => any;
    message: { success: (msg: string) => any; warning?: (msg: string, options?: any) => any };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
}

export async function loadSHP({
    file,
    sidecarFiles = [],
    overrideCrs = '',
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: ShpLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');
    const context = importContext(getViewer);
    context?.reportProgress({ stage: 'parsing', message: '正在解析 Shapefile…' });
    await context?.yieldToMain();

    const { parseShpPartsToGeoJSON } = await ensureGisParsers();

    const parts: Record<string, ArrayBuffer> = { shp: await file.arrayBuffer() };

    for (const sidecar of sidecarFiles) {
        const ext = getExtension(sidecar.name);
        if (ext === 'dbf') parts.dbf = await sidecar.arrayBuffer();
        if (ext === 'shx') parts.shx = await sidecar.arrayBuffer();
        if (ext === 'prj') parts.prj = await sidecar.arrayBuffer();
        if (ext === 'cpg') parts.cpg = await sidecar.arrayBuffer();
    }

    const geojson = await parseShpPartsToGeoJSON(parts, {
        overrideCrs,
        datasetName: file.name,
        importContext: context,
        message: {
            warning: (text: string, options?: unknown) => message.warning?.(text, options),
        },
    });

    const featureCollections = Array.isArray(geojson) ? geojson : [geojson];
    const totalFeatureCount = featureCollections.reduce(
        (sum, fc) => sum + (fc?.features?.length || 0),
        0,
    );

    const payload = featureCollections.length === 1 ? featureCollections[0] : {
        type: 'FeatureCollection',
        features: featureCollections.flatMap((fc) => fc?.features || []),
    };

    const presentation = createImportPresentation('shp', file.name);
    const importedSymbol = resolvePresentation(presentation).symbol;
    context?.reportProgress({ stage: 'preparing', message: '正在创建三维矢量实体…' });
    await context?.yieldToMain();
    const dataSource = await Cesium.GeoJsonDataSource.load(payload, {
        // Preserve parsed source placement; registered strategy applies reversible clamp after TOC registration.
        ...VECTOR_SOURCE_LOAD_OPTIONS,
        stroke: presentationColor(Cesium, importedSymbol.strokeColor, importedSymbol.strokeOpacity),
        fill: presentationColor(Cesium, importedSymbol.fillColor, importedSymbol.fillOpacity),
        markerColor: presentationColor(Cesium, importedSymbol.fillColor, 1),
        strokeWidth: importedSymbol.strokeWidth,
        markerSize: importedSymbol.iconSize,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `shp_${++nextId.current}`;
    dataSource.name = file.name;

    await viewer.dataSources.add(dataSource);
    if (!isViewerAlive(viewer)) return null;
    // 贴地兜底：加载期选项之外再强制实体级钳制
    // 贴地由 groundPlacementService.applyOnImport → vector 策略统一承担，loader 不再各自兜底
    // 多面图层叠放定序：SHP 无 Folder 结构，按文档序等分位递进 zIndex
    applyGroundStackingZIndex(dataSource);
    raiseClampedBillboards(dataSource, Cesium);
    flyToEntity(viewer, Cesium, dataSource, 'shp');

    const record = { id, name: file.name, type: 'shp', entity: dataSource,
        presentation };
    loadedDataSources.value = [...loadedDataSources.value, record];

    message.success(`Shapefile "${file.name}" 加载成功 (${totalFeatureCount} 个要素)`);

    return record;
}
