/**
 * vectorExtrusion.ts
 * 三维矢量面图层高度拉伸字段检测与应用（纯函数，无 Vue 依赖）。
 *
 * 统一口径：
 * - 默认优先匹配 height_m / height / h / elevation / altitude（大小写不敏感）；
 * - 有效正高度范围 (0, MAX_EXTRUDE_METERS]；缺失/非法要素保持贴地；
 * - 支持在右键菜单中切换任意可用数值字段或关闭拉伸（恢复贴地）；
 * - **整幅图层只使用一个拉伸字段**（导入期取默认字段，用户可在右键菜单改选）：
 *   不再逐要素在多个高度键之间回退，混用 `height` / `Height` 的图层只会拉伸被选中的那一个。
 */

import {
    CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS,
    CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_VERTICES,
} from './vectorPreflight';
import { yieldSlice } from '@common/data-import/yieldUi';

/** 默认高度属性优先级（小写归一化比较）。 */
export const DEFAULT_HEIGHT_PROPERTY_KEYS = ['height_m', 'height', 'h', 'elevation', 'altitude'] as const;

/** 拉伸上限（米）：防脏数据把视角炸飞。 */
export const MAX_EXTRUDE_METERS = 1500;

/**
 * 「非默认字段」的全字段扫描上限：避免超大图层遍历全部属性阻塞主线程。
 * 默认高度键（`DEFAULT_HEIGHT_PROPERTY_KEYS`）始终对全部面要素扫描，
 * 保证「高度字段稀疏（只有部分要素有值）」的图层也能被探测到并自动拉伸。
 */
const MAX_SCAN_POLYGONS = 2000;

interface FieldScanCacheEntry {
    entityCount: number;
    fields: string[];
}

const fieldScanCache = new WeakMap<object, FieldScanCacheEntry>();

function readPropertyValue(bag: any, key: string, time: any): unknown {
    if (!bag || !key) return undefined;
    try {
        const prop = bag[key];
        return prop && typeof prop.getValue === 'function' ? prop.getValue(time) : prop;
    } catch {
        return undefined;
    }
}

function getPropertyNames(bag: any): string[] {
    if (!bag || typeof bag !== 'object') return [];
    if (Array.isArray(bag.propertyNames)) return bag.propertyNames.filter((name: unknown): name is string => typeof name === 'string');
    return Object.keys(bag).filter((name) => !name.startsWith('_'));
}

function toValidHeightMeters(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 && num <= MAX_EXTRUDE_METERS ? num : null;
}

function defaultKeyRank(name: string): number {
    const idx = DEFAULT_HEIGHT_PROPERTY_KEYS.indexOf(
        name.toLowerCase() as (typeof DEFAULT_HEIGHT_PROPERTY_KEYS)[number],
    );
    return idx >= 0 ? idx : DEFAULT_HEIGHT_PROPERTY_KEYS.length;
}

/** 对候选字段排序：默认高度键按优先级在前，其余字段按名称升序。 */
export function sortExtrusionFields(fields: Iterable<string>): string[] {
    return Array.from(new Set(fields)).sort((a, b) => {
        const rankDiff = defaultKeyRank(a) - defaultKeyRank(b);
        if (rankDiff !== 0) return rankDiff;
        return a.localeCompare(b);
    });
}

/**
 * 判定 GeoJSON 是否含可拉伸的建筑高度属性（与默认字段表同口径）。
 * 直接抓取入库与 2D→3D 转移导出的 GeoJSON 都保留 height_m / height / h 等属性。
 */
export function hasExtrudableHeight(geojsonData: any): boolean {
    const features = Array.isArray(geojsonData?.features)
        ? geojsonData.features
        : geojsonData?.type === 'Feature'
          ? [geojsonData]
          : [];
    return features.some((feature: any) => {
        const props = feature?.properties;
        if (!props || typeof props !== 'object') return false;
        return Object.keys(props).some((key) => {
            if (defaultKeyRank(key) >= DEFAULT_HEIGHT_PROPERTY_KEYS.length) return false;
            return toValidHeightMeters(props[key]) !== null;
        });
    });
}

/**
 * 扫描数据源面要素中的可选拉伸数值字段（带 WeakMap 缓存）。
 * 仅当存在至少一个有效正数值 (0, MAX_EXTRUDE_METERS] 的字段才会出现在返回列表中。
 * 默认高度键对全部面要素扫描；其余数值字段仅在前 `MAX_SCAN_POLYGONS` 个面内扫描。
 */
export function detectExtrusionFields(dataSource: any, Cesium: any): string[] {
    const entities = dataSource?.entities?.values;
    if (!Array.isArray(entities) || entities.length === 0) return [];

    const cached = fieldScanCache.get(dataSource);
    if (cached && cached.entityCount === entities.length) return cached.fields;

    const time = Cesium?.JulianDate?.now?.();
    const validFields = new Set<string>();
    let scannedPolygons = 0;

    for (const entity of entities) {
        if (!entity?.polygon) continue;
        scannedPolygons += 1;
        const bag = entity.properties;
        if (bag) {
            const withinSample = scannedPolygons <= MAX_SCAN_POLYGONS;
            for (const key of getPropertyNames(bag)) {
                if (validFields.has(key)) continue;
                if (!withinSample && defaultKeyRank(key) >= DEFAULT_HEIGHT_PROPERTY_KEYS.length) continue;
                if (toValidHeightMeters(readPropertyValue(bag, key, time)) !== null) {
                    validFields.add(key);
                }
            }
        }
    }

    const sorted = sortExtrusionFields(validFields);
    fieldScanCache.set(dataSource, { entityCount: entities.length, fields: sorted });
    return sorted;
}

/** 从候选字段中选择默认拉伸字段；仅匹配默认高度键（height_m / height / h / elevation / altitude）。 */
export function pickDefaultExtrusionField(fields: readonly string[]): string {
    for (const key of DEFAULT_HEIGHT_PROPERTY_KEYS) {
        const matched = fields.find((field) => field.toLowerCase() === key);
        if (matched) return matched;
    }
    return '';
}

/** 读取指定要素在某字段下的有效拉伸高度（米）。 */
export function readEntityHeightMeters(entity: any, field: string, Cesium: any): number | null {
    if (!field || !entity?.properties) return null;
    const time = Cesium?.JulianDate?.now?.();
    return toValidHeightMeters(readPropertyValue(entity.properties, field, time));
}

/**
 * 只读统计指定字段下可拉伸（有效正高度）的面要素数量，**不写任何几何属性**。
 * 供调用方在真正写入前判定「该字段是否值得拉伸」，避免先改场景再报错。
 */
export function countExtrudablePolygons(dataSource: any, Cesium: any, field: string): number {
    const entities = dataSource?.entities?.values;
    const normalizedField = String(field || '').trim();
    if (!Array.isArray(entities) || !normalizedField) return 0;
    const time = Cesium?.JulianDate?.now?.();
    let count = 0;
    for (const entity of entities) {
        if (!entity?.polygon) continue;
        if (toValidHeightMeters(readPropertyValue(entity.properties, normalizedField, time)) !== null) count += 1;
    }
    return count;
}

/** 评估已加载数据源是否超过交互式拉伸风险阈值（超限需用户确认风险后放行，不写死禁止）。 */
export function checkInteractiveExtrusionScale(dataSource: any, Cesium: any): {
    needsConfirm: boolean;
    polygonCount: number;
    vertexCount: number;
    reason?: string;
} {
    const entities = dataSource?.entities?.values;
    if (!Array.isArray(entities)) return { needsConfirm: false, polygonCount: 0, vertexCount: 0 };

    const time = Cesium?.JulianDate?.now?.();
    let polygonCount = 0;
    let vertexCount = 0;
    for (const entity of entities) {
        const polygon = entity?.polygon;
        if (!polygon) continue;
        polygonCount += 1;
        if (polygonCount > CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS) {
            return {
                needsConfirm: true,
                polygonCount,
                vertexCount,
                reason: `当前图层含超过 ${CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS.toLocaleString('en-US')} 个面要素，继续执行高度拉伸可能导致浏览器卡顿或标签页崩溃（建议先抽稀、拆分或改用 3D Tiles）。是否仍要继续拉伸？`,
            };
        }
        try {
            const hierarchy = polygon.hierarchy?.getValue?.(time);
            if (Array.isArray(hierarchy?.positions)) vertexCount += hierarchy.positions.length;
            if (Array.isArray(hierarchy?.holes)) {
                for (const hole of hierarchy.holes) {
                    if (Array.isArray(hole?.positions)) vertexCount += hole.positions.length;
                }
            }
        } catch {
            /* 动态 hierarchy 求值失败时不阻断统计 */
        }
        if (vertexCount > CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_VERTICES) {
            return {
                needsConfirm: true,
                polygonCount,
                vertexCount,
                reason: `当前图层含超过 ${CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_VERTICES.toLocaleString('en-US')} 个面顶点，继续执行高度拉伸可能导致浏览器卡顿或标签页崩溃（建议先抽稀、拆分或改用 3D Tiles）。是否仍要继续拉伸？`,
            };
        }
    }
    return { needsConfirm: false, polygonCount, vertexCount };
}

interface ExtrusionConstants {
    zero: unknown;
    isFalse: unknown;
    relGround: unknown;
    clampGround: unknown;
    useGroundRef: boolean;
}

interface PolygonPlacementSnapshot {
    polygon: any;
    height: unknown;
    extrudedHeight: unknown;
    perPositionHeight: unknown;
    heightReference: unknown;
    extrudedHeightReference: unknown;
}

/** 构造批处理共享 ConstantProperty，避免逐实体分配冗余包装对象（兼容无 ConstantProperty 的单测替身）。 */
function makeExtrusionConstants(Cesium: any, useGroundRef: boolean): ExtrusionConstants {
    const wrap = (val: unknown) =>
        typeof Cesium?.ConstantProperty === 'function' ? new Cesium.ConstantProperty(val) : val;
    return {
        zero: wrap(0),
        isFalse: wrap(false),
        relGround: wrap(Cesium.HeightReference.RELATIVE_TO_GROUND),
        clampGround: wrap(Cesium.HeightReference.CLAMP_TO_GROUND),
        useGroundRef,
    };
}

function writePropIfChanged(polygon: any, key: string, value: unknown, rawValue: unknown, time: any): void {
    const current = readPropertyValue(polygon, key, time);
    if (key in polygon && current === rawValue) return;
    polygon[key] = value;
}

function applyOnePolygonExtrusion(
    entity: any,
    normalizedField: string,
    time: any,
    consts: ExtrusionConstants,
    options: { skipAlreadyExtruded?: boolean; useGroundRef: boolean },
    snapshots?: PolygonPlacementSnapshot[],
): boolean {
    const polygon = entity?.polygon;
    if (!polygon) return false;
    if (options.skipAlreadyExtruded && polygon.extrudedHeight !== undefined && polygon.extrudedHeight !== null) {
        return false;
    }

    const capture = () => {
        if (!snapshots) return;
        snapshots.push({
            polygon,
            height: polygon.height,
            extrudedHeight: polygon.extrudedHeight,
            perPositionHeight: polygon.perPositionHeight,
            heightReference: polygon.heightReference,
            extrudedHeightReference: polygon.extrudedHeightReference,
        });
    };

    if (!normalizedField) {
        capture();
        writePropIfChanged(polygon, 'extrudedHeight', undefined, undefined, time);
        writePropIfChanged(polygon, 'height', undefined, undefined, time);
        writePropIfChanged(polygon, 'perPositionHeight', consts.isFalse, false, time);
        if (options.useGroundRef) {
            const curHr = readPropertyValue(polygon, 'heightReference', time);
            const clampRaw = typeof (consts.clampGround as any)?.getValue === 'function'
                ? (consts.clampGround as any).getValue(time)
                : consts.clampGround;
            if (curHr !== clampRaw) polygon.heightReference = consts.clampGround;
        } else {
            writePropIfChanged(polygon, 'heightReference', undefined, undefined, time);
        }
        writePropIfChanged(polygon, 'extrudedHeightReference', undefined, undefined, time);
        return false;
    }

    const heightMeters = toValidHeightMeters(readPropertyValue(entity.properties, normalizedField, time));
    if (heightMeters !== null) {
        capture();
        // 椭球地形（无真实地形）下省略 RELATIVE_TO_GROUND，规避 Cesium 逐栋构造
        // TerrainOffsetProperty（每栋 2 个场景监听 + 逐帧 updatersWithAttributes 遍历），
        // 让数千栋建筑合批进单个静态 GPU Primitive；后续开启真实地形时由 vectorGroundStrategy.fit() 自动升级。
        if (options.useGroundRef) {
            const relRaw = typeof (consts.relGround as any)?.getValue === 'function'
                ? (consts.relGround as any).getValue(time)
                : consts.relGround;
            if (readPropertyValue(polygon, 'heightReference', time) !== relRaw) polygon.heightReference = consts.relGround;
            if (readPropertyValue(polygon, 'extrudedHeightReference', time) !== relRaw) polygon.extrudedHeightReference = consts.relGround;
        } else {
            writePropIfChanged(polygon, 'heightReference', undefined, undefined, time);
            writePropIfChanged(polygon, 'extrudedHeightReference', undefined, undefined, time);
        }
        writePropIfChanged(polygon, 'perPositionHeight', consts.isFalse, false, time);
        writePropIfChanged(polygon, 'height', consts.zero, 0, time);
        writePropIfChanged(polygon, 'extrudedHeight', heightMeters, heightMeters, time);
        return true;
    }
    if (!options.skipAlreadyExtruded) {
        capture();
        writePropIfChanged(polygon, 'extrudedHeight', undefined, undefined, time);
        writePropIfChanged(polygon, 'height', undefined, undefined, time);
        writePropIfChanged(polygon, 'perPositionHeight', consts.isFalse, false, time);
        if (options.useGroundRef) {
            const clampRaw = typeof (consts.clampGround as any)?.getValue === 'function'
                ? (consts.clampGround as any).getValue(time)
                : consts.clampGround;
            if (readPropertyValue(polygon, 'heightReference', time) !== clampRaw) polygon.heightReference = consts.clampGround;
        } else {
            writePropIfChanged(polygon, 'heightReference', undefined, undefined, time);
        }
        writePropIfChanged(polygon, 'extrudedHeightReference', undefined, undefined, time);
    }
    return false;
}

function rollbackPolygonSnapshots(snapshots: PolygonPlacementSnapshot[]): void {
    for (let i = snapshots.length - 1; i >= 0; i -= 1) {
        const s = snapshots[i];
        s.polygon.heightReference = s.heightReference;
        s.polygon.extrudedHeightReference = s.extrudedHeightReference;
        s.polygon.perPositionHeight = s.perPositionHeight;
        s.polygon.height = s.height;
        s.polygon.extrudedHeight = s.extrudedHeight;
    }
}

export interface ExtrusionApplyOptions {
    skipAlreadyExtruded?: boolean;
    /** 是否写入 RELATIVE_TO_GROUND / CLAMP_TO_GROUND；无真实地形时传 false 走纯静态 GPU 合批 */
    useGroundReference?: boolean;
}

/**
 * 按指定属性字段批量拉伸/还原数据源中的面要素。
 * - `field === ''`：取消拉伸并恢复贴地。
 * - `field !== ''`：合法正高度拉伸至该高度；无合法值的面回落贴地。
 * 调用方若要「失败时保持原状」，必须先用 `countExtrudablePolygons` 只读探测。
 * @returns 被拉伸的要素数量
 */
export function applyVectorExtrusionField(
    dataSource: any,
    Cesium: any,
    field: string,
    options: ExtrusionApplyOptions = {},
): number {
    const entityCollection = dataSource?.entities;
    const entities = entityCollection?.values;
    if (!Array.isArray(entities) || !Cesium?.HeightReference) return 0;

    const normalizedField = String(field || '').trim();
    const useGroundRef = options.useGroundReference !== false;
    const time = Cesium?.JulianDate?.now?.();
    const consts = makeExtrusionConstants(Cesium, useGroundRef);
    let extrudedCount = 0;

    entityCollection.suspendEvents?.();
    try {
        for (let i = 0; i < entities.length; i += 1) {
            if (applyOnePolygonExtrusion(entities[i], normalizedField, time, consts, { skipAlreadyExtruded: options.skipAlreadyExtruded, useGroundRef })) {
                extrudedCount += 1;
            }
        }
    } finally {
        entityCollection.resumeEvents?.();
    }

    return extrudedCount;
}

/**
 * 分片异步拉伸/还原面要素（支持实时进度与 AbortSignal 取消回滚）。
 * 取消时按轻量快照逆序恢复已修改面要素，避免图层停留在半拉伸状态。
 */
export async function applyVectorExtrusionFieldAsync(
    dataSource: any,
    Cesium: any,
    field: string,
    options: ExtrusionApplyOptions & {
        chunkSize?: number;
        signal?: AbortSignal;
        onProgress?: (done: number, total: number) => void;
    } = {},
): Promise<{ count: number; cancelled: boolean }> {
    const entityCollection = dataSource?.entities;
    const entities = entityCollection?.values;
    if (!Array.isArray(entities) || !Cesium?.HeightReference) return { count: 0, cancelled: false };

    const normalizedField = String(field || '').trim();
    const useGroundRef = options.useGroundReference !== false;
    const chunkSize = Math.max(50, Number(options.chunkSize) || 400);
    const total = entities.length;
    const time = Cesium?.JulianDate?.now?.();
    const consts = makeExtrusionConstants(Cesium, useGroundRef);
    const snapshots: PolygonPlacementSnapshot[] = [];
    let extrudedCount = 0;

    for (let start = 0; start < total; start += chunkSize) {
        if (options.signal?.aborted) {
            entityCollection.suspendEvents?.();
            try { rollbackPolygonSnapshots(snapshots); } finally { entityCollection.resumeEvents?.(); }
            return { count: 0, cancelled: true };
        }
        const end = Math.min(total, start + chunkSize);
        entityCollection.suspendEvents?.();
        try {
            for (let i = start; i < end; i += 1) {
                if (applyOnePolygonExtrusion(entities[i], normalizedField, time, consts, { skipAlreadyExtruded: options.skipAlreadyExtruded, useGroundRef }, snapshots)) {
                    extrudedCount += 1;
                }
            }
        } finally {
            entityCollection.resumeEvents?.();
        }
        options.onProgress?.(end, total);
        if (end < total) await yieldSlice();
    }

    return { count: extrudedCount, cancelled: false };
}
