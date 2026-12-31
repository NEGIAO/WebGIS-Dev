/**
 * 图层树构建器
 * 负责构建 TOC 面板的树形结构
 */

import type { LayerStoreLayer } from './layerHelpers';
import {
    formatLayerDisplayName,
    getLayerStandardItem,
    normalizeStandardLayerType,
    getLayerPoiId,
    resolveLayerCapabilities,
    hasAttributeFeatures,
    isImageryOrTileLayer,
    isRasterLayer,
    canToggleLabel,
    isLabelGroupCapable,
    supportsCoordinateOperations,
    layerHasCoordinates,
} from './layerHelpers';

const UPLOAD_DYNAMIC_FOLDER_PREFIX = 'folder-upload-dyn:';

/**
 * 统计叶子节点可见性
 */
export function countLeafVisibility(nodes: any[] = []): { total: number; visible: number } {
    let total = 0;
    let visible = 0;
    for (const node of nodes) {
        if (node.type === 'folder') {
            const sub = countLeafVisibility(node.children || []);
            total += sub.total;
            visible += sub.visible;
            continue;
        }
        if (node.showCheckbox === false) continue;
        total += 1;
        if (node.visible) visible += 1;
    }
    return { total, visible };
}

/**
 * 创建文件夹节点
 */
export function folderNode({
    id,
    name,
    level,
    children,
    expandedState,
}: {
    id: string;
    name: string;
    level: number;
    children: any[];
    expandedState: Record<string, boolean>;
}): any {
    const summary = countLeafVisibility(children);
    const total = summary.total;
    const visible = summary.visible;
    return {
        id,
        name,
        displayName: name,
        type: 'folder',
        visible: total > 0 && visible === total,
        indeterminate: visible > 0 && visible < total,
        children,
        expanded: expandedState[id] !== false,
        level,
        showCheckbox: total > 0,
        // 文件夹右键能力：清空本组全部图层（folder-clear-layers）；
        // 单独的 REMOVE 语义对文件夹无意义，由 TOCPanel 清空分支统一消费
        actions: {
            remove: true,
            removeTip: '清空图层',
        },
    };
}

/**
 * 标准化上传文件夹路径
 */
export function normalizeUploadFolderPath(rawParentId: unknown): string {
    let value = String(rawParentId || '').trim();
    if (!value) return '';

    if (value.startsWith(UPLOAD_DYNAMIC_FOLDER_PREFIX)) {
        value = value.slice(UPLOAD_DYNAMIC_FOLDER_PREFIX.length);
    }

    value = value
        .replace(/\\/g, '/')
        .replace(/\s*>\s*/g, '/')
        .replace(/\/+/g, '/');

    return value
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean)
        .join('/');
}

/**
 * 分割上传文件夹路径
 */
export function splitUploadFolderPath(rawPath: string): string[] {
    return normalizeUploadFolderPath(rawPath)
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean);
}

/**
 * 构建上传文件夹路径链
 */
export function buildUploadFolderPathChain(rawPath: string): string[] {
    const segments = splitUploadFolderPath(rawPath);
    const chain: string[] = [];

    segments.forEach((segment, index) => {
        if (index === 0) {
            chain.push(segment);
            return;
        }
        chain.push(`${chain[index - 1]}/${segment}`);
    });

    return chain;
}

/**
 * 将上传文件夹路径转换为节点 ID
 */
export function toUploadFolderNodeId(rawPath: string): string {
    return `${UPLOAD_DYNAMIC_FOLDER_PREFIX}${rawPath}`;
}

/**
 * 获取上传文件夹显示名称
 */
export function deriveUploadFolderDisplayName(segment: string): string {
    const raw = String(segment || '').trim();
    if (!raw) return '未命名分组';

    const compacted = raw.replace(/^folder[-_:]/i, '').trim();
    const display = formatLayerDisplayName(compacted || raw)
        .replace(/[_]+/g, ' ')
        .trim();

    return display || '未命名分组';
}

type UploadFolderChildRef = { kind: 'folder'; id: string } | { kind: 'layer'; node: any };

type UploadFolderEntry = {
    id: string;
    name: string;
    parentId: string | null;
    orderedChildren: UploadFolderChildRef[];
};

/**
 * 构建上传图层的子节点
 */
export function buildUploadLayerChildren(
    uploadLayers: LayerStoreLayer[],
    expandedState: Record<string, boolean>,
): any[] {
    if (!uploadLayers.length) return [];

    const folderMap = new Map<string, UploadFolderEntry>();
    const rootChildren: UploadFolderChildRef[] = [];
    const rootFolderSeen = new Set<string>();

    function pushRootFolderOnce(folderId: string): void {
        if (!folderId || rootFolderSeen.has(folderId)) return;
        rootFolderSeen.add(folderId);
        rootChildren.push({ kind: 'folder', id: folderId });
    }

    function appendFolderChildOnce(parentEntry: UploadFolderEntry, folderId: string): void {
        if (!folderId) return;

        const exists = parentEntry.orderedChildren.some((child) => {
            return child.kind === 'folder' && child.id === folderId;
        });
        if (exists) return;

        parentEntry.orderedChildren.push({ kind: 'folder', id: folderId });
    }

    function ensureUploadFolderBySegments(segments: string[]): UploadFolderEntry | null {
        if (!segments.length) return null;

        let parentEntry: UploadFolderEntry | null = null;
        let currentPath = '';
        let deepestEntry: UploadFolderEntry | null = null;

        segments.forEach((segment) => {
            currentPath = currentPath ? `${currentPath}/${segment}` : segment;
            const folderId = toUploadFolderNodeId(currentPath);

            let entry = folderMap.get(folderId);
            if (!entry) {
                entry = {
                    id: folderId,
                    name: deriveUploadFolderDisplayName(segment),
                    parentId: parentEntry?.id || null,
                    orderedChildren: [],
                };
                folderMap.set(folderId, entry);
            }

            if (parentEntry) {
                appendFolderChildOnce(parentEntry, entry.id);
            }

            parentEntry = entry;
            deepestEntry = entry;
        });

        return deepestEntry;
    }

    uploadLayers.forEach((layer) => {
        const baseLayerNode = toLayerNode(layer, 1, 'upload');
        const rawParentPath = normalizeUploadFolderPath(layer.standardTocItem?.parentId);
        if (!rawParentPath) {
            rootChildren.push({
                kind: 'layer',
                node: { ...baseLayerNode, level: 1, parentId: null },
            });
            return;
        }

        const segments = splitUploadFolderPath(rawParentPath);
        const rootPath = segments[0] || '';
        const deepestEntry = ensureUploadFolderBySegments(segments);
        if (!deepestEntry) {
            rootChildren.push({
                kind: 'layer',
                node: { ...baseLayerNode, level: 1, parentId: null },
            });
            return;
        }

        deepestEntry.orderedChildren.push({ kind: 'layer', node: baseLayerNode });

        if (rootPath) {
            pushRootFolderOnce(toUploadFolderNodeId(rootPath));
        }
    });

    function buildUploadFolderNode(folderId: string, level: number): any | null {
        const entry = folderMap.get(folderId);
        if (!entry) return null;

        const children = entry.orderedChildren
            .map((child): any | null => {
                if (child.kind === 'folder') {
                    return buildUploadFolderNode(child.id, level + 1);
                }

                return {
                    ...child.node,
                    level: level + 1,
                    parentId: folderId,
                };
            })
            .filter(Boolean);

        return folderNode({
            id: entry.id,
            name: entry.name,
            level,
            children,
            expandedState,
        });
    }

    return rootChildren
        .map((child): any | null => {
            if (child.kind === 'folder') {
                return buildUploadFolderNode(child.id, 1);
            }
            return child.node;
        })
        .filter(Boolean);
}

/**
 * 创建行政区划图层节点
 */
export function toDistrictLayerNode(meta: any, level: number): any {
    const id = String(meta?.id || '').trim();
    const name = String(meta?.name || meta?.adcode || '行政区划').trim() || '行政区划';
    const visible = meta?.visible !== false;
    const featureCount = Number(meta?.featureCount || 0);

    const capabilities = {
        attribute: true,
        style: true,
        label: true,
        copyCoordinates: true,
        toggleLayerCRS: true,
        exportLayerData: true,
        canExportCSV: true,
        canExportTXT: true,
        canExportGeoJSON: true,
        canExportKML: true,
        canExportKMZ: true,
        openAoiPanel: false,
        zoom: true,
        remove: true,
    };

    return toLayerNode(
        {
            id,
            name,
            type: 'geojson',
            sourceType: 'district-boundary',
            visible,
            // 标注状态透传：toLayerNode 据此决定菜单文案（开启/关闭标注），
            // 缺省为显示，与 DistrictManager 的初始渲染一致
            labelVisible: meta?.labelVisible !== false,
            featureCount,
            opacity: 1,
            capabilities,
            standardTocItem: {
                id,
                name,
                nodeType: 'layer',
                layerType: 'geojson',
                sourceType: 'district-boundary',
                format: 'geojson',
                parentId: 'folder-district',
                visible,
                opacity: 1,
                selected: false,
                expanded: false,
                featureCount,
                capabilities,
                children: [],
                metadata: {
                    ...(meta?.metadata || {}),
                    adcode: String(meta?.adcode || ''),
                    sourceUrl: String(meta?.sourceUrl || ''),
                    updatedAt: String(meta?.updatedAt || ''),
                    sourceType: 'district-boundary',
                },
            },
        },
        level,
        'district',
    );
}

/**
 * 栅格图层是否保留了可投递到三维引擎的源数据。
 * 仅地理配准的 GeoTIFF 可导入 Cesium；非地理参考兜底图层（noGeorefFallback）
 * 无法给出真实地理范围，不开放跨引擎导入，避免导入后位置错误。
 */
function hasRasterTransferSource(layer: any): boolean {
    const meta = layer?.metadata || {};
    if (meta.noGeorefFallback) return false;
    return !!(meta.transferFile || meta.transferData || meta.transferUrl);
}

/**
 * 创建图层节点
 */
export function toLayerNode(layer: LayerStoreLayer, level: number, group: string): any {
    const standardItem = getLayerStandardItem(layer);
    const layerType = normalizeStandardLayerType(standardItem?.layerType || layer?.type || '');
    const poiid = getLayerPoiId(layer);
    const isSearchPointLayer = group === 'search' && layerType === 'search';
    const capabilities = resolveLayerCapabilities(layer, group, standardItem);
    const isRaster = isRasterLayer(layer);
    // 导入到 3D：矢量图层经 GeoJSON 序列化投递 Cesium；影像/瓦片类仅地理配准 GeoTIFF 可投递原始文件
    const importTo3D = isImageryOrTileLayer(layer)
        ? isRaster && hasRasterTransferSource(layer)
        : true;

    const baseNode = {
        id: layer.id,
        name: String(standardItem?.name || layer.name || ''),
        displayName: formatLayerDisplayName(standardItem?.name || layer.name || ''),
        type: 'layer',
        visible: standardItem?.visible !== false && layer.visible !== false,
        children: [],
        expanded: false,
        level,
        featureCount: Number(standardItem?.featureCount) || Number(layer.featureCount) || 0,
        labelVisible: layer.labelVisible === true,
        showCheckbox: true,
        raw: layer,
        standardTocItem: standardItem,
        layerType,
        sourceType: String(standardItem?.sourceType || layer.sourceType || group),
        format: String(standardItem?.format || layerType || ''),
        opacity: Number.isFinite(layer.opacity)
            ? Number(layer.opacity)
            : Number.isFinite(standardItem?.opacity)
              ? Number(standardItem?.opacity)
              : 1,
        selected: !!standardItem?.selected,
        parentId: standardItem?.parentId || null,
        // 上传分组保持行内排序拖拽；其余图层只要具备跨引擎转换能力即可拖到地图容器
        draggable: group === 'upload' || importTo3D,
        droppable: group === 'upload',
        /**
         * 栅格 NoData（背景透明）规格文本。
         *
         * 取值来源是 standardTocItem.metadata：图层记录本身不随 user-layers-change
         * 出站（emitUserLayersChange 只带白名单字段），而 standard item 的 metadata
         * 会整体透传，故写在这里才能在 TOC 侧读到「当前值」。
         *
         * 注意是**字符串**（`0` / `0,255` / `0-10`）：早先按 `Number.isFinite` 过滤，
         * 多值/区间规格会被判成非法 → 菜单输入框恒为空，看起来像「没设置过」。
         */
        nodataValue: String(standardItem?.metadata?.nodataValue ?? '').trim() || null,
        rasterExtentVisible: standardItem?.metadata?.rasterExtentVisible === true,
        rasterBandCount: Number(standardItem?.metadata?.rasterBandCount) || 0,
        rasterColorRamp: String(standardItem?.metadata?.rasterColorRamp ?? '').trim() || null,
        actions: {
            attribute: capabilities.attribute !== false && hasAttributeFeatures(layer),
            // 几何量算：面算面积、线算长度；结果写入要素属性，属性表/识别面板/导出共用
            calcGeometry:
                capabilities.calcGeometry !== false &&
                group !== 'route' &&
                !isRasterLayer(layer),
            // 编辑要素：矢量图层统一开放（绘制/上传/搜索/区划），路线与栅格图层除外
            edit: capabilities.edit !== false && group !== 'route' && !isRasterLayer(layer),
            // 样式编辑对所有矢量分组开放（含路线分组，走统一 StyleDocument）；路线仍不开放几何量算与要素编辑
            style: capabilities.style !== false && !isRasterLayer(layer),
            label: capabilities.label !== false && isLabelGroupCapable(group) && canToggleLabel(layer),
            copyCoordinates:
                capabilities.copyCoordinates !== false &&
                supportsCoordinateOperations(layer) &&
                layerHasCoordinates(layer),
            toggleLayerCRS:
                capabilities.toggleLayerCRS !== false && supportsCoordinateOperations(layer),
            exportLayerData: capabilities.exportLayerData === true,
            canExportCSV: capabilities.canExportCSV === true,
            canExportTXT: capabilities.canExportTXT === true,
            canExportGeoJSON: capabilities.canExportGeoJSON === true,
            canExportKML: capabilities.canExportKML === true,
            canExportKMZ: capabilities.canExportKMZ === true,
            canExportTIF: capabilities.canExportTIF === true,
            openAoiPanel: capabilities.openAoiPanel === true || isSearchPointLayer,
            aoiPanelPayload: {
                layerId: layer.id,
                layerName: String(layer.name || ''),
                poiid,
            },
            zoom: capabilities.zoom !== false,
            // 栅格背景透明：仅栅格图层开放（矢量无 NoData 语义）
            nodata: isRasterLayer(layer),
            // 栅格色带：仅单波段栅格开放
            colorRamp:
                isRasterLayer(layer) && Number(standardItem?.metadata?.rasterBandCount) === 1,
            // 影像/瓦片边框：支持计算并绘制数据外包矩形
            rasterExtent: isImageryOrTileLayer(layer),
            // 导入到 3D：矢量经 GeoJSON 序列化投递 Cesium；地理配准栅格投递原始 GeoTIFF
            importTo3D,
            remove: capabilities.remove !== false,
            removeTip: group === 'search' ? '清空' : '移除',
            viewEvent: 'view-layer',
            viewPayload: { layerId: layer.id },
            zoomEvent: 'zoom-layer',
            zoomPayload: { layerId: layer.id },
            removeEvent: 'remove-layer',
            removePayload: { layerId: layer.id },
            soloEvent:
                group === 'draw' || group === 'upload' || group === 'district' ? 'solo-layer' : '',
            soloPayload: { layerId: layer.id },
        },
    };

    if (group === 'route') {
        baseNode.actions.style = false;
        baseNode.actions.edit = false;
    }
    return baseNode;
}

/**
 * 将一组顶层节点整体降一级并包入父文件夹（三大类归组的通用手段）。
 * 递归提升 level 以保持 TOC 行缩进正确。
 */
function promoteLevels(nodes: any[], delta: number): any[] {
    return nodes.map((node) => ({
        ...node,
        level: (Number(node.level) || 0) + delta,
        children:
            Array.isArray(node.children) && node.children.length
                ? promoteLevels(node.children, delta)
                : node.children,
    }));
}

/**
 * 把普通分组包装为「二维数据」父分组：
 * - 全部为空时不产出节点（与三维/服务分组的空态语义一致）
 * - 组头勾选/清空经既有递归链路天然覆盖全部二级分组
 */
export function build2dDataGroup({
    groups,
    expandedState,
}: {
    groups: any[];
    expandedState: Record<string, boolean>;
}): any | null {
    if (!groups.length) return null;
    return folderNode({
        id: 'folder-2d',
        name: '二维数据',
        level: 0,
        children: promoteLevels(groups, 1),
        expandedState,
    });
}

/**
 * 构建完整的图层树（二维域）：
 * 绘制/路线/搜索/上传/行政区划五个分组统一归入「二维数据」父分组，
 * 与「三维数据」「在线服务」构成三大顶层分类。
 */
export function buildLayerTree({
    locationLayers = [],
    drawLayers,
    routeLayers,
    searchLayers,
    uploadLayers,
    districtLayers,
    expandedState,
}: {
    locationLayers?: LayerStoreLayer[];
    drawLayers: LayerStoreLayer[];
    routeLayers: LayerStoreLayer[];
    searchLayers: LayerStoreLayer[];
    uploadLayers: LayerStoreLayer[];
    districtLayers: any[];
    expandedState: Record<string, boolean>;
}): any[] {
    const tree: any[] = [];

    if (locationLayers.length) {
        const locationChildren = locationLayers.map((layer) => toLayerNode(layer, 1, 'location'));
        tree.push(
            folderNode({
                id: 'folder-location',
                name: '定位图层',
                level: 0,
                children: locationChildren,
                expandedState,
            }),
        );
    }

    if (drawLayers.length) {
        const drawChildren = drawLayers.map((layer) => toLayerNode(layer, 1, 'draw'));

        tree.push(
            folderNode({
                id: 'folder-draw',
                name: '绘制图层',
                level: 0,
                children: drawChildren,
                expandedState,
            }),
        );
    }

    if (routeLayers.length) {
        const routeChildren = routeLayers.map((layer) => toLayerNode(layer, 1, 'route'));
        tree.push(
            folderNode({
                id: 'folder-route',
                name: '路线图层',
                level: 0,
                children: routeChildren,
                expandedState,
            }),
        );
    }

    if (searchLayers.length) {
        const searchChildren = searchLayers.map((layer) => toLayerNode(layer, 1, 'search'));
        tree.push(
            folderNode({
                id: 'folder-search',
                name: '搜索结果图层',
                level: 0,
                children: searchChildren,
                expandedState,
            }),
        );
    }

    if (uploadLayers.length) {
        const uploadChildren = buildUploadLayerChildren(uploadLayers, expandedState);
        tree.push(
            folderNode({
                id: 'folder-upload',
                name: '上传图层',
                level: 0,
                children: uploadChildren,
                expandedState,
            }),
        );
    }

    if (districtLayers.length) {
        const districtChildren = districtLayers.map((meta) => toDistrictLayerNode(meta, 1));
        tree.push(
            folderNode({
                id: 'folder-district',
                name: '行政区划',
                level: 0,
                children: districtChildren,
                expandedState,
            }),
        );
    }

    const group2d = build2dDataGroup({ groups: tree, expandedState });
    return group2d ? [group2d] : [];
}
