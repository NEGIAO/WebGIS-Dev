/**
 * vectorGroundStrategy.ts — 矢量类（geojson / kml / kmz / czml / shp / wayline）贴地策略
 *
 * 职责：把「矢量怎么贴地」收敛到一处。
 * - 加载期：loader 保留源位置属性，供 reset 精确恢复
 * - 加载后：本策略做实体级临时钳制（兜住 KML `altitudeMode=absolute` 等源语义）
 * - 恢复：取消实体级 clamp，图元回到数据自带坐标高度
 */

import { clampEntityToGround, isEntityGrounded } from '../terrainClampService';
import { forceEntityClampToGround } from '../../dataImport/loaders/utils';
import { restoreSourcePlacement, yieldPlacementFrame } from '../sourcePlacementSnapshot';
import { isGeneratedPortrayalEntity, setPolygonOutlineSyncSuspended } from '../../../services/portrayal/cesiumEntityCompiler';
import { isTerrainReady } from '../terrainReadiness';
import {
    GROUND_REASON,
    groundFail,
    groundOk,
} from '../groundPlacementCapabilities';
import type { GroundCtx, GroundResult, GroundStrategy } from '../groundPlacementCapabilities';

/** 本策略负责的类型（与能力表同名条目对应） */
const TYPES = ['geojson', 'kml', 'kmz', 'czml', 'shp', 'wayline'];
const ENTITY_BATCH_SIZE = 2000;
const activeGenerations = new WeakMap<object, number>();

/** Start the latest fit/reset operation for one data source. */
function nextGeneration(dataSource: object): number {
    const generation = (activeGenerations.get(dataSource) || 0) + 1;
    activeGenerations.set(dataSource, generation);
    return generation;
}

/** Reject continuation after replacement, source removal or provider change. */
function isCurrent(dataSource: any, viewer: any, provider: any, generation: number): boolean {
    if (viewer?.isDestroyed?.() || activeGenerations.get(dataSource) !== generation || viewer?.terrainProvider !== provider) return false;
    return typeof viewer?.dataSources?.contains !== 'function' || viewer.dataSources.contains(dataSource);
}

/**
 * 取消矢量数据源的贴地（恢复数据自带坐标高度）。
 * @returns 被改动的实体数
 */
async function unclampDataSource(Cesium: any, dataSource: any, viewer: any): Promise<{ touched: number; stale: boolean }> {
    const rawEntities = dataSource?.entities?.values;
    if (!Cesium || !Array.isArray(rawEntities)) return { touched: 0, stale: false };
    const entities = rawEntities.filter((entity: any) => !isGeneratedPortrayalEntity(entity));
    const provider = viewer?.terrainProvider;
    const generation = nextGeneration(dataSource);
    let touched = 0;
    for (let start = 0; start < entities.length; start += ENTITY_BATCH_SIZE) {
        if (!isCurrent(dataSource, viewer, provider, generation)) return { touched, stale: true };
        dataSource?.entities?.suspendEvents?.();
        setPolygonOutlineSyncSuspended(true);
        try {
            for (const entity of entities.slice(start, start + ENTITY_BATCH_SIZE)) {
                try { if (restoreSourcePlacement(entity)) touched += 1; }
                catch { /* 单个实体失败不影响其余 */ }
            }
        } finally {
            setPolygonOutlineSyncSuspended(false, { flush: true });
            dataSource?.entities?.resumeEvents?.();
        }
        if (start + ENTITY_BATCH_SIZE < entities.length) {
            await yieldPlacementFrame();
            if (!isCurrent(dataSource, viewer, provider, generation)) return { touched, stale: true };
        }
    }
    return { touched, stale: false };
}

export function createVectorGroundStrategy(): GroundStrategy {
    return {
        types: TYPES,

        async fit(ctx: GroundCtx): Promise<GroundResult> {
            const vectorBatch = ctx.record?.vectorBatch;
            if (vectorBatch && typeof vectorBatch.fitToTerrain === 'function') {
                const fittedCount = await vectorBatch.fitToTerrain(ctx.viewer, ctx.Cesium);
                if (ctx.viewer?.isDestroyed?.()) return groundFail(GROUND_REASON.STALE);
                const pointCount = Number(vectorBatch.pointCount) || 0;
                if (fittedCount === 0 && pointCount > 0) {
                    return groundFail(GROUND_REASON.SAMPLE_FAILED);
                }
                ctx.viewer?.scene?.requestRender?.();
                const count = Number(vectorBatch.featureCount) || 0;
                return groundOk({ clamped: 1, grounded: count, total: count, dynamic: 0, terrainEnabled: true });
            }
            const batch = ctx.record?.buildingBatch;
            if (batch && typeof batch.fitToTerrain === 'function') {
                const res = await batch.fitToTerrain(ctx.viewer, ctx.Cesium);
                if (res?.stale) return groundFail(GROUND_REASON.STALE);
                if (ctx.record && batch.primitive) ctx.record.entity = batch.primitive;
                ctx.viewer?.scene?.requestRender?.();
                const count = Number(batch.featureCount) || 0;
                if ((!res || res.validCount === 0) && isTerrainReady(ctx.viewer, ctx.Cesium)) {
                    return groundFail(GROUND_REASON.SAMPLE_FAILED, { mode: res?.mode ?? 'none' });
                }
                return groundOk({
                    clamped: 1,
                    grounded: count,
                    total: count,
                    dynamic: 0,
                    terrainEnabled: true,
                    mode: res?.mode,
                    minHeight: res?.minHeight,
                    maxHeight: res?.maxHeight,
                    medianHeight: res?.medianHeight,
                });
            }
            if (batch && typeof batch.setTerrainOffset === 'function') {
                batch.setTerrainOffset(0);
                ctx.viewer?.scene?.requestRender?.();
                const count = Number(batch.featureCount) || 0;
                return groundOk({ clamped: 1, grounded: count, total: count, dynamic: 0, terrainEnabled: true });
            }
            const dataSource = ctx.record?.entity;
            if (!dataSource) return groundFail(GROUND_REASON.NO_HANDLE);
            const provider = ctx.viewer?.terrainProvider;
            const generation = nextGeneration(dataSource);
            const rawEntities = dataSource?.entities?.values;
            if (!Array.isArray(rawEntities)) return groundFail(GROUND_REASON.NO_HANDLE);
            const entities = rawEntities.filter((entity: any) => !isGeneratedPortrayalEntity(entity));
            let clamped = 0;
            let grounded = 0;
            let dynamic = 0;
            for (let start = 0; start < entities.length; start += ENTITY_BATCH_SIZE) {
                if (!isCurrent(dataSource, ctx.viewer, provider, generation)) return groundFail(GROUND_REASON.STALE);
                dataSource?.entities?.suspendEvents?.();
                setPolygonOutlineSyncSuspended(true);
                try {
                    for (const entity of entities.slice(start, start + ENTITY_BATCH_SIZE)) {
                        // 时间动态实体不参与贴地（贴地会拍平动画语义高度），单独计数供导入降级判定排除
                        if (entity?.position?.isConstant === false
                            || entity?.polyline?.positions?.isConstant === false
                            || entity?.polygon?.hierarchy?.isConstant === false) {
                            dynamic += 1;
                            continue;
                        }
                        try {
                            const forced = forceEntityClampToGround(entity, ctx.Cesium);
                            const clampedEntity = clampEntityToGround(ctx.Cesium, entity);
                            if (forced || clampedEntity) clamped += 1;
                            if (isEntityGrounded(ctx.Cesium, entity)) grounded += 1;
                        } catch { /* 单个坏实体不影响同图层其它实体 */ }
                    }
                } finally {
                    setPolygonOutlineSyncSuspended(false, { flush: true });
                    dataSource?.entities?.resumeEvents?.();
                }
                ctx.viewer?.scene?.requestRender?.();
                if (start + ENTITY_BATCH_SIZE < entities.length) await yieldPlacementFrame();
            }
            if (!isCurrent(dataSource, ctx.viewer, provider, generation)) return groundFail(GROUND_REASON.STALE);
            ctx.viewer?.scene?.requestRender?.();
            return groundOk({ clamped, grounded, total: entities.length, dynamic, terrainEnabled: true });
        },

        async reset(ctx: GroundCtx): Promise<GroundResult> {
            const vectorBatch = ctx.record?.vectorBatch;
            if (vectorBatch && typeof vectorBatch.resetTerrain === 'function') {
                vectorBatch.resetTerrain(ctx.viewer, ctx.Cesium);
                ctx.viewer?.scene?.requestRender?.();
                return groundOk({ touched: 1 });
            }
            const batch = ctx.record?.buildingBatch;
            if (batch && typeof batch.resetTerrain === 'function') {
                batch.resetTerrain();
                ctx.viewer?.scene?.requestRender?.();
                return groundOk({ touched: 1 });
            }
            if (batch && typeof batch.setTerrainOffset === 'function') {
                batch.setTerrainOffset(0);
                ctx.viewer?.scene?.requestRender?.();
                return groundOk({ touched: 1 });
            }
            const dataSource = ctx.record?.entity;
            if (!dataSource) return groundFail(GROUND_REASON.NO_HANDLE);
            const result = await unclampDataSource(ctx.Cesium, dataSource, ctx.viewer);
            if (result.stale) return groundFail(GROUND_REASON.STALE);
            ctx.viewer?.scene?.requestRender?.();
            return groundOk({ touched: result.touched });
        },
    };
}
