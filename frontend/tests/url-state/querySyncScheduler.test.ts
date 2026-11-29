import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuerySyncScheduler } from '../../src/domains/common/url-state/querySyncScheduler';

describe('querySyncScheduler 帧合并调度', () => {
    let frames: Array<FrameRequestCallback | null>;

    beforeEach(() => {
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length - 1;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => {
            frames[id] = null;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    function runFrame() {
        const pending = frames;
        frames = [];
        pending.forEach((callback) => callback?.(0));
    }

    it('同帧多次请求只写入最后一次，且不等待 500ms 定时器', () => {
        const write = vi.fn();
        const scheduler = createQuerySyncScheduler<string>(write);

        scheduler.request('a');
        scheduler.request('b');
        expect(write).not.toHaveBeenCalled();

        runFrame();
        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith('b');
    });

    it('flush 立即写入最后一次状态并取消待执行帧', () => {
        const write = vi.fn();
        const scheduler = createQuerySyncScheduler<number>(write);

        scheduler.request(1);
        scheduler.flush();
        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith(1);
        expect(scheduler.isPending()).toBe(false);

        runFrame();
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('cancel 丢弃未写入状态', () => {
        const write = vi.fn();
        const scheduler = createQuerySyncScheduler<string>(write);

        scheduler.request('discarded');
        scheduler.cancel();
        runFrame();

        expect(write).not.toHaveBeenCalled();
        expect(scheduler.isPending()).toBe(false);
    });

    it('高频连续请求按 150ms 节流，避免 history.replaceState 被浏览器限流', () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
            setTimeout(() => callback(0), 0),
        );
        vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));

        const write = vi.fn();
        const scheduler = createQuerySyncScheduler<string>(write, { minIntervalMs: 150 });
        for (let i = 0; i < 30; i++) {
            scheduler.request(`v${i}`);
            vi.advanceTimersByTime(10);
        }
        vi.advanceTimersByTime(200);

        // 300ms 内仅 2~3 次写入，远低于浏览器约 100 次/10 秒的上限。
        expect(write.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(write.mock.calls.length).toBeLessThanOrEqual(3);
        expect(write).toHaveBeenLastCalledWith('v29');
    });

    it('无 requestAnimationFrame 时退化为宏任务，而非尾部防抖', async () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        vi.stubGlobal('cancelAnimationFrame', undefined);
        const write = vi.fn();
        const scheduler = createQuerySyncScheduler<string>(write);

        scheduler.request('fallback');
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(write).toHaveBeenCalledWith('fallback');
    });
});
