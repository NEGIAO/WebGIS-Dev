import { translate as t } from '@common/app/useLocale';

import { LocalPoint, calculatePolylineLength, countTurns, cross, distance, dot, flattenRoutePoints, isPointInsidePolygon, subtract } from './geometry';
import { ScanInterval, createScanRows, orderScanIntervals } from './scan';
import { EPSILON, MIN_TURN_PENALTY, PlanarRouteOptions, PlanarRoutePlan, PlanarRouteSegment } from '../wayLineCalc';


/**
 * 生成指定方向的扫描行，并比较四种往返起始方式。
 */
export function calculatePlanForAngle(options: PlanarRouteOptions, angle: number): PlanarRoutePlan | null {
	const rowsResult = createScanRows(options.polygon, angle, options.maximumLineSpacing);
	if (rowsResult.rows.length === 0) {
		return null;
	}

	let bestPlan: PlanarRoutePlan | null = null;
	const rowDirections = [false, true];
	const initialDirections = [false, true];

	for (let rowIndex = 0; rowIndex < rowDirections.length; rowIndex++) {
		for (let directionIndex = 0; directionIndex < initialDirections.length; directionIndex++) {
			const orderedIntervals = orderScanIntervals(rowsResult.rows, rowDirections[rowIndex], initialDirections[directionIndex]);
			const plan = assembleRoute(options, orderedIntervals, angle, rowsResult.lineSpacing);
			if (!bestPlan || plan.score < bestPlan.score) {
				bestPlan = plan;
			}
		}
	}

	return bestPlan;
}


/**
 * 使用测区内最短路径连接扫描区间，并计算方向评分。
 */
export function assembleRoute(options: PlanarRouteOptions, intervals: ScanInterval[], angle: number, lineSpacing: number): PlanarRoutePlan {
	const segments: PlanarRouteSegment[] = [];
	let scanLength = 0;
	let transitLength = 0;
	let previousEnd: LocalPoint | null = null;
	let previousCaptureGroupId: number | undefined;

	for (let index = 0; index < intervals.length; index++) {
		const interval = intervals[index];
		if (previousEnd) {
			const transitPoints = findShortestPathInsidePolygon(previousEnd, interval.start, options.polygon);
			const length = calculatePolylineLength(transitPoints);
			if (length > EPSILON) {
				const captureGroupId = previousCaptureGroupId === interval.captureGroupId ? interval.captureGroupId : undefined;
				segments.push({ type: 'transit', points: transitPoints, captureGroupId });
				transitLength += length;
			}
		}

		const scanPoints = [interval.start, interval.end];
		segments.push({ type: 'scan', points: scanPoints, captureGroupId: interval.captureGroupId });
		scanLength += distance(interval.start, interval.end);
		previousEnd = interval.end;
		previousCaptureGroupId = interval.captureGroupId;
	}

	const routePoints = flattenRoutePoints(segments);
	const turnCount = countTurns(routePoints);
	const firstPoint = routePoints[0];
	const entryDistance = options.takeoffPoint && firstPoint ? distance(options.takeoffPoint, firstPoint) : 0;
	const totalLength = scanLength + transitLength;
	const turnPenalty = Math.max(lineSpacing, MIN_TURN_PENALTY);
	const score = totalLength + entryDistance + turnCount * turnPenalty;

	return {
		angle,
		lineSpacing,
		scanLength,
		transitLength,
		totalLength,
		turnCount,
		entryDistance,
		score,
		segments,
	};
}


interface CachedPolygonVisibility {
	len: number;
	sig: number;
	segmentCache: Map<string, boolean>;
	vertexGraph: number[][];
}

const _polygonVisCache = new WeakMap<LocalPoint[], CachedPolygonVisibility>();

function getPolygonSignature(polygon: LocalPoint[]): number {
	let h = polygon.length;
	for (let i = 0; i < polygon.length; i++) {
		h = (h * 31 + polygon[i].x * 13 + polygon[i].y * 17) | 0;
	}
	return h;
}

function getPolygonVisCache(polygon: LocalPoint[]): CachedPolygonVisibility {
	const len = polygon.length;
	const sig = getPolygonSignature(polygon);
	let cached = _polygonVisCache.get(polygon);
	if (!cached || cached.len !== len || cached.sig !== sig) {
		cached = { len, sig, segmentCache: new Map<string, boolean>(), vertexGraph: [] };
		_polygonVisCache.set(polygon, cached);
	}
	return cached;
}

function getVertexVisibilityGraph(polygon: LocalPoint[], cache: CachedPolygonVisibility): number[][] {
	const polyLen = polygon.length;
	if (cache.vertexGraph.length === polyLen) {
		return cache.vertexGraph;
	}
	const vertexGraph: number[][] = new Array(polyLen);
	for (let i = 0; i < polyLen; i++) {
		const row = new Array<number>(polyLen).fill(Number.POSITIVE_INFINITY);
		row[i] = 0;
		vertexGraph[i] = row;
	}
	for (let left = 0; left < polyLen; left++) {
		for (let right = left + 1; right < polyLen; right++) {
			if (!isSegmentInsidePolygon(polygon[left], polygon[right], polygon)) {
				continue;
			}
			const len = distance(polygon[left], polygon[right]);
			vertexGraph[left][right] = len;
			vertexGraph[right][left] = len;
		}
	}
	cache.vertexGraph = vertexGraph;
	return vertexGraph;
}

/**
 * 在简单多边形可见图上计算两个点之间的最短内部路径。
 */
export function findShortestPathInsidePolygon(start: LocalPoint, end: LocalPoint, polygon: LocalPoint[]): LocalPoint[] {
	if (distance(start, end) <= EPSILON) {
		return [start];
	}
	if (isSegmentInsidePolygon(start, end, polygon)) {
		return [start, end];
	}

	const polyLen = polygon.length;
	const cache = getPolygonVisCache(polygon);
	const vertexGraph = getVertexVisibilityGraph(polygon, cache);

	const nodes: LocalPoint[] = [start, end];
	for (let index = 0; index < polyLen; index++) {
		nodes.push(polygon[index]);
	}

	const nodeCount = nodes.length;
	const graph: number[][] = new Array(nodeCount);
	for (let row = 0; row < nodeCount; row++) {
		const graphRow = new Array<number>(nodeCount).fill(Number.POSITIVE_INFINITY);
		graphRow[row] = 0;
		graph[row] = graphRow;
	}

	// 复用缓存的多边形顶点间 V×V 可见图，仅计算 start/end 到各顶点的 O(V) 边
	for (let left = 0; left < polyLen; left++) {
		const gLeft = left + 2;
		const vRow = vertexGraph[left];
		for (let right = left + 1; right < polyLen; right++) {
			const len = vRow[right];
			if (len < Number.POSITIVE_INFINITY) {
				const gRight = right + 2;
				graph[gLeft][gRight] = len;
				graph[gRight][gLeft] = len;
			}
		}
	}
	for (let left = 0; left < 2; left++) {
		for (let right = 2; right < nodeCount; right++) {
			if (!isSegmentInsidePolygon(nodes[left], nodes[right], polygon)) {
				continue;
			}
			const len = distance(nodes[left], nodes[right]);
			graph[left][right] = len;
			graph[right][left] = len;
		}
	}

	const previous = runDijkstra(graph, 0);
	if (previous[1] === -1) {
		throw new Error(t('cesium.module.planarRoute.err.routeSegmentsDisconnected'));
	}

	const pathIndexes: number[] = [];
	let current = 1;
	while (current !== -1) {
		pathIndexes.push(current);
		if (current === 0) {
			break;
		}
		current = previous[current];
	}
	pathIndexes.reverse();

	const path: LocalPoint[] = [];
	for (let index = 0; index < pathIndexes.length; index++) {
		path.push(nodes[pathIndexes[index]]);
	}
	return path;
}


/**
 * 执行可见图最短路径搜索并返回前驱节点。
 */
export function runDijkstra(graph: number[][], source: number): number[] {
	const distances: number[] = [];
	const previous: number[] = [];
	const visited: boolean[] = [];

	for (let index = 0; index < graph.length; index++) {
		distances[index] = Number.POSITIVE_INFINITY;
		previous[index] = -1;
		visited[index] = false;
	}
	distances[source] = 0;

	for (let count = 0; count < graph.length; count++) {
		let current = -1;
		let minimumDistance = Number.POSITIVE_INFINITY;
		for (let index = 0; index < graph.length; index++) {
			if (!visited[index] && distances[index] < minimumDistance) {
				minimumDistance = distances[index];
				current = index;
			}
		}
		if (current === -1) {
			break;
		}

		visited[current] = true;
		for (let neighbor = 0; neighbor < graph.length; neighbor++) {
			const edgeLength = graph[current][neighbor];
			if (!Number.isFinite(edgeLength) || visited[neighbor]) {
				continue;
			}
			const candidateDistance = distances[current] + edgeLength;
			if (candidateDistance < distances[neighbor]) {
				distances[neighbor] = candidateDistance;
				previous[neighbor] = current;
			}
		}
	}

	return previous;
}


/**
 * 通过边界交点分段检查线段是否始终位于多边形内部或边界上。
 */
export function isSegmentInsidePolygon(start: LocalPoint, end: LocalPoint, polygon: LocalPoint[]): boolean {
	const polyLen = polygon.length;
	const cache = getPolygonVisCache(polygon);
	const sx = start.x;
	const sy = start.y;
	const ex = end.x;
	const ey = end.y;
	// 无向线段对称键，避免同一多边形上的重复可见性检测
	const key =
		sx < ex || (sx === ex && sy <= ey)
			? `${sx},${sy}|${ex},${ey}`
			: `${ex},${ey}|${sx},${sy}`;
	const cached = cache.segmentCache.get(key);
	if (cached !== undefined) {
		return cached;
	}

	const dx = ex - sx;
	const dy = ey - sy;
	const sqLen = dx * dx + dy * dy;
	const parameters: number[] = [0, 1];
	for (let index = 0; index < polyLen; index++) {
		const a = polygon[index];
		const b = polygon[index + 1 === polyLen ? 0 : index + 1];
		const ax = a.x;
		const ay = a.y;
		const edx = b.x - ax;
		const edy = b.y - ay;
		const ox = ax - sx;
		const oy = ay - sy;
		const denominator = dx * edy - dy * edx;

		if (denominator > EPSILON || denominator < -EPSILON) {
			const parameter = (ox * edy - oy * edx) / denominator;
			if (parameter >= -EPSILON && parameter <= 1 + EPSILON) {
				const edgeParameter = (ox * dy - oy * dx) / denominator;
				if (edgeParameter >= -EPSILON && edgeParameter <= 1 + EPSILON) {
					parameters.push(parameter);
				}
			}
		} else {
			const colCross = ox * dy - oy * dx;
			if (colCross <= EPSILON && colCross >= -EPSILON && sqLen > EPSILON) {
				parameters.push((ox * dx + oy * dy) / sqLen);
				parameters.push(((b.x - sx) * dx + (b.y - sy) * dy) / sqLen);
			}
		}
	}

	parameters.sort((left, right) => left - right);
	let prev = -1;
	let result = true;
	const midPoint: LocalPoint = { x: 0, y: 0 };
	for (let index = 0; index < parameters.length; index++) {
		let parameter = parameters[index];
		if (parameter < 0) parameter = 0;
		else if (parameter > 1) parameter = 1;
		if (prev < 0) {
			prev = parameter;
			continue;
		}
		if (parameter - prev <= EPSILON) {
			continue;
		}
		const middle = (prev + parameter) * 0.5;
		midPoint.x = sx + dx * middle;
		midPoint.y = sy + dy * middle;
		if (!isPointInsidePolygon(midPoint, polygon)) {
			result = false;
			break;
		}
		prev = parameter;
	}

	if (cache.segmentCache.size < 16384) {
		cache.segmentCache.set(key, result);
	}
	return result;
}


/**
 * 收集两条线段在第一条线段上的交点参数，包含共线重叠端点。
 */
export function collectIntersectionParameters(start: LocalPoint, end: LocalPoint, edgeStart: LocalPoint, edgeEnd: LocalPoint): number[] {
	const direction = subtract(end, start);
	const edgeDirection = subtract(edgeEnd, edgeStart);
	const offset = subtract(edgeStart, start);
	const denominator = cross(direction, edgeDirection);

	if (Math.abs(denominator) > EPSILON) {
		const parameter = cross(offset, edgeDirection) / denominator;
		const edgeParameter = cross(offset, direction) / denominator;
		if (parameter >= -EPSILON && parameter <= 1 + EPSILON && edgeParameter >= -EPSILON && edgeParameter <= 1 + EPSILON) {
			return [parameter];
		}
		return [];
	}

	if (Math.abs(cross(offset, direction)) > EPSILON) {
		return [];
	}

	const squaredLength = dot(direction, direction);
	if (squaredLength <= EPSILON) {
		return [];
	}
	const startParameter = dot(subtract(edgeStart, start), direction) / squaredLength;
	const endParameter = dot(subtract(edgeEnd, start), direction) / squaredLength;
	return [startParameter, endParameter];
}
