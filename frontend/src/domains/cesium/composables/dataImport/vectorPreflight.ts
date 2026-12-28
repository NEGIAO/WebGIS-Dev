/**
 * vectorPreflight.ts
 * 三维矢量数据内部规模预检与防卡死策略（纯函数 + 管线确认封装）。
 *
 * 背景：仅按文件字节大小判断无法拦截「紧凑小文件内含海量要素/顶点」的场景。
 * Cesium `GeoJsonDataSource` 会为每个面/线/点构建实体与几何，带有 `RELATIVE_TO_GROUND`
 * 高度拉伸的大量建筑面极易在创建阶段卡死标签页或耗尽 WebGL 内存。
 * 因此在调用 SDK 创建实体前统一执行：
 * 1. 超高危 / 警告阈值：复用 GlobalLoading 的 `large-file-confirm` 遮罩卡片展示要素/顶点数与崩溃风险，由用户决定继续或取消；
 * 2. 自动拉伸安全阈值：超出时默认跳过自动拉伸（保持贴地）并提示可在右键菜单确认后手动开启，不写死禁止。
 */
import { ImportPipelineError } from '@common/data-import/pipeline/errors';
import type { ImportContext } from '@common/data-import/pipeline/types';
import type { LargeFileConfirmInfo } from '@common/data-import/largeFileConfirm';
import { CRITICAL_FILE_WARN_BYTES, LARGE_FILE_WARN_BYTES, MB_BYTES } from '@common/data-import/largeFileConfirm';

/** 自动拉伸安全阈值：超过任一指标时跳过导入期自动高度拉伸，避免未经确认直接卡死。 */
export const CESIUM_VECTOR_MAX_AUTO_EXTRUDE_POLYGONS = 3_000;
export const CESIUM_VECTOR_MAX_AUTO_EXTRUDE_VERTICES = 120_000;

/** 右键菜单手动拉伸风险提示阈值：超过时弹确认框说明风险，用户确认后仍允许拉伸。 */
export const CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_POLYGONS = 10_000;
export const CESIUM_VECTOR_MAX_INTERACTIVE_EXTRUDE_VERTICES = 300_000;

/** 风险确认阈值：在创建 Cesium 实体前弹出遮罩确认。 */
export const CESIUM_VECTOR_WARN_FEATURES = 8_000;
export const CESIUM_VECTOR_WARN_VERTICES = 200_000;

/** 高危提示阈值：强警示并说明卡死/崩溃风险，仍由用户确认是否继续导入。 */
export const CESIUM_VECTOR_HARD_MAX_FEATURES = 50_000;
export const CESIUM_VECTOR_HARD_MAX_VERTICES = 1_000_000;

export interface GeoJsonVectorStats {
    featureCount: number;
    polygonCount: number;
    lineCount: number;
    pointCount: number;
    vertexCount: number;
}

export interface VectorPreflightResult {
    stats: GeoJsonVectorStats;
    allowAutoExtrude: boolean;
    skipExtrudeReason?: string;
    /**
     * 需要风险确认但当前上下文无法弹窗（静默重载 / 坐标系重设 / 2D→3D 转移等非管线入口）。
     * 此时不静默放行：强制 `allowAutoExtrude = false`，调用方必须给出可见告警。
     */
    unconfirmed?: boolean;
    unconfirmedReason?: string;
}

function isCoordTuple(value: unknown): boolean {
    return Array.isArray(value) && value.length >= 2 && typeof value[0] === 'number';
}

function countGeometryVertices(geometry: any): number {
    if (!geometry || typeof geometry !== 'object') return 0;
    const type = geometry.type;
    const coords = geometry.coordinates;

    if (type === 'GeometryCollection') {
        if (!Array.isArray(geometry.geometries)) return 0;
        let total = 0;
        for (const child of geometry.geometries) total += countGeometryVertices(child);
        return total;
    }

    if (!Array.isArray(coords)) return 0;
    if (type === 'Point') return isCoordTuple(coords) ? 1 : 0;
    if (type === 'MultiPoint' || type === 'LineString') return coords.length;
    if (type === 'MultiLineString' || type === 'Polygon') {
        let total = 0;
        for (const part of coords) if (Array.isArray(part)) total += part.length;
        return total;
    }
    if (type === 'MultiPolygon') {
        let total = 0;
        for (const poly of coords) {
            if (!Array.isArray(poly)) continue;
            for (const ring of poly) if (Array.isArray(ring)) total += ring.length;
        }
        return total;
    }
    return 0;
}

function tallyGeometryTypes(geometry: any, stats: GeoJsonVectorStats): void {
    if (!geometry || typeof geometry !== 'object') return;
    const type = geometry.type;
    if (type === 'Polygon' || type === 'MultiPolygon') stats.polygonCount += 1;
    else if (type === 'LineString' || type === 'MultiLineString') stats.lineCount += 1;
    else if (type === 'Point' || type === 'MultiPoint') stats.pointCount += 1;
    else if (type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
        for (const child of geometry.geometries) tallyGeometryTypes(child, stats);
    }
}

/** 单次 O(N) 扫描 GeoJSON，统计要素数、几何分类与顶点数。 */
export function inspectGeoJsonStats(geojsonData: any): GeoJsonVectorStats {
    const stats: GeoJsonVectorStats = {
        featureCount: 0,
        polygonCount: 0,
        lineCount: 0,
        pointCount: 0,
        vertexCount: 0,
    };
    if (!geojsonData || typeof geojsonData !== 'object') return stats;

    if (Array.isArray(geojsonData.features)) {
        stats.featureCount = geojsonData.features.length;
        for (const feature of geojsonData.features) {
            const geometry = feature?.geometry;
            tallyGeometryTypes(geometry, stats);
            stats.vertexCount += countGeometryVertices(geometry);
        }
        return stats;
    }

    if (geojsonData.type === 'Feature') {
        stats.featureCount = 1;
        tallyGeometryTypes(geojsonData.geometry, stats);
        stats.vertexCount += countGeometryVertices(geojsonData.geometry);
        return stats;
    }

    if (typeof geojsonData.type === 'string' && geojsonData.coordinates !== undefined) {
        stats.featureCount = 1;
        tallyGeometryTypes(geojsonData, stats);
        stats.vertexCount += countGeometryVertices(geojsonData);
    }
    return stats;
}

function formatCount(value: number): string {
    return Math.max(0, Math.round(value)).toLocaleString('en-US');
}

/** 构造可读的规模摘要文本。 */
export function formatVectorStatsDetail(stats: GeoJsonVectorStats): string {
    const parts = [`要素 ${formatCount(stats.featureCount)} 个`, `顶点 ${formatCount(stats.vertexCount)} 个`];
    if (stats.polygonCount > 0) parts.push(`面 ${formatCount(stats.polygonCount)} 个`);
    return parts.join(' · ');
}

/** 判断要素规模是否超出自动拉伸安全上限。 */
export function evaluateAutoExtrudeLimit(stats: GeoJsonVectorStats): {
    allowAutoExtrude: boolean;
    reason?: string;
} {
    if (
        stats.polygonCount > CESIUM_VECTOR_MAX_AUTO_EXTRUDE_POLYGONS ||
        stats.vertexCount > CESIUM_VECTOR_MAX_AUTO_EXTRUDE_VERTICES
    ) {
        return {
            allowAutoExtrude: false,
            reason: `面要素规模较大（${formatVectorStatsDetail(stats)}），已跳过自动高度拉伸以免直接卡死；如需拉伸可在图层右键菜单「拉伸字段」中确认风险后手动开启`,
        };
    }
    return { allowAutoExtrude: true };
}

/**
 * 在创建 Cesium 矢量实体前执行数据量预检（不写死拒绝，说明风险并由用户选择）：
 * - 超过警告或高危阈值：在 GlobalLoading 遮罩内暂停等待用户确认（展示要素数、顶点数与崩溃风险）；
 * - 超过警告或高危阈值但**没有导入上下文**（无法弹窗）：不静默放行，返回 `unconfirmed` 并强制不自动拉伸；
 * - 超过自动拉伸阈值：默认跳过导入期自动拉伸，仍可在右键菜单确认风险后手动开启。
 */
export async function preflightCesiumVectorData(
    context: Pick<ImportContext, 'itemId' | 'waitForInput' | 'yieldToMain'> | undefined | null,
    input: {
        name: string;
        bytes: number;
        geojsonData: any;
        stats?: GeoJsonVectorStats;
    },
): Promise<VectorPreflightResult> {
    const stats = input.stats ?? inspectGeoJsonStats(input.geojsonData);
    const detail = formatVectorStatsDetail(stats);

    const isCritical =
        stats.featureCount > CESIUM_VECTOR_HARD_MAX_FEATURES ||
        stats.vertexCount > CESIUM_VECTOR_HARD_MAX_VERTICES;
    const needsConfirm =
        isCritical ||
        stats.featureCount >= CESIUM_VECTOR_WARN_FEATURES ||
        stats.vertexCount >= CESIUM_VECTOR_WARN_VERTICES;

    let unconfirmedReason: string | undefined;

    if (needsConfirm) {
        if (context && typeof context.waitForInput === 'function') {
            const info: LargeFileConfirmInfo = {
                datasetName: input.name,
                totalBytes: Math.max(0, Number(input.bytes) || 0),
                maxFileBytes: Math.max(0, Number(input.bytes) || 0),
                largestFileName: input.name,
                fileCount: 1,
                severity: isCritical ? 'critical' : 'warning',
                // 字节阈值仅用于沿用卡片字段语义；矢量预检的真实风险文案走 hint。
                thresholdMB: Math.round((isCritical ? CRITICAL_FILE_WARN_BYTES : LARGE_FILE_WARN_BYTES) / MB_BYTES),
                featureCount: stats.featureCount,
                vertexCount: stats.vertexCount,
                detail: isCritical
                    ? `${detail}（已超安全参考上限 ${formatCount(CESIUM_VECTOR_HARD_MAX_FEATURES)} 要素 / ${formatCount(CESIUM_VECTOR_HARD_MAX_VERTICES)} 顶点，强行导入极易导致标签页卡死或崩溃；建议抽稀、拆分或改用 3D Tiles）`
                    : `${detail}（三维矢量渲染可能较慢或导致卡顿）`,
                hint: isCritical
                    ? '该数据量已超三维矢量安全参考上限，强行导入极易导致标签页卡死或崩溃；建议先抽稀、拆分或改用 3D Tiles。'
                    : '三维矢量渲染可能较慢或导致卡顿，可继续导入或取消。',
            };

            const answer = await context.waitForInput<{ action?: string } | string | boolean>({
                itemId: context.itemId,
                kind: 'large-file-confirm',
                display: 'overlay',
                prompt: isCritical
                    ? `三维矢量数据量极大（${detail}），强行导入可能导致标签页卡死或崩溃，是否仍要继续？`
                    : `三维矢量数据量较大（${detail}），继续导入可能导致页面卡顿或崩溃`,
                meta: info as unknown as Record<string, unknown>,
            });

            const cancelled =
                answer === false ||
                answer === 'cancel' ||
                (typeof answer === 'object' && answer !== null && answer.action === 'cancel');

            if (cancelled) {
                throw new ImportPipelineError(
                    'CANCELLED',
                    `已取消大数据量三维矢量导入：${input.name}（${detail}）`,
                );
            }

            if (typeof context.yieldToMain === 'function') {
                await context.yieldToMain();
            }
        } else {
            unconfirmedReason = `三维矢量数据量较大（${detail}），当前导入入口无法弹出风险确认，已跳过自动高度拉伸；如需拉伸可在图层右键菜单「拉伸字段」中确认风险后手动开启`;
            console.warn('[vectorPreflight] 需要风险确认但缺少导入上下文，降级为不自动拉伸', {
                name: input.name,
                stats,
            });
        }
    }

    const extrudeCheck = evaluateAutoExtrudeLimit(stats);
    return {
        stats,
        allowAutoExtrude: unconfirmedReason ? false : extrudeCheck.allowAutoExtrude,
        skipExtrudeReason: extrudeCheck.reason,
        ...(unconfirmedReason ? { unconfirmed: true, unconfirmedReason } : {}),
    };
}
