/**
 * 功能名称：几何量算（面积 / 长度 / 顶点数）
 * 日    期：2026/12/01
 *
 * 职责：把 WGS-84 GeoJSON 几何换算为面积、周长、长度与顶点数，并定义写入属性表的
 *       字段名常量（唯一真相源）。本文件属 common 域，禁止 import ol / cesium ——
 *       保证 2D / 3D 复用同一套算法与口径。
 *
 * 算法口径：球面多边形面积（Chamberlain–Duquette 球面盈余，与 ol/sphere.getArea 同源）
 *           + Haversine 距离累加；地球平均半径取 6371008.8 m，与 OL 默认椭球一致，
 *           保证与既有量算结果可比。
 */

/** 地球平均半径（米），与 OL 默认椭球口径一致 */
const EARTH_RADIUS_M = 6371008.8;

const DEG_TO_RAD = Math.PI / 180;
/** 1 亩 = 666.666… m² */
const M2_PER_MU = 2000 / 3;
const M2_PER_KM2 = 1e6;
const M_PER_KM = 1000;

/**
 * 属性表字段名（唯一真相源）
 *
 * 写入方（量算）与展示方（属性表 / 识别面板 / 导出）都从这里取，
 * 禁止在调用方手写同名字面量，避免改名后出现「两列同义字段」。
 */
export const GEOMETRY_FIELDS = Object.freeze({
    AREA_M2: '面积(平方米)',
    AREA_MU: '面积(亩)',
    AREA_KM2: '面积(平方千米)',
    PERIMETER_M: '周长(米)',
    LENGTH_M: '长度(米)',
    LENGTH_KM: '长度(千米)',
    VERTEX_COUNT: '顶点数',
});

/** 经纬度位置（WGS-84，[经度, 纬度]） */
type Position = [number, number];

/** 单个几何的量算结果 */
export interface GeometryMeasurement {
    /** 原始 GeoJSON 几何类型 */
    geometryType: string;
    /** 面积（平方米）；无面积语义时为 0 */
    areaM2: number;
    /** 周长（米）；仅面要素有值 */
    perimeterM: number;
    /** 长度（米）；仅线要素有值 */
    lengthM: number;
    /** 顶点数 */
    vertexCount: number;
}

/** 量算累加器 */
interface MeasurementAccumulator {
    areaM2: number;
    perimeterM: number;
    lengthM: number;
    vertexCount: number;
}

/**
 * 解析单个坐标
 * @param raw GeoJSON 坐标数组
 * @returns 有效的经纬度；非法返回 null
 */
function toPosition(raw: any): Position | null {
    if (!Array.isArray(raw) || raw.length < 2) return null;
    const lng = Number(raw[0]);
    const lat = Number(raw[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return [lng, lat];
}

/**
 * 解析坐标串为位置数组
 * @param raw GeoJSON 坐标串
 * @returns 有效位置数组（已剔除非法坐标）
 */
function parsePositions(raw: any): Position[] {
    if (!Array.isArray(raw)) return [];
    const positions: Position[] = [];
    raw.forEach((item) => {
        const position = toPosition(item);
        if (position) positions.push(position);
    });
    return positions;
}

/**
 * 球面环面积（绝对值）
 * @param positions 环的顶点序列（首尾可重复，重复点不参与额外计算）
 * @returns 面积（平方米）；顶点不足 3 个返回 0
 */
function sphericalRingArea(positions: Position[]): number {
    if (positions.length < 3) return 0;
    let total = 0;
    for (let index = 0; index < positions.length; index += 1) {
        const [lng1, lat1] = positions[index];
        const [lng2, lat2] = positions[(index + 1) % positions.length];
        total +=
            (lng2 - lng1) *
            DEG_TO_RAD *
            (2 + Math.sin(lat1 * DEG_TO_RAD) + Math.sin(lat2 * DEG_TO_RAD));
    }
    return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/**
 * Haversine 距离
 * @param from 起点
 * @param to 终点
 * @returns 距离（米）
 */
function haversine(from: Position, to: Position): number {
    const [lng1, lat1] = from;
    const [lng2, lat2] = to;
    const deltaLat = (lat2 - lat1) * DEG_TO_RAD;
    const deltaLng = (lng2 - lng1) * DEG_TO_RAD;
    const sinLat = Math.sin(deltaLat / 2);
    const sinLng = Math.sin(deltaLng / 2);
    const a =
        sinLat * sinLat +
        Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * sinLng * sinLng;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * 路径长度（首尾**不**闭合）
 * @param positions 顶点序列
 * @returns 长度（米）
 */
function pathLength(positions: Position[]): number {
    if (positions.length < 2) return 0;
    let total = 0;
    for (let index = 1; index < positions.length; index += 1) {
        total += haversine(positions[index - 1], positions[index]);
    }
    return total;
}

/**
 * 环周长（首尾**闭合**，末点回到首点）
 * @param positions 环的顶点序列
 * @returns 周长（米）
 */
function ringPerimeter(positions: Position[]): number {
    if (positions.length < 2) return 0;
    let total = 0;
    for (let index = 0; index < positions.length; index += 1) {
        total += haversine(positions[index], positions[(index + 1) % positions.length]);
    }
    return total;
}

/**
 * 递归累加几何量
 * @param geometry GeoJSON 几何对象
 * @param acc 累加器
 */
function accumulate(geometry: any, acc: MeasurementAccumulator): void {
    if (!geometry || typeof geometry !== 'object') return;
    const type = String(geometry.type || '');
    const coordinates = geometry.coordinates;

    if (type === 'GeometryCollection') {
        const geometries = Array.isArray(geometry.geometries) ? geometry.geometries : [];
        geometries.forEach((item: any) => accumulate(item, acc));
        return;
    }

    if (type === 'Polygon') {
        const rings = Array.isArray(coordinates) ? coordinates : [];
        rings.forEach((ring: any, index: number) => {
            const positions = parsePositions(ring);
            // 首环为外环，其余为洞：洞从总面积中扣除
            const area = sphericalRingArea(positions);
            acc.areaM2 += index === 0 ? area : -area;
            acc.perimeterM += ringPerimeter(positions);
            acc.vertexCount += positions.length;
        });
        return;
    }

    if (type === 'MultiPolygon') {
        const polygons = Array.isArray(coordinates) ? coordinates : [];
        polygons.forEach((polygon: any) => accumulate({ type: 'Polygon', coordinates: polygon }, acc));
        return;
    }

    if (type === 'LineString') {
        const positions = parsePositions(coordinates);
        acc.lengthM += pathLength(positions);
        acc.vertexCount += positions.length;
        return;
    }

    if (type === 'MultiLineString') {
        const lines = Array.isArray(coordinates) ? coordinates : [];
        lines.forEach((line: any) => accumulate({ type: 'LineString', coordinates: line }, acc));
        return;
    }

    if (type === 'Point') {
        if (toPosition(coordinates)) acc.vertexCount += 1;
        return;
    }

    if (type === 'MultiPoint') {
        const points = Array.isArray(coordinates) ? coordinates : [];
        points.forEach((point: any) => {
            if (toPosition(point)) acc.vertexCount += 1;
        });
    }
}

/**
 * 量算单个 GeoJSON 几何
 * @param geometry GeoJSON 几何对象
 * @returns 量算结果；几何缺失或类型不受支持时返回 null
 */
export function measureGeometry(geometry: any): GeometryMeasurement | null {
    if (!geometry || typeof geometry !== 'object') return null;
    const geometryType = String(geometry.type || '');
    if (!geometryType) return null;

    const acc: MeasurementAccumulator = {
        areaM2: 0,
        perimeterM: 0,
        lengthM: 0,
        vertexCount: 0,
    };
    accumulate(geometry, acc);

    // 退化几何（自相交、零面积）可能算出负面积：钳到 0，避免属性表出现负数面积
    return {
        geometryType,
        areaM2: Math.max(0, acc.areaM2),
        perimeterM: Math.max(0, acc.perimeterM),
        lengthM: Math.max(0, acc.lengthM),
        vertexCount: acc.vertexCount,
    };
}

/** 数值四舍五入（保留固定小数位，避免浮点长尾污染属性表与导出） */
function round(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

/**
 * 按几何类型装配属性字段
 *
 * 只写**适用**字段：面写面积组 + 周长，线写长度组，两者都写顶点数。
 * 避免整列空白（例如线图层里出现一列空的「面积(平方米)」）。
 * @param measurement 量算结果
 * @returns 待合并进 feature.properties 的字段
 */
export function buildGeometryProperties(measurement: GeometryMeasurement): Record<string, number> {
    const properties: Record<string, number> = {};
    if (!measurement) return properties;

    const { areaM2, perimeterM, lengthM, vertexCount } = measurement;

    if (areaM2 > 0) {
        properties[GEOMETRY_FIELDS.AREA_M2] = round(areaM2, 2);
        properties[GEOMETRY_FIELDS.AREA_MU] = round(areaM2 / M2_PER_MU, 4);
        properties[GEOMETRY_FIELDS.AREA_KM2] = round(areaM2 / M2_PER_KM2, 6);
        properties[GEOMETRY_FIELDS.PERIMETER_M] = round(perimeterM, 2);
    }

    if (lengthM > 0) {
        properties[GEOMETRY_FIELDS.LENGTH_M] = round(lengthM, 2);
        properties[GEOMETRY_FIELDS.LENGTH_KM] = round(lengthM / M_PER_KM, 4);
    }

    if (vertexCount > 0) {
        properties[GEOMETRY_FIELDS.VERTEX_COUNT] = vertexCount;
    }

    return properties;
}

/**
 * 面积的人类可读文案（用于提示条，不写入属性）
 * @param areaM2 面积（平方米）
 * @returns 形如 `3.4200 km²` / `1250.00 m²`
 */
export function formatArea(areaM2: number): string {
    if (!Number.isFinite(areaM2) || areaM2 <= 0) return '—';
    if (areaM2 >= M2_PER_KM2) return `${(areaM2 / M2_PER_KM2).toFixed(4)} km²`;
    return `${areaM2.toFixed(2)} m²`;
}

/**
 * 长度的人类可读文案（用于提示条，不写入属性）
 * @param lengthM 长度（米）
 * @returns 形如 `12.5000 km` / `860.00 m`
 */
export function formatLength(lengthM: number): string {
    if (!Number.isFinite(lengthM) || lengthM <= 0) return '—';
    if (lengthM >= M_PER_KM) return `${(lengthM / M_PER_KM).toFixed(4)} km`;
    return `${lengthM.toFixed(2)} m`;
}
