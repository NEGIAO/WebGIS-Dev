export const TOC_EXPORT_FORMATS = Object.freeze(['csv', 'txt', 'geojson', 'kml', 'kmz', 'tif']);

/**
 * TOC 三维节点 id 前缀（协议常量，单一真相源）。
 *
 * 归属 common 而非 cesium：`cesium:` 前缀是图层树与三维域之间的**节点标识协议**，
 * 二维域（useLayerStore）与公共域（TOCPanel / useTreeActionDispatcher）都要按它分流。
 * cesium 侧 `cesiumLayerNodeBuilder` 从这里 re-export，避免同一字符串两处定义。
 */
export const CESIUM_NODE_PREFIX = 'cesium:';

/**
 * TOC 图层跨容器拖拽的 DataTransfer 类型（与排序用的 text/plain 并存，互不干扰）。
 * 放置目标（如 Cesium 画布）凭此识别图层拖拽，文件拖拽走 files 通道。
 */
export const TOC_LAYER_DRAG_MIME = 'application/x-webgis-layer';

const TOC_EXPORT_FORMAT_SET = new Set(TOC_EXPORT_FORMATS);

export const TOC_MENU_COMMANDS = Object.freeze({
    MULTI_SELECT_ADD: 'multi-select-add',
    MULTI_SELECT_REMOVE: 'multi-select-remove',
    MULTI_SELECT_CLEAR: 'multi-select-clear',
    FOLDER_MULTI_SELECT_ADD: 'folder-multi-select-add',
    FOLDER_MULTI_SELECT_REMOVE: 'folder-multi-select-remove',
    FOLDER_CLEAR_LAYERS: 'folder-clear-layers',
    BATCH_SHOW: 'batch-show',
    BATCH_HIDE: 'batch-hide',
    BATCH_REMOVE: 'batch-remove',
    // 子菜单容器项：仅展开格式子项，不承载命令（分发器对其直接返回空事件）
    BATCH_EXPORT_SUBMENU: 'batch-export-submenu',
    BATCH_EXPORT_CSV: 'batch-export-csv',
    BATCH_EXPORT_TXT: 'batch-export-txt',
    BATCH_EXPORT_GEOJSON: 'batch-export-geojson',
    BATCH_EXPORT_KML: 'batch-export-kml',
    BATCH_EXPORT_KMZ: 'batch-export-kmz',
    BATCH_EXPORT_TIF: 'batch-export-tif',
    VIEW: 'view',
    SOLO: 'solo',
    EDIT: 'edit',
    ATTRIBUTE: 'attribute',
    /** 计算几何属性（面积 / 长度）：结果写入要素属性并打开属性表 */
    CALC_GEOMETRY: 'calc-geometry',
    STYLE: 'style',
    OPEN_AOI_PANEL: 'open-aoi-panel',
    LABEL: 'label',
    COPY: 'copy',
    CONVERT_WGS84_TO_GCJ02: 'convert-wgs84-to-gcj02',
    CONVERT_GCJ02_TO_WGS84: 'convert-gcj02-to-wgs84',
    EXPORT_SUBMENU: 'export-submenu',
    EXPORT_CSV: 'export-csv',
    EXPORT_TXT: 'export-txt',
    EXPORT_GEOJSON: 'export-geojson',
    EXPORT_KML: 'export-kml',
    EXPORT_KMZ: 'export-kmz',
    EXPORT_TIF: 'export-tif',
    ZOOM: 'zoom',
    IMPORT_TO_3D: 'import-to-3d',
    /** 三维图层一键导入到二维引擎（GeoJSON 序列化 / GeoTIFF 原始文件） */
    IMPORT_TO_2D: 'import-to-2d',
    REMOVE: 'remove',
    RENAME: 'rename',
    OPACITY: 'opacity',
    /** 栅格背景透明：设置 NoData 值（菜单内嵌数值输入，改值后重算渲染） */
    NODATA: 'set-nodata',
    COLOR_RAMP: 'set-color-ramp',
    /** 影像/瓦片边框：计算并切换显示数据外包矩形 */
    RASTER_EXTENT: 'toggle-raster-extent',
    /** 把边框作为面数据加入图层树（可导出） */
    EXPORT_EXTENT_LAYER: 'export-extent-layer',
    PROPERTIES: 'properties',
    // 三维数据专属（cesium:* 节点，由 cesiumTocActions 消费）
    SET_HEIGHT: 'set-height',
    MATERIAL: 'set-material',
    BRIGHTNESS: 'set-brightness',
    EXTRUSION_FIELD: 'set-extrusion-field',
    REPOSITION: 'reposition',
    STRETCH_HEIGHT: 'stretch-height',
    FIT_TERRAIN: 'fit-terrain',
    FIT_TERRAIN_IN_VIEW: 'fit-terrain-view',
    RESET_TERRAIN: 'reset-terrain',
});

export function normalizeTocLayerId(id: any) {
    return String(id || '').trim();
}

export function normalizeTocLayerIdList(ids: any = []) {
    if (!Array.isArray(ids)) return [];

    const seen = new Set();
    const normalized: any[] = [];
    ids.forEach((id) => {
        const key = normalizeTocLayerId(id);
        if (!key || seen.has(key)) return;
        seen.add(key);
        normalized.push(key);
    });

    return normalized;
}

export function normalizeTocExportFormat(rawFormat = '', fallback = 'csv') {
    const normalized = String(rawFormat || '')
        .trim()
        .toLowerCase();
    if (TOC_EXPORT_FORMAT_SET.has(normalized)) return normalized;

    const normalizedFallback = String(fallback || 'csv')
        .trim()
        .toLowerCase();
    return TOC_EXPORT_FORMAT_SET.has(normalizedFallback) ? normalizedFallback : 'csv';
}

export function resolveTocExportFormatFromCommand(commandKey = '', fallback = 'csv') {
    const key = String(commandKey || '')
        .trim()
        .toLowerCase();

    for (const format of TOC_EXPORT_FORMATS) {
        if (key.endsWith(format)) return format;
    }

    return normalizeTocExportFormat(fallback, 'csv');
}
