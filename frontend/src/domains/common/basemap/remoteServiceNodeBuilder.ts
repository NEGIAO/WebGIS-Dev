/**
 * remoteServiceNodeBuilder.ts
 * 在线服务注册表记录 → TOC 树节点映射。
 *
 * 结构：服务节点 = folder，其下每个可选子图层 = 叶子 checkbox
 * （勾选组合驱动 LAYERS 参数；服务级 checkbox 控制整体显隐）。
 *
 * id 约定：
 *   服务节点   rsvc:<id>
 *   子图层节点 rsvc:<id>:L:<encodeURIComponent(name)>
 * 记录为空时返回空数组 —— 分组自动消失。
 */

import type { RemoteServiceRecord } from './remoteServices';
import {
    RSVC_NODE_PREFIX,
    RSVC_GROUP_NODE_ID,
    effectiveSelectedIds,
    usesPerSublayerRequests,
    remoteSublayerOpacity,
} from './remoteServices';

/** kind → 展示元信息（layerType / 格式标签），服务节点与子图层叶子共用 */
const KIND_META: Record<string, { layerType: string; formatLabel: string }> = {
    wms: { layerType: 'wms', formatLabel: 'WMS' },
    arcgis: { layerType: 'arcgis-rest', formatLabel: 'ArcGIS 切片' },
    xyz: { layerType: 'xyz-tiles', formatLabel: 'XYZ 瓦片' },
    wmts: { layerType: 'wmts', formatLabel: 'WMTS' },
    'vector-tile': { layerType: 'vector-tile', formatLabel: 'MVT 矢量' },
};

function kindMeta(record: RemoteServiceRecord) {
    return (
        KIND_META[record.kind]
        || { layerType: record.kind, formatLabel: String(record.kind).toUpperCase() }
    );
}

function sublayerLeafNodeId(recordId: string, layerName: string): string {
    return `${RSVC_NODE_PREFIX}${recordId}:L:${encodeURIComponent(layerName)}`;
}

/**
 * 子图层展示顺序：与视觉叠放一致（列表上方 = 视觉上层）。
 * layerOrder 头部 = 视觉上层 → 直接作为 children 顺序；未入序者按 sublayers 声明顺序排在末尾。
 */
function orderedSublayers(record: RemoteServiceRecord): RemoteServiceRecord['sublayers'] {
    const subs = record.sublayers || [];
    const order = record.layerOrder || [];
    const ordered = order
        .map((name) => subs.find((sub) => sub.name === name))
        .filter((sub): sub is NonNullable<typeof sub> => Boolean(sub));
    const rest = subs.filter((sub) => !order.includes(sub.name));
    return [...ordered, ...rest];
}

/** 单条记录 → TOC folder 节点（children = 子图层叶子，按视觉叠放顺序排列） */
function toRemoteServiceNode(record: RemoteServiceRecord, expandedState: Record<string, boolean> = {}): any {
    const nodeId = `${RSVC_NODE_PREFIX}${record.id}`;

    // 子图层叶子：无声明（v1 记录/tiles 模式）时保持纯 folder 无 children；
    // 有声明时按视觉叠放顺序排列，勾选叶子可拖拽调整 LAYERS 叠放次序
    // WMS 用 LAYERS 顺序、ArcGIS 动态与 WMTS 用客户端拆分图层表达用户指定叠放顺序
    const hasSublayerOrdering = record.kind === 'wms'
        || record.kind === 'wmts'
        || (record.kind === 'arcgis' && record.tileMode !== 'tiles');
    const children = orderedSublayers(record).map((sub) => {
        // 勾选判定走 effectiveSelectedIds：WMS 默认模式（从未触碰选择集）视为全选，
        // 存量空选记录无需重注册即在 TOC 全亮
        const checked = effectiveSelectedIds(record).includes(sub.name);
        const leafId = sublayerLeafNodeId(record.id, sub.name);
        return {
            id: leafId,
            name: sub.label || sub.title || sub.name,
            displayName: sub.label || sub.title || sub.name,
            type: 'layer',
            visible: checked,
            children: [],
            expanded: false,
            level: 2,
            featureCount: 0,
            labelVisible: record.sublayerLabelVisibilities?.[sub.name] === true,
            showCheckbox: true,
            engine: 'ol',
            sourceType: 'remote-service-sublayer',
            layerType: kindMeta(record).layerType,
            format: record.tileMode === 'tiles' ? kindMeta(record).formatLabel : kindMeta(record).formatLabel,
            opacity: remoteSublayerOpacity(record, sub.name),
            supportsOpacity: usesPerSublayerRequests(record),
            selected: false,
            parentId: nodeId,
            // WMS / ArcGIS 动态 / WMTS 子图层可拖拽调整叠放次序（XYZ、MVT、ArcGIS 缓存不适用）
            draggable: hasSublayerOrdering,
            droppable: hasSublayerOrdering,
            actions: {
                label: true,
                // ArcGIS 动态子层：右键直接打开该子层自己的属性表（精确到单层）
                attribute: record.kind === 'arcgis' && record.queryable === true,
                zoom: true,
                zoomEvent: 'zoom-layer',
                zoomPayload: { layerId: leafId },
                // 子图层叶子「移除」= 从注册表剔除该条目（区别于勾选显隐）；
                // 删至最后一个时自动注销整条服务
                remove: true,
                removeTip: '移除图层',
                removeEvent: 'remove-layer',
                removePayload: { layerId: leafId },
            },
        };
    });

    return {
        id: nodeId,
        name: record.title || record.url,
        displayName: record.layerLabel ? `${record.title} · ${record.layerLabel}` : record.title || record.url,
        type: 'folder',
        visible: record.visible !== false,
        children,
        // 尊重 TOC 展开态存储：用户折叠/展开后由 setLayerTreeFolderExpanded 持久到本映射
        expanded: expandedState[nodeId] !== false,
        level: 1,
        featureCount: 0,
        labelVisible: record.labelVisible === true,
        showCheckbox: true,
        engine: 'ol',
        sourceType: 'remote-service',
        layerType: kindMeta(record).layerType,
        format: kindMeta(record).formatLabel,
        opacity: Number.isFinite(record.opacity) ? record.opacity : 1,
        supportsOpacity: true,
        selected: false,
        parentId: RSVC_GROUP_NODE_ID,
        // 服务节点可拖拽：调整与其它在线服务的整体叠放次序（头部 = 视觉上层）
        draggable: true,
        droppable: true,
        actions: {
            // ArcGIS 动态服务（Query 能力）支持拉取属性表；点选查询（identify）另行常驻
            attribute: record.kind === 'arcgis' && record.queryable === true,
            edit: false,
            style: false,
            label: true,
            copyCoordinates: false,
            toggleLayerCRS: false,
            exportLayerData: false,
            canExportCSV: false,
            canExportTXT: false,
            canExportGeoJSON: false,
            canExportKML: false,
            canExportKMZ: false,
            openAoiPanel: false,
            zoom: true,
            remove: true,
            removeTip: '移除服务',
            viewEvent: '',
            viewPayload: { layerId: nodeId },
            zoomEvent: 'zoom-layer',
            zoomPayload: { layerId: nodeId },
            removeEvent: 'remove-layer',
            removePayload: { layerId: nodeId },
            soloEvent: '',
            soloPayload: { layerId: nodeId },
        },
    };
}

/**
 * 构建「在线服务」分组节点（0 条记录返回空数组，分组不出现）
 */
export function buildRemoteServiceGroup(
    records: RemoteServiceRecord[] = [],
    expandedState: Record<string, boolean> = {},
): any[] {
    if (!records.length) return [];

    const children = records.map((record) => toRemoteServiceNode(record, expandedState));
    const visibleCount = children.filter((node) => node.visible).length;

    return [{
        id: RSVC_GROUP_NODE_ID,
        name: `在线服务 (${records.length})`,
        displayName: `在线服务 (${records.length})`,
        type: 'folder',
        visible: visibleCount === children.length,
        indeterminate: visibleCount > 0 && visibleCount < children.length,
        children,
        expanded: expandedState[RSVC_GROUP_NODE_ID] !== false,
        showCheckbox: children.length > 0,
        // 组头右键能力：清空全部在线服务（folder-clear-layers 由 remoteServiceTocActions 消费）
        actions: {
            remove: records.length > 0,
            removeTip: '清空全部服务',
        },
    }];
}
