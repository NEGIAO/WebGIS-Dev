<template>
    <div
        class="hero-play-progress"
        :class="{ 'is-open': open, 'is-scrubbing': isScrubbing }"
        :aria-hidden="!open"
    >
        <div class="hero-play-progress__inner">
            <span class="hero-play-progress__time">{{ formattedCurrentTime }}</span>
            <div
                class="hero-play-progress__track"
                role="slider"
                :tabindex="open ? 0 : -1"
                :aria-label="t('landing.statProgressAria')"
                :aria-valuemin="0"
                :aria-valuemax="100"
                :aria-valuenow="Math.round(progress * 100)"
                :aria-valuetext="`${formattedCurrentTime} / ${formattedTotalTime}`"
                @pointerdown="onProgressPointerDown"
                @pointermove="onProgressPointerMove"
                @pointerup="onProgressPointerUp"
                @pointercancel="onProgressPointerCancel"
                @lostpointercapture="onProgressPointerCancel"
                @keydown="onProgressKeydown"
            >
                <div class="hero-play-progress__rail">
                    <span
                        v-for="sec in progressTickMarkers"
                        :key="sec.step"
                        class="hero-play-progress__tick"
                        :style="{ left: `${(sec.ratio * 100).toFixed(2)}%` }"
                        :title="t(sec.labelKey)"
                    ></span>
                    <div
                        class="hero-play-progress__fill"
                        :style="{ width: `${(progress * 100).toFixed(2)}%` }"
                    ></div>
                    <span
                        class="hero-play-progress__thumb"
                        :style="{ left: `${(progress * 100).toFixed(2)}%` }"
                    ></span>
                </div>
            </div>
            <span class="hero-play-progress__time">{{ formattedTotalTime }}</span>
            <span
                v-if="currentSectionKey"
                class="hero-play-progress__section"
            >{{ t(currentSectionKey) }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
const props = defineProps<{
    open: boolean;
    progress: number;
    formattedCurrentTime: string;
    formattedTotalTime: string;
    totalDurationMs: number;
    currentSectionKey: string | null;
    progressTickMarkers: ReadonlyArray<{ step: number; labelKey: string; ratio: number }>;
    isScrubbing: boolean;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'scrub-start'): void;
    (e: 'scrub-preview', ratio: number): void;
    (e: 'scrub-commit', ratio: number): void;
    (e: 'scrub-cancel'): void;
}>();

let activePointerId: number | null = null;
let pendingRatio = 0;

const clampRatio = (ratio: number): number =>
    Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));

const computePointerRatio = (event: PointerEvent): number => {
    const el = event.currentTarget as HTMLElement | null;
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return pendingRatio;
    return clampRatio((event.clientX - rect.left) / rect.width);
};

const onProgressPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const el = event.currentTarget as HTMLElement | null;
    el?.focus?.({ preventScroll: true });
    activePointerId = event.pointerId;
    emit('scrub-start');
    try {
        el?.setPointerCapture?.(event.pointerId);
    } catch {
        // 忽略合成事件或不支持 pointer capture 的环境
    }
    pendingRatio = computePointerRatio(event);
    emit('scrub-preview', pendingRatio);
};

const onProgressPointerMove = (event: PointerEvent) => {
    if (!props.isScrubbing || event.pointerId !== activePointerId) return;
    pendingRatio = computePointerRatio(event);
    emit('scrub-preview', pendingRatio);
};

const onProgressPointerUp = (event: PointerEvent) => {
    if (!props.isScrubbing || event.pointerId !== activePointerId) return;
    const el = event.currentTarget as HTMLElement | null;
    try {
        el?.releasePointerCapture?.(event.pointerId);
    } catch {
        // 忽略已释放或合成事件
    }
    pendingRatio = computePointerRatio(event);
    activePointerId = null;
    emit('scrub-commit', pendingRatio);
};

const onProgressPointerCancel = (event: PointerEvent) => {
    if (event.pointerId !== activePointerId) return;
    activePointerId = null;
    emit('scrub-cancel');
};

const onProgressKeydown = (event: KeyboardEvent) => {
    const step = props.totalDurationMs > 0 ? Math.max(0.02, 5000 / props.totalDurationMs) : 0.05;
    let nextRatio: number | null = null;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        nextRatio = props.progress - step;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        nextRatio = props.progress + step;
    } else if (event.key === 'Home') {
        nextRatio = 0;
    } else if (event.key === 'End') {
        nextRatio = 0.98;
    }
    if (nextRatio === null) return;
    event.preventDefault();
    pendingRatio = clampRatio(nextRatio);
    emit('scrub-commit', pendingRatio);
};
</script>

<style scoped>
.hero-play-progress {
    display: grid;
    grid-template-rows: 0fr;
    width: 0;
    opacity: 0;
    pointer-events: none;
    transition:
        grid-template-rows 0.28s cubic-bezier(0.22, 0.61, 0.36, 1),
        width 0.28s cubic-bezier(0.22, 0.61, 0.36, 1),
        opacity 0.22s ease,
        margin-top 0.28s ease;
}

.hero-play-progress.is-open {
    grid-template-rows: 1fr;
    width: 340px;
    max-width: 100%;
    opacity: 1;
    margin-top: 0.38rem;
    pointer-events: auto;
}

.hero-play-progress__inner {
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 0;
    padding: 0.16rem 8px;
}

.hero-play-progress__time {
    font-family: var(--font-num);
    font-size: 0.68rem;
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
}

.hero-play-progress__track {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    height: 18px;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
    border-radius: 999px;
}

.hero-play-progress__track:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.hero-play-progress__rail {
    position: relative;
    width: 100%;
    height: 3px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.16);
    transition: height 0.18s ease, background-color 0.18s ease;
}

.hero-play-progress__track:hover .hero-play-progress__rail,
.hero-play-progress.is-scrubbing .hero-play-progress__rail {
    height: 5px;
    background: rgba(var(--brand-primary-rgb), 0.22);
}

.hero-play-progress__tick {
    position: absolute;
    top: 50%;
    width: 1.5px;
    height: 7px;
    border-radius: 1px;
    background: rgba(var(--brand-primary-rgb), 0.34);
    transform: translate(-50%, -50%);
    pointer-events: none;
}

.hero-play-progress__fill {
    position: relative;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--brand-primary), var(--brand-gold));
    pointer-events: none;
    transition: width 80ms linear;
}

.hero-play-progress__thumb {
    position: absolute;
    top: 50%;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--brand-gold);
    box-shadow: 0 0 0 2px var(--bg-primary), 0 1px 4px rgba(var(--brand-gold-rgb), 0.45);
    transform: translate(-50%, -50%) scale(0);
    opacity: 0;
    pointer-events: none;
    transition:
        left 80ms linear,
        transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1),
        opacity 0.18s ease;
}

.hero-play-progress.is-scrubbing .hero-play-progress__fill,
.hero-play-progress.is-scrubbing .hero-play-progress__thumb {
    transition-duration: 0s;
}

.hero-play-progress__track:hover .hero-play-progress__thumb,
.hero-play-progress__track:focus-visible .hero-play-progress__thumb,
.hero-play-progress.is-scrubbing .hero-play-progress__thumb {
    transform: translate(-50%, -50%) scale(1);
    opacity: 1;
}

.hero-play-progress__section {
    padding: 0.08rem 0.42rem;
    border-radius: 999px;
    background: rgba(var(--brand-gold-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-size: 0.64rem;
    font-weight: 600;
    white-space: nowrap;
    flex-shrink: 0;
}

@media (hover: none), (pointer: coarse) {
    .hero-play-progress__track {
        height: 40px;
    }

    .hero-play-progress__rail {
        height: 4px;
    }

    .hero-play-progress__thumb {
        width: 12px;
        height: 12px;
        transform: translate(-50%, -50%) scale(1);
        opacity: 1;
    }
}

@media (max-width: 768px) {
    .hero-play-progress.is-open {
        width: 100%;
    }
}

@media (max-width: 480px) {
    .hero-play-progress__inner {
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 2px 8px;
        padding: 0.12rem 8px 0.08rem;
    }

    .hero-play-progress__track {
        order: -1;
        flex: 1 0 100%;
    }
}

@media (prefers-reduced-motion: reduce) {
    .hero-play-progress,
    .hero-play-progress__rail,
    .hero-play-progress__fill,
    .hero-play-progress__thumb {
        transition: none;
    }
}
</style>
