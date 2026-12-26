/**
 * 导航步骤逐步演示状态机（纯 Vue 响应式逻辑，无 OL / Cesium 依赖）。
 *
 * 按顺序从步骤 0 推进至 N-1（起点 → 终点）：
 * - 按路段距离与倍速自适应飞行时长与停留时长，保证地图动画有足够落稳与阅读时间；
 * - 遇到无几何步骤（coords.length < 2）不抛错中断，只高亮条目后平滑推进到下一步；
 * - 使用单调递增 `tourSeq` 令牌防止异步竞争；pause / stop / jumpTo / dispose 立即作废旧计时器。
 */

import { computed, ref } from 'vue';
import type { RouteStep } from '../model/routePlan';

export const TOUR_SPEEDS = [0.75, 1, 1.5, 2] as const;
export type TourSpeed = (typeof TOUR_SPEEDS)[number];
export type TourStatus = 'idle' | 'playing' | 'paused' | 'completed';

export interface TourStepContext {
    isTour: boolean;
    hasGeometry: boolean;
    flyDurationMs: number;
    dwellMs: number;
}

export interface UseRouteStepTourOptions {
    getSteps: () => RouteStep[];
    onEnterStep: (stepIndex: number, ctx: TourStepContext) => Promise<void> | void;
    onPause?: (stepIndex: number) => void;
    onStop?: () => void;
    onComplete?: () => void;
}

/**
 * 纯函数：根据路段距离（米）与倍速计算飞行时长与停留时长。
 * 保证 `dwellMs >= flyDurationMs + 450`，避免视野还没停稳就急切跳到下一步。
 */
export function computeStepTimings(
    distanceMeters: number,
    speed: number,
): { flyDurationMs: number; dwellMs: number } {
    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    const dist = Math.max(0, Number(distanceMeters) || 0);
    const flyDurationMs = Math.max(350, Math.min(1100, Math.round(780 / safeSpeed)));
    const baseDwell = dist > 5000 ? 2600 : dist > 500 ? 2100 : 1600;
    const dwellMs = Math.max(flyDurationMs + 450, Math.round(baseDwell / safeSpeed));
    return { flyDurationMs, dwellMs };
}

export function useRouteStepTour(options: UseRouteStepTourOptions) {
    const status = ref<TourStatus>('idle');
    const speed = ref<TourSpeed>(1);
    const currentIndex = ref(-1);

    let tourSeq = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
        if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
        }
    };

    const totalSteps = computed(() => options.getSteps().length);
    const isPlaying = computed(() => status.value === 'playing');
    const isPaused = computed(() => status.value === 'paused');
    const isCompleted = computed(() => status.value === 'completed');
    const isActive = computed(() => status.value === 'playing' || status.value === 'paused');
    const canPrev = computed(() => totalSteps.value > 0 && currentIndex.value > 0);
    const canNext = computed(
        () => totalSteps.value > 0 && currentIndex.value < totalSteps.value - 1,
    );
    const progressPercent = computed(() => {
        const total = totalSteps.value;
        if (total <= 0) return 0;
        if (status.value === 'completed') return 100;
        if (currentIndex.value < 0) return 0;
        return Math.round(((currentIndex.value + 1) / total) * 100);
    });

    const stepHasGeometry = (step: RouteStep | undefined): boolean =>
        Boolean(step && Array.isArray(step.coords) && step.coords.length >= 2);

    const scheduleAdvance = (seq: number, idx: number, dwellMs: number) => {
        clearTimer();
        timerId = setTimeout(() => {
            timerId = null;
            if (seq !== tourSeq || status.value !== 'playing') return;
            const steps = options.getSteps();
            if (idx + 1 >= steps.length) {
                status.value = 'completed';
                options.onComplete?.();
                return;
            }
            void runStep(seq, idx + 1);
        }, dwellMs);
    };

    const runStep = async (seq: number, idx: number) => {
        const steps = options.getSteps();
        if (seq !== tourSeq || status.value !== 'playing') return;
        if (idx < 0 || idx >= steps.length) {
            status.value = 'completed';
            options.onComplete?.();
            return;
        }
        const step = steps[idx];
        const { flyDurationMs, dwellMs } = computeStepTimings(step.distance, speed.value);
        currentIndex.value = idx;
        await options.onEnterStep(step.index, {
            isTour: true,
            hasGeometry: stepHasGeometry(step),
            flyDurationMs,
            dwellMs,
        });
        if (seq !== tourSeq || status.value !== 'playing') return;
        scheduleAdvance(seq, idx, dwellMs);
    };

    const startOrResume = () => {
        const steps = options.getSteps();
        if (!steps.length) return;
        const startIdx =
            status.value === 'paused' && currentIndex.value >= 0 && currentIndex.value < steps.length - 1
                ? currentIndex.value + 1
                : 0;
        clearTimer();
        const seq = ++tourSeq;
        status.value = 'playing';
        void runStep(seq, startIdx);
    };

    const pause = () => {
        tourSeq += 1;
        clearTimer();
        if (status.value === 'playing') {
            status.value = 'paused';
            const step = options.getSteps()[currentIndex.value];
            options.onPause?.(step ? step.index : currentIndex.value);
        }
    };

    const togglePlay = () => {
        if (isPlaying.value) pause();
        else startOrResume();
    };

    const stop = () => {
        const wasActive = status.value !== 'idle' || currentIndex.value >= 0;
        tourSeq += 1;
        clearTimer();
        status.value = 'idle';
        currentIndex.value = -1;
        if (wasActive) options.onStop?.();
    };

    const enterManualIndex = async (targetPos: number) => {
        const steps = options.getSteps();
        if (!steps.length) return;
        const clamped = Math.max(0, Math.min(steps.length - 1, targetPos));
        tourSeq += 1;
        clearTimer();
        status.value = 'paused';
        currentIndex.value = clamped;
        const step = steps[clamped];
        const { flyDurationMs, dwellMs } = computeStepTimings(step.distance, speed.value);
        await options.onEnterStep(step.index, {
            isTour: false,
            hasGeometry: stepHasGeometry(step),
            flyDurationMs,
            dwellMs,
        });
    };

    const stepPrev = () => {
        const target = currentIndex.value <= 0 ? 0 : currentIndex.value - 1;
        void enterManualIndex(target);
    };

    const stepNext = () => {
        const steps = options.getSteps();
        if (!steps.length) return;
        const target = currentIndex.value < 0 ? 0 : Math.min(steps.length - 1, currentIndex.value + 1);
        void enterManualIndex(target);
    };

    const jumpTo = async (stepIndex: number) => {
        const steps = options.getSteps();
        const pos = steps.findIndex((s) => s.index === stepIndex);
        if (pos < 0) return;
        await enterManualIndex(pos);
    };

    const cycleSpeed = () => {
        const idx = TOUR_SPEEDS.indexOf(speed.value);
        speed.value = TOUR_SPEEDS[(idx + 1) % TOUR_SPEEDS.length];
        if (status.value === 'playing' && timerId !== null && currentIndex.value >= 0) {
            const step = options.getSteps()[currentIndex.value];
            if (step) {
                const { dwellMs } = computeStepTimings(step.distance, speed.value);
                scheduleAdvance(tourSeq, currentIndex.value, dwellMs);
            }
        }
    };

    const dispose = () => {
        tourSeq += 1;
        clearTimer();
        status.value = 'idle';
        currentIndex.value = -1;
    };

    return {
        status,
        speed,
        currentIndex,
        totalSteps,
        isPlaying,
        isPaused,
        isCompleted,
        isActive,
        canPrev,
        canNext,
        progressPercent,
        startOrResume,
        togglePlay,
        pause,
        stop,
        stepPrev,
        stepNext,
        jumpTo,
        cycleSpeed,
        dispose,
    };
}
