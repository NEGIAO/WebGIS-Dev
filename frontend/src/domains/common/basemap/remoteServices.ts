/**
 * remoteServices.ts — 在线服务注册表（WMS / ArcGIS REST）
 *
 * 架构对齐 cesiumLayers 模式：「元数据入店、句柄留场」——
 * 本模块只存可序列化元数据；OL/Cesium 渲染句柄由各自 adapter 持有，
 * 场景操作经 adapter 回调触达，adapter 未注册时 action 降级为纯元数据操作。
 *
 * TOC 集成：经 remoteServiceNodeBuilder 映射为「在线服务」分组（folder + 子图层叶子），
 * 节点 id 约定：
 *   服务节点   rsvc:<id>
 *   子图层节点 rsvc:<id>:L:<encodeURIComponent(layerName)>
 */

import { computed, ref } from 'vue';
import { registerQuerySource, unregisterQuerySource } from '@common/data-protocol/querySource';
import { useSharedCustomBasemapUrl } from './useSharedCustomBasemapUrl';

/** 子图层描述 */
export interface RemoteServiceSublayer {
    /** 图层名（WMS/WMTS Identifier、ArcGIS 数字 id 或 MVT source-layer） */
    name: string;
    title: string;
    label: string;
    /** WMTS 子图层独立协议参数；其它协议不使用 */
    matrixSet?: string;
    style?: string;
    format?: string;
    srs?: string;
}

/** 在线服务元数据记录（禁止出现任何引擎对象字段） */
export interface RemoteServiceRecord {
    id: string;
    kind: 'wms' | 'arcgis' | 'xyz' | 'wmts' | 'vector-tile';
    /** 用户输入的原始地址 */
    url: string;
    /** 解析后的服务端点（WMS GetMap 基地址 / ArcGIS 服务基址） */
    endpoint: string;
    title: string;
    selectedLayerId: string;
    layerLabel: string;
    /** 兜底 LAYERS 参数（sublayers 为空时使用；兼容历史版本记录结构） */
    layersParam: string;
    /** 可选子图层清单（不含合成项）；为空表示服务未声明子层结构 */
    sublayers: RemoteServiceSublayer[];
    /** 勾选的子图层名集合；全不勾 = 空 LAYERS（不渲染任何子图层），仅在 sublayers 为空时回退 layersParam 兜底 */
    selectedIds: string[];
    /**
     * 用户是否显式操作过子图层勾选。
     * false（默认）时 WMS 记录的空 selectedIds 按「全选」消费 —— 默认模式加载
     * 即整卷可见 + TOC 全勾，且存量旧记录无需重注册即可自愈；
     * 一经 setRemoteServiceSublayer 操作即置 true，此后空集 = 用户明确全关。
     */
    selectionTouched?: boolean;
    /**
     * 勾选子图层的叠放顺序（TOC 拖拽维护；数组头部 = 视觉上层）。
     * WMS LAYERS 语义：列表首层画在最底，故渲染端需反转此数组。
     * 仅含已勾选 id 的排列；新勾选的子图层追加到尾部（= 最底层之上、其余之下视反转方向而定，约定：追加 = 画在已选集合最上）。
     */
    layerOrder: string[];
    tileMode?: 'tiles' | 'export';
    maxLevel?: number;
    format?: string;
    version?: string;
    srs?: string;
    /** WMS 命名样式（逗号分隔，与服务声明一致） */
    styles?: string;
    /** WMS GetFeatureInfo 输出格式与最大返回条数 */
    infoFormat?: string;
    featureCount?: number;
    /** XYZ 行序：zxy 标准 slippy（默认）/ zyx ArcGIS 式 {z}/{y}/{x} / tms 南起 y 反算 */
    yScheme?: 'zxy' | 'zyx' | 'tms';
    /** WMTS TileMatrixSet 标识（优先 3857 系标准四叉树矩阵集） */
    matrixSet?: string;
    /** WMTS 命名样式（缺省空串 = default） */
    style?: string;
    /** 矢量瓦片（vector-tile）专属：MapLibre/Mapbox 服务端样式 URL */
    styleUrl?: string;
    geographicBbox?: [number, number, number, number];
    queryable: boolean;
    visible: boolean;
    opacity: number;
    /** 客户端名称标注；在线影像没有本地要素属性时用 TOC 名称兜底。 */
    labelVisible?: boolean;
    /** 子图层的独立标注意图，键为请求用的原始 Identifier。 */
    sublayerLabelVisibilities?: Record<string, boolean>;
    /** 独立子层的局部透明度；最终透明度为服务透明度乘此值。 */
    sublayerOpacities?: Record<string, number>;
    /** WMS 初始 LAYERS 与 STYLES 的按名快照，不随 TOC 勾选、拖序或删除漂移。 */
    wmsSublayerStyles?: Record<string, string>;
    createdAt: number;
}

/** TOC 节点 id 前缀（动作分流依据） */
export const RSVC_NODE_PREFIX = 'rsvc:';
/** 服务节点内子图层分隔符：rsvc:<id>:L:<enc(name)> */
export const RSVC_SUB_LAYER_SEP = ':L:';
/** 「在线服务」分组节点 id（唯一真源，nodeBuilder/tocActions/LayerPanel 均从此导入） */
export const RSVC_GROUP_NODE_ID = 'remote-service-group';
const MAX_RECORDS = 50;
const CUSTOM_REMOTE_SERVICE_STORAGE_KEY = 'webgis_custom_remote_service_v1';

// 常规服务保持会话态；与自定义 URL 配对的 XYZ/MVT 元数据在启动时恢复。
const records = ref<RemoteServiceRecord[]>([]);

function makeId(): string {
    return `rsvc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 由记录推导渲染用 LAYERS 参数（双引擎 adapter 统一调用）
 * 分支按 kind 显式枚举（禁止排除式判断——新增 kind 默认走兜底而非误入他人语法）：
 * - 无 sublayers（v1 记录/xyz/wmts 单图层）：回退 layersParam 兜底
 * - arcgis export：show:id1,id2；全不勾 = 空；tiles 模式不适用（返回空串，tiles 渲染不消费该参数）
 * - wms：勾选项按 layerOrder 叠放顺序拼接（WMS 规范列表首层画最底，故渲染反转：头部 = 视觉上层）；
 *   全不勾 = 空（用户明确取消全部叠加，不复活初始组合）
 * - wmts：返回视觉有序的 Identifier 集合供签名与拆分渲染使用；禁止作为单个 GetTile 的 LAYER 值
 */
export function computeLayersParam(record: RemoteServiceRecord): string {
    const fallback = String(record.layersParam ?? '');
    if (!record.sublayers?.length) return fallback;
    if (record.kind === 'arcgis') {
        if (record.tileMode === 'tiles') return '';
        return record.selectedIds?.length ? `show:${renderOrderedIds(record).join(',')}` : '';
    }
    if (record.kind === 'wms') {
        // WMS 规范：LAYERS 列表首层画最底 → 反转视觉顺序（头部=上层）
        const ordered = renderOrderedIds(record);
        return ordered.length ? [...ordered].reverse().join(',') : '';
    }
    if (record.kind === 'wmts') {
        // WMTS GetTile 每次仅接受一个 Identifier；此处只表达已选集合与渲染签名，
        // adapter 必须按 visualOrderedSublayerIds 拆成每子图层一个请求，禁止直接拼接发送。
        return renderOrderedIds(record).join(',');
    }
    if (record.kind === 'vector-tile') {
        // 矢量瓦片：勾选的 source-layer 集合（作为签名因子与 adapter 过滤依据），非 WMS LAYERS
        return renderOrderedIds(record).join(',');
    }
    return fallback;
}

/**
 * 拆解 rsvc TOC 节点 id → { serviceId, subLayerName }（协议级唯一解析实现）
 * 服务节点 rsvc:<id> → { serviceId, subLayerName: '' }
 * 子图层节点 rsvc:<id>:L:<enc(name)> → { serviceId, subLayerName: decodeURIComponent(name) }
 */

/**
 * 勾选集合 → 视觉顺序（头部 = 视觉上层）。
 * layerOrder 头部 = 视觉上层；未入序的新勾选项按勾选先后追加在视觉最上。
 * 输入经 effectiveSelectedIds 归一化（WMS 默认模式：空选 = 全选）。
 */
export function renderOrderedIds(record: RemoteServiceRecord): string[] {
    const checked = new Set(effectiveSelectedIds(record));
    if (!checked.size) return [];
    const orderedVisibleTopFirst = (record.layerOrder || []).filter((id) => checked.has(id));
    const unorderedNewcomers = [...checked].filter((id) => !orderedVisibleTopFirst.includes(id));
    return [...unorderedNewcomers.reverse(), ...orderedVisibleTopFirst];
}

/**
 * 有效勾选集（消费端唯一入口）：
 * - 已显式选择 / 用户操作过 → 原样
 * - WMS / ArcGIS 动态服务记录从未触碰过选择集且声明了子图层 → 全选
 *   （默认模式语义：MapServer/WMS 默认加载整卷可见，存量旧记录自愈）
 */
export function effectiveSelectedIds(record: RemoteServiceRecord): string[] {
    const ids = record.selectedIds || [];
    if (ids.length || record.selectionTouched) return ids;
    const defaultAllKind =
        record.kind === 'wms' ||
        record.kind === 'vector-tile' ||
        (record.kind === 'arcgis' && record.tileMode !== 'tiles');
    if (defaultAllKind && record.sublayers?.length) {
        return record.sublayers.map((item) => item.name);
    }
    return ids;
}

/**
 * 记录当前是否应有实际渲染与瓦片请求。
 * 服务隐藏、WMS/MVT 子层全取消、WMTS 未选图层时均为 false；
 * adapter 必须卸载句柄，而不是继续发空 LAYERS 或后台下载瓦片。
 */
export function hasRenderableRemoteServiceContent(record: RemoteServiceRecord): boolean {
    if (record.visible === false) return false;
    if (usesPerSublayerRequests(record)) return visualOrderedSublayerIds(record).length > 0;
    if (
        (record.kind === 'wms' || record.kind === 'wmts' || record.kind === 'vector-tile')
        && record.sublayers?.length
    ) {
        return effectiveSelectedIds(record).length > 0;
    }
    return true;
}

/**
 * 该记录是否按「每子图层独立请求」渲染。
 * - WMS：逐层请求保留各层样式，使透明度独立于服务整体设置。
 * - ArcGIS 动态服务：LAYERS=show:a,b 忽略客户端列表顺序，必须拆分后才能由 TOC 控制叠放。
 * - WMTS：GetTile 单次只接受一个 Identifier，多选时必须拆成独立 Source / Provider。
 */
export function usesPerSublayerRequests(record: RemoteServiceRecord): boolean {
    return !!record.sublayers?.length && (record.kind === 'wms' || record.kind === 'wmts'
        || (record.kind === 'arcgis' && record.tileMode !== 'tiles'));
}

/**
 * 勾选子图层 → 视觉顺序 id 列表（头部 = 视觉上层），供拆分渲染的 adapter 逐个建源并按序排 zIndex。
 * 非拆分渲染服务返回空数组（不适用）。
 */
export function visualOrderedSublayerIds(record: RemoteServiceRecord): string[] {
    if (!usesPerSublayerRequests(record)) return [];
    return renderOrderedIds(record);
}

/**
 * 生成单个 WMS / WMTS / ArcGIS 动态子图层的渲染记录。
 * 保留服务端点等公共字段，同时用该 Identifier 自己的矩阵集、样式、格式和 SRS 覆盖服务级兜底值；
 * OL / Cesium 每个子图层均经此函数建立独立请求，避免多选时误用最后一个图层的参数。
 */
export function remoteServiceRecordForSublayer(
    record: RemoteServiceRecord,
    sublayerId: string,
): RemoteServiceRecord {
    if (!usesPerSublayerRequests(record)) return record;
    const option = record.sublayers.find((item) => item.name === sublayerId);
    return {
        ...record,
        selectedLayerId: sublayerId,
        layerLabel: option?.title || option?.label || sublayerId,
        layersParam: sublayerId,
        selectedIds: [sublayerId],
        layerOrder: [sublayerId],
        styles: record.kind === 'wms' ? wmsStyleForSublayer(record, sublayerId) : record.styles,
        matrixSet: option?.matrixSet || record.matrixSet,
        style: option?.style || record.style || 'default',
        format: option?.format || record.format,
        srs: option?.srs || record.srs,
    };
}

/** 注册期按请求 LAYERS 次序对齐 STYLES；无显式 LAYERS 时使用初始勾选/声明次序。 */
function snapshotWmsSublayerStyles(record: {
    layersParam?: string; selectedLayerId?: string; selectedIds?: string[];
    sublayers?: RemoteServiceSublayer[]; styles?: string;
}): Record<string, string> {
    const requested = String(record.layersParam || record.selectedLayerId || '')
        .split(',').map((name) => name.trim()).filter(Boolean);
    const names = requested.length ? requested
        : record.selectedIds?.length ? record.selectedIds : (record.sublayers || []).map((item) => item.name);
    const styles = String(record.styles || '').split(',');
    return Object.fromEntries(names.map((name, index) => [name, styles[index] || '']));
}

/** 旧记录没有快照时按初始请求参数解析；未指定样式的子层使用 WMS 默认样式。 */
function wmsStyleForSublayer(record: RemoteServiceRecord, name: string): string {
    const styles = record.wmsSublayerStyles || snapshotWmsSublayerStyles(record);
    return Object.hasOwn(styles, name) ? styles[name] || '' : '';
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function parseRsvcNodeId(rawId: string): { serviceId: string; subLayerName: string } {
    const withoutPrefix = String(rawId || '').slice(RSVC_NODE_PREFIX.length);
    const sepIndex = withoutPrefix.indexOf(RSVC_SUB_LAYER_SEP);
    if (sepIndex === -1) return { serviceId: withoutPrefix, subLayerName: '' };
    return {
        serviceId: withoutPrefix.slice(0, sepIndex),
        subLayerName: safeDecodeURIComponent(withoutPrefix.slice(sepIndex + RSVC_SUB_LAYER_SEP.length)),
    };
}

/**
 * 记录 → 渲染签名：任一影响瓦片 URL 的要素变化即触发 adapter 重建 source/provider。
 * 双引擎共用同一实现，保证重建时机跨引擎一致。
 */
export function renderSignature(record: RemoteServiceRecord): string {
    const wmsSublayers = record.kind === 'wms'
        ? visualOrderedSublayerIds(record).map((id) => [id, wmsStyleForSublayer(record, id)])
        : [];
    const wmtsSublayers = record.kind === 'wmts'
        ? visualOrderedSublayerIds(record).map((id) => {
            const subRecord = remoteServiceRecordForSublayer(record, id);
            return [id, subRecord.matrixSet, subRecord.style, subRecord.format, subRecord.srs];
        })
        : [];
    return [
        record.kind,
        record.endpoint,
        record.tileMode,
        computeLayersParam(record),
        record.format,
        record.version,
        record.srs,
        record.maxLevel,
        record.yScheme,
        record.matrixSet,
        record.style,
        record.kind === 'wms' ? record.styles : '',
        record.styleUrl,
        JSON.stringify(wmsSublayers),
        JSON.stringify(wmtsSublayers),
    ].join('|');
}

/**
 * 同步在线服务的查询源注册：注册期声明 queryable 与 identify 能力，
 * 点击期的实际点查由 useLayerControlHandlers 复用该注册项组装信封。
 * @param record 在线服务记录
 */
function syncServiceQuerySource(record: RemoteServiceRecord): void {
    registerQuerySource({
        id: `rsvc:${record.id}`,
        nodeId: `rsvc:${record.id}`,
        kind: 'service',
        engine: 'common',
        name: record.title || record.url,
        queryable: !!record.queryable && (record.kind === 'wms' || record.kind === 'arcgis'),
        matcher: (ctx) => String(ctx.nodeId || '').startsWith(`rsvc:${record.id}`),
        // 在线服务点查是异步请求链路，结果由 handleMapIdentify 生成信封
        resolve: () => null,
        capabilities: { identify: true, attributeTable: false },
    });
}

/**
 * 注册（或更新）在线服务
 * 相同 url 视为同一服务：更新元数据与选择而非新增，避免重复堆积
 *
 * @returns 记录 id
 */
export type RemoteServicePayload = {
    kind: 'wms' | 'arcgis' | 'xyz' | 'wmts' | 'vector-tile';
    url: string;
    endpoint: string;
    title: string;
    selectedLayerId: string;
    layerLabel: string;
    layersParam: string;
    sublayers?: RemoteServiceSublayer[];
    selectedIds?: string[];
    tileMode?: 'tiles' | 'export';
    maxLevel?: number;
    format?: string;
    version?: string;
    srs?: string;
    styles?: string;
    infoFormat?: string;
    featureCount?: number;
    yScheme?: 'zxy' | 'zyx' | 'tms';
    matrixSet?: string;
    style?: string;
    /** 矢量瓦片服务端样式 URL */
    styleUrl?: string;
    geographicBbox?: [number, number, number, number];
    queryable: boolean;
    visible?: boolean;
};

/** 构造候选元数据，异步源准备期间不触碰已提交记录。 */
export function prepareRemoteServiceRecord(payload: RemoteServicePayload): RemoteServiceRecord {

    const normalizedUrl = String(payload.url || '').trim();

    // 默认模式：未显式勾选任何子图层时全选（按服务文档序）。
    // 覆盖 WMS 与 ArcGIS 动态服务（tiles 缓存无 LAYERS 概念，不参与）——
    // 保证「输入 MapServer 地址直接加载」= 整卷可见 + TOC 叶子全部勾选。
    let selectedIds = Array.isArray(payload.selectedIds) ? [...payload.selectedIds] : [];
    const defaultAllKind =
        payload.kind === 'wms' ||
        payload.kind === 'vector-tile' ||
        (payload.kind === 'arcgis' && payload.tileMode !== 'tiles');
    if (!selectedIds.length && defaultAllKind && Array.isArray(payload.sublayers)) {
        selectedIds = payload.sublayers.map((item) => item.name);
    }
    const source = records.value.find((item) => item.url === normalizedUrl);
    const existing = source ? JSON.parse(JSON.stringify(source)) as RemoteServiceRecord : undefined;

    if (existing) {
        const previousWmsStyles = existing.kind === 'wms'
            ? existing.wmsSublayerStyles || snapshotWmsSublayerStyles(existing) : {};
        // 重注册不覆写用户已显式操作过的选择集：空 selectedIds 拉平为全选仅适用于新注册，
        // 对已触碰记录直接覆盖会把用户勾掉的选择悄悄改回全选
        const preserveSelection = existing.selectionTouched && !selectedIds.length;
        const { selectedIds: _ignoredSelection, ...restPayload } = payload;
        Object.assign(existing, restPayload, {
            url: normalizedUrl,
            // 未显式传 visible 时保留既有记录状态：重注册已隐藏的服务不得被重置为可见
            visible: payload.visible !== undefined ? payload.visible : existing.visible,
        });
        if (!preserveSelection) {
            existing.selectedIds = selectedIds;
            if (selectedIds.length) existing.selectionTouched = true;
        }
        // 更新路径不覆盖 layerOrder：保留用户已拖拽的顺序，仅裁掉已不存在的子图层
        const validNames = new Set((existing.sublayers || []).map((s) => s.name));
        existing.layerOrder = (existing.layerOrder || []).filter((name) => validNames.has(name));
        existing.sublayerOpacities = Object.fromEntries(
            Object.entries(existing.sublayerOpacities || {}).filter(([name]) => validNames.has(name)),
        );
        existing.sublayerLabelVisibilities = Object.fromEntries(
            Object.entries(existing.sublayerLabelVisibilities || {}).filter(([name]) => validNames.has(name)),
        );
        if (existing.kind === 'wms') {
            const styles = payload.styles === undefined ? previousWmsStyles : snapshotWmsSublayerStyles(existing);
            existing.wmsSublayerStyles = Object.fromEntries(
                Object.entries(styles).filter(([name]) => validNames.has(name)),
            );
        } else {
            delete existing.wmsSublayerStyles;
        }
        return existing;
    }

    const record: RemoteServiceRecord = {
        ...payload,
        url: normalizedUrl,
        sublayers: Array.isArray(payload.sublayers) ? payload.sublayers : [],
        wmsSublayerStyles: payload.kind === 'wms' ? snapshotWmsSublayerStyles({ ...payload, selectedIds }) : undefined,
        selectedIds,
        // 显式选择（含下拉默认全卷串）即视为已触碰；仅空选注册保持未触碰，
        // 使消费端按 WMS 默认全选拉平
        selectionTouched: selectedIds.length > 0,
        // layerOrder 约定：头部 = 视觉最上层。仅 WMS 需要反转：
        // - ArcGIS / MVT / WMTS 的客户端拆分图层直接按数组头部置顶 → 原序即约定
        // - WMS Capabilities 文档序 = 首层画最底（自底向上）→ 反转成头部=视觉上层
        layerOrder: selectedIds.length
            ? payload.kind === 'wms'
                ? [...selectedIds].reverse()
                : [...selectedIds]
            : [],
        id: makeId(),
        visible: payload.visible !== undefined ? payload.visible : true,
        opacity: 1,
        createdAt: Date.now(),
    };
    return record;
}

/** 兼容同步元数据登记；外部导入应使用 importRemoteService 等待引擎准备。 */
export function registerRemoteService(payload: RemoteServicePayload): string {
    const record = prepareRemoteServiceRecord(payload);
    commitRemoteServiceRecord(record);
    return record.id;
}

/**
 * 原子发布候选记录；已有记录保留对象身份以兼容 TOC 操作引用。
 *
 * 保留身份只能用「删旧键 + 赋值」：`prepareRemoteServiceRecord` 在类型切换时会
 * `delete` 掉不适用字段（如 WMS → XYZ 的 `wmsSublayerStyles`），而纯 `Object.assign`
 * 不会移除既有键，会让已切换类型的记录继续携带上一类型的样式/选择残留。
 */
export function commitRemoteServiceRecord(record: RemoteServiceRecord): void {
    const existing = records.value.find((item) => item.id === record.id);
    if (existing) {
        const target = existing as unknown as Record<string, unknown>;
        const next = record as unknown as Record<string, unknown>;
        for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
        Object.assign(existing, record);
    }
    else records.value = [...records.value, record].slice(-MAX_RECORDS);
    syncServiceQuerySource(existing || record);
    persistCustomRemoteService(existing || record);
}

/** 失败补偿不清空用户仍在编辑的自定义地址，也不触碰其他服务。 */
export function rollbackRemoteServiceRecord(id: string, previous?: RemoteServiceRecord): void {
    if (previous) {
        const existing = records.value.find((record) => record.id === id);
        if (existing) for (const key of Object.keys(existing)) delete (existing as unknown as Record<string, unknown>)[key];
        commitRemoteServiceRecord(previous);
    }
    else {
        const abandoned = records.value.find((record) => record.id === id);
        if (abandoned) clearPersistedCustomRemoteService(abandoned.url);
        records.value = records.value.filter((record) => record.id !== id);
        unregisterQuerySource(`rsvc:${id}`);
    }
}

/** 查询是否有在线服务记录接管当前持久化的自定义底图 URL。 */
export function isCustomRemoteServiceUrl(url: unknown): boolean {
    const normalizedUrl = String(url || '').trim();
    return Boolean(normalizedUrl && records.value.some((record) => record.url === normalizedUrl));
}

export function unregisterRemoteService(id: string): void {
    const target = records.value.find((item) => item.id === id);
    if (target) {
        clearPersistedCustomRemoteService(target.url);
        const { customBasemapUrl, setCustomBasemapUrl } = useSharedCustomBasemapUrl();
        if (customBasemapUrl.value.trim() === target.url) setCustomBasemapUrl('');
    }
    records.value = records.value.filter((item) => item.id !== id);
    unregisterQuerySource(`rsvc:${id}`);
}

export function setRemoteServiceVisible(id: string, visible: boolean): void {
    const target = records.value.find((item) => item.id === id);
    if (!target || target.visible === visible) return;
    target.visible = visible;
    persistCustomRemoteService(target);
}

export function setRemoteServiceOpacity(id: string, opacity: number): void {
    const target = records.value.find((item) => item.id === id);
    const value = Number(opacity);
    if (!target || !Number.isFinite(value)) return;
    target.opacity = Math.min(1, Math.max(0, value));
    persistCustomRemoteService(target);
}

/** 在线服务与子图层均保存独立标注开关，由双引擎 adapter 读取并绘制。 */
export function setRemoteServiceLabelVisible(id: string, visible: boolean, subLayerName = ''): boolean {
    const target = getRemoteService(id);
    if (!target) return false;
    if (subLayerName) {
        if (!target.sublayers.some((item) => item.name === subLayerName)) return false;
        target.sublayerLabelVisibilities = { ...target.sublayerLabelVisibilities, [subLayerName]: !!visible };
    } else target.labelVisible = !!visible;
    persistCustomRemoteService(target);
    return true;
}

/** 只修改展示名，不改变请求地址、LAYERS 或子图层 Identifier。 */
export function renameRemoteService(id: string, name: string, subLayerName = ''): boolean {
    const target = getRemoteService(id);
    const nextName = String(name || '').trim();
    if (!target || !nextName) return false;
    if (subLayerName) {
        const sublayer = target.sublayers.find((item) => item.name === subLayerName);
        if (!sublayer) return false;
        sublayer.label = nextName;
    } else target.title = nextName;
    syncServiceQuerySource(target);
    persistCustomRemoteService(target);
    return true;
}

/** 读取子层局部透明度；缺省为 1，兼容没有该字段的旧记录。 */
export function remoteSublayerOpacity(record: RemoteServiceRecord, name: string): number {
    const value = record.sublayerOpacities?.[name];
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

/** 计算双引擎实际使用的透明度，父服务与子层控制相乘而不互相覆盖。 */
export function effectiveRemoteSublayerOpacity(record: RemoteServiceRecord, name: string): number {
    return (Number.isFinite(record.opacity) ? Math.min(1, Math.max(0, record.opacity)) : 1)
        * remoteSublayerOpacity(record, name);
}

/** 仅为实际独立渲染的子层设置透明度；拒绝不存在、非有限或不支持的输入。 */
export function setRemoteServiceSublayerOpacity(id: string, name: string, opacity: number): void {
    const target = getRemoteService(id);
    const value = Number(opacity);
    if (!target || !usesPerSublayerRequests(target) || !Number.isFinite(value)
        || !target.sublayers.some((item) => item.name === name)) return;
    target.sublayerOpacities = { ...target.sublayerOpacities, [name]: Math.min(1, Math.max(0, value)) };
    persistCustomRemoteService(target);
}

/** 同步 WMTS 服务节点的摘要标签；实际渲染参数由各子图层自己的 option 决定。 */
function syncWmtsSelectionMetadata(target: RemoteServiceRecord): void {
    if (target.kind !== 'wmts') return;
    const orderedIds = renderOrderedIds(target);
    const primaryId = orderedIds[0] || '';
    const primary = target.sublayers.find((item) => item.name === primaryId);
    target.selectedLayerId = primaryId;
    target.layersParam = primaryId;
    target.layerLabel = primary
        ? `${primary.title || primary.label || primaryId}${orderedIds.length > 1 ? ` 等 ${orderedIds.length} 个图层` : ''}`
        : '';
}

/** 勾选/取消单个子图层（不影响服务整体显隐）；新勾选者置视觉最上层 */
export function setRemoteServiceSublayer(id: string, layerName: string, checked: boolean): void {
    const target = records.value.find((item) => item.id === id);
    if (!target || !layerName) return;
    if (checked && !target.sublayers.some((item) => item.name === layerName)) return;

    // 用户显式操作勾选集：此后空集 = 明确全关，不再享受 WMS 默认全选
    target.selectionTouched = true;
    const set = new Set(effectiveSelectedIds(target));
    if (checked) {
        set.add(layerName);
        // 新勾选 = 画在已选集合最上（头部插入），与「列表上方 = 视觉上层」的 TOC 惯例一致
        if (!target.layerOrder?.includes(layerName)) {
            target.layerOrder = [layerName, ...(target.layerOrder || [])];
        }
    } else {
        set.delete(layerName);
    }
    target.selectedIds = [...set];
    syncWmtsSelectionMetadata(target);
    persistCustomRemoteService(target);
}

/**
 * 移除单个子图层（TOC 叶子「移除」语义，区别于勾选显隐）：
 * - 从 sublayers / selectedIds / layerOrder 三处彻底剔除该条目
 * - 视为用户显式操作（selectionTouched = true）
 * - 若服务已无任何子图层 → 自动注销整条记录
 * @param id 服务记录 id
 * @param layerName 子图层名
 */
export function removeRemoteServiceSublayer(id: string, layerName: string): void {
    const target = records.value.find((item) => item.id === id);
    if (!target || !layerName) return;
    const drop = (list: string[] | undefined) => (list || []).filter((name) => name !== layerName);
    target.sublayers = (target.sublayers || []).filter((item) => item.name !== layerName);
    // 剔除前先经 effectiveSelectedIds 展开：存量记录可能空选未触碰（WMS 默认全选语义），
    // 直接 drop 空数组会让「移除一项」变成「其余全部消失」
    target.selectedIds = drop(effectiveSelectedIds(target));
    target.layerOrder = drop(target.layerOrder);
    if (target.sublayerOpacities) delete target.sublayerOpacities[layerName];
    if (target.sublayerLabelVisibilities) delete target.sublayerLabelVisibilities[layerName];
    if (target.wmsSublayerStyles) delete target.wmsSublayerStyles[layerName];
    target.selectionTouched = true;
    syncWmtsSelectionMetadata(target);
    persistCustomRemoteService(target);
    if (!target.sublayers.length) {
        unregisterRemoteService(id);
    }
}

/**
 * 拖拽排序勾选子图层（TOC 拖拽落点回调）
 * @param id 服务记录 id
 * @param activeId 被拖拽的子图层名
 * @param targetId 落点目标子图层名（被拖拽项插入到目标之前，即目标上方）
 */
export function reorderRemoteServiceSublayers(id: string, activeId: string, targetId: string): void {
    const target = records.value.find((item) => item.id === id);
    if (!target || !activeId || !targetId || activeId === targetId) return;
    const order = [...(target.layerOrder || [])];
    // 未入序的被拖拽项（历史记录缺 layerOrder）先按 selectedIds 兜底补全
    if (!order.includes(activeId)) {
        order.push(activeId);
    }
    if (!order.includes(targetId)) {
        order.push(targetId);
    }
    const fromIndex = order.indexOf(activeId);
    order.splice(fromIndex, 1);
    order.splice(order.indexOf(targetId), 0, activeId);
    target.layerOrder = order;
    syncWmtsSelectionMetadata(target);
    persistCustomRemoteService(target);
}

/** 拖拽排序服务节点（在线服务分组内整体叠放次序；数组头部 = 视觉上层） */
export function reorderRemoteServices(activeId: string, targetId: string): void {
    if (!activeId || !targetId || activeId === targetId) return;
    const list = [...records.value];
    const fromIndex = list.findIndex((item) => item.id === activeId);
    const toIndex = list.findIndex((item) => item.id === targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = list.splice(fromIndex, 1);
    list.splice(list.findIndex((item) => item.id === targetId), 0, moved);
    records.value = list;
}

export function getRemoteService(id: string): RemoteServiceRecord | null {
    return records.value.find((item) => item.id === id) || null;
}

export function useRemoteServices() {
    return {
        records,
        recordCount: computed(() => records.value.length),
        registerRemoteService,
        unregisterRemoteService,
        setRemoteServiceVisible,
        setRemoteServiceOpacity,
        setRemoteServiceLabelVisible,
        renameRemoteService,
        setRemoteServiceSublayerOpacity,
        setRemoteServiceSublayer,
        reorderRemoteServiceSublayers,
        reorderRemoteServices,
        getRemoteService,
    };
}

// ========== 引擎定位 API 注册（TOC「缩放至图层」按引擎分发） ==========
export interface RsvcEngineZoomApi {
    /** 定位到服务声明的地理范围；返回 false 表示无法定位（如未声明范围） */
    zoomTo(serviceId: string): boolean;
}

/** 各引擎注册的定位实现（adapter 挂载时写入，后注册覆盖先注册） */
export const rsvcEngineApi: {
    ol?: RsvcEngineZoomApi;
    cesium?: RsvcEngineZoomApi;
} = {};

export function registerRsvcEngineApi(
    engine: 'ol' | 'cesium',
    api: RsvcEngineZoomApi,
): void {
    rsvcEngineApi[engine] = api;
}

/** 引擎卸载时反注册，避免残留 stale closure（旧 map/viewer 引用）被 TOC 定位动作误触 */
export function unregisterRsvcEngineApi(engine: 'ol' | 'cesium'): void {
    delete rsvcEngineApi[engine];
}

/** 仅将用户已持久化的自定义 XYZ/MVT 图源元数据同步到本地存储。 */
function persistCustomRemoteService(record: RemoteServiceRecord): void {
    if (typeof window === 'undefined' || !['xyz', 'vector-tile'].includes(record.kind)) return;
    const { customBasemapUrl } = useSharedCustomBasemapUrl();
    if (!customBasemapUrl.value || record.url !== customBasemapUrl.value.trim()) return;
    try {
        window.localStorage.setItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY, JSON.stringify({
            kind: record.kind,
            url: record.url,
            endpoint: record.endpoint,
            title: record.title,
            selectedLayerId: record.selectedLayerId,
            layerLabel: record.layerLabel,
            layersParam: record.layersParam,
            sublayers: record.sublayers,
            selectedIds: record.selectedIds,
            selectionTouched: record.selectionTouched,
            layerOrder: record.layerOrder,
            styleUrl: record.styleUrl,
            yScheme: record.yScheme,
            maxLevel: record.maxLevel,
            visible: record.visible,
            opacity: record.opacity,
            labelVisible: record.labelVisible,
            sublayerLabelVisibilities: record.sublayerLabelVisibilities,
            queryable: record.queryable,
        }));
    } catch {
        // 存储不可用时保留当前会话中的注册表行为。
    }
}

/** 删除与已移除自定义服务对应的持久化 TOC 元数据。 */
function clearPersistedCustomRemoteService(url: string): void {
    if (typeof window === 'undefined') return;
    try {
        const saved = JSON.parse(window.localStorage.getItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY) || 'null');
        if (saved?.url === url) window.localStorage.removeItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY);
    } catch {
        // 损坏的记录会在下一次启动时被忽略。
    }
}

/** 从与自定义 URL 配对的持久化元数据恢复 XYZ/MVT 在线服务注册。 */
function restorePersistedCustomRemoteService(): void {
    if (typeof window === 'undefined') return;
    try {
        const { customBasemapUrl } = useSharedCustomBasemapUrl();
        const customUrl = customBasemapUrl.value.trim();
        let saved: Partial<RemoteServiceRecord> | null = null;
        try { saved = JSON.parse(window.localStorage.getItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY) || 'null'); }
        catch { window.localStorage.removeItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY); }
        if (!customUrl) return;
        if (!saved || saved.url !== customUrl) {
            // Upgrade older installations that saved only the custom URL. Service protocols
            // requiring capabilities retain their existing session lifecycle.
            const isVectorTile = /\.(?:pbf|mvt)(?:\?|$)|\/(?:mvt|vector|pbf)\//i.test(customUrl);
            const isXyz = /\{z\}/i.test(customUrl) && /\{x\}/i.test(customUrl) && /\{(?:-)?y\}/i.test(customUrl);
            if (!isVectorTile && !isXyz) return;
            const shared = useSharedCustomBasemapUrl();
            registerRemoteService({
                kind: isVectorTile ? 'vector-tile' : 'xyz', url: customUrl, endpoint: customUrl,
                title: `${isVectorTile ? 'MVT' : 'XYZ'} · ${new URL(customUrl).host}`,
                selectedLayerId: '', layerLabel: '', layersParam: '', sublayers: [],
                styleUrl: isVectorTile ? shared.customMapStyleUrl.value : '',
                yScheme: /\{-y\}/i.test(customUrl) ? 'tms' : /\{z\}[\s\S]*?\{y\}[\s\S]*?\{x\}/i.test(customUrl) ? 'zyx' : 'zxy', queryable: false,
                // 刷新恢复时默认在 TOC 保持隐藏，避免自动叠加遮挡地图与发起无意义瓦片请求
                visible: false,
            });
            return;
        }
        if (!saved.kind || !['xyz', 'vector-tile'].includes(saved.kind)) return;
        registerRemoteService({
            kind: saved.kind as 'xyz' | 'vector-tile',
            url: customUrl,
            endpoint: String(saved.endpoint || customUrl),
            title: String(saved.title || customUrl),
            selectedLayerId: String(saved.selectedLayerId || ''),
            layerLabel: String(saved.layerLabel || ''),
            layersParam: String(saved.layersParam || ''),
            sublayers: Array.isArray(saved.sublayers) ? saved.sublayers : [],
            selectedIds: Array.isArray(saved.selectedIds) ? saved.selectedIds : [],
            styleUrl: String(saved.styleUrl || ''),
            yScheme: saved.yScheme,
            maxLevel: Number.isFinite(saved.maxLevel) ? saved.maxLevel : undefined,
            queryable: saved.queryable === true,
            visible: false,
        });
        const restored = records.value.find((record) => record.url === customUrl);
        if (!restored) return;
        restored.selectionTouched = saved.selectionTouched === true;
        restored.selectedIds = Array.isArray(saved.selectedIds) ? [...saved.selectedIds] : restored.selectedIds;
        restored.layerOrder = Array.isArray(saved.layerOrder) ? saved.layerOrder : restored.layerOrder;
        // 刷新后统一在 TOC 隐藏，待用户主动点击显隐或移除（不沿用上次会话的 visible=true）
        restored.visible = false;
        restored.opacity = Number.isFinite(saved.opacity) ? Number(saved.opacity) : 1;
        restored.labelVisible = saved.labelVisible === true;
        restored.sublayerLabelVisibilities = Object.fromEntries(
            Object.entries(saved.sublayerLabelVisibilities || {}).filter(([name, visible]) =>
                typeof visible === 'boolean' && restored.sublayers.some((item) => item.name === name)),
        ) as Record<string, boolean>;
        persistCustomRemoteService(restored);
    } catch {
        // 忽略无效存储，允许用户重新加载自定义图源。
    }
}

restorePersistedCustomRemoteService();
