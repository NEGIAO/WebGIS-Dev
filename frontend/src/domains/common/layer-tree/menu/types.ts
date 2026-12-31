/**
 * TOC 菜单的公共类型
 *
 * 抽出的理由：菜单项由 `contextMenu.ts` 构建、`commandDispatcher.ts` 分发、`TOCTreeItem.vue` 渲染，
 * 三处共用同一份结构；把类型收在这里，避免各处用隐式 any 或重复声明。
 */

/** 菜单项（分组项用 children 承载子项，divider 为分隔线） */
export interface TocMenuItem {
    /** 命令 key；divider 项可为空 */
    key?: string;
    label?: string;
    /** 危险操作（移除等），渲染为红色 */
    danger?: boolean;
    /** 分隔线标记 */
    divider?: boolean;
    /** 分组小标题（不可点击） */
    sectionLabel?: string;
    /** 子菜单项（存在即渲染为可展开分组） */
    children?: TocMenuItem[];
    /** 渲染层解析出的图标组件（Vue 组件对象） */
    icon?: unknown;
    /** 内嵌滑杆：当前值（透明度 0~1 / 高程米） */
    opacity?: number;
    value?: number | string;
    /** 内嵌滑杆范围（高程项使用） */
    slider?: { min?: number; max?: number; step?: number } | null;
    /** 内嵌下拉选项（材质模式等） */
    choices?: Array<{ value: string; label: string }>;
    /** 栅格波段数（NoData 项据此给出单/多波段语义提示） */
    bandCount?: number;
    /** 单波段栅格色带项：当前色带 id */
    colorRamp?: string;
    /** 单波段栅格色带项：可选色带（含预览渐变） */
    colorRamps?: Array<{ value: string; label: string; gradient: string }>;
}

/** 菜单能力开关：由 TOC 节点 actions 声明，决定哪些项出现 */
export interface TocMenuCapabilities {
    canView?: boolean;
    canSolo?: boolean;
    canEdit?: boolean;
    canOpenAttributeTable?: boolean;
    /** 是否可计算几何属性（面算面积、线算长度；需矢量且可写属性） */
    canCalcGeometry?: boolean;
    canStyle?: boolean;
    canOpenAoiPanel?: boolean;
    canToggleLabel?: boolean;
    isLabelVisible?: boolean;
    canCopyCoordinates?: boolean;
    canToggleLayerCRS?: boolean;
    canExportData?: boolean;
    canExportCSV?: boolean;
    canExportTXT?: boolean;
    canExportGeoJSON?: boolean;
    canExportKML?: boolean;
    canExportKMZ?: boolean;
    canExportTIF?: boolean;
    canZoom?: boolean;
    canImportTo3D?: boolean;
    /** 三维图层可一键导入到二维引擎（矢量类 / 有原始文件的 GeoTIFF） */
    canImportTo2D?: boolean;
    canRemove?: boolean;
    removeLabel?: string;
    currentOpacity?: number;
    /** 栅格图层：是否可设置 NoData（背景透明） */
    canSetNoData?: boolean;
    /** 单波段栅格图层：是否可切换色带 */
    canSetColorRamp?: boolean;
    /** 单波段栅格图层：当前色带 id */
    rasterColorRamp?: string | null;
    /** 影像/瓦片图层：是否可计算并显示边框 */
    canToggleRasterExtent?: boolean;
    /** 影像/瓦片图层：当前是否已显示边框 */
    isRasterExtentVisible?: boolean;
    /** 栅格图层：当前生效的 NoData 值（null 表示未设置） */
    nodataValue?: string | null;
    /** 栅格图层：波段数（菜单据此提示单/多波段语义） */
    rasterBandCount?: number;
    /** 三维数据专属 */
    canSetHeight?: boolean;
    canSetMaterial?: boolean;
    canSetBrightness?: boolean;
    canSetExtrusionField?: boolean;
    canReposition?: boolean;
    canFitTerrain?: boolean;
    canFitTerrainInView?: boolean;
    canResetTerrain?: boolean;
    canStretchHeight?: boolean;
    heightRange?: { min?: number; max?: number; step?: number } | null;
    currentHeight?: number;
    materialMode?: string;
    brightness?: number;
    extrusionField?: string;
    extrusionFields?: string[];
}

/** 文件夹递归勾选状态 */
export interface TocFolderSelectionState {
    totalCount?: number;
    selectedCount?: number;
    isAllSelected?: boolean;
    hasAnySelected?: boolean;
    isPartialSelected?: boolean;
}

/** 多选上下文（决定批量项是否出现） */
export interface TocSelectionState {
    selectedLayerIds?: string[];
    currentNodeId?: string;
    isCurrentLayerSelected?: boolean;
    folderSelectionState?: TocFolderSelectionState;
}

/** TOC 节点最小结构（图层树节点 + cesium:* 扩展字段） */
export interface TocMenuNode {
    id?: string;
    type?: string;
    name?: string;
    displayName?: string;
    actions?: Record<string, any>;
    labelVisible?: boolean;
    opacity?: number;
    heightRange?: { min?: number; max?: number; step?: number } | null;
    baseHeight?: number;
    materialMode?: string;
    brightness?: number;
    extrusionField?: string;
    extrusionFields?: string[];
    [key: string]: any;
}
