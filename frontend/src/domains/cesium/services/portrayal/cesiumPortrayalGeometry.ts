/** 三维标签锚点与面环提取；不改变业务几何或地形策略。 */
import type * as Cesium from 'cesium';

type Coordinate = [number, number];
type AreaGraphics = Pick<Cesium.PolygonGraphics, 'height' | 'extrudedHeight' | 'heightReference' | 'extrudedHeightReference'> & { perPositionHeight?: Cesium.Property };

/** 以首顶点展开经度，避免跨日期变更线的多边形被当作跨全球。 */
function unwrap(longitude: number, origin: number): number {
    let value = longitude;
    while (value - origin > Math.PI) value -= Math.PI * 2;
    while (value - origin < -Math.PI) value += Math.PI * 2;
    return value;
}

/** 射线法判断点是否处于环内；用于拒绝孔洞内和面外候选。 */
function inside(point: Coordinate, ring: Coordinate[]): boolean {
    let result = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i]; const b = ring[j];
        if ((a[1] > point[1]) !== (b[1] > point[1]) &&
            point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
    }
    return result;
}

/** 扁平化外环、孔洞和嵌套岛；描边闭环共享同一业务 owner。 */
export function polygonRings(hierarchy: Cesium.PolygonHierarchy): Cesium.Cartesian3[][] {
    const output = [hierarchy.positions];
    for (const hole of hierarchy.holes || []) output.push(...polygonRings(hole));
    return output.filter((ring) => ring.length > 1);
}

/** 判断面图形当前是否处于有效三维拉伸态（存在非零拉伸高差）。 */
export function isPolygonExtruded(
    polygon: Pick<Cesium.PolygonGraphics, 'height' | 'extrudedHeight'>,
    time: Cesium.JulianDate,
): boolean {
    const rawExtruded = polygon.extrudedHeight?.getValue?.(time);
    if (typeof rawExtruded !== 'number' || !Number.isFinite(rawExtruded)) return false;
    const rawHeight = polygon.height?.getValue?.(time);
    const baseHeight = typeof rawHeight === 'number' && Number.isFinite(rawHeight) ? rawHeight : 0;
    return Math.abs(rawExtruded - baseHeight) > 0;
}

/** 统一求解常高面的顶部与高度参考；逐点高程面保持原顶点，不将 height 混入。 */
export function polygonTopSurface(C: typeof Cesium, polygon: AreaGraphics, time: Cesium.JulianDate) {
    const perPosition = polygon.perPositionHeight?.getValue(time) === true;
    const height = polygon.height?.getValue(time) as number | undefined;
    const extrusion = polygon.extrudedHeight?.getValue(time) as number | undefined;
    const heightRef = polygon.heightReference?.getValue(time) ?? C.HeightReference.NONE;
    const extrusionRef = polygon.extrudedHeightReference?.getValue(time) ?? C.HeightReference.NONE;
    const terrainReference = (!perPosition && height !== undefined && heightRef !== C.HeightReference.NONE)
        || (extrusion !== undefined && extrusionRef !== C.HeightReference.NONE);
    const ground = !perPosition && height === undefined && extrusion === undefined;
    const top = Math.max(Number.isFinite(height) ? height! : 0, Number.isFinite(extrusion) ? extrusion! : Number.NEGATIVE_INFINITY);
    const reference = perPosition ? C.HeightReference.NONE : ground ? C.HeightReference.CLAMP_TO_GROUND
        : extrusion !== undefined && extrusion > (height ?? 0) ? extrusionRef : heightRef;
    return { perPosition, top, reference, ground, terrainReference };
}

const RING_DEDUPE_ABSOLUTE_EPSILON = 1e-6;

/** 去重连续近重合顶点并按需补闭环（使用绝对米制容差，避免 ECEF 大数值误吞小多边形）。 */
function normalizeOutlineRing(
    C: typeof Cesium,
    ring: readonly Cesium.Cartesian3[],
    perPosition: boolean,
    ground: boolean,
    top: number,
): Cesium.Cartesian3[] {
    if (ring.length < 2) return [];
    const positions: Cesium.Cartesian3[] = [];
    for (let i = 0; i < ring.length; i += 1) {
        const raw = ring[i];
        if (!raw) continue;
        let nextPos: Cesium.Cartesian3;
        if (perPosition || ground) {
            nextPos = C.Cartesian3.clone(raw);
        } else {
            const cartographic = C.Cartographic.fromCartesian(raw);
            nextPos = cartographic
                ? C.Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude, top)
                : C.Cartesian3.clone(raw);
        }
        if (positions.length > 0 && C.Cartesian3.equalsEpsilon(nextPos, positions[positions.length - 1], 0, RING_DEDUPE_ABSOLUTE_EPSILON)) {
            continue;
        }
        positions.push(nextPos);
    }
    if (positions.length < 2) return [];
    if (!C.Cartesian3.equalsEpsilon(positions[0], positions[positions.length - 1], 0, RING_DEDUPE_ABSOLUTE_EPSILON)) {
        positions.push(C.Cartesian3.clone(positions[0]));
    }
    return positions.length >= 2 ? positions : [];
}

/** 一次性计算面的全部顶部闭环（外环与孔洞），跳过地形参考面与贴地面的经纬度往返。 */
export function polygonOutlineRings(C: typeof Cesium, polygon: Cesium.PolygonGraphics, time: Cesium.JulianDate): { rings: Cesium.Cartesian3[][]; ground: boolean; terrainReference: boolean } {
    const surface = polygonTopSurface(C, polygon, time);
    if (surface.terrainReference) return { rings: [], ground: surface.ground, terrainReference: true };
    const hierarchy = polygon.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
    if (!hierarchy) return { rings: [], ground: surface.ground, terrainReference: false };
    const rawRings = polygonRings(hierarchy);
    const rings: Cesium.Cartesian3[][] = [];
    for (let i = 0; i < rawRings.length; i += 1) {
        const normalized = normalizeOutlineRing(C, rawRings[i], surface.perPosition, surface.ground, surface.top);
        if (normalized.length >= 2) rings.push(normalized);
    }
    return { rings, ground: surface.ground, terrainReference: false };
}

/** 计算当前面的顶部闭环：常高面取较高端，逐点高程面保留原顶点；地形参考交由原生面处理。 */
export function polygonOutlineRing(C: typeof Cesium, polygon: Cesium.PolygonGraphics, time: Cesium.JulianDate, ringIndex: number): { positions: Cesium.Cartesian3[]; ground: boolean; terrainReference: boolean } {
    const surface = polygonTopSurface(C, polygon, time);
    if (surface.terrainReference) return { positions: [], ground: surface.ground, terrainReference: true };
    const hierarchy = polygon.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
    const ring = hierarchy && polygonRings(hierarchy)[ringIndex];
    if (!ring?.length) return { positions: [], ground: surface.ground, terrainReference: false };
    const positions = normalizeOutlineRing(C, ring, surface.perPosition, surface.ground, surface.top);
    return { positions, ground: surface.ground, terrainReference: false };
}

/** 在水平扫描线上选位于实体面内的最宽区间中点，避免凹面及孔洞的质心错误。 */
export function polygonLabelAnchor(C: typeof Cesium, hierarchy: Cesium.PolygonHierarchy): Cesium.Cartesian3 | undefined {
    if (!hierarchy.positions.length) return undefined;
    const first = C.Cartographic.fromCartesian(hierarchy.positions[0]);
    if (!first) return hierarchy.positions[0];
    const toCoordinateRing = (positions: readonly Cesium.Cartesian3[]): Coordinate[] => {
        const out: Coordinate[] = [];
        for (let i = 0; i < positions.length; i++) {
            const p = C.Cartographic.fromCartesian(positions[i]);
            if (p) out.push([unwrap(p.longitude, first.longitude), p.latitude]);
        }
        return out;
    };
    interface RingNode { ring: Coordinate[]; holes: RingNode[] }
    const buildNodeTree = (node: Cesium.PolygonHierarchy): RingNode => ({
        ring: toCoordinateRing(node.positions),
        holes: (node.holes || []).map(buildNodeTree),
    });
    const tree = buildNodeTree(hierarchy);
    const rings: Coordinate[][] = [];
    const flattenTree = (node: RingNode): void => {
        rings.push(node.ring);
        for (const hole of node.holes) flattenTree(hole);
    };
    flattenTree(tree);
    const outer = rings[0];
    if (!outer.length) return hierarchy.positions[0];
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < outer.length; i++) {
        const y = outer[i][1];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    let best: Coordinate | undefined; let bestWidth = -1;
    const inTree = (point: Coordinate, node: RingNode): boolean => {
        if (!inside(point, node.ring)) return false;
        return !node.holes.some((hole) => inTree(point, hole));
    };
    for (let row = 1; row <= 17; row++) {
        const y = minY + (maxY - minY) * row / 18;
        const crossings: number[] = [];
        for (const ring of rings) {
            for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                const a = ring[i]; const b = ring[j];
                if ((a[1] > y) !== (b[1] > y)) crossings.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
            }
        }
        crossings.sort((a, b) => a - b);
        for (let i = 0; i + 1 < crossings.length; i++) {
            const width = crossings[i + 1] - crossings[i];
            const candidate: Coordinate = [(crossings[i + 1] + crossings[i]) / 2, y];
            if (width > bestWidth && inTree(candidate, tree)) { best = candidate; bestWidth = width; }
        }
    }
    return best ? C.Cartesian3.fromRadians(best[0], best[1], first.height) : hierarchy.positions[0];
}

/** 沿实际三维折线长度取中点，既保留高程，又避免顶点平均落在线外。 */
export function lineLabelAnchor(C: typeof Cesium, positions: Cesium.Cartesian3[]): Cesium.Cartesian3 | undefined {
    if (positions.length < 2) return positions[0];
    let total = 0;
    for (let i = 1; i < positions.length; i++) total += C.Cartesian3.distance(positions[i - 1], positions[i]);
    let traversed = 0;
    for (let i = 1; i < positions.length; i++) {
        const segment = C.Cartesian3.distance(positions[i - 1], positions[i]);
        if (traversed + segment >= total / 2) return C.Cartesian3.lerp(positions[i - 1], positions[i], segment ? (total / 2 - traversed) / segment : 0, new C.Cartesian3());
        traversed += segment;
    }
    return positions[0];
}

/** 按数据源原生属性求标签锚点，动态几何继续按当前时间求值。 */
export function entityLabelAnchor(C: typeof Cesium, entity: Cesium.Entity, time: Cesium.JulianDate, geometryOnly = false): Cesium.Cartesian3 | undefined {
    if (!geometryOnly && entity.position) return entity.position.getValue(time);
    const hierarchy = entity.polygon?.hierarchy?.getValue(time) as Cesium.PolygonHierarchy | undefined;
    if (hierarchy && entity.polygon) {
        const anchor = polygonLabelAnchor(C, hierarchy);
        if (!anchor) return undefined;
        const surface = polygonTopSurface(C, entity.polygon, time);
        if (surface.perPosition) return anchor;
        const cartographic = C.Cartographic.fromCartesian(anchor);
        return cartographic ? C.Cartesian3.fromRadians(cartographic.longitude, cartographic.latitude,
            surface.ground || surface.reference === C.HeightReference.CLAMP_TO_GROUND ? 0 : surface.top) : anchor;
    }
    const rectangle = entity.rectangle?.coordinates?.getValue(time) as Cesium.Rectangle | undefined;
    if (rectangle && entity.rectangle) {
        const center = C.Rectangle.center(rectangle);
        const surface = polygonTopSurface(C, entity.rectangle, time);
        return C.Cartesian3.fromRadians(center.longitude, center.latitude,
            surface.ground || surface.reference === C.HeightReference.CLAMP_TO_GROUND ? 0 : surface.top);
    }
    const positions = entity.polyline?.positions?.getValue(time) as Cesium.Cartesian3[] | undefined;
    if (positions) return lineLabelAnchor(C, positions);
    return undefined;
}
