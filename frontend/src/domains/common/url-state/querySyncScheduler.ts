/**
 * URL 参数实时写回调度器。
 *
 * 设计目标：
 * - 地图视图变化时合并同帧请求，并以最小间隔节流写回，取代尾部防抖带来的明显延迟；
 * - 节流下限（默认 150ms ≈ 6.7 次/秒）显著低于浏览器对 history.replaceState 的
 *   频率限制（约 100 次/10 秒），避免高速写入触发浏览器静默丢弃、表现为
 *   "实时几秒 → 冻结几秒 → 恢复"的循环；
 * - 交互结束时可 flush() 立即写入最终状态，cancel() 可丢弃待写入状态（跨引擎静默同步）。
 *
 * 统计口径约束：本调度器通过 history.replaceState 写回 URL。51.la 的 hashMode
 * 会劫持 replaceState 并把每次 URL 变化上报为 PV，因此 public/min-enhanced.js
 * 中 LA.init({ hashMode: false }) 不得改回 true，否则地图操作会让访问量虚增。
 */

export interface QuerySyncSchedulerOptions {
    /** 两次写入之间的最小间隔（ms）。默认 150。 */
    minIntervalMs?: number;
}

export interface QuerySyncScheduler<T> {
    /** 登记一次待写入；短时间内多次调用只保留最后一次。 */
    request(value: T): void;
    /** 取消待写入调度，并立即写入最后一次登记的状态。 */
    flush(): void;
    /** 丢弃尚未写入的状态。 */
    cancel(): void;
    /** 标记一次绕过调度器的直接写入（moveend 终态），推进节流窗口。 */
    markWritten(): void;
    /** 是否存在待写入状态。 */
    isPending(): boolean;
}

/**
 * 创建带节流上限的写回调度器。
 * @param write 实际写入 URL 的回调
 * @param options 节流配置
 */
export function createQuerySyncScheduler<T>(
    write: (value: T) => boolean | void,
    { minIntervalMs = 150 }: QuerySyncSchedulerOptions = {},
): QuerySyncScheduler<T> {
    let hasPending = false;
    let pendingValue: T | null = null;
    let handle: any = null;
    let handleIsTimer = false;
    // 用 -Infinity 保证首次请求不受时钟起点影响，立即写回。
    let lastWriteAt = Number.NEGATIVE_INFINITY;

    const interval = Math.max(0, Number(minIntervalMs) || 0);

    function clearHandle() {
        if (handle === null) return;
        if (handleIsTimer) globalThis.clearTimeout(handle);
        else globalThis.cancelAnimationFrame?.(handle);
        handle = null;
        handleIsTimer = false;
    }

    function schedule(delay: number) {
        if (delay <= 0 && typeof globalThis.requestAnimationFrame === 'function') {
            handleIsTimer = false;
            handle = globalThis.requestAnimationFrame(runFrame);
            return;
        }
        handleIsTimer = true;
        handle = globalThis.setTimeout(runFrame, Math.max(0, delay));
    }

    function consume() {
        if (!hasPending) return;
        const value = pendingValue as T;
        hasPending = false;
        pendingValue = null;
        // 只有真正写回 URL 才推进节流窗口；被跨引擎抑制等场景跳过的写入不应占用配额。
        const wrote = write(value);
        if (wrote !== false) lastWriteAt = Date.now();
    }

    function runFrame() {
        handle = null;
        handleIsTimer = false;
        if (!hasPending) return;

        const elapsed = Date.now() - lastWriteAt;
        if (elapsed < interval) {
            // 未到节流下限：继续等待剩余时间，保留最后一次登记的状态。
            schedule(interval - elapsed);
            return;
        }
        consume();
    }

    return {
        request(value: T) {
            pendingValue = value;
            hasPending = true;
            if (handle === null) schedule(0);
        },
        flush() {
            if (!hasPending) return;
            clearHandle();
            consume();
        },
        cancel() {
            clearHandle();
            hasPending = false;
            pendingValue = null;
        },
        markWritten() {
            lastWriteAt = Date.now();
        },
        isPending() {
            return hasPending;
        },
    };
}
