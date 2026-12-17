/**
 * terrainReadiness.ts — 地形就绪判定与「补做队列」的**唯一时序权威**
 *
 * 背景：Cesium 的 terrainProvider 是异步就绪的。在 provider 仍是
 * `EllipsoidTerrainProvider` 时，`clampToGround` 不产生任何效果，
 * 各调用点若各自 try，就会出现「导入成功但看不见」的静默失败。
 *
 * 约定：
 * - `isTerrainEnabled` 只在本模块定义（不导出），其余模块一律经 `isTerrainReady` 判定；
 * - 地形未就绪时，贴地请求一律进 pending 队列，由
 *   `groundPlacementService.flushPendingGroundFits()` 在地形就绪后统一补做；
 * - 队列按 `record.id` 去重，同一图层反复请求只保留最后一次上下文。
 */

import type { GroundCtx } from './groundPlacementCapabilities';

/**
 * 判断当前是否开启了真实地形（非椭球地形）。
 *
 * instanceof 强化：cesium-shim 默认导出 Proxy 返回真类引用，instanceof 可靠；
 * 若未来经命名导入拿到 bind 副本导致 instanceof 抛错，降级为 constructor 引用比较。
 * @param {Cesium.Viewer} viewer
 * @param {Cesium} Cesium - Cesium 命名空间
 * @returns {boolean} 是否开启真实地形
 */
function isTerrainEnabled(viewer: any, Cesium: any) {
    if (!viewer?.terrainProvider || !Cesium?.EllipsoidTerrainProvider) return false;
    try {
        return !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider);
    } catch {
        return viewer.terrainProvider.constructor !== Cesium.EllipsoidTerrainProvider;
    }
}

/**
 * 地形是否就绪（真实地形，非椭球）。
 */
export function isTerrainReady(viewer: any, Cesium: any): boolean {
    return !!isTerrainEnabled(viewer, Cesium);
}

/** 待补做队列：recordId → ctx */
const pending = new Map<string, GroundCtx>();

/**
 * 登记一次待补做的贴地请求。
 * @returns 是否入队（无 record.id 时返回 false）
 */
export function deferGroundFit(ctx: GroundCtx): boolean {
    const id = String(ctx?.record?.id || '').trim();
    if (!id) return false;
    pending.set(id, ctx);
    return true;
}

/** 队列长度 */
export function pendingGroundFitCount(): number {
    return pending.size;
}

/** 取出并清空队列（调用方负责执行） */
export function takePendingGroundFits(): GroundCtx[] {
    const list = [...pending.values()];
    pending.clear();
    return list;
}

/** 丢弃某图层的待补做请求（图层被移除时调用，避免队列持有已销毁句柄） */
export function dropPendingGroundFit(recordId: string): void {
    pending.delete(String(recordId || ''));
}

/** 清空队列（容器卸载 / viewer 重建） */
export function clearPendingGroundFits(): void {
    pending.clear();
}
