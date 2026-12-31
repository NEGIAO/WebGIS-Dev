import { TOC_MENU_COMMANDS, normalizeTocLayerIdList } from '../protocol';
import type {
    TocMenuCapabilities,
    TocMenuItem,
    TocMenuNode,
    TocSelectionState,
} from './types';
import { RSVC_NODE_PREFIX } from '@common/basemap/remoteServices';
import { getRasterColorRampOptions } from '@common/data-import/rasterColorRamp';

/**
 * 判断全局 pointerdown 的目标是否属于「TOC 右键菜单内嵌 ThemedSelect」的下拉面板。
 *
 * ThemedSelect 的弹层 Teleport 到 body，点击选项时事件目标已不在 `.toc-context-menu` 内，
 * 若不豁免会先把右键菜单关掉。仅当触发器（`aria-controls` 指向该面板）确实位于 `.toc-context-menu` 内才豁免，
 * 避免点击页面上其它下拉的选项时让已打开的 TOC 菜单滞留。
 */
export function isTocContextMenuSelectTarget(target: Node | null): boolean {
    if (typeof document === 'undefined' || typeof Element === 'undefined') return false;
    const el = target instanceof Element ? target : target?.parentElement;
    const menu = el?.closest<HTMLElement>('.themed-select-menu');
    const menuId = menu?.id;
    if (!menuId) return false;
    const trigger = document.querySelector<HTMLElement>(`[aria-controls="${menuId.replace(/["\\]/g, '')}"]`);
    return !!trigger?.closest('.toc-context-menu');
}

/**
 * 导出格式清单（图层级 / 批量级共用一份）
 * 用途：把「能力开关 → 展示名 → 命令 key」收在一处，避免图层菜单与批量菜单
 *      各自维护一份格式列表而出现漏项、顺序不一致。
 */
const EXPORT_FORMAT_SPECS = [
    {
        capability: 'canExportCSV',
        label: 'CSV（坐标 + 属性）',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_CSV,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_CSV,
    },
    {
        capability: 'canExportTXT',
        label: 'TXT（WKT 文本）',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_TXT,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_TXT,
    },
    {
        capability: 'canExportGeoJSON',
        label: 'GeoJSON',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_GEOJSON,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_GEOJSON,
    },
    {
        capability: 'canExportKML',
        label: 'KML（含样式）',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_KML,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_KML,
    },
    {
        capability: 'canExportKMZ',
        label: 'KMZ（含样式与图标）',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_KMZ,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_KMZ,
    },
    {
        capability: 'canExportTIF',
        label: 'GeoTIFF (.tif)',
        layerCommand: TOC_MENU_COMMANDS.EXPORT_TIF,
        batchCommand: TOC_MENU_COMMANDS.BATCH_EXPORT_TIF,
    },
];

/**
 * 构建「导出数据」子菜单的子项
 * @param {Object} capabilities 菜单能力对象（含 canExportCSV / canExportTXT / canExportGeoJSON / canExportKML / canExportKMZ）
 * @param {boolean} [batch=false] true 取批量命令 key，false 取单图层命令 key
 * @returns {Array<{key: string, label: string}>} 当前可用格式的子项；全部不可用时返回空数组
 */
function buildExportSubmenuChildren(capabilities: any, batch = false) {
    return EXPORT_FORMAT_SPECS.filter((spec) => !!capabilities[spec.capability]).map((spec) => ({
        key: batch ? spec.batchCommand : spec.layerCommand,
        label: spec.label,
    }));
}

function flattenMenuGroups(groups: TocMenuItem[][] = []): TocMenuItem[] {
    const flattened: TocMenuItem[] = [];
    groups.forEach((group, index) => {
        if (!Array.isArray(group) || !group.length) return;
        if (flattened.length > 0 && index > 0) {
            flattened.push({ key: `divider_${index}`, divider: true });
        }
        flattened.push(...group);
    });
    return flattened;
}

export function buildContextMenuItems({
    node,
    capabilities = {},
    selectionState = {},
}: {
    node?: TocMenuNode | null;
    capabilities?: TocMenuCapabilities;
    selectionState?: TocSelectionState;
} = {}): TocMenuItem[] {
    if (!node) return [];

    const nodeType = String(node.type || '').toLowerCase();
    const groups: TocMenuItem[][] = [];

    const selectedLayerIds = normalizeTocLayerIdList(selectionState.selectedLayerIds);
    const currentNodeId = String(selectionState.currentNodeId || node.id || '').trim();
    const selectedSet = new Set(selectedLayerIds);
    const isCurrentLayerSelected =
        !!selectionState.isCurrentLayerSelected || selectedSet.has(currentNodeId);

    const folderSelectionState = selectionState.folderSelectionState || {
        totalCount: 0,
        selectedCount: 0,
        isAllSelected: false,
        hasAnySelected: false,
        isPartialSelected: false,
    };

    if (nodeType === 'layer') {
        const batchTargetIds =
            isCurrentLayerSelected && selectedLayerIds.length > 0
                ? selectedLayerIds
                : currentNodeId
                  ? [currentNodeId]
                  : [];

        const selection: TocMenuItem[] = [
            {
                key: isCurrentLayerSelected
                    ? TOC_MENU_COMMANDS.MULTI_SELECT_REMOVE
                    : TOC_MENU_COMMANDS.MULTI_SELECT_ADD,
                label: isCurrentLayerSelected ? '移出多选' : '加入多选',
            },
        ];
        if (selectedLayerIds.length > 0) {
            selection.push({
                key: TOC_MENU_COMMANDS.MULTI_SELECT_CLEAR,
                label: `清空多选 (${selectedLayerIds.length})`,
            });
        }
        groups.push(selection);

        const batch: TocMenuItem[] = [];
        if (batchTargetIds.length > 1) {
            batch.push({
                key: TOC_MENU_COMMANDS.BATCH_SHOW,
                label: `批量显示 (${batchTargetIds.length})`,
            });
            batch.push({
                key: TOC_MENU_COMMANDS.BATCH_HIDE,
                label: `批量隐藏 (${batchTargetIds.length})`,
            });

            // 导出：五种格式收进「导出数据」子菜单，避免主菜单被同质项占满
            const batchExportChildren = buildExportSubmenuChildren(capabilities, true);
            if (batchExportChildren.length) {
                batch.push({
                    key: TOC_MENU_COMMANDS.BATCH_EXPORT_SUBMENU,
                    label: `批量导出数据 (${batchTargetIds.length})`,
                    children: batchExportChildren,
                });
            }

            if (capabilities.canRemove) {
                batch.push({
                    key: TOC_MENU_COMMANDS.BATCH_REMOVE,
                    label: `批量移除图层 (${batchTargetIds.length})`,
                    danger: true,
                });
            }
        }
        if (batch.length) groups.push(batch);

        const primary: TocMenuItem[] = [];
        if (capabilities.canView) primary.push({ key: TOC_MENU_COMMANDS.VIEW, label: '查看图层' });
        if (capabilities.canSolo)
            primary.push({ key: TOC_MENU_COMMANDS.SOLO, label: '仅显示此图层' });
        if (primary.length) groups.push(primary);

        const edit: TocMenuItem[] = [];
        if (capabilities.canEdit)
            edit.push({ key: TOC_MENU_COMMANDS.EDIT, label: '编辑要素' });
        edit.push({ key: TOC_MENU_COMMANDS.RENAME, label: '重命名' });
        if (capabilities.canOpenAttributeTable)
            edit.push({ key: TOC_MENU_COMMANDS.ATTRIBUTE, label: '打开属性表' });
        if (capabilities.canCalcGeometry)
            edit.push({ key: TOC_MENU_COMMANDS.CALC_GEOMETRY, label: '计算几何属性' });
        if (capabilities.canStyle) edit.push({ key: TOC_MENU_COMMANDS.STYLE, label: '样式设置' });
        if (capabilities.canOpenAoiPanel)
            edit.push({ key: TOC_MENU_COMMANDS.OPEN_AOI_PANEL, label: '打开 AOI 面板' });
        if (capabilities.canToggleLabel) {
            edit.push({
                key: TOC_MENU_COMMANDS.LABEL,
                label: capabilities.isLabelVisible ? '关闭标注' : '开启标注',
            });
        }
        if (capabilities.canCopyCoordinates)
            edit.push({ key: TOC_MENU_COMMANDS.COPY, label: '复制坐标' });
        edit.push({ key: TOC_MENU_COMMANDS.OPACITY, label: '透明度', opacity: capabilities.currentOpacity ?? 1 });
        // 栅格：背景透明（NoData）。菜单内嵌数值输入，避免再开一层对话框
        if (capabilities.canSetNoData) {
            edit.push({
                key: TOC_MENU_COMMANDS.NODATA,
                label: '背景透明（NoData）',
                value: capabilities.nodataValue ?? '',
                bandCount: capabilities.rasterBandCount ?? 0,
            });
        }
        // 单波段栅格：色带选择（黑白 / 经典高程 / Viridis 等），内嵌预览条网格
        if (capabilities.canSetColorRamp) {
            edit.push({
                key: TOC_MENU_COMMANDS.COLOR_RAMP,
                label: '栅格色带',
                colorRamp: capabilities.rasterColorRamp ?? 'elevation',
                colorRamps: getRasterColorRampOptions(),
            });
        }
        // 影像/瓦片：计算并切换显示数据边框
        if (capabilities.canToggleRasterExtent) {
            edit.push({
                key: TOC_MENU_COMMANDS.RASTER_EXTENT,
                label: capabilities.isRasterExtentVisible ? '隐藏影像边框' : '显示影像边框',
            });
            // 与「显示边框」并列：把该范围固化成面数据进 TOC，之后可导出为 GeoJSON/KML 等
            edit.push({
                key: TOC_MENU_COMMANDS.EXPORT_EXTENT_LAYER,
                label: '边框加入图层树',
            });
        }
        edit.push({ key: TOC_MENU_COMMANDS.PROPERTIES, label: '图层属性' });

        if (capabilities.canToggleLayerCRS) {
            edit.push({ divider: true, key: 'divider_crs' });
            edit.push({ key: TOC_MENU_COMMANDS.CONVERT_WGS84_TO_GCJ02, label: 'WGS-84 =>GCJ-02' });
            edit.push({ key: TOC_MENU_COMMANDS.CONVERT_GCJ02_TO_WGS84, label: 'GCJ-02 =>WGS-84' });
        }

        // 导出：五种格式收进「导出数据」子菜单（点击后展开），主菜单只留一项
        const exportChildren = buildExportSubmenuChildren(capabilities);
        if (exportChildren.length) {
            edit.push({ divider: true, key: 'divider_export' });
            edit.push({
                key: TOC_MENU_COMMANDS.EXPORT_SUBMENU,
                label: '导出数据',
                children: exportChildren,
            });
        }
        if (edit.length) groups.push(edit);

        const ops: TocMenuItem[] = [];
        if (capabilities.canZoom) ops.push({ key: TOC_MENU_COMMANDS.ZOOM, label: '缩放至图层' });
        if (capabilities.canImportTo3D)
            ops.push({ key: TOC_MENU_COMMANDS.IMPORT_TO_3D, label: '导入到 3D' });
        if (capabilities.canImportTo2D)
            ops.push({ key: TOC_MENU_COMMANDS.IMPORT_TO_2D, label: '导入到 2D' });
        if (ops.length) groups.push(ops);

        // 三维数据专属（cesium:* 节点）：高程滑杆/材质切换/重定位/拉伸
        // 高程滑杆复用菜单内嵌滑杆模式（同透明度），min/max 来自节点 heightRange
        const threeD: TocMenuItem[] = [];
        if (capabilities.canSetHeight) {
            threeD.push({
                key: TOC_MENU_COMMANDS.SET_HEIGHT,
                label: '调整高程',
                slider: capabilities.heightRange,
                value: capabilities.currentHeight ?? 0,
            });
        }
        if (capabilities.canSetMaterial) {
            threeD.push({
                key: TOC_MENU_COMMANDS.MATERIAL,
                label: '材质模式',
                choices: [
                    { value: 'gradient', label: '渐变' },
                    { value: 'baimo', label: '贴图' },
                    { value: 'pureWhite', label: '纯白' },
                    { value: 'heightStyle', label: '高度着色' },
                    { value: 'none', label: '原始' },
                ],
                value: capabilities.materialMode || 'gradient',
            });
        }
        if (capabilities.canSetBrightness) {
            threeD.push({
                key: TOC_MENU_COMMANDS.BRIGHTNESS,
                label: '模型亮度',
                slider: { min: 0.2, max: 4.0, step: 0.1 },
                value: Number.isFinite(Number(capabilities.brightness)) ? Number(capabilities.brightness) : 1.0,
            });
        }
        if (capabilities.canSetExtrusionField && (capabilities.extrusionFields?.length ?? 0) > 0) {
            threeD.push({
                key: TOC_MENU_COMMANDS.EXTRUSION_FIELD,
                label: '拉伸字段',
                choices: [
                    { value: '', label: '不拉伸（贴地）' },
                    ...(capabilities.extrusionFields || []).map((field) => ({ value: field, label: field })),
                ],
                value: capabilities.extrusionField ?? '',
            });
        }
        if (capabilities.canFitTerrain)
            threeD.push({ key: TOC_MENU_COMMANDS.FIT_TERRAIN, label: '贴合地形' });
        // 视野仅限定估算样本；位移仍作用整幅数据，并受全域残差保护。
        if (capabilities.canFitTerrainInView)
            threeD.push({ key: TOC_MENU_COMMANDS.FIT_TERRAIN_IN_VIEW, label: '按视野估算整体高程' });
        if (capabilities.canResetTerrain)
            threeD.push({ key: TOC_MENU_COMMANDS.RESET_TERRAIN, label: '恢复原始高程' });
        if (capabilities.canReposition)
            threeD.push({ key: TOC_MENU_COMMANDS.REPOSITION, label: '调整位置' });
        if (capabilities.canStretchHeight)
            threeD.push({ key: TOC_MENU_COMMANDS.STRETCH_HEIGHT, label: '拉伸至高程' });
        if (threeD.length) {
            groups.push([
                { key: 'section_3d', sectionLabel: '三维设置' },
                ...threeD,
            ]);
        }

        // 危险操作固定置于菜单最底部，避免与常用/三维控件交错误触
        if (capabilities.canRemove) {
            groups.push([
                {
                    key: TOC_MENU_COMMANDS.REMOVE,
                    label: capabilities.removeLabel || '移除图层',
                    danger: true,
                },
            ]);
        }

        return flattenMenuGroups(groups);
    }

    if (nodeType === 'folder') {
        const totalCount = Number(folderSelectionState.totalCount) || 0;
        const folderNodeId = String(node?.id || '').trim();
        if (totalCount <= 0 && !capabilities.canRemove && !capabilities.canToggleLabel) return [];

        const selection: TocMenuItem[] = [];
        if (totalCount > 0) {
            if (folderSelectionState.isAllSelected) {
                selection.push({
                    key: TOC_MENU_COMMANDS.FOLDER_MULTI_SELECT_REMOVE,
                    label: `取消勾选文件夹 (${totalCount})`,
                });
            } else {
                selection.push({
                    key: TOC_MENU_COMMANDS.FOLDER_MULTI_SELECT_ADD,
                    label: `勾选文件夹（递归）(${totalCount})`,
                });
            }

            if (selectedLayerIds.length > 0) {
                selection.push({
                    key: TOC_MENU_COMMANDS.MULTI_SELECT_CLEAR,
                    label: `清空多选 (${selectedLayerIds.length})`,
                });
            }
        }
        if (selection.length) groups.push(selection);
        if (capabilities.canToggleLabel) {
            groups.push([
                { key: TOC_MENU_COMMANDS.RENAME, label: '重命名' },
                { key: TOC_MENU_COMMANDS.LABEL, label: capabilities.isLabelVisible ? '关闭标注' : '开启标注' },
            ]);
        }

        // 文件夹级移除（如在线服务节点）：由 node.actions.remove 显式声明，
        // 普通分组文件夹（folder-draw 等，无 actions）不受影响
        if (capabilities.canZoom) {
            groups.push([
                { key: TOC_MENU_COMMANDS.ZOOM, label: '缩放至图层' },
            ]);
        }
        if (capabilities.canRemove) {
            // 在线服务文件夹本身可移除（注销该服务）；普通分组文件夹无此语义，
            // 仅提供「清空图层」批量项（由 TOCPanel 清空分支逐叶子走移除链路）
            if (folderNodeId.startsWith(RSVC_NODE_PREFIX)) {
                groups.push([
                    {
                        key: TOC_MENU_COMMANDS.REMOVE,
                        label: capabilities.removeLabel || '移除图层',
                        danger: true,
                    },
                ]);
            }
            if (totalCount > 0) {
                groups.push([
                    {
                        key: TOC_MENU_COMMANDS.FOLDER_CLEAR_LAYERS,
                        label: `清空图层 (${totalCount})`,
                        danger: true,
                    },
                ]);
            }
        }

        return flattenMenuGroups(groups);
    }

    return [];
}
