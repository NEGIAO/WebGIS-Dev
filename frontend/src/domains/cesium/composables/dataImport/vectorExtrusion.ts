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

/**
 * 按指定属性字段批量拉伸/还原数据源中的面要素。
 * - `field === ''`：取消拉伸并恢复贴地。
 * - `field !== ''`：合法正高度按 `RELATIVE_TO_GROUND` 从 0 拉伸至该高度；无合法值的面回落贴地。
 *
 * ⚠️ 写入是**不可回滚**的：`field !== ''` 时无有效值的面会被回落贴地。
 * 调用方若要「失败时保持原状」，必须先用 `countExtrudablePolygons` 只读探测。
 * @returns 被拉伸的要素数量
 */
export function applyVectorExtrusionField(
    dataSource: any,
    Cesium: any,
    field: string,
    options: { skipAlreadyExtruded?: boolean } = {},
): number {
    const entityCollection = dataSource?.entities;
    const entities = entityCollection?.values;
    if (!Array.isArray(entities) || !Cesium?.HeightReference) return 0;

    const normalizedField = String(field || '').trim();
    const time = Cesium?.JulianDate?.now?.();
    let extrudedCount = 0;

    entityCollection.suspendEvents?.();
    try {
        for (const entity of entities) {
            const polygon = entity?.polygon;
            if (!polygon) continue;

            if (options.skipAlreadyExtruded) {
                if (polygon.extrudedHeight !== undefined && polygon.extrudedHeight !== null) continue;
            }

            if (!normalizedField) {
                polygon.extrudedHeight = undefined;
                polygon.height = undefined;
                polygon.perPositionHeight = false;
                polygon.heightReference = Cesium.HeightReference.CLAMP_TO_GROUND;
                polygon.extrudedHeightReference = undefined;
                continue;
            }

            const heightMeters = toValidHeightMeters(readPropertyValue(entity.properties, normalizedField, time));
            if (heightMeters !== null) {
                // 先写高度参考再写高度值：让首个几何属性变化更接近 terrainReference 稳态。
                // 注意 polygon.definitionChanged 不受 suspendEvents 抑制，批量写入期间
                // 调用方应挂起派生轮廓同步（setPolygonOutlineSyncSuspended），结束后统一重编译一次。
                polygon.heightReference = Cesium.HeightReference.RELATIVE_TO_GROUND;
                polygon.extrudedHeightReference = Cesium.HeightReference.RELATIVE_TO_GROUND;
                polygon.perPositionHeight = false;
                polygon.height = 0;
                polygon.extrudedHeight = heightMeters;
                extrudedCount += 1;
            } else if (!options.skipAlreadyExtruded) {
                polygon.extrudedHeight = undefined;
                polygon.height = undefined;
                polygon.perPositionHeight = false;
                polygon.heightReference = Cesium.HeightReference.CLAMP_TO_GROUND;
                polygon.extrudedHeightReference = undefined;
            }
        }
    } finally {
        entityCollection.resumeEvents?.();
    }

    return extrudedCount;
}
