/**
 * 面状航线（扫描式摄影测量）共享常量与类型定义。
 *
 * 从 wayLineCalc.ts / geometry.ts / scan.ts 抽出，打破
 * wayLine/{geometry,scan,path}.ts ↔ wayLineCalc.ts 循环依赖：
 *   types ← geometry ← scan ← path ← wayLineCalc
 */

export const EPSILON = 1e-7;

export const MIN_TURN_PENALTY = 5;

export interface LocalPoint {
	x: number;
	y: number;
}

export interface RotatedPoint {
	along: number;
	cross: number;
}

export interface ScanInterval {
	start: LocalPoint;
	end: LocalPoint;
	startAlong: number;
	endAlong: number;
	captureGroupId: number;
}

export interface ScanRow {
	cross: number;
	intervals: ScanInterval[];
}

export type PlanarRouteSegmentType = 'scan' | 'transit';

export interface PlanarRouteSegment {
	type: PlanarRouteSegmentType;
	points: LocalPoint[];
	captureGroupId?: number;
}

export interface PlanarRoutePlan {
	angle: number;
	lineSpacing: number;
	scanLength: number;
	transitLength: number;
	totalLength: number;
	turnCount: number;
	entryDistance: number;
	score: number;
	segments: PlanarRouteSegment[];
}

export interface PlanarRouteOptions {
	polygon: LocalPoint[];
	maximumLineSpacing: number;
	footprintWidth: number;
	takeoffPoint?: LocalPoint;
	manualAngle?: number;
}
