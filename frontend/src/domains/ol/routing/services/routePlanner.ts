/**
 * 路线规划编排。
 *
 * 两种模式：
 * - **指定 `request.provider`（面板总是传，默认 `'amap'`）**：严格使用用户所选服务商，不做自动跨源降级，
 *   失败时抛出携带该服务商原因的 `RoutePlanError`，由面板提示并允许用户一键切换数据源重试。
 * - **未指定 `request.provider`（兼容调用）**：高德优先 → 天地图降级并回传 `fallbackReason`；骑行无降级。
 *
 * 通用约束：用户主动取消（AbortController）直接向上抛，绝不触发重试或降级。
 */

import {
    requestTiandituDirection,
    TiandituUnsupportedModeError,
} from './tiandituDirection';
import { requestAmapDirection } from './amapDirection';
import type { RoutePlanRequest, RoutePlanResult } from '../model/routePlan';

/** 路线规划失败（指定源失败，或未指定源时两家均不可用） */
export class RoutePlanError extends Error {
    constructor(
        message: string,
        public readonly primaryReason: string,
        public readonly fallbackReason: string | null,
    ) {
        super(message);
        this.name = 'RoutePlanError';
    }
}

/** 是否为用户主动取消（axios 取消 / fetch 中断） */
export function isRouteRequestAborted(error: unknown): boolean {
    const name = String((error as any)?.name || '');
    const code = String((error as any)?.code || '');
    return (
        name === 'AbortError' ||
        name === 'CanceledError' ||
        code === 'ERR_CANCELED' ||
        (error as any)?.__CANCEL__ === true
    );
}

function reasonOf(error: unknown, fallbackText: string): string {
    const message = String((error as any)?.message || '').trim();
    return message || fallbackText;
}

function throwAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new DOMException('路线规划已取消', 'AbortError');
    }
}

/**
 * 规划路线。
 * @throws {RoutePlanError} 所选服务商失败（指定 provider 时）或首选与降级均失败
 */
export async function planRoutes(request: RoutePlanRequest): Promise<RoutePlanResult> {
    // 1. 用户显式指定服务商：严格尊重选择，不静默切到另一家
    if (request.provider === 'tianditu') {
        try {
            const plans = await requestTiandituDirection(request);
            if (!plans.length) throw new Error('天地图未返回可用方案');
            return { plans, provider: 'tianditu', fallbackReason: null };
        } catch (error) {
            if (isRouteRequestAborted(error)) throw error;
            const reason = reasonOf(error, '天地图路径规划失败');
            throw new RoutePlanError(reason, reason, null);
        }
    }

    if (request.provider === 'amap') {
        try {
            const plans = await requestAmapDirection(request);
            if (!plans.length) throw new Error('高德未返回可用方案');
            return { plans, provider: 'amap', fallbackReason: null };
        } catch (error) {
            if (isRouteRequestAborted(error)) throw error;
            const reason = reasonOf(error, '高德路径规划失败');
            throw new RoutePlanError(reason, reason, null);
        }
    }

    // 2. 未指定 provider 的兼容路径：默认高德，失败且方式可降级时回落天地图
    let primaryReason: string;
    try {
        const plans = await requestAmapDirection(request);
        if (plans.length) {
            return { plans, provider: 'amap', fallbackReason: null };
        }
        primaryReason = '高德未返回可用方案';
    } catch (error) {
        if (isRouteRequestAborted(error)) throw error;
        primaryReason = reasonOf(error, '高德路径规划失败');
    }

    throwAborted(request.signal);

    try {
        const plans = await requestTiandituDirection(request);
        if (!plans.length) {
            throw new Error('天地图未返回可用方案');
        }
        return { plans, provider: 'tianditu', fallbackReason: primaryReason };
    } catch (error) {
        if (isRouteRequestAborted(error)) throw error;

        if (error instanceof TiandituUnsupportedModeError) {
            throw new RoutePlanError(primaryReason, primaryReason, null);
        }

        const fallbackReason = reasonOf(error, '天地图路径规划失败');
        throw new RoutePlanError(`${primaryReason}；${fallbackReason}`, primaryReason, fallbackReason);
    }
}
