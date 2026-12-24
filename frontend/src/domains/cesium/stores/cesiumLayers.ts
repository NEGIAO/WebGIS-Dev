/**
 * cesiumLayers.ts
 * Cesium 三维数据图层元数据店（统一图层管理·第一步）。
 *
 * 核心原则「元数据入店、句柄留场」：本 store 只存可序列化元数据，
 * Cesium 句柄（DataSource/Tileset/Model/ImageryLayer）仍由 useCesiumDataImport
 * 的 loadedDataSources 持有；场景操作经 CesiumContainer 注册的 adapter 回调触达，
 * adapter 注销后各 action 降级为纯元数据操作（防守销毁时序）。
 *
 * 消费方：3D 数据页签卡片（可见性/透明度/重命名）与 TOC「三维数据」分组
 * （经 cesiumLayerNodeBuilder 映射，动作按 id 前缀 cesium: 分流回本 store）。
 */

import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { layerActionFailed, layerActionOk, type LayerActionResult } from '@common/map-adapter/types';
import { createStyleDocument, mergePresentation, toLegacyStyleConfig, type StyleDocument, type LegacyStyleConfig } from '@common/portrayal';
import {
    buildQueryEnvelope,
    registerQuerySource,
    unregisterQuerySource,
    type QuerySourceRegistration,
} from '@common/data-protocol/querySource';

/**
 * 支持透明度调节的类型（二期已放开矢量类：per-entity 原色快照缩放，
 * 实现见 dataSourceDisplay.js applyVectorDataSourceOpacity）
 * 注：draw 支持 per-handle 回放；route 自 V3.6.40 起按「原始色快照 × 系数」整体缩放
 * （此前留空实现并以 supportsOpacity=false 关闭滑杆，导致菜单里滑杆在路线图层上无效）。
 */
const OPACITY_SUPPORTED_TYPES = new Set([
    'tif',
    'gltf',
    '3dtiles',
    'geojson',
    'kml',
    // KMZ 解包后同为 KML DataSource，透明度路径与 kml/geojson 同构
    'kmz',
    'czml',
    'shp',
    'wayline',
    'draw',
    // 路线：句柄持有 entities 数组，与矢量类同构（快照原始色后整体缩放）
    'route',
    // Ion 等外部影像图层：ImageryLayer.alpha 原生支持透明度调节
    'imagery',
]);

/** 引擎内生成类目（非导入数据）：生命周期由管理器句柄表驱动 */
const MANAGED_CATEGORIES = new Set(['draw', 'route']);

/** Cesium 图层元数据记录（禁止出现任何 Cesium 对象字段） */
export interface CesiumLayerRecord {
    id: string;
    name: string;
    type: string;              // geojson|kml|kmz|czml|shp|tif|gltf|3dtiles|wayline|draw|route|imagery
    /** 记录来源：data=导入数据（默认）；draw=绘制/测量；route=公交/驾车路线 */
    category?: 'data' | 'draw' | 'route';
    /**
     * 绘制 / 路线成品的具体几何类型（Point / Polygon / MeasureHeight / drive …）。
     * `type` 只能表达 category，TOC 能力位（是否可编辑要素等）需要更细的判据。
     */
    shapeType?: string;
    engine: 'cesium';
    visible: boolean;
    opacity: number;           // 0~1
    supportsOpacity: boolean;
    createdAt: number;
    /** 3D Tiles 高程范围（min/max 米），由 CesiumContainer 采样回填 */
    heightRange?: { min: number; max: number };
    /** 当前基座高程（米，3dtiles 专用，TOC 高程滑杆值源） */
    baseHeight?: number;
    /** 当前材质模式（3dtiles 专用） */
    materialMode?: string;
    /** 标注显隐（矢量类可切换；TOC 右键「开启 / 关闭标注」回写） */
    labelVisible?: boolean;
    /** 最近一次应用的样式补丁（仅元数据留痕，供审计与后续回填；样式页签当前不自动回填表单） */
    style?: CesiumLayerStylePatch;
    presentation?: StyleDocument;
    /**
     * 要素数量（矢量 DataSource 的实体数）。
     * 由 CesiumContainer 同步时回填；tif / 3dtiles / gltf 无实体语义，保持 undefined，
     * 属性面板显示「—」而不是谎报 0。
     */
    featureCount?: number;
    /** GLTF 相对地形的高度偏移（米，TOC 高程滑杆值源；正值抬升，用于修正原点在几何中心的模型） */
    modelHeightOffset?: number;
    /** 栅格当前生效的 NoData 值（null = 未掩膜）；TOC 右键菜单取值源 */
    nodataValue?: string | null;
    /** 栅格波段数（1 = 单波段色带，≥3 = 多波段 RGB） */
    rasterBandCount?: number;
    /** 栅格当前色带 id（仅单波段；null = 多波段） */
    rasterColorRamp?: string | null;
    /** GeoTIFF 是否保留原始文件（决定能否一键导入二维引擎） */
    canTransferTo2D?: boolean;
    /** 是否忽略文件 alpha 按 RGB 显示（坐标系：TOC 菜单勾选态） */
}

/** 矢量样式补丁（与 OL drawingToolRegistry 的字段口径对齐） */
export type CesiumLayerStylePatch = LegacyStyleConfig;

/** 场景操作适配器（由 CesiumContainer 挂载时注册） */
export interface CesiumLayerAdapter {
    setVisible: (id: string, visible: boolean) => void;
    setOpacity: (id: string, opacity: number) => void;
    flyTo: (id: string) => void;
    remove: (id: string) => void;
    /** 3D Tiles 高程调节（可选） */
    setBaseHeight?: (id: string, height: number) => void;
    /** 按当前视野样本估算整体高程（仅 3D Tiles；可选） */
    fitToTerrainInView?: (id: string) => Promise<any>;
    /** 3D Tiles 材质模式切换（可选） */
    setMaterialMode?: (id: string, mode: string) => void;
    /** GLTF 重定位（打开坐标弹窗，可选） */
    reposition?: (id: string) => void;
    /** GeoTIFF 单波段拉伸至高程（可选） */
    stretchToHeight?: (id: string) => void;
    /** 栅格 NoData 重算渲染（可选）；返回是否已生效，供调用方决定是否回写元数据 */
    setNoData?: (
        id: string,
        nodataValue: string | null,
    ) => Promise<boolean | undefined> | boolean | undefined;
    /** 单波段栅格色带切换（可选） */
    setColorRamp?: (id: string, colorRamp: string) => Promise<boolean | undefined> | boolean | undefined;
    /** 矢量样式应用（draw 走绘制管理器，导入矢量走 DataSource 遍历） */
    setStyle?: (id: string, patch: CesiumLayerStylePatch) => boolean | void;
    /** 标注显隐切换（可选） */
    setLabelVisible?: (id: string, visible: boolean) => boolean | void;
    /** 复制坐标为文本（返回 false = 无可复制坐标） */
    copyCoordinates?: (id: string) => boolean;
    /** 无头序列化矢量图层为 GeoJSON 文本（不触发下载，供 Agent 导出使用） */
    serializeGeoJson?: (id: string) => { text: string; name?: string } | null;
    /** 无头导出图层为可投递二维引擎的源数据（矢量 → GeoJSON，GeoTIFF → 原始文件） */
    exportTo2D?: (id: string) =>
        | { kind: 'geojson'; text: string; name?: string }
        | { kind: 'file'; file: File; name?: string }
        | null;
    /** 导出坐标为文件 */
    exportData?: (id: string, format: string) => boolean;
    /** 打开属性表（只读，UI 挂在 CesiumContainer） */
    openAttributeTable?: (id: string) => boolean;
    /** 进入要素编辑（仅绘制成品，导入数据为只读） */
    editFeature?: (id: string) => boolean;
    /** 贴合地形（矢量 clamp / 3D Tiles 配准 / glTF 相对地形），异步 */
    fitToTerrain?: (id: string) => Promise<{ ok: boolean; reason?: string }>;
    /** 恢复数据自带原始高程 */
    resetTerrainFit?: (id: string) => Promise<{ ok: boolean; reason?: string }> | { ok: boolean; reason?: string };
}

/**
 * 支持样式修改的类型（矢量类）。
 * 栅格 / 模型 / 3D Tiles 无「填充色 / 边线色」语义，其外观由透明度与材质模式承载。
 */
const STYLE_SUPPORTED_TYPES = new Set([
    'geojson',
    'kml',
    'kmz',
    'czml',
    'shp',
    'wayline',
    'draw',
    'route',
]);

/** 支持标注显隐与坐标导出的类型（有顶点语义的矢量类） */
const VECTOR_TYPES = new Set([...STYLE_SUPPORTED_TYPES]);

/** 类型是否支持矢量样式修改（TOC 菜单与样式页签共用判据，避免两处各写一份白名单） */
export function isCesiumStyleSupportedType(type: string): boolean {
    return STYLE_SUPPORTED_TYPES.has(String(type || ''));
}

/** 类型是否具备顶点语义（标注显隐 / 复制坐标 / 导出坐标） */
export function isCesiumVectorType(type: string): boolean {
    return VECTOR_TYPES.has(String(type || ''));
}

/**
 * 贴地能力判据已收口到 `terrain/groundPlacementCapabilities`（单一事实来源），
 * 本文件不再维护第二份「可贴地类型」白名单。
 */

export const useCesiumLayersStore = defineStore('cesiumLayers', () => {
    const records = ref<CesiumLayerRecord[]>([]);

    /** adapter 为非响应式模块级引用（回调集合，无需响应） */
    let adapter: CesiumLayerAdapter | null = null;

    const recordCount = computed(() => records.value.length);

    /**
     * 按 id 取记录。元数据店内的 id 一律是字符串（`syncFromImport` 做了 `String()`），
     * 而调用方可能持有数值 id（外部注册、历史数据），此处统一按字符串比较，
     * 避免「明明已建档却查不到」被误判成未进入 TOC。
     */
    function getRecord(id: string | number): CesiumLayerRecord | null {
        const key = String(id);
        return records.value.find((item) => String(item.id) === key) || null;
    }

    /**
     * 与 loadedDataSources 差量同步（CesiumContainer watch 调用）：
     * 新增建档（默认可见/不透明），消失删档，已有记录保留用户改过的元数据。
     * @param sources 导入层记录投影 [{ id, name, type, baseHeight?, heightRange?, materialMode?, featureCount? }]
     */
    function syncFromImport(
        sources: Array<{
            id: string;
            name?: string;
            type?: string;
            baseHeight?: number;
            heightRange?: { min: number; max: number };
            materialMode?: string;
            featureCount?: number;
            nodataValue?: string | null;
            rasterBandCount?: number;
            rasterColorRamp?: string | null;
            canTransferTo2D?: boolean;
        }> = [],
    ): void {
        const now = Date.now();
        const nextIds = new Set(sources.map((item) => String(item.id)));
        const previousIds = new Set(records.value.map((item) => item.id));
        // 差量修剪豁免：draw / route 类记录由管理器句柄表驱动生命周期，
        // 不随 loadedDataSources 变化被清除
        const kept = records.value.filter(
            (item) => nextIds.has(item.id) || MANAGED_CATEGORIES.has(item.category || 'data'),
        );
        const keptIds = new Set(kept.map((item) => item.id));

        // 要素数量回填：数据源内容可能变化（重载/编辑后），已有记录也要刷新，
        // 否则属性面板会一直停在首次建档时的数字
        const featureCountById = new Map<string, number>();
        for (const item of sources) {
            if (Number.isFinite(item.featureCount)) {
                featureCountById.set(String(item.id), Number(item.featureCount));
            }
        }
        for (const record of kept) {
            const next = featureCountById.get(record.id);
            if (next !== undefined && record.featureCount !== next) record.featureCount = next;
        }

        // 栅格 NoData 状态回填：右键改值后要刷新已有记录，否则菜单一直显示旧值
        const nodataById = new Map<string, string | null>();
        const bandCountById = new Map<string, number>();
        const colorRampById = new Map<string, string | null>();
        for (const item of sources) {
            if (String(item.type) !== 'tif') continue;
            const nodataText =
                item.nodataValue === null || item.nodataValue === undefined
                    ? ''
                    : String(item.nodataValue).trim();
            nodataById.set(String(item.id), nodataText || null);
            colorRampById.set(String(item.id), item.rasterColorRamp ?? null);
            if (Number.isFinite(item.rasterBandCount)) {
                bandCountById.set(String(item.id), Number(item.rasterBandCount));
            }
        }
        for (const record of kept) {
            if (!nodataById.has(record.id)) continue;
            record.nodataValue = nodataById.get(record.id) ?? null;
            record.rasterColorRamp = colorRampById.get(record.id) ?? null;
            const bands = bandCountById.get(record.id);
            if (bands !== undefined) record.rasterBandCount = bands;
        }

        // GeoTIFF 原始文件可用性回填：决定 TOC 菜单是否出现「导入到 2D」
        const keptById = new Map<string, CesiumLayerRecord>();
        for (const entry of kept) keptById.set(entry.id, entry);
        for (const item of sources) {
            const record = keptById.get(String(item.id));
            if (!record || record.type !== 'tif') continue;
            const next = item.canTransferTo2D === true;
            if (record.canTransferTo2D !== next) record.canTransferTo2D = next;
        }

        const added: CesiumLayerRecord[] = sources
            .filter((item) => !keptIds.has(String(item.id)))
            .map((item) => {
                const type = String(item.type || 'geojson');
                return {
                    id: String(item.id),
                    name: String(item.name || '未命名数据'),
                    type,
                    engine: 'cesium' as const,
                    visible: true,
                    opacity: 1,
                    supportsOpacity: OPACITY_SUPPORTED_TYPES.has(type),
                    createdAt: now,
                    featureCount: Number.isFinite(item.featureCount)
                        ? Number(item.featureCount)
                        : undefined,
                    baseHeight:
                        type === '3dtiles' && Number.isFinite(item.baseHeight)
                            ? item.baseHeight
                            : undefined,
                    heightRange: type === '3dtiles' ? item.heightRange : undefined,
                    materialMode:
                        type === '3dtiles' && item.materialMode ? String(item.materialMode) : undefined,
                    nodataValue:
                        type === 'tif'
                            ? item.nodataValue === null || item.nodataValue === undefined
                                ? null
                                : String(item.nodataValue).trim() || null
                            : undefined,
                    rasterBandCount:
                        type === 'tif' && Number.isFinite(item.rasterBandCount)
                            ? Number(item.rasterBandCount)
                            : undefined,
                    rasterColorRamp: type === 'tif' ? item.rasterColorRamp ?? null : undefined,
                    canTransferTo2D: type === 'tif' ? item.canTransferTo2D === true : undefined,
                };
            });

        records.value = [...kept, ...added];

        // 注册期声明查询能力：Cesium 侧无属性表，仅提供元数据展示
        // 仅注销真正被移除的记录；kept 中的 draw/route 豁免记录不得被误注销
        for (const id of previousIds) {
            if (!nextIds.has(id) && !keptIds.has(id)) unregisterQuerySource(`cesium:${id}`);
        }
        for (const record of added) {
            const descriptor: QuerySourceRegistration = {
                id: `cesium:${record.id}`,
                nodeId: `cesium:${record.id}`,
                kind: 'vector',
                engine: 'cesium',
                name: record.name,
                queryable: true,
                matcher: (ctx) => String(ctx.nodeId || '').startsWith(`cesium:${record.id}`),
                resolve: () => null,
                capabilities: { attributeTable: false, identify: false },
            };
            registerQuerySource({
                ...descriptor,
                resolve: () => buildQueryEnvelope(descriptor, [
                    { key: '图层名称', label: '图层名称', value: record.name },
                    { key: '图层类型', label: '图层类型', value: record.type },
                    { key: '要素数量', label: '要素数量', value: record.featureCount ?? '—' },
                ]),
            });
        }
    }

    /**
     * 切换/设置可见性（元数据 + 场景同步）。
     * @returns 统一结果；记录缺失返回 `LAYER_NOT_FOUND`，场景未挂载返回 `ADAPTER_NOT_READY`
     */
    function setVisible(id: string, visible: boolean): LayerActionResult {
        const record = getRecord(id);
        if (!record) {
            // 静默 no-op 会让「TOC 点了没反应」无从排查（§2.8 禁止静默降级）
            console.warn('[cesiumLayers] setVisible 找不到记录（id 未建档或已销档）', { id });
            return layerActionFailed('LAYER_NOT_FOUND', `No 3D layer matches id "${id}"`, String(id));
        }
        record.visible = !!visible;
        records.value = [...records.value];
        if (!adapter) {
            console.warn('[cesiumLayers] setVisible 仅更新元数据：adapter 未注册（场景未挂载）', { id });
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                '3D scene adapter is not registered; layer metadata updated but the scene was not changed',
                id,
            );
        }
        adapter.setVisible(id, !!visible);
        return layerActionOk(id, { visible: !!visible });
    }

    /**
     * 设置透明度 0~1（仅 supportsOpacity 类型生效）。
     * @returns 统一结果；类型不支持返回 `OPACITY_UNSUPPORTED`
     */
    function setOpacity(id: string, opacity: number): LayerActionResult {
        const record = getRecord(id);
        if (!record) {
            console.warn('[cesiumLayers] setOpacity 找不到记录（id 未建档或已销档）', { id });
            return layerActionFailed('LAYER_NOT_FOUND', `No 3D layer matches id "${id}"`, String(id));
        }
        if (!record.supportsOpacity) {
            // 类型未登记在 OPACITY_SUPPORTED_TYPES 时滑杆应被隐藏；走到这里说明判据不一致
            console.warn('[cesiumLayers] setOpacity 该类型不支持透明度', { id, type: record.type });
            return layerActionFailed(
                'OPACITY_UNSUPPORTED',
                `Layer type "${record.type}" does not support opacity in 3D`,
                id,
            );
        }
        const clamped = Math.min(1, Math.max(0, Number(opacity) || 0));
        if (record.opacity === clamped) {
            return layerActionOk(id, { opacity: clamped, unchanged: true });
        }
        // 只改字段，**不要**再 `records.value = [...records.value]`。
        // records 是 ref 深响应式，改 record.opacity 已经能触发订阅；
        // 而整体换数组会让 buildCesiumDataGroup 重建全部节点、整棵 TOC 重渲染、
        // availableLayerIds / layerActionMap 全量重算——滑杆每跳一格就跑一遍，
        // 大图层下直接卡死（V3.6.41 修复）。
        record.opacity = clamped;
        if (!adapter) {
            console.warn('[cesiumLayers] setOpacity 仅更新元数据：adapter 未注册（场景未挂载）', { id });
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                '3D scene adapter is not registered; layer metadata updated but the scene was not changed',
                id,
            );
        }
        adapter.setOpacity(id, clamped);
        return layerActionOk(id, { opacity: clamped });
    }

    /** 重命名（纯元数据：显示名，卡片与 TOC 同步生效） */
    function rename(id: string, name: string): void {
        const record = getRecord(id);
        const compact = String(name || '').trim();
        if (!record || !compact) return;
        record.name = compact.slice(0, 60);
        records.value = [...records.value];
    }

    /**
     * 视角定位（转发 adapter）。
     * @returns 统一结果；记录缺失或场景未挂载时返回对应错误码
     */
    function flyTo(id: string): LayerActionResult {
        const record = getRecord(id);
        if (!record) {
            return layerActionFailed('LAYER_NOT_FOUND', `No 3D layer matches id "${id}"`, String(id));
        }
        if (!adapter) {
            return layerActionFailed(
                'ADAPTER_NOT_READY',
                '3D scene adapter is not registered; cannot fly to the layer',
                id,
            );
        }
        adapter.flyTo(id);
        return layerActionOk(id, { name: record.name });
    }

    /**
     * 移除 3D 图层（**不可撤销**）。
     *
     * @returns 统一结果，回带被删图层名称与要素数；场景未挂载时记录仍会被删除，
     *          以 `sceneApplied: false` 标明「场景侧未同步」。
     */
    function remove(id: string): LayerActionResult {
        const key = String(id || '').trim();
        if (!key) {
            return layerActionFailed('LAYER_ID_INVALID', 'layerId is required');
        }

        const record = getRecord(key);
        if (!record) {
            return layerActionFailed('LAYER_NOT_FOUND', `No 3D layer matches id "${key}"`, key);
        }

        const name = String(record.name || key);
        const featureCount = Number(record.featureCount ?? 0);
        const sceneApplied = adapter !== null;

        adapter?.remove(key);
        // draw / route 类无 loadedDataSources 回声链路，由 store 即时删档
        if (MANAGED_CATEGORIES.has(record.category || 'data')) {
            records.value = records.value.filter((item) => item.id !== key);
        }

        return layerActionOk(key, { name, featureCount, deleted: true, sceneApplied });
    }

    /**
     * 绘制 / 路线建档（引擎感知迁移 P0/P2）：
     * 由 CesiumContainer 内的绘制管理器与路线渲染器在成品时调用。
     * @param input { id, name, category: 'draw' | 'route', shapeType? }
     *        shapeType 为具体几何类型（Point / Polygon / MeasureHeight …），供 TOC 能力位细分
     */
    function registerDrawing(input: {
        id: string;
        name: string;
        category: 'draw' | 'route';
        shapeType?: string;
    }): void {
        const id = String(input?.id || '').trim();
        if (!id) return;
        if (getRecord(id)) return;
        const category = input.category === 'route' ? 'route' : 'draw';
        records.value = [
            ...records.value,
            {
                id,
                name: String(input.name || '未命名').slice(0, 60),
                type: category,
                category,
                shapeType: input.shapeType ? String(input.shapeType) : undefined,
                engine: 'cesium' as const,
                visible: true,
                opacity: 1,
                // draw 与 route 都走「per-handle 实体颜色缩放」，故均为 true
                supportsOpacity: true,
                createdAt: Date.now(),
            },
        ];
    }

    /** 纯元数据删档（不触发 adapter；绘制管理器清空链路使用，避免回调环路） */
    function purgeRecord(id: string): void {
        records.value = records.value.filter((item) => item.id !== String(id));
    }

    /** 3D Tiles 高程调节（回写 record 供 TOC 滑杆取值） */
    function setBaseHeight(id: string, height: number): void {
        const record = getRecord(id);
        if (!record) {
            console.warn('[cesiumLayers] setBaseHeight 找不到记录（id 未建档或已销档）', { id, height });
            return;
        }
        record.baseHeight = height;
        if (!adapter?.setBaseHeight) {
            console.warn('[cesiumLayers] setBaseHeight 仅更新元数据：adapter 未注册或缺该方法', { id });
            return;
        }
        adapter.setBaseHeight(id, height);
    }

    /** 3D Tiles 材质模式切换（回写 record 供 TOC 下拉取值） */
    function setMaterialMode(id: string, mode: string): void {
        const record = getRecord(id);
        if (record) record.materialMode = mode;
        adapter?.setMaterialMode?.(id, mode);
    }

    /** GLTF 重定位：经 adapter 打开坐标弹窗（弹窗 UI 挂在 CesiumContainer） */
    function requestReposition(id: string): void {
        adapter?.reposition?.(id);
    }

    /** GeoTIFF 单波段拉伸至高程 */
    function requestStretchHeight(id: string): void {
        adapter?.stretchToHeight?.(id);
    }

    /**
     * 设置三维栅格图层的 NoData 规格（背景透明）
     * @param id 图层 id
     * @param nodataValue 规格文本（`0` / `0,255` / `0-10`）；null 表示清除
     * @returns 是否已生效（false = 适配器缺实现 / 重算失败）
     */
    async function setNoData(id: string, nodataValue: string | null): Promise<boolean> {
        const record = getRecord(id);
        if (!record) {
            console.warn('[cesiumLayers] setNoData 找不到记录（id 未建档或已销档）', { id });
            return false;
        }
        const text = nodataValue === null || nodataValue === undefined
            ? ''
            : String(nodataValue).trim();
        if (!adapter?.setNoData) {
            console.warn('[cesiumLayers] setNoData 未生效：adapter 未注册或缺该方法，元数据保持原值', { id });
            return false;
        }
        try {
            const applied = await adapter.setNoData(id, text || null);
            // 只有明确成功才回写：undefined（适配器缺实现）与 false 一律按未生效处理
            if (applied !== true) {
                console.warn('[cesiumLayers] setNoData 场景重算未生效，元数据保持原值', { id, text });
                return false;
            }
        } catch (error) {
            console.error('[cesiumLayers] setNoData 场景重算异常，元数据保持原值', { id, error });
            return false;
        }
        record.nodataValue = text || null;
        return true;
    }

    /**
     * 切换三维单波段栅格色带
     * @returns 是否已生效
     */
    async function setColorRamp(id: string, colorRamp: string): Promise<boolean> {
        const record = getRecord(id);
        if (!record || !adapter?.setColorRamp) {
            console.warn('[cesiumLayers] setColorRamp 未生效：记录不存在或 adapter 缺少该方法', { id });
            return false;
        }
        try {
            const applied = await adapter.setColorRamp(id, colorRamp);
            if (applied !== true) return false;
        } catch (error) {
            console.error('[cesiumLayers] setColorRamp 场景重算异常', { id, error });
            return false;
        }
        record.rasterColorRamp = colorRamp;
        return true;
    }

    // ────────────────────────── 矢量样式 / 标注 / 坐标（TOC 右键与样式页签） ──────────────────────────

    /**
     * 应用矢量样式补丁。
     * 元数据留痕（record.style）与场景同步分离：adapter 未注册时只更新元数据并告警，
     * 保证样式页签在容器未就绪时也不会「点了没反应且无提示」。
     * @returns {boolean} 类型不支持或记录不存在时返回 false
     */
    function setStyle(id: string, patch: CesiumLayerStylePatch = {}): boolean {
        const record = getRecord(id);
        if (!record || !STYLE_SUPPORTED_TYPES.has(record.type)) return false;
        if (!adapter?.setStyle) {
            console.warn('[cesiumLayers] setStyle 场景操作未生效：adapter 未注册', { id });
            return false;
        }
        const document = mergePresentation(record.presentation || createStyleDocument(record.style), patch);
        if (adapter.setStyle(id, { presentation: document }) === false) return false;
        record.presentation = document;
        record.style = toLegacyStyleConfig(document);
        records.value = [...records.value];
        return true;
    }

    /** 场景表达端口成功后写入中立元数据；不再次调用 adapter，避免更新环。 */
    function setPresentation(id: string, document: StyleDocument): void {
        const record = getRecord(id);
        if (!record) return;
        record.presentation = createStyleDocument(document);
        record.style = toLegacyStyleConfig(record.presentation);
        if (document.label.enabled !== undefined) record.labelVisible = document.label.enabled;
        records.value = [...records.value];
    }

    /** 切换标注显隐；无要素的模型、栅格和地形由单锚点标注承载。 */
    function setLabelVisible(id: string, visible: boolean): boolean {
        const record = getRecord(id);
        if (!record) return false;
        if (!adapter?.setLabelVisible) return false;
        if (adapter.setLabelVisible(id, !!visible) === false) return false;
        record.labelVisible = !!visible;
        records.value = [...records.value];
        return true;
    }

    /**
     * 仅显示此图层（其它全部隐藏）。
     * 纯元数据 + adapter 广播，不依赖引擎侧「solo 状态」概念，双端语义一致。
     */
    function solo(id: string): boolean {
        const target = getRecord(id);
        if (!target) return false;
        records.value.forEach((record) => {
            const next = record.id === id;
            if (record.visible === next) return;
            record.visible = next;
            adapter?.setVisible(record.id, next);
        });
        records.value = [...records.value];
        return true;
    }

    /** 复制坐标到剪贴板（场景侧实现，返回是否成功） */
    function copyCoordinates(id: string): boolean {
        const record = getRecord(id);
        if (!record || !VECTOR_TYPES.has(record.type)) return false;
        return adapter?.copyCoordinates?.(id) ?? false;
    }

    /** 导出坐标为文件（format: geojson|csv|txt） */
    function exportData(id: string, format: string): boolean {
        const record = getRecord(id);
        if (!record || !VECTOR_TYPES.has(record.type)) return false;
        return adapter?.exportData?.(id, format) ?? false;
    }

    /**
     * 无头导出矢量图层为 GeoJSON 文本（不触发浏览器下载），供 Agent 指令总线双引擎对齐。
     */
    function exportGeoJsonText(id: string): {
        ok: true;
        text: string;
        name: string;
    } | {
        ok: false;
        reason: 'not-found' | 'unsupported-type' | 'no-adapter' | 'empty';
        type?: string;
    } {
        const record = getRecord(id);
        if (!record) return { ok: false, reason: 'not-found' };
        if (!VECTOR_TYPES.has(record.type)) {
            return { ok: false, reason: 'unsupported-type', type: record.type };
        }
        if (typeof adapter?.serializeGeoJson !== 'function') {
            return { ok: false, reason: 'no-adapter' };
        }
        const serialized = adapter.serializeGeoJson(id);
        if (!serialized?.text) return { ok: false, reason: 'empty' };
        return { ok: true, text: serialized.text, name: serialized.name || record.name || id };
    }

    /**
     * 无头导出图层为可投递二维引擎的源数据（供 TOC 右键「导入到 2D」/ 拖拽到二维地图使用）。
     * 矢量类 → GeoJSON 文本；GeoTIFF → 导入时保留的原始 File。
     */
    function exportTo2D(id: string):
        | { ok: true; kind: 'geojson'; text: string; name: string }
        | { ok: true; kind: 'file'; file: File; name: string }
        | { ok: false; reason: 'not-found' | 'no-adapter' | 'empty'; type?: string } {
        const record = getRecord(id);
        if (!record) return { ok: false, reason: 'not-found' };
        if (typeof adapter?.exportTo2D !== 'function') return { ok: false, reason: 'no-adapter' };
        const exported = adapter.exportTo2D(record.id);
        if (!exported) return { ok: false, reason: 'empty', type: record.type };
        if (exported.kind === 'geojson') {
            return {
                ok: true,
                kind: 'geojson',
                text: exported.text,
                name: exported.name || record.name || record.id,
            };
        }
        return {
            ok: true,
            kind: 'file',
            file: exported.file,
            name: exported.name || record.name || record.id,
        };
    }

    /**
     * 贴合地形。异步：3D Tiles 需要基底采样 + 地形查询。
     * 失败原因由 adapter 负责提示（terrain-off / unsupported / sample-failed）。
     * @returns {Promise<{ok:boolean, reason?:string}>}
     */
    function fitToTerrain(id: string): Promise<{ ok: boolean; reason?: string }> {
        const record = getRecord(id);
        if (!record) return Promise.resolve({ ok: false, reason: 'no-record' });
        const result = adapter?.fitToTerrain?.(id);
        return result instanceof Promise ? result : Promise.resolve(result ?? { ok: false, reason: 'no-adapter' });
    }

    /**
     * 进入要素编辑。
     * 3D 侧仅绘制成品可编辑（有可回写的顶点载荷）；导入矢量无写回通道，
     * 返回 false 由宿主提示「导入数据为只读」。
     */
    function editFeature(id: string): boolean {
        const record = getRecord(id);
        if (!record) return false;
        return adapter?.editFeature?.(id) ?? false;
    }

    /** 打开属性表（只读表格 + 行定位，UI 由容器承载） */
    function requestAttributeTable(id: string): boolean {
        const record = getRecord(id);
        if (!record) return false;
        return adapter?.openAttributeTable?.(id) ?? false;
    }

    /**
     * 只按视野内的基底采样估算整体偏移；全域残差过大时保留当前高程。
     * 对平面合批的山区建筑，应在源数据端按独立建筑重建高程。
     */
    function fitToTerrainInView(id: string): Promise<any> | void {
        if (!adapter?.fitToTerrainInView) {
            console.warn('[cesiumLayers] fitToTerrainInView 场景操作未生效：adapter 未注册或缺该方法', { id });
            return;
        }
        return adapter.fitToTerrainInView(id);
    }

    /** 恢复数据自带原始高程（取消贴地） */
    function resetTerrainFit(id: string): Promise<{ ok: boolean; reason?: string }> | { ok: boolean; reason?: string } {
        const record = getRecord(id);
        if (!record) return { ok: false, reason: 'no-record' };
        return adapter?.resetTerrainFit?.(id) ?? { ok: false, reason: 'no-adapter' };
    }

    function registerAdapter(next: CesiumLayerAdapter): void {
        adapter = next;
    }

    /** 容器卸载：注销 adapter 并清档（数据生命周期跟随容器，避免 TOC 幽灵记录） */
    function unregisterAdapter(): void {
        for (const record of records.value) {
            unregisterQuerySource(`cesium:${record.id}`);
        }
        adapter = null;
        records.value = [];
    }

    return {
        records,
        recordCount,
        getRecord,
        syncFromImport,
        setVisible,
        setOpacity,
        rename,
        flyTo,
        remove,
        registerDrawing,
        purgeRecord,
        setBaseHeight,
        setMaterialMode,
        requestReposition,
        requestStretchHeight,
        setNoData,
        setColorRamp,
        setStyle,
        setPresentation,
        setLabelVisible,
        solo,
        copyCoordinates,
        exportGeoJsonText,
        exportTo2D,
        exportData,
        fitToTerrain,
        fitToTerrainInView,
        resetTerrainFit,
        requestAttributeTable,
        editFeature,
        registerAdapter,
        hasAdapter: () => adapter !== null,
        unregisterAdapter,
    };
});
