import {
    TOC_EXPORT_FORMATS,
    TOC_MENU_COMMANDS,
    normalizeTocLayerId,
    normalizeTocLayerIdList,
    resolveTocExportFormatFromCommand,
} from '../protocol';
import type { TocMenuNode } from './types';

/** 菜单命令产生的 UI 事件（由 TOC 面板消费） */
export interface TocMenuEvent {
    type: string;
    payload: Record<string, any>;
}

function resolveBatchTargets(nodeId: string, selectedLayerIds: string[] = []): string[] {
    const normalizedNodeId = normalizeTocLayerId(nodeId);
    const normalizedSelected = normalizeTocLayerIdList(selectedLayerIds);
    const selectedSet = new Set(normalizedSelected);

    if (normalizedNodeId && selectedSet.has(normalizedNodeId) && normalizedSelected.length > 0) {
        return normalizedSelected;
    }

    return normalizedNodeId ? [normalizedNodeId] : [];
}

function pushConfiguredEvent(bucket: TocMenuEvent[], eventName: string, payload?: Record<string, any>): void {
    const normalized = String(eventName || '').trim();
    if (!normalized) return;
    bucket.push({ type: normalized, payload: payload || {} });
}

export function dispatchContextMenuCommand({
    key,
    node,
    selectedLayerIds = [],
}: {
    key?: string;
    node?: TocMenuNode | null;
    selectedLayerIds?: string[];
} = {}): TocMenuEvent[] {
    const commandKey = String(key || '')
        .trim()
        .toLowerCase();
    if (!commandKey) return [];

    const actions = node?.actions || {};
    const nodeId = normalizeTocLayerId(node?.id);
    const events: TocMenuEvent[] = [];

    const batchTargets = resolveBatchTargets(nodeId, selectedLayerIds);

    // 子菜单容器项（「导出数据」/「批量导出数据」）只负责展开格式子项，不承载命令。
    // 必须先于下面 startsWith('export-') / startsWith('batch-export-') 前缀判定返回：
    // 容器 key 同样命中前缀，若继续向下走会被兜底成 CSV 导出（静默导错格式）。
    if (
        commandKey === TOC_MENU_COMMANDS.EXPORT_SUBMENU ||
        commandKey === TOC_MENU_COMMANDS.BATCH_EXPORT_SUBMENU
    ) {
        return events;
    }

    // 「边框加入图层树」的 key 也是 export- 前缀，必须先于下方通用导出兜底命中，
    // 否则会被当成 CSV 导出（format 回落 csv），弹出「当前图层不支持 CSV 导出」
    // 并吞掉整条落层链路。与上方子菜单容器的前缀陷阱同源。
    if (commandKey === TOC_MENU_COMMANDS.EXPORT_EXTENT_LAYER) {
        events.push({ type: 'export-extent-layer', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.MULTI_SELECT_ADD) {
        events.push({ type: 'multi-select-add-layer', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.MULTI_SELECT_REMOVE) {
        events.push({ type: 'multi-select-remove-layer', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.MULTI_SELECT_CLEAR) {
        events.push({ type: 'multi-select-clear', payload: {} });
        return events;
    }

    if (
        commandKey === TOC_MENU_COMMANDS.FOLDER_MULTI_SELECT_ADD ||
        commandKey === TOC_MENU_COMMANDS.FOLDER_MULTI_SELECT_REMOVE
    ) {
        events.push({
            type: 'multi-select-toggle-folder-recursive',
            payload: {
                nodeId,
                checked: commandKey === TOC_MENU_COMMANDS.FOLDER_MULTI_SELECT_ADD,
            },
        });
        return events;
    }

    // 文件夹级批量清空：由各 TOC 面板收集叶子后走既有单层移除链路
    if (commandKey === TOC_MENU_COMMANDS.FOLDER_CLEAR_LAYERS) {
        events.push({ type: 'folder-clear-layers', payload: { nodeId } });
        return events;
    }

    if (
        commandKey === TOC_MENU_COMMANDS.BATCH_SHOW ||
        commandKey === TOC_MENU_COMMANDS.BATCH_HIDE
    ) {
        events.push({
            type: 'batch-layer-operation',
            payload: {
                operation: 'set-visible',
                layerIds: batchTargets,
                visible: commandKey === TOC_MENU_COMMANDS.BATCH_SHOW,
            },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.BATCH_REMOVE) {
        events.push({
            type: 'batch-layer-operation',
            payload: {
                operation: 'remove',
                layerIds: batchTargets,
            },
        });
        return events;
    }

    if (commandKey.startsWith('batch-export-')) {
        events.push({
            type: 'batch-layer-operation',
            payload: {
                operation: 'export',
                layerIds: batchTargets,
                format: resolveTocExportFormatFromCommand(commandKey),
            },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.VIEW) {
        pushConfiguredEvent(events, actions.viewEvent, actions.viewPayload || { layerId: nodeId });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.SOLO) {
        pushConfiguredEvent(events, actions.soloEvent, actions.soloPayload || { layerId: nodeId });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.ATTRIBUTE) {
        events.push({ type: 'open-attribute-table', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.CALC_GEOMETRY) {
        events.push({ type: 'calc-layer-geometry', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.EDIT) {
        events.push({ type: 'edit-layer', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.STYLE) {
        events.push({
            type: 'set-style-target',
            payload: { layerId: actions.styleTarget || nodeId },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.OPEN_AOI_PANEL) {
        events.push({
            type: 'open-amap-aoi-panel',
            payload: {
                layerId: nodeId,
                ...(actions.aoiPanelPayload || {}),
            },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.LABEL) {
        events.push({
            type: 'toggle-layer-label-visibility',
            payload: {
                layerId: nodeId,
                visible: !(node?.labelVisible === true),
            },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.COPY) {
        // layerId 供 cesium 分流器寻址（三维句柄按元数据店 id 查实体）；
        // layer 供 2D 的 copyLayerCoordinates 直读要素属性。两者缺一不可——
        // 早期只传 layer，三维节点取不到 id 会被分流器判为非 cesium 节点而落到 2D 分支，
        // 表现为「右键复制坐标没反应」。
        events.push({
            type: 'copy-layer-coordinates',
            payload: { layerId: nodeId, layer: node?.raw },
        });
        return events;
    }

    if (
        commandKey === TOC_MENU_COMMANDS.CONVERT_WGS84_TO_GCJ02 ||
        commandKey === TOC_MENU_COMMANDS.CONVERT_GCJ02_TO_WGS84
    ) {
        events.push({
            type: 'toggle-layer-crs',
            payload: {
                layerId: nodeId,
                fromCrs:
                    commandKey === TOC_MENU_COMMANDS.CONVERT_WGS84_TO_GCJ02 ? 'wgs84' : 'gcj02',
                toCrs: commandKey === TOC_MENU_COMMANDS.CONVERT_WGS84_TO_GCJ02 ? 'gcj02' : 'wgs84',
            },
        });
        return events;
    }

    // 只把「确实以已支持格式结尾」的 export-* 命令当数据导出；
    // 防止将来新增的 export-* 业务命令（如本文件的边框落层）再次被静默兜底成 CSV。
    if (
        commandKey.startsWith('export-') &&
        TOC_EXPORT_FORMATS.some((format) => commandKey.endsWith(format))
    ) {
        events.push({
            type: 'export-layer-data',
            payload: {
                layerId: nodeId,
                format: resolveTocExportFormatFromCommand(commandKey),
            },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.ZOOM) {
        pushConfiguredEvent(
            events,
            actions.zoomEvent || 'zoom-layer',
            actions.zoomPayload || { layerId: nodeId },
        );
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.IMPORT_TO_3D) {
        events.push({ type: 'import-to-3d', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.IMPORT_TO_2D) {
        events.push({ type: 'import-to-2d', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.REMOVE) {
        pushConfiguredEvent(
            events,
            actions.removeEvent || 'remove-layer',
            actions.removePayload || { layerId: nodeId },
        );
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.RENAME) {
        events.push({ type: 'rename-layer', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.OPACITY) {
        events.push({ type: 'change-layer-opacity', payload: { layerId: nodeId } });
        return events;
    }

    // 栅格背景透明：**提交走菜单内嵌输入行**（TOCTreeItem 直接 emitAction），
    // 因为值来自输入框而不是菜单项本身。这里保留一条等价命令，供程序化调用
    // 与将来接入键盘/批量入口使用：不带新值时按「重放当前值」处理（幂等）。
    if (commandKey === TOC_MENU_COMMANDS.NODATA) {
        events.push({
            type: 'set-layer-nodata',
            payload: { layerId: nodeId, nodataValue: node?.nodataValue ?? null },
        });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.RASTER_EXTENT) {
        events.push({ type: 'toggle-raster-extent', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.PROPERTIES) {
        events.push({ type: 'show-layer-properties', payload: { layerId: nodeId } });
        return events;
    }

    // 三维数据专属：重定位（GLTF）/ 拉伸至高程（TIF）——由 cesiumTocActions 消费
    if (commandKey === TOC_MENU_COMMANDS.REPOSITION) {
        events.push({ type: 'data-reposition', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.STRETCH_HEIGHT) {
        events.push({ type: 'data-stretch-height', payload: { layerId: nodeId } });
        return events;
    }

    // 三维数据专属：地形贴合 / 恢复原始高程（按图层类型分派到矢量 clamp、3D Tiles 配准、glTF 偏移）
    if (commandKey === TOC_MENU_COMMANDS.FIT_TERRAIN) {
        events.push({ type: 'terrain-fit', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.FIT_TERRAIN_IN_VIEW) {
        events.push({ type: 'terrain-fit-view', payload: { layerId: nodeId } });
        return events;
    }

    if (commandKey === TOC_MENU_COMMANDS.RESET_TERRAIN) {
        events.push({ type: 'terrain-reset', payload: { layerId: nodeId } });
        return events;
    }

    return events;
}
