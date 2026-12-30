/**
 * importTerrainFallback.ts — 导入贴地失败 / 高度异常为 0 时的地形降级判定（纯函数，无 Vue 依赖）
 *
 * 背景：真实地形服务异常（如天地图地形 tk 失效、高程瓦片解码失败返回 0）或配准失败时，
 * 导入数据会停在 0 m 或被地形遮挡；此时由宿主主动切回平面地形并在消息中提醒，
 * 保证数据先可见，用户可在工具栏重新开启真实地形。
 *
 * 约束：
 * - 只在真实地形开启时由导入编排层调用；本模块不读 viewer、不操作场景；
 * - 「合法海平面 0 m」仍由 tilesetTerrainFit 正常参与计算，本模块只做导入后的 UX 降级判定；
 * - 坐标回注 3D Tiles 的 `georeferenced` 不是失败（跳过配准是设计行为），
 *   但其高度为 0 时仍命中 zero-height 降级；
 * - glTF 的 `modelHeightOffset === 0` 是 CLAMP_TO_GROUND 正常语义，不按 0 m 异常处理。
 */

import { GROUND_REASON, getGroundCapability } from './groundPlacementCapabilities';
import type { GroundReason, GroundResult } from './groundPlacementCapabilities';

/** 判定高度异常为 0 的容差（米）：吸收 -0 / 浮点误差，1 cm 以内按 0 处理 */
export const ABNORMAL_ZERO_HEIGHT_EPSILON = 0.01;

/** 不视为贴地失败的良性结果原因（设计内跳过 / 类型不适用 / 被新操作取代） */
const NON_FAILURE_REASONS: ReadonlySet<GroundReason> = new Set<GroundReason>([
    GROUND_REASON.OK,
    GROUND_REASON.UNSUPPORTED,
    GROUND_REASON.TERRAIN_OFF,
    GROUND_REASON.DEFERRED,
    GROUND_REASON.STALE,
    GROUND_REASON.GEOREFERENCED,
]);

/** 依赖真实地形贴地的矢量类型（用于识别「结果成功但没有实体贴地」） */
const VECTOR_TYPES: ReadonlySet<string> = new Set(['geojson', 'kml', 'kmz', 'czml', 'shp', 'wayline']);

export type ImportTerrainFallbackReason = 'ground-failed' | 'zero-height';

export interface ImportTerrainFallbackVerdict {
    /** 是否应主动关闭真实地形 */
    disableTerrain: boolean;
    /** 命中原因；未命中为 null */
    reason: ImportTerrainFallbackReason | null;
    /** 供日志/测试使用的诊断摘要 */
    detail?: string;
}

function noFallback(): ImportTerrainFallbackVerdict {
    return { disableTerrain: false, reason: null };
}

/**
 * 读取导入结果中可判定的高度（米）。
 * 仅 3D Tiles 具备「基座海拔」语义；glTF 的偏移 0 是正常贴地语义，矢量无显式高度字段。
 * @param record loadedDataSources 中的导入记录
 * @returns 高度值；无高度语义或字段缺失时返回 null
 */
export function readImportHeightMeters(record: any): number | null {
    if (record?.type !== '3dtiles') return null;
    const candidates = [
        record.currentBaseHeight,
        record.tilesetGeo?.initialBaseHeight,
        record.tilesetGeo?.bottomH,
    ];
    for (const value of candidates) {
        if (value === null || value === undefined || value === '') continue;
        const num = Number(value);
        if (Number.isFinite(num)) return num;
    }
    return null;
}

/**
 * 评估一次导入贴地结果是否应触发地形降级。
 * @param record 本次导入的 loadedDataSources 记录
 * @param result applyOnImport 返回的贴地结果；执行异常时传失败结果
 * @returns 是否关闭真实地形、命中原因与诊断摘要
 */
export function evaluateImportTerrainFallback(
    record: any,
    result?: Partial<GroundResult> | null,
): ImportTerrainFallbackVerdict {
    // 结果缺失（applyOnImport 抛错）：仅对登记了贴地能力的类型视为贴地失败
    if (!result) {
        return getGroundCapability(record?.type)
            ? { disableTerrain: true, reason: 'ground-failed', detail: 'ground=exception' }
            : noFallback();
    }

    const reason = (result.reason ?? GROUND_REASON.SAMPLE_FAILED) as GroundReason;
    const ok = result.ok === true;

    // 1) 贴地失败（排除良性跳过原因）
    if (!ok && !NON_FAILURE_REASONS.has(reason)) {
        return { disableTerrain: true, reason: 'ground-failed', detail: `ground=${reason}` };
    }

    // 被新操作取代的结果不可信，不做后续高度/计数判定，避免覆盖用户刚做的调整
    if (reason === GROUND_REASON.STALE) return noFallback();

    // 2) 矢量结果成功但没有任何静态实体真正贴地（优先读 grounded 终态，缺省回退 clamped）
    const detail = result.detail;
    const effectiveGrounded = detail?.grounded !== undefined
        ? Number(detail.grounded)
        : Number(detail?.clamped);
    if (ok && VECTOR_TYPES.has(String(record?.type || ''))
        && Number(detail?.total) > 0 && effectiveGrounded === 0
        && Number(detail?.total) > (Number(detail?.dynamic) || 0)) {
        return {
            disableTerrain: true,
            reason: 'ground-failed',
            detail: `vector grounded=0 total=${Number(detail.total)}`,
        };
    }

    // 3) 3D Tiles 结果高度异常为 0（含坐标回注锁定但 altitude_m=0 的情况）；
    //    逐顶点贴合成功时基座高度保持数据自身底部（可为 0），位移由顶点着色器承担，不算异常
    if (record?.fitResidual?.conform) return noFallback();
    const height = readImportHeightMeters(record);
    if (height !== null && Math.abs(height) <= ABNORMAL_ZERO_HEIGHT_EPSILON) {
        return { disableTerrain: true, reason: 'zero-height', detail: `height=${height}` };
    }

    return noFallback();
}
