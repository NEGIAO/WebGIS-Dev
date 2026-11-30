/**
 * 功能名称：统一数据源查询注册契约
 * 日    期：2026/11/30
 *
 * 职责：让数据源在「注册期」声明查询能力与字段装配规则，
 *       地图点击期只做「命中 → 查注册表 → resolve → 统一信封」，
 *       不再由各入口临时拼装属性面板载荷。
 *
 * 约束：本文件属 common 域，禁止 import ol / cesium；
 *       与 FeatureKey 一样保持纯数据与注册表语义。
 */

/** 数据源查询类别 */
export type QuerySourceKind = 'vector' | 'raster' | 'service' | 'system';
/** 数据源所属引擎 */
export type QueryEngine = 'ol' | 'cesium' | 'common';
/** 字段展示类型 */
export type QueryFieldKind = 'text' | 'url' | 'number' | 'coordinate';

/** 单条可展示字段 */
export interface QueryField {
    key: string;
    label: string;
    value: unknown;
    kind?: QueryFieldKind;
    /** 同组字段在面板中归到一起 */
    group?: string;
}

/** 点击查询上下文 */
export interface QueryContext {
    feature?: any;
    layer?: any;
    /** EPSG:3857 坐标 */
    coordinate?: [number, number];
    /** 地图视图投影（OL Projection 对象）；栅格采样据此重投影到数据 CRS */
    projection?: any;
    /** TOC 节点 id，如 layer_3 / rsvc:xxx / cesium:xxx */
    nodeId?: string;
    extra?: Record<string, unknown>;
}

/** 统一查询结果信封：属性面板的唯一输入形状 */
export interface QueryResultEnvelope {
    schemaVersion: 1;
    sourceId: string;
    sourceName: string;
    sourceKind: QuerySourceKind;
    title?: string;
    fields: QueryField[];
    /** 内部字段（layerId/featureId 等），不直接渲染 */
    meta?: Record<string, unknown>;
}

/** 数据源注册项 */
export interface QuerySourceRegistration {
    /** 与 TOC 节点同源；系统源可用 system:<id> */
    id: string;
    nodeId?: string;
    kind: QuerySourceKind;
    engine: QueryEngine;
    name: string;
    queryable: boolean;
    /** 无法从 nodeId 定位时，用 matcher 按要素/图层标记匹配 */
    matcher?: (ctx: QueryContext) => boolean;
    /** 由注册方装配字段；无内容时返回 null（栅格采样等异步源可返回 Promise） */
    resolve: (ctx: QueryContext) =>
        QueryResultEnvelope | null | Promise<QueryResultEnvelope | null>;
    capabilities?: {
        attributeTable?: boolean;
        identify?: boolean;
        export?: boolean;
    };
    /** 运行时状态：由注册方持有同一对象引用并随图层增删/显隐/排序更新 */
    state?: { visible?: boolean; order?: number };
}

/** 内部字段黑名单（原两处重复定义的唯一真相源） */
export const QUERY_INTERNAL_KEYS = new Set([
    'layerId', 'featureId', 'mode', 'totalHits', '操作提示', 'tileGridInfo',
]);

/** 注册表：按 id 幂等；点击期同步读取，无需响应式 */
const registrations = new Map<string, QuerySourceRegistration>();

/**
 * 判断单字段是否值得展示
 * @param key 字段名
 * @param value 字段值
 * @returns 是否有效
 */
export function isDisplayableField(key: string, value: unknown): boolean {
    if (QUERY_INTERNAL_KEYS.has(key)) return false;
    if (value === null || value === undefined || value === '') return false;
    return !(Array.isArray(value) && value.length === 0);
}

/**
 * 判断载荷是否含有可展示字段
 * @param payload 任意属性对象
 * @returns 是否有效
 */
export function hasDisplayableFields(payload: any): boolean {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    return Object.entries(payload).some(([key, value]) => isDisplayableField(key, value));
}

/**
 * 注册查询源
 * @param registration 注册项
 * @returns 注销函数（幂等）
 */
export function registerQuerySource(registration: QuerySourceRegistration): () => void {
    if (!registration?.id) return () => undefined;
    registrations.set(registration.id, registration);
    return () => unregisterQuerySource(registration.id);
}

/** 注销查询源 */
export function unregisterQuerySource(id: string): void {
    registrations.delete(String(id));
}

/** 按 id 取查询源 */
export function getQuerySource(id: string): QuerySourceRegistration | null {
    return registrations.get(String(id)) ?? null;
}

/** 列出全部查询源（调试/面板来源列表用） */
export function listQuerySources(): QuerySourceRegistration[] {
    return Array.from(registrations.values());
}

/**
 * 按点击上下文匹配查询源：nodeId 优先，其次 matcher
 * @param ctx 点击上下文
 * @returns 命中的注册项；未注册返回 null（不弹面板）
 */
export function matchQuerySource(ctx: QueryContext): QuerySourceRegistration | null {
    if (ctx?.nodeId) {
        const byId = registrations.get(ctx.nodeId)
            ?? registrations.get(String(ctx.nodeId).replace(/^(layer|rsvc|cesium|system):/, ''));
        if (byId?.queryable) return byId;
    }
    for (const registration of registrations.values()) {
        if (!registration.queryable) continue;
        if (registration.matcher?.(ctx)) return registration;
    }
    return null;
}

/**
 * 构造查询信封的便捷函数：过滤不可展示字段
 * @param source 注册项
 * @param fields 字段数组
 * @param extra 可选标题与 meta
 * @returns 信封；无可展示字段时返回 null
 */
export function buildQueryEnvelope(
    source: QuerySourceRegistration,
    fields: QueryField[],
    extra: { title?: string; meta?: Record<string, unknown> } = {},
): QueryResultEnvelope | null {
    const visible = (fields || []).filter((field) => field && isDisplayableField(field.label, field.value));
    if (!visible.length) return null;
    return {
        schemaVersion: 1,
        sourceId: source.id,
        sourceName: source.name,
        sourceKind: source.kind,
        title: extra.title,
        fields: visible,
        meta: extra.meta,
    };
}

/**
 * 由系统级事件（绘图/测量/图层动作）直接构造查询信封。
 * 这类事件不经点击命中注册源，但统一走同一信封形状。
 * @param sourceId 系统源 id
 * @param sourceName 系统源名称
 * @param payload KeyValue 载荷
 * @param title 可选标题
 * @returns 查询信封；无可展示字段时返回 null
 */
export function createSystemEnvelope(
    sourceId: string,
    sourceName: string,
    payload: Record<string, any>,
    title?: string,
): QueryResultEnvelope | null {
    const source: QuerySourceRegistration = {
        id: sourceId,
        kind: 'system',
        engine: 'common',
        name: sourceName,
        queryable: true,
        resolve: () => null,
    };
    const fields = Object.entries(payload || {})
        .filter(([key, value]) => isDisplayableField(key, value))
        .map(([key, value]) => ({
            key,
            label: key,
            value,
            kind: typeof value === 'string' && /^https?:\/\//.test(value)
                ? ('url' as const)
                : ('text' as const),
        }));
    return buildQueryEnvelope(source, fields, { title });
}

/** 仅测试/热重载使用：清空注册表 */
export function resetQuerySources(): void {
    registrations.clear();
}
