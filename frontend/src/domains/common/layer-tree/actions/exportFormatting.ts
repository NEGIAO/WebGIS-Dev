/**
 * 导出格式化工具集（CSV / TXT / GeoJSON / KML 共用）
 *
 * 从 `layerExportService.ts` 拆出：这些函数只做「几何顶点展开 / 文本格式化 / 下载」，
 * 与图层查找、格式分支无关，独立后原服务文件降到 300 行以内，便于单测与复用。
 */

import { fromCircle } from 'ol/geom/Polygon';
import GeometryCollection from 'ol/geom/GeometryCollection';

/** 单个导出顶点（CSV / TXT 折点行的最小单元） */
export interface ExportVertex {
    lon: number;
    lat: number;
    geometryType: string;
    partIndex: number;
    ringIndex: number;
    vertexIndex: number;
}
/**
 * 递归收集 WGS84 几何体的所有顶点
 * 支持 Point/MultiPoint/LineString/MultiLineString/Polygon/MultiPolygon/GeometryCollection
 */
export function collectVerticesFromLonLatGeometry(geometry: any) {
    const type = String(geometry?.getType?.() || 'Unknown');
    const vertices: any[] = [];

    const pushVertex = (
        coord: any,
        { partIndex = 1, ringIndex = 0, vertexIndex = 1 }: { partIndex?: number; ringIndex?: number; vertexIndex?: number } = {},
    ) => {
        if (!Array.isArray(coord) || coord.length < 2) return;
        const lon = Number(coord[0]);
        const lat = Number(coord[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;

        vertices.push({
            lon: Number(lon.toFixed(6)),
            lat: Number(lat.toFixed(6)),
            geometryType: type,
            partIndex,
            ringIndex,
            vertexIndex,
        });
    };

    if (type === 'Point') {
        pushVertex(geometry.getCoordinates?.(), { partIndex: 1, ringIndex: 0, vertexIndex: 1 });
        return vertices;
    }

    if (type === 'MultiPoint') {
        const coords = geometry.getCoordinates?.() || [];
        coords.forEach((coord: any, idx: number) => {
            pushVertex(coord, { partIndex: idx + 1, ringIndex: 0, vertexIndex: 1 });
        });
        return vertices;
    }

    if (type === 'LineString') {
        const coords = geometry.getCoordinates?.() || [];
        coords.forEach((coord: any, idx: number) => {
            pushVertex(coord, { partIndex: 1, ringIndex: 0, vertexIndex: idx + 1 });
        });
        return vertices;
    }

    if (type === 'MultiLineString') {
        const lines = geometry.getCoordinates?.() || [];
        lines.forEach((lineCoords: any, lineIdx: number) => {
            (lineCoords || []).forEach((coord: any, coordIdx: number) => {
                pushVertex(coord, {
                    partIndex: lineIdx + 1,
                    ringIndex: 0,
                    vertexIndex: coordIdx + 1,
                });
            });
        });
        return vertices;
    }

    if (type === 'Polygon') {
        const rings = geometry.getCoordinates?.() || [];
        rings.forEach((ringCoords: any, ringIdx: number) => {
            (ringCoords || []).forEach((coord: any, coordIdx: number) => {
                pushVertex(coord, {
                    partIndex: 1,
                    ringIndex: ringIdx + 1,
                    vertexIndex: coordIdx + 1,
                });
            });
        });
        return vertices;
    }

    if (type === 'MultiPolygon') {
        const polygons = geometry.getCoordinates?.() || [];
        polygons.forEach((polygonCoords: any, polygonIdx: number) => {
            (polygonCoords || []).forEach((ringCoords: any, ringIdx: number) => {
                (ringCoords || []).forEach((coord: any, coordIdx: number) => {
                    pushVertex(coord, {
                        partIndex: polygonIdx + 1,
                        ringIndex: ringIdx + 1,
                        vertexIndex: coordIdx + 1,
                    });
                });
            });
        });
        return vertices;
    }

    if (type === 'GeometryCollection') {
        const geometries = geometry.getGeometriesArray?.() || [];
        let partCursor = 1;
        geometries.forEach((subGeometry: any) => {
            const subVertices = collectVerticesFromLonLatGeometry(subGeometry);
            if (!subVertices.length) {
                partCursor += 1;
                return;
            }
            const maxPartIndex = Math.max(...subVertices.map((v) => Number(v.partIndex) || 1));
            subVertices.forEach((v) => {
                vertices.push({
                    ...v,
                    partIndex: Number(v.partIndex) + partCursor - 1,
                });
            });
            partCursor += Math.max(1, maxPartIndex);
        });
        return vertices;
    }

    return vertices;
}

/**
 * 功能：把「不能直接序列化为 GeoJSON」的几何先归一成标准几何（递归处理 GeometryCollection）。
 * 参数：geometry —— OL 几何对象。
 * 返回：可继续参与投影转换的几何；无法处理时返回 null。
 * 核心逻辑：`ol.geom.Circle` 的 getType() 是 'Circle'、getCoordinates() 是 [x, y, radius]，
 *   直接导出会产出 `{"type":"Circle","coordinates":[x,y,r]}` —— GeoJSON 没有 Circle 类型，
 *   ArcGIS Pro 会判定为非法几何（用户定位图层就是这么建的，见 useUserLocation）。
 *   因此先在源投影下把圆离散成 64 边多边形，再做 3857→4326，否则在 4326 下缩放半径会把圆压成椭圆。
 *   递归是必要的：GeometryCollection 里嵌套的 Circle 也必须展开，否则会被当未知类型丢掉。
 */
export function normalizeExportGeometry(geometry: any): any | null {
    if (!geometry || typeof geometry.getType !== 'function') return null;

    const type = geometry.getType();
    if (type === 'Circle') {
        try {
            return fromCircle(geometry, 64);
        } catch {
            return null;
        }
    }

    if (type === 'GeometryCollection') {
        const children = (geometry.getGeometriesArray?.() || [])
            .map((subGeometry: any) => normalizeExportGeometry(subGeometry))
            .filter(Boolean);
        if (!children.length) return null;
        try {
            return new GeometryCollection(children);
        } catch {
            return null;
        }
    }

    return geometry;
}

/**
 * 为要素收集顶点（自动处理坐标系转换）
 */
export function collectFeatureVertices(feature: any): ExportVertex[] {
    const geometry = normalizeExportGeometry(feature?.getGeometry?.());
    if (!geometry || typeof geometry.clone !== 'function') return [];

    const lonLatGeometry = geometry.clone();
    lonLatGeometry.transform('EPSG:3857', 'EPSG:4326');
    return collectVerticesFromLonLatGeometry(lonLatGeometry);
}

/**
 * 将字节数转换为可读的文件大小格式（B/KB/MB/GB/TB）
 */
export function formatBytes(bytes: number | string): string {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(2)} KB`;
    if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(2)} MB`;
    if (size < 1024 * 1024 * 1024 * 1024) return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    return `${(size / (1024 * 1024 * 1024 * 1024)).toFixed(2)} TB`;
}

/**
 * 清理文件名中的非法字符
 */
export function sanitizeExportFileName(name: string): string {
    const base = String(name || 'layer').trim() || 'layer';
    return base.replace(/[\\/:*?"<>|]+/g, '_');
}

/**
 * 将值转换为 CSV 单元格格式（处理引号和逗号）
 */
export function toCsvCell(value: unknown): string {
    const text = String(value ?? '');
    return `"${text.replace(/"/g, '""')}"`;
}

/**
 * 触发文本文件下载并返回文件大小
 */
export function triggerTextDownload(fileName: string, content: string, mimeType?: string): number {
    const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    return blob.size;
}

/**
 * 取要素原始属性并剔除 OL geometry 对象（不可序列化，且导出几何已单列）。
 * @returns {object} 可 JSON 序列化的属性浅拷贝
 */
export function stripGeometryFromProperties(feature: any): Record<string, any> {
    const props = feature?.getProperties?.() || {};
    const { geometry: _dropped, ...attrs } = props;
    return attrs;
}

/**
 * CSV 的固定列（与 `parsers/tabularParser.ts` 的解析契约一致，导出→导入可直接回读）。
 * 外部工具（QGIS / ArcGIS / Excel）按 `lng` / `lat` 即能识别为经纬度列。
 */
export const FIXED_EXPORT_COLUMNS = ['id', 'lng', 'lat', 'name', 'geometry_type', 'part', 'ring', 'vertex'];

/** 固定列已覆盖的属性键，避免表头出现两列同名 */
const NAME_ALIAS_KEYS = new Set(['ID', 'name', 'Name', 'NAME', '名称']);

/**
 * 功能：收集图层内所有要素的业务属性键（按首次出现顺序）。
 * 参数：features —— OL 要素数组。
 * 返回：string[]，已剔除 geometry、名称别名与固定列重名键。
 * 核心逻辑：CSV/TXT 原实现只写 8 个固定列，`height_m` / `floors` 等业务属性全部丢失；
 *   这里取「全部要素属性键的并集」动态扩列，某要素缺少该键时该格留空。
 */
export function collectAttributeColumns(features: any[]): string[] {
    const seen = new Set();
    const columns: string[] = [];
    (Array.isArray(features) ? features : []).forEach((feature) => {
        const props = stripGeometryFromProperties(feature);
        Object.keys(props).forEach((key) => {
            if (key === 'geometry' || NAME_ALIAS_KEYS.has(key) || seen.has(key)) return;
            seen.add(key);
            columns.push(key);
        });
    });
    return columns;
}

/**
 * 功能：把属性值格式化为单元格文本。
 * 参数：value —— 任意属性值。
 * 返回：字符串；null/undefined 为空串，对象/数组走 JSON。
 * 说明：建筑属性里可能有对象（如原始键集合），直接 String() 会得到 [object Object]。
 */
export function formatAttributeValue(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
        try {
            return JSON.stringify(value);
        } catch {
            return '';
        }
    }
    return String(value);
}

/**
 * 获取要素的显示名称（用于导出）
 */
export function getFeatureNameForExport(feature: any, fallbackName?: string): string {
    const candidates: any[] = [
        feature?.get?.('名称'),
        feature?.get?.('name'),
        feature?.get?.('Name'),
        feature?.get?.('NAME'),
        fallbackName,
    ];
    const hit = candidates.find((item) => String(item || '').trim().length > 0);
    return String(hit || fallbackName || '未命名要素');
}

/* ------------------------------------------------------------------------ *
 * GeoJSON 序列化（严格 RFC 7946）
 *
 * 背景：原实现直接 `JSON.stringify` 几何的 getCoordinates() 结果，并额外写了根级
 * `metadata` 成员。QGIS / GDAL 对这两点都宽容，Esri 系解析器则明显更严，
 * 因此导出件在跨工具流转时容易踩坑。这里统一收敛到规范输出。
 * ------------------------------------------------------------------------ */

/**
 * GeoJSON 坐标保留位数。
 * 7 位小数 ≈ 1.1 cm，对 30m 级缓冲区完全够用。原实现把 16~17 位有效数字原样写出，
 * 既让文件体积翻倍，也只是把 IEEE754 浮点噪声当成精度。
 */
export const GEOJSON_COORD_DECIMALS = 7;

/** 把单个坐标点取整为 [lon, lat]；非法值返回 null */
function roundPosition(position: any, decimals: number): number[] | null {
    if (!Array.isArray(position) || position.length < 2) return null;
    const lon = Number(position[0]);
    const lat = Number(position[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    return [Number(lon.toFixed(decimals)), Number(lat.toFixed(decimals))];
}

/** 鞋带公式求有向面积（平面近似，仅用于判定绕向） */
function ringSignedArea(ring: number[][]): number {
    let area = 0;
    for (let i = 0; i < ring.length - 1; i += 1) {
        area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    return area / 2;
}

/**
 * 功能：把线性环规整成 RFC 7946 合法环。
 * 返回：已闭合、无相邻重复点、绕向符合右手定则的环；退化环返回 null。
 * 核心逻辑：§3.1.6 要求外环逆时针、内环顺时针。取整后既可能产生相邻重复点，
 *   也可能把环压成一条线，因此必须去重 + 判面积，不能只做 reverse。
 */
function normalizeGeoJsonRing(ring: any, exterior: boolean, decimals: number): number[][] | null {
    const positions: number[][] = [];
    (Array.isArray(ring) ? ring : []).forEach((position: any) => {
        const rounded = roundPosition(position, decimals);
        if (!rounded) return;
        const last = positions[positions.length - 1];
        if (last && last[0] === rounded[0] && last[1] === rounded[1]) return;
        positions.push(rounded);
    });

    if (positions.length < 3) return null;

    const first = positions[0];
    const last = positions[positions.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
        positions.push([first[0], first[1]]);
    }
    if (positions.length < 4) return null;

    const area = ringSignedArea(positions);
    if (area === 0) return null;
    const isCounterClockwise = area > 0;
    if (isCounterClockwise !== exterior) positions.reverse();
    return positions;
}

/** 规整多边形的环数组：外环必需，内环非法则丢弃（不因此废掉整个面） */
function normalizePolygonRings(rings: any, decimals: number): number[][][] | null {
    const list = Array.isArray(rings) ? rings : [];
    const exterior = normalizeGeoJsonRing(list[0], true, decimals);
    if (!exterior) return null;
    const holes = list
        .slice(1)
        .map((ring: any) => normalizeGeoJsonRing(ring, false, decimals))
        .filter((ring: number[][] | null): ring is number[][] => ring !== null);
    return [exterior, ...holes];
}

/**
 * 功能：把「已是经纬度」的 OL 几何序列化为 GeoJSON Geometry 对象。
 * 返回：合法 GeoJSON Geometry；不支持的类型返回 null。
 * 说明：调用方必须跳过 null，不能兜底成 `{type:'Point', coordinates:[]}` —— 那是非法几何。
 */
export function serializeLonLatGeometry(
    geometry: any,
    decimals = GEOJSON_COORD_DECIMALS,
): any | null {
    const type = String(geometry?.getType?.() || '');

    if (type === 'Point') {
        const position = roundPosition(geometry.getCoordinates(), decimals);
        return position ? { type: 'Point', coordinates: position } : null;
    }

    if (type === 'MultiPoint') {
        const coordinates = (geometry.getCoordinates() || [])
            .map((position: any) => roundPosition(position, decimals))
            .filter(Boolean);
        return coordinates.length ? { type: 'MultiPoint', coordinates } : null;
    }

    if (type === 'LineString') {
        const coordinates = (geometry.getCoordinates() || [])
            .map((position: any) => roundPosition(position, decimals))
            .filter(Boolean);
        return coordinates.length >= 2 ? { type: 'LineString', coordinates } : null;
    }

    if (type === 'MultiLineString') {
        const coordinates = (geometry.getCoordinates() || [])
            .map((line: any) =>
                (line || []).map((position: any) => roundPosition(position, decimals)).filter(Boolean),
            )
            .filter((line: any[]) => line.length >= 2);
        return coordinates.length ? { type: 'MultiLineString', coordinates } : null;
    }

    if (type === 'Polygon') {
        const coordinates = normalizePolygonRings(geometry.getCoordinates(), decimals);
        return coordinates ? { type: 'Polygon', coordinates } : null;
    }

    if (type === 'MultiPolygon') {
        const coordinates = (geometry.getCoordinates() || [])
            .map((polygon: any) => normalizePolygonRings(polygon, decimals))
            .filter(Boolean);
        return coordinates.length ? { type: 'MultiPolygon', coordinates } : null;
    }

    if (type === 'GeometryCollection') {
        // GeometryCollection 用 `geometries`，不是 `coordinates`
        const geometries = (geometry.getGeometriesArray?.() || [])
            .map((subGeometry: any) => serializeLonLatGeometry(subGeometry, decimals))
            .filter(Boolean);
        return geometries.length ? { type: 'GeometryCollection', geometries } : null;
    }

    return null;
}

/**
 * 功能：把 OL 几何转成可直接写进 FeatureCollection 的 GeoJSON Geometry。
 * 参数：geometry —— 源投影下的 OL 几何；
 *      featureProjection / dataProjection —— 源 / 目标投影，缺省 3857 → 4326；
 *      decimals —— 坐标保留位数。
 * 返回：合法 GeoJSON Geometry，或 null（调用方应跳过该要素）。
 */
export function toGeoJsonGeometry(
    geometry: any,
    {
        featureProjection = 'EPSG:3857',
        dataProjection = 'EPSG:4326',
        decimals = GEOJSON_COORD_DECIMALS,
    }: { featureProjection?: string; dataProjection?: string; decimals?: number } = {},
): any | null {
    const source = normalizeExportGeometry(geometry);
    if (!source || typeof source.clone !== 'function') return null;

    const lonLat = source.clone();
    if (featureProjection && dataProjection && featureProjection !== dataProjection) {
        lonLat.transform(featureProjection, dataProjection);
    }
    return serializeLonLatGeometry(lonLat, decimals);
}
