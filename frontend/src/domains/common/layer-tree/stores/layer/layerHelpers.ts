/**
 * 图层工具函数
 * 纯函数，不依赖 Vue 响应式状态
 */

export type LayerHandlers = {
    onToggleVisibility?: (payload: { layerId: string; visible: boolean }) => void;
    onZoom?: (layerId: string) => void;
    onView?: (layerId: string) => void;
    onRemove?: (layerId: string) => void;
    onReorder?: (payload: { fromId: string; toId: string }) => void;
    onSolo?: (layerId: string) => void;
    onToggleLabel?: (payload: { layerId: string; visible: boolean }) => void;
    onHighlightFeature?: (payload: { layerId: string; featureId: string; feature?: any }) => void;
    onZoomFeature?: (payload: { layerId: string; featureId: string; feature?: any }) => void;
    onViewFeature?: (payload: { layerId: string; featureId: string; feature?: any }) => void;
};

export type StandardLayerCapabilities = {
    attribute?: boolean;
    /** 几何量算能力（面算面积、线算长度）：结果写入要素属性并进属性表 */
    calcGeometry?: boolean;
    /** 几何编辑能力（V3.4.9 编辑泛化引入，V3.4.40 补类型声明） */
    edit?: boolean;
    style?: boolean;
    label?: boolean;
    copyCoordinates?: boolean;
    toggleLayerCRS?: boolean;
    exportLayerData?: boolean;
    canExportCSV?: boolean;
    canExportTXT?: boolean;
    canExportGeoJSON?: boolean;
    canExportKML?: boolean;
    canExportKMZ?: boolean;
    canExportTIF?: boolean;
    exportFormats?: string[];
    openAoiPanel?: boolean;
    zoom?: boolean;
    remove?: boolean;
};

export type StandardTOCItem = {
    id?: string;
    name?: string;
    nodeType?: 'group' | 'layer';
    layerType?: string;
    sourceType?: string;
    format?: string;
    parentId?: string | null;
    visible?: boolean;
    opacity?: number;
    selected?: boolean;
    expanded?: boolean;
    featureCount?: number;
    capabilities?: StandardLayerCapabilities;
    children?: StandardTOCItem[];
    metadata?: Record<string, any>;
};

export type LayerStoreLayer = {
    id: string;
    name?: string;
    type?: string;
    sourceType?: string;
    order?: number;
    visible?: boolean;
    featureCount?: number;
    features?: any[];
    opacity?: number;
    autoLabel?: boolean;
    labelVisible?: boolean;
    category?: string;
    crs?: string;
    longitude?: number;
    latitude?: number;
    styleConfig?: any;
    standardTocItem?: StandardTOCItem | null;
    capabilities?: StandardLayerCapabilities;
};

/**
 * 判断是否为栅格图层
 */
export function isRasterLayer(layer: any): boolean {
    const t = String(layer?.type || '').toLowerCase();
    return t === 'tif' || t === 'tiff';
}

/**
 * 判断是否为影像或瓦片图层（支持计算并显示数据边框）
 */
export function isImageryOrTileLayer(layer: any): boolean {
    const t = String(layer?.type || '').toLowerCase();
    return (
        t === 'tif' ||
        t === 'tiff' ||
        t === 'png' ||
        t === 'jpg' ||
        t === 'jpeg' ||
        t === 'webp' ||
        t === 'image' ||
        t === 'raster' ||
        t === 'tile' ||
        t === 'xyz' ||
        t === 'wms' ||
        t === 'wmts' ||
        t === 'mvt'
    );
}

/**
 * 格式化图层显示名称
 */
export function formatLayerDisplayName(name: string): string {
    const raw = String(name || '').trim();
    if (!raw) return '未命名图层';
    try {
        return decodeURIComponent(raw.replace(/\+/g, '%20'));
    } catch {
        return raw;
    }
}

/**
 * 从 TOC 树收集当前可编辑样式的图层节点（样式页签目标列表的唯一口径）。
 *
 * 判据直接取节点自身的 `actions.style / label`，与右键菜单同源；
 * 服务文件夹可声明自身标注能力，普通文件夹只递归不取值。
 * 这样「下拉框里有什么」与「TOC 里能改谁」永远一致，空树自然得到空列表。
 * @param nodes TOC 树节点（folder / layer）
 * @returns 深度优先顺序的可编辑 layer 节点
 */
export function collectStyleEditableLayerNodes(nodes: any[] = []): any[] {
    const result: any[] = [];
    const visit = (list: any[]): void => {
        list.forEach((node) => {
            if (!node || typeof node !== 'object') return;
            if (node.actions?.style === true || node.actions?.label === true) result.push(node);
            if (node.type === 'layer') return;
            if (Array.isArray(node.children)) visit(node.children);
        });
    };
    visit(nodes);
    return result;
}

/**
 * 判断图层是否有属性要素
 * [性能优化] 优先检查 featureCount（O(1)），避免频繁访问 features 数组
 */
export function hasAttributeFeatures(layer: any): boolean {
    if (typeof layer?.featureCount === 'number' && layer.featureCount > 0) return true;
    return Array.isArray(layer?.features) && layer.features.length > 0;
}

/**
 * 支持「标注」开关的图层分组（唯一白名单）
 *
 * 收敛前这条白名单在 `resolveLayerCapabilities`（search|upload）与
 * `toLayerNode`（search|upload|district）各写一份：区划能否标注取决于走哪条分支，
 * 属于典型的「同一规则两处维护、迟早漂移」。现集中在此，新增分组只改这一处。
 */
export const LABEL_CAPABLE_GROUPS: readonly string[] = ['location', 'search', 'upload', 'district', 'draw', 'route', 'raster'];

/**
 * 分组是否允许标注开关
 * @param group 图层分组（upload / search / draw / route / district）
 */
export function isLabelGroupCapable(group: string): boolean {
    return LABEL_CAPABLE_GROUPS.includes(String(group || ''));
}

/**
 * 判断图层是否具备标注能力（图层级判据，与分组白名单正交）
 *
 * Canvas/WebGL 均有独立标注层；无要素的影像使用单个范围中心名称锚点。
 */
export function canToggleLabel(layer: any): boolean {
    return !!layer;
}

/**
 * 判断图层是否有坐标信息
 */
export function layerHasCoordinates(layer: any): boolean {
    return Number.isFinite(layer?.longitude) && Number.isFinite(layer?.latitude);
}

/**
 * 判断是否支持坐标操作
 */
export function supportsCoordinateOperations(layer: any): boolean {
    if (!layer) return false;
    if (isRasterLayer(layer)) return false;
    return true;
}

/**
 * 获取图层 POI ID
 * [性能优化] 优先从 metadata 读取，避免遍历 features 数组
 */
export function getLayerPoiId(layer: any): string {
    // 快速路径：从 metadata 中读取（图层导入时已提取）
    const metaPoi = layer?.metadata?.poiId || layer?.metadata?.POI_ID;
    if (metaPoi) return String(metaPoi).trim();

    const features = Array.isArray(layer?.features) ? layer.features : [];
    if (!features.length) return '';
    const firstFeature = features[0] || {};
    const properties =
        firstFeature?.properties && typeof firstFeature.properties === 'object'
            ? firstFeature.properties
            : {};

    return String(properties?.POI_ID || properties?.poiid || properties?.id || '').trim();
}

/**
 * 标准化图层类型
 */
export function normalizeStandardLayerType(rawType: unknown): string {
    const normalized = String(rawType || '')
        .trim()
        .toLowerCase();
    if (!normalized) return 'geojson';
    if (normalized === 'kmz') return 'kml';
    if (normalized === 'tiff') return 'tif';
    return normalized;
}

/**
 * 获取图层标准 TOC 项
 */
export function getLayerStandardItem(layer: LayerStoreLayer): StandardTOCItem | null {
    const candidate = layer?.standardTocItem;
    if (!candidate || typeof candidate !== 'object') return null;

    return {
        ...candidate,
        id: String(candidate.id || layer.id || ''),
        name: String(candidate.name || layer.name || ''),
        nodeType: candidate.nodeType === 'group' ? 'group' : 'layer',
        layerType: normalizeStandardLayerType(
            candidate.layerType || candidate.format || layer.type,
        ),
        sourceType: String(candidate.sourceType || layer.sourceType || 'upload'),
        format: String(
            candidate.format || candidate.layerType || layer.type || 'geojson',
        ).toLowerCase(),
        parentId: candidate.parentId != null ? String(candidate.parentId) : null,
        visible: candidate.visible !== false && layer.visible !== false,
        opacity: Number.isFinite(candidate.opacity)
            ? Number(candidate.opacity)
            : Number.isFinite(layer.opacity)
              ? Number(layer.opacity)
              : 1,
        selected: !!candidate.selected,
        expanded: candidate.expanded !== false,
        featureCount: Number.isFinite(candidate.featureCount)
            ? Number(candidate.featureCount)
            : Number(layer.featureCount) || 0,
        capabilities:
            candidate.capabilities && typeof candidate.capabilities === 'object'
                ? { ...candidate.capabilities }
                : {},
        children: Array.isArray(candidate.children) ? candidate.children : [],
        metadata:
            candidate.metadata && typeof candidate.metadata === 'object'
                ? { ...candidate.metadata }
                : {},
    };
}

/**
 * 标准化图层记录
 */
export function normalizeLayerRecord(layer: any): LayerStoreLayer {
    const normalizedLayer: LayerStoreLayer = {
        ...(layer || {}),
        id: String(layer?.id || ''),
        name: String(layer?.name || ''),
        type: String(layer?.type || ''),
        sourceType: String(layer?.sourceType || 'upload'),
        standardTocItem: layer?.standardTocItem || null,
    };

    normalizedLayer.standardTocItem = getLayerStandardItem(normalizedLayer);
    return normalizedLayer;
}

/**
 * 标准化导出格式
 */
export function normalizeExportFormats(rawFormats: unknown): string[] {
    if (!Array.isArray(rawFormats)) return [];

    const seen = new Set<string>();
    const normalized: string[] = [];
    rawFormats.forEach((item) => {
        const key = String(item || '')
            .trim()
            .toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        normalized.push(key);
    });

    return normalized;
}

/**
 * 解析图层能力
 */
export function hasRasterExportSource(layer: any): boolean {
    const meta = layer?.metadata || {};
    if (meta.transferFile || meta.transferData || meta.transferBlob || meta.transferUrl) {
        return true;
    }
    return layer?.standardTocItem?.metadata?.canExportTif === true;
}

export function resolveLayerCapabilities(
    layer: LayerStoreLayer,
    group: string,
    standardItem: StandardTOCItem | null,
): StandardLayerCapabilities {
    const coordinateOpsSupported = supportsCoordinateOperations(layer);
    const rasterLayer = isRasterLayer(layer);
    const rasterExportAvailable = rasterLayer && hasRasterExportSource(layer);

    const defaults: StandardLayerCapabilities = {
        attribute: hasAttributeFeatures(layer),
        // 量算需可写要素属性：矢量、非栅格、且确有要素；路线层不参与
        calcGeometry:
            group !== 'route' &&
            !rasterLayer &&
            (hasAttributeFeatures(layer) || Array.isArray(layer?.features)),
        style: !rasterLayer,
        label: isLabelGroupCapable(group) && canToggleLabel(layer),
        copyCoordinates: coordinateOpsSupported && layerHasCoordinates(layer),
        toggleLayerCRS: coordinateOpsSupported,
        exportLayerData: coordinateOpsSupported || rasterExportAvailable,
        canExportCSV: coordinateOpsSupported,
        canExportTXT: coordinateOpsSupported,
        canExportGeoJSON: coordinateOpsSupported,
        canExportKML: coordinateOpsSupported,
        canExportKMZ: coordinateOpsSupported,
        canExportTIF: rasterExportAvailable,
        openAoiPanel: false,
        zoom: true,
        remove: true,
    };

    const merged = {
        ...defaults,
        ...(standardItem?.capabilities || {}),
        ...(layer?.capabilities || {}),
    };

    const explicitFormats = normalizeExportFormats(merged.exportFormats);
    const hasExplicitFormats = explicitFormats.length > 0;
    const vectorExportEnabled = merged.exportLayerData !== false && coordinateOpsSupported;
    const rasterExportEnabled = merged.exportLayerData !== false && rasterExportAvailable;

    merged.canExportCSV =
        vectorExportEnabled &&
        merged.canExportCSV !== false &&
        (!hasExplicitFormats || explicitFormats.includes('csv'));
    merged.canExportTXT =
        vectorExportEnabled &&
        merged.canExportTXT !== false &&
        (!hasExplicitFormats || explicitFormats.includes('txt'));
    merged.canExportGeoJSON =
        vectorExportEnabled &&
        merged.canExportGeoJSON !== false &&
        (!hasExplicitFormats || explicitFormats.includes('geojson'));
    merged.canExportKML =
        vectorExportEnabled &&
        merged.canExportKML !== false &&
        (!hasExplicitFormats || explicitFormats.includes('kml'));
    merged.canExportKMZ =
        vectorExportEnabled &&
        merged.canExportKMZ !== false &&
        (!hasExplicitFormats || explicitFormats.includes('kmz'));
    merged.canExportTIF =
        rasterExportEnabled &&
        merged.canExportTIF !== false &&
        (!hasExplicitFormats || explicitFormats.includes('tif'));

    merged.exportLayerData = !!(
        merged.canExportCSV ||
        merged.canExportTXT ||
        merged.canExportGeoJSON ||
        merged.canExportKML ||
        merged.canExportKMZ ||
        merged.canExportTIF
    );

    if (group === 'route') {
        merged.style = false;
    }
    if (merged.label === undefined) {
        merged.label = canToggleLabel(layer);
    }

    return merged;
}
