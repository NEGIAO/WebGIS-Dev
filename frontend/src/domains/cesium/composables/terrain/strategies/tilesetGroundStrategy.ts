/**
 * tilesetGroundStrategy.ts — 3D Tiles 贴地策略
 *
 * 3D Tiles 没有 `clampToGround` 这种官方机制，只能靠「叶子包围盒基底采样 × 地形逐点配对」
 * 估算整体偏移；残差跨度超过可接受范围时保留位姿并返回明确原因。
 *
 * 高程滑杆语义：`currentBaseHeight`（模型底部目标海拔），由数据导入层记账。
 */

import { refitTilesetToTerrain } from '../../dataImport/loaders/tilesetLoader';
import { getOriginalTilesetMatrix, invalidateTilesetTerrainFit } from '../../dataImport/loaders/tileset/tilesetTerrainFit';
import { clearTilesetTerrainConform } from '../../dataImport/loaders/tileset/tilesetTerrainConform';
import { syncTilesetTerrainConformShader } from '../../dataImport/loaders/tileset/tilesetMaterial';
import {
    GROUND_REASON,
    groundFail,
    groundOk,
} from '../groundPlacementCapabilities';
import type { GroundCtx, GroundResult, GroundStrategy } from '../groundPlacementCapabilities';

export function createTilesetGroundStrategy(): GroundStrategy {
    return {
        types: ['3dtiles'],

        async fit(ctx: GroundCtx): Promise<GroundResult> {
            const tileset = ctx.record?.tileset || ctx.record?.entity;
            if (!tileset) return groundFail(GROUND_REASON.NO_HANDLE);
            // 坐标回注产出的 3D Tiles：root.transform 即导出时的精确地理坐标（含 altitude_m/heading），
            // 导入自动贴地、地形切换重贴与手动贴合都不得改写其位姿，否则导出的地理坐标被覆盖。
            if (ctx.record?.georeferenced) {
                return groundFail(GROUND_REASON.GEOREFERENCED);
            }
            const ok = await refitTilesetToTerrain({
                record: ctx.record,
                tileset,
                viewer: ctx.viewer,
                Cesium: ctx.Cesium,
                // 按视野估算整体高程，同时核验视野外残差。
                region: ctx.region ?? null,
                fitQuantile: ctx.fitQuantile,
            });
            return ok ? groundOk(ctx.record.fitResidual) : groundFail(
                ctx.record.terrainFitReason || GROUND_REASON.SAMPLE_FAILED, ctx.record.fitResidual,
            );
        },

        reset(ctx: GroundCtx): GroundResult {
            const tileset = ctx.record?.tileset || ctx.record?.entity;
            if (!tileset || !ctx.Cesium) return groundFail(GROUND_REASON.NO_HANDLE);
            invalidateTilesetTerrainFit(tileset);
            // 恢复原始高程必须同时撤掉逐顶点位移（位移纹理 + 合成进材质的顶点位移）
            if (clearTilesetTerrainConform(tileset)) syncTilesetTerrainConformShader(tileset, ctx.Cesium);
            // Restore source matrix without depending on a new terrain request.
            tileset.modelMatrix = getOriginalTilesetMatrix(tileset, ctx.Cesium);
            tileset._originMatrix = ctx.Cesium.Matrix4.clone(tileset.modelMatrix);
            const bottomH = Number(ctx.record?.tilesetGeo?.bottomH);
            ctx.record.currentBaseHeight = Number.isFinite(bottomH) ? bottomH : 0;
            if (ctx.record.tilesetGeo) ctx.record.tilesetGeo.initialBaseHeight = ctx.record.currentBaseHeight;
            ctx.record.terrainElevation = undefined;
            ctx.record.fitResidual = undefined;
            ctx.record.terrainFitReason = undefined;
            ctx.viewer?.scene?.requestRender?.();
            return groundOk();
        },

        setOffset(ctx: GroundCtx, meters: number | null): GroundResult {
            // 3D Tiles 的偏移需数据导入层同步 tilesetGeo 记账，故经 dataImport 下发
            if (!ctx.dataImport?.setTilesetHeight) return groundFail(GROUND_REASON.NO_ADAPTER);
            ctx.dataImport.setTilesetHeight(ctx.record.id, Number(meters) || 0);
            return groundOk();
        },

        getOffset(ctx: GroundCtx): number {
            const current = Number(ctx.record?.currentBaseHeight);
            if (Number.isFinite(current)) return current;
            const base = Number(ctx.record?.baseHeight);
            return Number.isFinite(base) ? base : 0;
        },
    };
}
