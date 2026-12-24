/**
 * vectorGroundStrategy.ts — 矢量类（geojson / kml / kmz / czml / shp / wayline）贴地策略
 *
 * 职责：把「矢量怎么贴地」收敛到一处。
 * - 加载期：loader 保留源位置属性，供 reset 精确恢复
 * - 加载后：本策略做实体级临时钳制（兜住 KML `altitudeMode=absolute` 等源语义）
 * - 恢复：取消实体级 clamp，图元回到数据自带坐标高度
 */

import { clampEntityToGround } from '../terrainClampService';
import { forceEntityClampToGround } from '../../dataImport/loaders/utils';
import { restoreSourcePlacement, yieldPlacementFrame } from '../sourcePlacementSnapshot';
import {
    GROUND_REASON,
    groundFail,
    groundOk,
} from '../groundPlacementCapabilities';
import type { GroundCtx, GroundResult, GroundStrategy } from '../groundPlacementCapabilities';

/** 本策略负责的类型（与能力表同名条目对应） */
const TYPES = ['geojson', 'kml', 'kmz', 'czml', 'shp', 'wayline'];
const ENTITY_BATCH_SIZE = 250;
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
    const entities = dataSource?.entities?.values;
    if (!Cesium || !Array.isArray(entities)) return { touched: 0, stale: false };
    const provider = viewer?.terrainProvider;
    const generation = nextGeneration(dataSource);
    let touched = 0;
    for (let start = 0; start < entities.length; start += ENTITY_BATCH_SIZE) {
        if (!isCurrent(dataSource, viewer, provider, generation)) return { touched, stale: true };
        dataSource?.entities?.suspendEvents?.();
        try {
            for (const entity of entities.slice(start, start + ENTITY_BATCH_SIZE)) {
                try { if (restoreSourcePlacement(entity)) touched += 1; }
                catch { /* 单个实体失败不影响其余 */ }
            }
        } finally {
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
            const dataSource = ctx.record?.entity;
            if (!dataSource) return groundFail(GROUND_REASON.NO_HANDLE);
            const provider = ctx.viewer?.terrainProvider;
            const generation = nextGeneration(dataSource);
            const entities = dataSource?.entities?.values;
            if (!Array.isArray(entities)) return groundFail(GROUND_REASON.NO_HANDLE);
            let clamped = 0;
            let dynamic = 0;
            for (let start = 0; start < entities.length; start += ENTITY_BATCH_SIZE) {
                if (!isCurrent(dataSource, ctx.viewer, provider, generation)) return groundFail(GROUND_REASON.STALE);
                dataSource?.entities?.suspendEvents?.();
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
                        } catch { /* 单个坏实体不影响同图层其它实体 */ }
                    }
                } finally {
                    dataSource?.entities?.resumeEvents?.();
                }
                ctx.viewer?.scene?.requestRender?.();
                if (start + ENTITY_BATCH_SIZE < entities.length) await yieldPlacementFrame();
            }
            if (!isCurrent(dataSource, ctx.viewer, provider, generation)) return groundFail(GROUND_REASON.STALE);
            ctx.viewer?.scene?.requestRender?.();
            return groundOk({ clamped, total: entities.length, dynamic, terrainEnabled: true });
        },

        async reset(ctx: GroundCtx): Promise<GroundResult> {
            const dataSource = ctx.record?.entity;
            if (!dataSource) return groundFail(GROUND_REASON.NO_HANDLE);
            const result = await unclampDataSource(ctx.Cesium, dataSource, ctx.viewer);
            if (result.stale) return groundFail(GROUND_REASON.STALE);
            ctx.viewer?.scene?.requestRender?.();
            return groundOk({ touched: result.touched });
        },
    };
}
