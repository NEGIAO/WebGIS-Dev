<template>
    <section
        ref="heroSectionEl"
        class="hero-section"
        :class="{ 'is-offscreen': !isHeroInView }"
    >
        <div
            ref="heroBgEl"
            class="hero-bg"
            aria-hidden="true"
        >
            <div class="hero-bg__grid"></div>
            <div class="hero-bg__sun"></div>
            <div class="hero-bg__rings">
                <div class="hero-bg__ring hero-bg__ring--outer"></div>
                <canvas
                    ref="outerMeteorEl"
                    class="hero-bg__ring-compass hero-bg__ring-compass--outer"
                ></canvas>
                <div class="hero-bg__ring hero-bg__ring--mid"></div>
                <canvas
                    ref="midMeteorEl"
                    class="hero-bg__ring-compass hero-bg__ring-compass--mid"
                ></canvas>
                <div class="hero-bg__ring hero-bg__ring--inner"></div>
                <canvas
                    ref="innerMeteorEl"
                    class="hero-bg__ring-compass hero-bg__ring-compass--inner"
                ></canvas>
            </div>
            <div class="hero-bg__blob hero-bg__blob--1"></div>
            <div class="hero-bg__blob hero-bg__blob--2"></div>
        </div>

        <div class="hero-inner">
            <p class="hero-eyebrow">
                <MapPinned :size="16" />
                <span>{{ t('landing.heroEyebrow') }}</span>
                <span
                    v-if="heroVersion"
                    class="hero-eyebrow__version"
                    :title="t('landing.heroVersionTitle', { version: heroVersion })"
                >{{ heroVersion }}</span>
            </p>
            <h2 class="hero-title">
                {{ t('landing.heroExplore') }}<br />
                <span class="hero-title-accent">{{ t('landing.heroAccent') }}</span>
            </h2>

            <p class="hero-subtitle">
                <span class="hero-subtitle__line">{{ t('landing.heroSubtitleLead') }}</span>
                <span class="hero-subtitle__line">{{ t('landing.heroSubtitleTail') }}</span>
            </p>

            <div
                ref="heroStatsEl"
                class="hero-stats"
            >
                <button
                    v-for="(stat, index) in heroStats"
                    :key="stat.labelKey"
                    type="button"
                    class="stat-item"
                    :class="[
                        `stat-item--${STAT_VARIANTS[index] ?? 'dual'}`,
                        {
                            'is-active': activeStatKey === stat.labelKey,
                            'is-pulsing': Boolean(userPulseSeqs[stat.labelKey]),
                            'is-pulsing--alt': Boolean((userPulseSeqs[stat.labelKey] ?? 0) % 2 === 0 && userPulseSeqs[stat.labelKey]),
                            'is-beat': Boolean(djBeatMap[stat.labelKey]),
                            'is-beat--alt': Boolean(djBeatMap[stat.labelKey] && djBeatMap[stat.labelKey].seq % 2 === 0),
                            'is-beat--soft': djBeatMap[stat.labelKey]?.velocity === 'soft',
                            'is-beat--accent': djBeatMap[stat.labelKey]?.velocity === 'accent',
                        },
                    ]"
                    :aria-pressed="activeStatKey === stat.labelKey || undefined"
                    @pointerenter="onStatPointerEnter($event, stat.labelKey)"
                    @pointermove="onStatPointerMove"
                    @pointerleave="onStatPointerLeave($event, stat.labelKey)"
                    @click="onStatClick(stat.labelKey)"
                >
                    <span
                        class="stat-note-pop"
                        aria-hidden="true"
                    >
                        <Music
                            class="stat-note-pop__icon"
                            :size="12"
                        />
                        <span>{{ currentTrack.notes[index] ?? 'La' }}</span>
                        <kbd class="stat-note-pop__key">{{ STAT_KEY_BINDINGS[index] }}</kbd>
                    </span>
                    <span class="stat-face">
                        <span
                            class="stat-pulse"
                            aria-hidden="true"
                        ></span>
                        <span
                            class="stat-face__fx"
                            aria-hidden="true"
                        ></span>
                        <span
                            class="stat-face__glow"
                            aria-hidden="true"
                        ></span>
                        <span class="stat-value">{{
                            stat.num != null ? `${statDisplay[index]}${stat.suffix}` : stat.value
                        }}</span>
                    </span>
                    <span class="stat-label">{{ stat.label }}</span>
                </button>
            </div>

            <div
                class="hero-play-hint"
                :class="{ 'is-manual': isManualMode, 'is-audio-open': isAudioActive }"
            >
                <div class="hero-play-hint__row">
                    <span
                        class="hero-play-hint__label"
                        aria-live="polite"
                    >
                        <Keyboard
                            class="hero-play-hint__icon"
                            :size="13"
                            aria-hidden="true"
                        />
                        <span>{{
                            isManualMode
                                ? t('landing.statKeyManual')
                                : isPreviewFinished && !isAudioActive
                                  ? t('landing.statPreviewDoneHint')
                                  : t('landing.statKeyHint')
                        }}</span>
                    </span>
                    <button
                        type="button"
                        class="hero-play-hint__btn hero-play-hint__btn--track"
                        :title="t('landing.statKeySwitchTrack')"
                        @pointerenter="prefetchFullPlaybackChunks"
                        @focus="prefetchFullPlaybackChunks"
                        @click="switchTrack"
                    >
                        <Disc3
                            :size="12"
                            aria-hidden="true"
                        />
                        <span>{{ t(currentTrack.titleKey) }}</span>
                    </button>
                    <button
                        type="button"
                        class="hero-play-hint__btn hero-play-hint__btn--sound"
                        :aria-label="isAudioActive ? t('landing.statKeySoundOn') : t('landing.statPlayFullTitle')"
                        :title="isAudioActive ? t('landing.statKeySoundOn') : t('landing.statPlayFullTitle')"
                        :aria-busy="isLoadingFull || undefined"
                        @pointerenter="prefetchFullPlaybackChunks"
                        @focus="prefetchFullPlaybackChunks"
                        @click="onSoundButtonClick"
                    >
                        <Volume2
                            v-if="isAudioActive"
                            :size="13"
                            aria-hidden="true"
                        />
                        <template v-else>
                            <VolumeX
                                :size="13"
                                aria-hidden="true"
                            />
                            <span>{{ t('landing.statPlayFull') }}</span>
                        </template>
                    </button>
                    <button
                        v-if="isManualMode"
                        type="button"
                        class="hero-play-hint__btn hero-play-hint__btn--resume"
                        @click="resumeAutoMelody"
                    >
                        <Play
                            :size="11"
                            aria-hidden="true"
                        />
                        <span>{{ t('landing.statKeyResume') }}</span>
                        <kbd class="hero-play-hint__kbd">Esc</kbd>
                    </button>
                </div>
                <HeroPlayProgress
                    v-if="hasActivatedAudio"
                    :open="isAudioActive"
                    :progress="progress"
                    :formatted-current-time="formattedCurrentTime"
                    :formatted-total-time="formattedTotalTime"
                    :total-duration-ms="totalDurationMs"
                    :current-section-key="currentSectionKey"
                    :progress-tick-markers="progressTickMarkers"
                    :is-scrubbing="isScrubbing"
                    :t="t"
                    @scrub-start="onScrubStart"
                    @scrub-preview="onScrubPreview"
                    @scrub-commit="onScrubCommit"
                    @scrub-cancel="onScrubCancel"
                />
            </div>

            <div
                class="hero-actions"
                @mouseenter="emit('spin-start')"
                @mouseleave="emit('spin-stop')"
                @focusin="emit('spin-start')"
                @focusout="emit('spin-stop')"
            >
                <a
                    href="#/register"
                    class="btn-large"
                    @pointerenter="emit('warm-register')"
                    @focusin="emit('warm-register')"
                    @touchstart.passive="emit('warm-register')"
                    @click="emit('register-click', $event)"
                >
                    <Rocket :size="18" />
                    {{ t('landing.tryNow') }}
                </a>
                <a
                    :href="githubPageUrl"
                    target="_blank"
                    rel="noopener"
                    class="btn-outline"
                >
                    <BrandIcon
                        class="icon-github"
                        name="github"
                        :size="15"
                    />
                    {{ t('landing.githubSource') }}
                </a>
            </div>

            <div
                class="github-live"
                aria-live="polite"
            >
                <a
                    :href="githubPageUrl"
                    target="_blank"
                    rel="noopener"
                    class="github-pill"
                >
                    <Star :size="15" />
                    <span class="github-pill-label">{{ t('landing.ossStars') }}</span>
                    <span class="github-pill-value">{{ formattedStars }}</span>
                    <span
                        class="live-dot"
                        :class="{ on: githubIsLive }"
                    ></span>
                    <span class="live-text">{{
                        githubIsLive ? t('landing.ossLive') : t('landing.ossCached')
                    }}</span>
                </a>
                <a
                    :href="`${githubPageUrl}/fork`"
                    target="_blank"
                    rel="noopener"
                    class="github-pill"
                >
                    <GitFork :size="15" />
                    <span class="github-pill-label">{{ t('landing.ossForks') }}</span>
                    <span class="github-pill-value">{{ formattedForks }}</span>
                </a>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';
import { Disc3, GitFork, Keyboard, MapPinned, Music, Play, Rocket, Star, Volume2, VolumeX } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';
import { setGlobalMusicLaunchOrigin } from '@common/music/services/globalMusicBridge';
import { prefetchFullPlaybackChunks } from '@common/music/services/musicPreload';
import { useHeroRingMeteors } from '../../composables/useHeroRingMeteors';
import { STAT_KEY_BINDINGS, useHeroStatSequencer } from '../../composables/useHeroStatSequencer';

const HeroPlayProgress = defineAsyncComponent(() => import('./HeroPlayProgress.vue'));
const STAT_VARIANTS = ['dual', 'basemaps', 'crs', 'analysis', 'fx', 'ai'] as const;

const props = defineProps<{
    heroVersion: string;
    heroStats: Array<{ value?: string; num?: number; suffix?: string; labelKey: string; label: string }>;
    statDisplay: number[];
    githubPageUrl: string;
    formattedStars: string;
    formattedForks: string;
    githubIsLive: boolean;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'spin-start'): void;
    (e: 'spin-stop'): void;
    (e: 'warm-register'): void;
    (e: 'register-click', event: MouseEvent): void;
}>();

const heroSectionEl = ref<HTMLElement | null>(null);
const heroBgEl = ref<HTMLElement | null>(null);
const heroStatsEl = ref<HTMLElement | null>(null);
const outerMeteorEl = ref<HTMLCanvasElement | null>(null);
const midMeteorEl = ref<HTMLCanvasElement | null>(null);
const innerMeteorEl = ref<HTMLCanvasElement | null>(null);
const hoveredStatKey = ref<string | null>(null);
const isHeroInView = ref(true);
let heroInViewObserver: IntersectionObserver | null = null;

onMounted(() => {
    if (typeof IntersectionObserver !== 'function' || !heroSectionEl.value) return;
    heroInViewObserver = new IntersectionObserver(
        (entries) => {
            isHeroInView.value = entries.some((entry) => entry.isIntersecting);
        },
        { threshold: 0.02 },
    );
    heroInViewObserver.observe(heroSectionEl.value);
});

let statTiltRafId: number | null = null;
let pendingStatTilt: { el: HTMLElement; rect: DOMRect; x: number; y: number } | null = null;
const statRectCache = new WeakMap<HTMLElement, DOMRect>();

onBeforeUnmount(() => {
    heroInViewObserver?.disconnect();
    heroInViewObserver = null;
    if (statTiltRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(statTiltRafId);
        statTiltRafId = null;
    }
    pendingStatTilt = null;
});

const matchesQuery = (query: string) =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches;

const isTouchMode = () => matchesQuery('(hover: none), (pointer: coarse)');
const prefersReducedMotion = () => matchesQuery('(prefers-reduced-motion: reduce)');

useHeroRingMeteors(outerMeteorEl, midMeteorEl, innerMeteorEl, matchesQuery);

const {
    activeStatKey,
    userPulseSeqs,
    djBeatMap,
    currentTrack,
    isManualMode,
    hasActivatedAudio,
    isPreviewFinished,
    isLoadingFull,
    isAudioActive,
    progress,
    formattedCurrentTime,
    formattedTotalTime,
    totalDurationMs,
    currentSectionKey,
    progressTickMarkers,
    isScrubbing,
    onStatClick,
    resumeAutoMelody,
    switchTrack,
    toggleSound,
    onScrubStart,
    onScrubPreview,
    onScrubCommit,
    onScrubCancel,
} = useHeroStatSequencer({
    getKeys: () => props.heroStats.map((stat) => stat.labelKey),
    isReducedMotion: prefersReducedMotion,
    isTouchMode,
    hoveredStatKey,
    isInView: isHeroInView,
    persistGlobal: true,
});

const onStatPointerEnter = (event: PointerEvent, key: string) => {
    hoveredStatKey.value = key;
    if (event.pointerType !== 'mouse' || isTouchMode() || prefersReducedMotion()) return;
    const el = event.currentTarget as HTMLElement | null;
    if (el) statRectCache.set(el, el.getBoundingClientRect());
};

const onStatPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || isTouchMode() || prefersReducedMotion()) return;
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const rect = statRectCache.get(el) ?? el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    statRectCache.set(el, rect);
    pendingStatTilt = { el, rect, x: event.clientX, y: event.clientY };
    if (statTiltRafId !== null) return;
    statTiltRafId = requestAnimationFrame(() => {
        statTiltRafId = null;
        const next = pendingStatTilt;
        pendingStatTilt = null;
        if (!next || !next.rect.width || !next.rect.height) return;
        const px = Math.min(1, Math.max(0, (next.x - next.rect.left) / next.rect.width));
        const py = Math.min(1, Math.max(0, (next.y - next.rect.top) / next.rect.height));
        next.el.style.setProperty('--stat-tilt-x', `${((0.5 - py) * 18).toFixed(2)}deg`);
        next.el.style.setProperty('--stat-tilt-y', `${((px - 0.5) * 18).toFixed(2)}deg`);
        next.el.style.setProperty('--stat-glow-x', `${(px * 100).toFixed(1)}%`);
        next.el.style.setProperty('--stat-glow-y', `${(py * 100).toFixed(1)}%`);
    });
};

const resetStatTilt = (event: PointerEvent) => {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    if (pendingStatTilt?.el === el) pendingStatTilt = null;
    statRectCache.delete(el);
    el.style.removeProperty('--stat-tilt-x');
    el.style.removeProperty('--stat-tilt-y');
    el.style.removeProperty('--stat-glow-x');
    el.style.removeProperty('--stat-glow-y');
};

const onStatPointerLeave = (event: PointerEvent, key: string) => {
    if (hoveredStatKey.value === key) hoveredStatKey.value = null;
    resetStatTilt(event);
};

const onSoundButtonClick = (event: MouseEvent) => {
    if (!isAudioActive.value) {
        const rect = (event.currentTarget as HTMLElement | null)?.getBoundingClientRect();
        if (rect && rect.width > 0) setGlobalMusicLaunchOrigin({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    }
    toggleSound();
};

defineExpose({ heroBgEl, heroStatsEl });
</script>

<style scoped>
.hero-section {
    position: relative;
    text-align: center;
    padding: 4rem 2rem 0;
    overflow: hidden;
    flex: 1;
    min-height: calc(100vh - var(--landing-navbar-h));
    min-height: calc(100dvh - var(--landing-navbar-h));
    display: flex;
    flex-direction: column;
    user-select: none;
    -webkit-user-select: none;
}

.hero-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
    contain: layout style paint;
    view-transition-name: hero-decor;
}

@media (prefers-reduced-motion: no-preference) {
    .hero-bg {
        animation: hero-kenburns 9s ease-out 1 both;
        transform-origin: 50% 40%;
    }
}

@keyframes hero-kenburns {
    from {
        transform: scale(1.06);
    }
    to {
        transform: scale(1);
    }
}

.hero-bg__grid {
    position: absolute;
    inset: 0;
    overflow: hidden;
    -webkit-mask-image: radial-gradient(ellipse 80% 70% at 50% 30%, #000 20%, transparent 100%);
    mask-image: radial-gradient(ellipse 80% 70% at 50% 30%, #000 20%, transparent 100%);
}

.hero-bg__grid::before {
    content: '';
    position: absolute;
    inset: -42px 0 0 -42px;
    background-image:
        linear-gradient(rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px);
    background-size: 42px 42px;
}

.hero-bg__sun {
    position: absolute;
    top: -14vw;
    right: -12vw;
    width: 46vw;
    height: 46vw;
    pointer-events: none;
    background:
        radial-gradient(circle at 50% 50%, rgba(var(--brand-gold-rgb), 0.16), rgba(var(--brand-gold-rgb), 0) 58%),
        repeating-conic-gradient(
            from 0deg at 50% 50%,
            rgba(var(--brand-primary-rgb), 0.06) 0deg 5deg,
            rgba(var(--brand-primary-rgb), 0) 5deg 11deg
        );
    -webkit-mask-image: radial-gradient(circle at 50% 50%, #000 0%, transparent 64%);
    mask-image: radial-gradient(circle at 50% 50%, #000 0%, transparent 64%);
    opacity: 0.85;
}

@media (prefers-reduced-motion: no-preference) {
    .hero-bg__grid::before {
        animation: hero-grid-drift 10s linear infinite;
    }
}

@keyframes hero-grid-drift {
    from {
        transform: translate3d(0, 0, 0);
    }
    to {
        transform: translate3d(42px, 42px, 0);
    }
}

.hero-bg__blob {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
    opacity: 0.55;
}

@media (prefers-reduced-motion: no-preference) {
    .hero-bg__blob--1 {
        animation: hero-blob-breathe 18s ease-in-out infinite alternate;
    }

    .hero-bg__blob--2 {
        animation: hero-blob-breathe 18s ease-in-out -9s infinite alternate;
    }
}

@keyframes hero-blob-breathe {
    from {
        transform: scale(1);
    }
    to {
        transform: scale(1.08);
    }
}

.hero-bg__rings {
    --ring-outer-size: min(960px, 86vw);
    --ring-mid-size: min(680px, 60vw);
    --ring-inner-size: min(420px, 40vw);
    --ring-outer-pad: 52px;
    --ring-mid-pad: 40px;
    --ring-inner-pad: 28px;
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
}

.hero-bg__ring {
    position: relative;
    grid-area: 1 / 1;
    border-radius: 50%;
}

.hero-bg__ring::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background-repeat: no-repeat;
    background-position: center;
}

.hero-bg__ring--outer {
    width: var(--ring-outer-size);
    height: var(--ring-outer-size);
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.5);
}

.hero-bg__ring--outer::before {
    background-size: 124% 124%;
    opacity: 0.85;
}

.hero-bg__ring--outer::after {
    content: '';
    position: absolute;
    inset: -7px;
    border-radius: 50%;
    background: radial-gradient(
        circle 7px at 50% 7px,
        transparent 5.5px,
        var(--brand-gold) 5.5px 7px,
        transparent 7px
    );
}

.hero-bg__ring--mid {
    width: var(--ring-mid-size);
    height: var(--ring-mid-size);
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.34);
}

.hero-bg__ring--mid::before {
    background-size: 96% 96%;
    opacity: 0.7;
}

.hero-bg__ring--mid::after {
    content: '';
    position: absolute;
    inset: -4px;
    border-radius: 50%;
    background: radial-gradient(
        circle 4px at 50% 4px,
        var(--brand-gold) 4px,
        transparent 4px
    );
}

.hero-bg__ring--inner {
    width: var(--ring-inner-size);
    height: var(--ring-inner-size);
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.28);
}

.hero-bg__ring--inner::before {
    background-size: 90% 90%;
    opacity: 0.55;
}

.hero-bg__ring-compass {
    grid-area: 1 / 1;
    display: block;
    pointer-events: none;
}

/* 外环：4 道逆时针流星（平级单层旋转 + 去圆形裁剪，避开 iOS Safari 黑块合成缺陷） */
.hero-bg__ring-compass--outer {
    width: calc(var(--ring-outer-size) + var(--ring-outer-pad));
    height: calc(var(--ring-outer-size) + var(--ring-outer-pad));
    opacity: 1;
    transform: rotate(-18deg);
}

/* 中环：3 道顺时针流星（整体后退 opacity 0.48） */
.hero-bg__ring-compass--mid {
    width: calc(var(--ring-mid-size) + var(--ring-mid-pad));
    height: calc(var(--ring-mid-size) + var(--ring-mid-pad));
    opacity: 0.48;
    transform: rotate(32deg);
}

/* 内环：2 道逆时针轻盈流星（整体隐退 opacity 0.22，不抢中心文字） */
.hero-bg__ring-compass--inner {
    width: calc(var(--ring-inner-size) + var(--ring-inner-pad));
    height: calc(var(--ring-inner-size) + var(--ring-inner-pad));
    opacity: 0.22;
    transform: rotate(-42deg);
}

@media (prefers-reduced-motion: no-preference) {
    .hero-bg__ring--outer {
        animation: ring-spin 130s linear infinite;
    }

    .hero-bg__ring--mid {
        animation: ring-spin-rev 70s linear infinite;
    }

    .hero-bg__ring--inner {
        animation: ring-spin 140s linear infinite;
    }

    .hero-bg__ring--outer::after {
        animation: ring-spin 69s linear infinite;
    }

    .hero-bg__ring--mid::after {
        animation: ring-spin-rev 62s linear infinite;
    }

    .hero-bg__ring-compass--outer {
        animation: ring-spin-rev 86s linear -8s infinite;
    }

    .hero-bg__ring-compass--mid {
        animation: ring-spin 66s linear -11s infinite;
    }

    .hero-bg__ring-compass--inner {
        animation: ring-spin-rev 56s linear -17s infinite;
    }
}

@keyframes ring-spin {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(360deg);
    }
}

@keyframes ring-spin-rev {
    from {
        transform: rotate(360deg);
    }
    to {
        transform: rotate(0deg);
    }
}

.hero-bg__blob--1 {
    width: 620px;
    height: 620px;
    top: -220px;
    left: -200px;
    background: radial-gradient(
        circle at 50% 50%,
        rgba(var(--brand-primary-rgb), 0.2) 0%,
        rgba(var(--brand-primary-rgb), 0.08) 42%,
        transparent 72%
    );
}

.hero-bg__blob--2 {
    width: 560px;
    height: 560px;
    bottom: -170px;
    right: -170px;
    background: radial-gradient(
        circle at 50% 50%,
        rgba(var(--brand-accent-rgb, 87, 184, 97), 0.16) 0%,
        rgba(var(--brand-accent-rgb, 87, 184, 97), 0.06) 42%,
        transparent 72%
    );
}

@media (max-width: 768px) {
    .hero-bg__rings {
        --ring-outer-size: min(86vw, 70vh);
        --ring-mid-size: min(60vw, 48.9vh);
        --ring-inner-size: min(40vw, 32.6vh);
        --ring-outer-pad: 28px;
        --ring-mid-pad: 24px;
        --ring-inner-pad: 20px;
    }

    .hero-bg__ring--outer {
        border-color: rgba(var(--brand-primary-rgb), 0.45);
    }

    .hero-bg__ring--mid {
        border-color: rgba(var(--brand-primary-rgb), 0.35);
    }

    .hero-bg__ring--inner {
        border-color: rgba(var(--brand-primary-rgb), 0.28);
    }

    .hero-bg__ring--outer::after,
    .hero-bg__ring--mid::after {
        display: none;
    }

    .hero-bg__ring-compass--outer {
        opacity: 0.78;
    }

    .hero-bg__ring-compass--mid {
        opacity: 0.36;
    }

    .hero-bg__ring-compass--inner {
        opacity: 0.16;
    }

    .hero-bg__ring--outer::before {
        opacity: 0.75;
    }

    .hero-bg__ring--mid::before {
        opacity: 0.65;
    }

    .hero-bg__ring--inner::before {
        opacity: 0.4;
    }

    .hero-bg__grid::before,
    .hero-bg__blob--1,
    .hero-bg__blob--2 {
        animation: none;
    }

    .hero-bg__blob--1 {
        width: 420px;
        height: 420px;
    }

    .hero-bg__blob--2 {
        width: 380px;
        height: 380px;
    }

    .hero-bg__sun {
        background: radial-gradient(
            circle at 50% 50%,
            rgba(var(--brand-gold-rgb), 0.16),
            rgba(var(--brand-gold-rgb), 0) 58%
        );
        opacity: 0.7;
        animation: none;
    }
}

.hero-inner {
    position: relative;
    z-index: var(--z-local-content);
    width: 100%;
    max-width: 1200px;
    margin: auto;
}

@media (prefers-reduced-motion: no-preference) {
    .hero-inner > :not(.hero-stats) {
        animation: hero-rise 0.7s cubic-bezier(0.22, 0.61, 0.36, 1) backwards;
    }

    .hero-inner > :nth-child(1) {
        animation-delay: 0.05s;
    }

    .hero-inner > :nth-child(2) {
        animation-delay: 0.16s;
    }

    .hero-inner > :nth-child(3) {
        animation-delay: 0.24s;
    }

    .hero-inner > :nth-child(5) {
        animation-delay: 0.36s;
    }

    .hero-inner > :nth-child(6) {
        animation-delay: 0.42s;
    }

    .hero-inner > :nth-child(7) {
        animation-delay: 0.5s;
    }
}

@keyframes hero-rise {
    from {
        opacity: 0;
        transform: translateY(16px);
    }
    to {
        opacity: 1;
        transform: translateY(0);
    }
}

.hero-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
    row-gap: 4px;
    margin: 0 0 1.5rem;
    padding: 0.45rem 1.1rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    border: 0;
    color: var(--brand-primary-dark);
    font-size: 0.85rem;
    font-weight: 600;
    letter-spacing: 0.5px;
}

.hero-eyebrow__version {
    display: inline-flex;
    align-items: center;
    padding: 0.1rem 0.55rem;
    border-radius: 999px;
    background: var(--bg-primary);
    font-size: 0.78rem;
    font-weight: 700;
    line-height: 1.4;
    letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    user-select: text;
    -webkit-user-select: text;
}

.hero-title {
    margin: 0 0 1.1rem;
    font-size: clamp(2rem, 5vw, 3.2rem);
    font-weight: 800;
    line-height: 1.25;
    color: var(--text-primary);
    letter-spacing: 0.5px;
    font-family: var(--font-serif);
    text-wrap: balance;
}

.hero-title::after {
    content: '';
    display: block;
    width: 72px;
    height: 2px;
    margin: 0.85rem auto 0;
    border-radius: 1px;
    background: linear-gradient(
        90deg,
        transparent 0%,
        var(--brand-gold) 20%,
        var(--brand-gold) 80%,
        transparent 100%
    );
}

.hero-title-accent {
    background: linear-gradient(135deg, var(--brand-primary) 0%, var(--brand-primary-dark) 100%);
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    color: transparent;
    font-family: var(--font-serif);
}

.hero-subtitle {
    max-width: 720px;
    margin: 0 auto 2.5rem;
    font-size: 1.05rem;
    line-height: 1.8;
    color: var(--text-secondary);
    text-wrap: pretty;
}

.hero-subtitle__line {
    display: block;
}

.hero-actions {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 1rem;
    flex-wrap: wrap;
    margin-bottom: 1.25rem;
}

.github-live {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.75rem;
    flex-wrap: wrap;
    margin-bottom: 2.5rem;
}

.github-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0.45rem 1rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    border: 0;
    color: var(--text-primary);
    font-size: 0.85rem;
    font-weight: 600;
    text-decoration: none;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.github-pill svg {
    color: var(--brand-primary-dark);
}

.github-pill:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.github-pill-value {
    font-variant-numeric: tabular-nums;
}

.live-text {
    font-size: 0.72rem;
    font-weight: 700;
    color: var(--text-muted);
}

.btn-large,
.btn-outline {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0.85rem 2rem;
    border-radius: 10px;
    text-decoration: none;
    font-weight: 600;
    font-size: 1rem;
    transition:
        color 0.2s ease,
        filter 0.2s ease,
        box-shadow 0.2s ease,
        transform 0.2s ease;
}

.btn-large {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: #fff;
    box-shadow: 0 4px 16px rgba(var(--brand-primary-rgb), 0.35);
}

.btn-large:hover {
    filter: brightness(1.06);
    transform: translateY(-2px);
    box-shadow: 0 8px 24px rgba(var(--brand-primary-rgb), 0.45);
}

.btn-outline {
    background: var(--bg-primary);
    color: var(--text-primary);
    border: 0;
    box-shadow:
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05),
        0 10px 22px -18px rgba(var(--shadow-rgb, 20, 45, 25), 0.55);
}

.btn-outline:hover {
    color: var(--brand-primary-dark);
    transform: translateY(-2px);
    box-shadow:
        0 2px 4px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 18px 30px -20px rgba(var(--shadow-rgb, 20, 45, 25), 0.6);
}

.btn-large:focus-visible,
.btn-outline:focus-visible,
.github-pill:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.hero-stats {
    display: flex;
    justify-content: center;
    align-items: flex-start;
    gap: 0.5rem 1.45rem;
    flex-wrap: wrap;
    max-width: 960px;
    margin: 0 auto 1rem;
}

.hero-play-hint {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    max-width: min(460px, 100%);
    margin: 0 auto 1.65rem;
    padding: 0.28rem 0.78rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-secondary);
    font-size: 0.75rem;
    transition:
        background-color 0.25s ease,
        color 0.25s ease,
        box-shadow 0.25s ease,
        border-radius 0.28s ease,
        padding 0.28s ease;
}

.hero-play-hint.is-audio-open {
    border-radius: 18px;
    padding: 0.42rem 0.9rem 0.48rem;
}

.hero-play-hint__row {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 8px;
}

.hero-play-hint.is-manual {
    background: rgba(var(--brand-gold-rgb), 0.12);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-gold-rgb), 0.34);
}

.hero-play-hint__label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.hero-play-hint__icon {
    color: var(--brand-gold);
    flex-shrink: 0;
}

.hero-play-hint__btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0.18rem 0.52rem;
    border: 0;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font: inherit;
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
    touch-action: manipulation;
    box-shadow: 0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    transition: background-color 0.2s ease, color 0.2s ease, opacity 0.2s ease;
}

.hero-play-hint__btn[aria-busy='true'] {
    opacity: 0.72;
    cursor: wait;
}

.hero-play-hint__btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.hero-play-hint__btn:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.hero-play-hint__btn--track svg {
    color: var(--brand-gold);
    flex-shrink: 0;
}

.hero-play-hint__kbd {
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--text-secondary);
    font-family: var(--font-num);
    font-size: 0.64rem;
    line-height: 1.4;
}

.stat-item {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.7rem;
    width: 104px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
    touch-action: manipulation;
    perspective: 420px;
    appearance: none;
    -webkit-tap-highlight-color: transparent;
}

.stat-note-pop {
    position: absolute;
    bottom: calc(100% + 10px);
    left: 50%;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    transform: translate(-50%, 6px);
    padding: 0.32rem 0.62rem;
    border-radius: 8px;
    background: var(--bg-primary);
    box-shadow: 0 8px 20px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    color: var(--brand-primary-dark);
    font-family: var(--font-num);
    font-size: 0.76rem;
    font-weight: 600;
    letter-spacing: 0.03em;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 0.09s ease-out, transform 0.12s cubic-bezier(0.22, 0.61, 0.36, 1), visibility 0.09s;
    z-index: calc(var(--z-panel) - 1);
}

.stat-note-pop__icon {
    color: var(--brand-gold);
    flex-shrink: 0;
}

.stat-note-pop__key {
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--text-secondary);
    font-family: var(--font-num);
    font-size: 0.65rem;
    font-weight: 500;
    line-height: 1.4;
}

.stat-note-pop::after {
    content: '';
    position: absolute;
    top: 100%;
    left: 50%;
    margin-left: -5px;
    border: 5px solid transparent;
    border-top-color: var(--bg-primary);
}

.stat-item:hover .stat-note-pop,
.stat-item:focus-visible .stat-note-pop,
.stat-item.is-active .stat-note-pop,
.stat-item.is-pulsing .stat-note-pop,
.stat-item.is-beat .stat-note-pop {
    opacity: 1;
    visibility: visible;
    transform: translate(-50%, 0);
}

.stat-item.is-beat--soft .stat-note-pop {
    opacity: 0.72;
    transform: translate(-50%, 2px);
}

.stat-item.is-beat--accent .stat-note-pop {
    transform: translate(-50%, -3px) scale(1.06);
    box-shadow: 0 10px 24px rgba(var(--brand-gold-rgb), 0.24);
}

.stat-item:focus-visible {
    outline: none;
}

.stat-item:focus-visible .stat-face {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 5px;
}

.stat-item:nth-child(even) {
    margin-top: 18px;
}

.stat-face {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 92px;
    height: 92px;
    border-radius: 50%;
    background: var(--bg-primary);
    border: 0;
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.08),
        0 4px 14px rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    transform-style: preserve-3d;
    transition:
        transform 0.34s cubic-bezier(0.34, 1.56, 0.64, 1),
        box-shadow 0.28s ease;
}

.stat-face::before {
    content: '';
    position: absolute;
    inset: -5px;
    border-radius: 50%;
    border: 1.5px solid transparent;
    border-top-color: rgba(var(--brand-gold-rgb), 0.88);
    border-right-color: rgba(var(--brand-primary-rgb), 0.48);
    border-bottom-color: rgba(var(--brand-gold-rgb), 0.26);
    opacity: 0;
    transform: scale(0.92) rotate(0deg);
    pointer-events: none;
    transition: opacity 0.28s ease, transform 0.36s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.stat-face::after {
    content: '';
    position: absolute;
    inset: 7px;
    border-radius: 50%;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.22);
    pointer-events: none;
    transition: border-color 0.28s ease, transform 0.36s ease;
}

.stat-face__fx,
.stat-face__glow {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    overflow: hidden;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.28s ease;
}

.stat-face__glow {
    background: radial-gradient(
        circle 52px at var(--stat-glow-x, 50%) var(--stat-glow-y, 35%),
        rgba(var(--brand-gold-rgb), 0.22),
        rgba(var(--brand-primary-rgb), 0.08) 46%,
        transparent 74%
    );
}

.stat-pulse {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 1.5px solid rgba(var(--brand-gold-rgb), 0.72);
    pointer-events: none;
    opacity: 0;
}

/* 共享激活态（桌面悬停 / 键盘聚焦 / 触控点击走阴影提升；自动节拍仅走纯合成 opacity/transform） */
.stat-item:hover .stat-face,
.stat-item:focus-visible .stat-face,
.stat-item.is-active .stat-face {
    box-shadow:
        0 0 0 1px rgba(var(--brand-gold-rgb), 0.52),
        0 12px 26px -8px rgba(var(--brand-primary-rgb), 0.28),
        0 6px 14px rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
}

.stat-item:is(:hover, :focus-visible, .is-active, .is-beat) .stat-face::before {
    opacity: 1;
    transform: scale(1) rotate(0deg);
}

.stat-item:is(:hover, :focus-visible, .is-active) .stat-face::after {
    border-color: rgba(var(--brand-gold-rgb), 0.58);
}

.stat-item:is(:hover, :focus-visible, .is-active, .is-beat) :is(.stat-face__fx, .stat-face__glow) {
    opacity: 1;
}

/* 差异化表盘纹理底效：分别对应 2D/3D、400+、CRS、8、FX、AI 语义 */
.stat-item--dual .stat-face__fx {
    background: linear-gradient(
        125deg,
        transparent 18%,
        rgba(var(--brand-primary-rgb), 0.14) 44%,
        rgba(var(--brand-gold-rgb), 0.18) 54%,
        transparent 80%
    );
}

.stat-item--basemaps .stat-face__fx::before {
    content: '';
    position: absolute;
    inset: 14px;
    border-radius: 50%;
    border: 1.5px solid rgba(var(--brand-primary-rgb), 0.34);
    opacity: 0;
}

.stat-item--crs .stat-face__fx {
    background:
        linear-gradient(
            90deg,
            transparent calc(50% - 0.5px),
            rgba(var(--brand-primary-rgb), 0.28) 50%,
            transparent calc(50% + 0.5px)
        ),
        linear-gradient(
            0deg,
            transparent calc(50% - 0.5px),
            rgba(var(--brand-gold-rgb), 0.3) 50%,
            transparent calc(50% + 0.5px)
        );
}

.stat-item--analysis .stat-face__fx {
    background: conic-gradient(
        from 0deg,
        rgba(var(--brand-primary-rgb), 0.24) 0deg 58deg,
        rgba(var(--brand-gold-rgb), 0.12) 58deg 82deg,
        transparent 82deg 360deg
    );
}

.stat-item--fx .stat-face__fx {
    background:
        radial-gradient(circle at 30% 34%, rgba(var(--brand-primary-rgb), 0.22), transparent 52%),
        radial-gradient(circle at 68% 46%, rgba(var(--brand-gold-rgb), 0.24), transparent 48%),
        radial-gradient(circle at 46% 74%, rgba(var(--brand-primary-rgb), 0.18), transparent 54%);
}

.stat-item--ai .stat-face__fx {
    background:
        radial-gradient(circle at 28% 26%, rgba(var(--brand-gold-rgb), 0.26), transparent 56%),
        radial-gradient(circle at 74% 76%, rgba(var(--brand-primary-rgb), 0.24), transparent 58%);
}

/* 三档视觉力度（soft / mid / accent，纯合成透明度与脉冲环描边区分） */
.stat-item.is-beat--soft .stat-face::before {
    opacity: 0.65;
}

.stat-item.is-beat--soft .stat-face__glow {
    opacity: 0.55;
}

.stat-item.is-beat--soft .stat-pulse {
    border-color: rgba(var(--brand-gold-rgb), 0.45);
}

.stat-item.is-beat--accent .stat-pulse {
    border-width: 2px;
    border-color: rgba(var(--brand-gold-rgb), 0.92);
}

@media (prefers-reduced-motion: no-preference) {
    .stat-item:hover .stat-face,
    .stat-item:focus-visible .stat-face,
    .stat-item.is-active .stat-face {
        transform:
            translateY(-6px)
            scale(1.06)
            rotateX(var(--stat-tilt-x, 0deg))
            rotateY(var(--stat-tilt-y, 0deg));
    }

    .stat-item:active .stat-face {
        transform:
            translateY(-2px)
            scale(0.95)
            rotateX(var(--stat-tilt-x, 0deg))
            rotateY(var(--stat-tilt-y, 0deg));
        transition-duration: 0.12s;
    }

    .stat-item.is-pulsing .stat-face {
        animation: stat-dj-tap 0.36s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-pulsing.is-pulsing--alt .stat-face {
        animation: stat-dj-tap-alt 0.36s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat .stat-face {
        animation: stat-dj-tap 0.27s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat.is-beat--alt .stat-face {
        animation: stat-dj-tap-alt 0.27s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat--soft .stat-face {
        animation: stat-dj-tap-soft 0.21s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat--soft.is-beat--alt .stat-face {
        animation: stat-dj-tap-soft-alt 0.21s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat--accent .stat-face {
        animation: stat-dj-tap-accent 0.35s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item.is-beat--accent.is-beat--alt .stat-face {
        animation: stat-dj-tap-accent-alt 0.35s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    .stat-item:is(:hover, :focus-visible, .is-active) .stat-face::before {
        animation: stat-ring-orbit 5.2s linear infinite;
    }

    .stat-item:is(:hover, :focus-visible, .is-active) .stat-face::after {
        animation: stat-dial-spin 11s linear infinite;
    }

    .stat-item--dual:is(:hover, :focus-visible, .is-active) .stat-value {
        animation: stat-dual-flip 0.72s cubic-bezier(0.22, 0.61, 0.36, 1) 1;
    }

    .stat-item--basemaps:is(:hover, :focus-visible, .is-active) .stat-face__fx::before {
        animation: stat-layer-ripple 1.8s ease-out infinite;
    }

    .stat-item--basemaps:is(:hover, :focus-visible, .is-active) .stat-value {
        transform: scale(1.08);
    }

    .stat-item--crs:is(:hover, :focus-visible, .is-active) .stat-face__fx {
        animation: stat-crs-lock 1.4s ease-in-out infinite alternate;
    }

    .stat-item--crs:is(:hover, :focus-visible, .is-active) .stat-value {
        transform: scale(1.06);
    }

    .stat-item--analysis:is(:hover, :focus-visible, .is-active) .stat-face__fx {
        animation: stat-radar-sweep 2.8s linear infinite;
    }

    .stat-item--analysis:is(:hover, :focus-visible, .is-active) .stat-value {
        transform: scale(1.1);
    }

    .stat-item--fx:is(:hover, :focus-visible, .is-active) .stat-face__fx {
        animation: stat-fx-drift 2.6s ease-in-out infinite alternate;
    }

    .stat-item--fx:is(:hover, :focus-visible, .is-active) .stat-value {
        animation: stat-ai-shimmer 2s ease-in-out infinite alternate;
    }

    .stat-item--ai:is(:hover, :focus-visible, .is-active) .stat-face__fx {
        animation: stat-ai-orbit 3.6s ease-in-out infinite alternate;
    }

    .stat-item--ai:is(:hover, :focus-visible, .is-active) .stat-value {
        animation: stat-ai-shimmer 1.8s ease-in-out infinite alternate;
    }

    .stat-item.is-pulsing .stat-pulse {
        animation: stat-click-pulse 0.62s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
    }

    .stat-item.is-pulsing.is-pulsing--alt .stat-pulse {
        animation: stat-click-pulse-alt 0.62s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
    }

    .stat-item.is-beat .stat-pulse {
        animation: stat-click-pulse 0.36s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
    }

    .stat-item.is-beat.is-beat--alt .stat-pulse {
        animation: stat-click-pulse-alt 0.36s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
    }
}

@keyframes stat-ring-orbit {
    from {
        transform: scale(1) rotate(0deg);
    }
    to {
        transform: scale(1) rotate(360deg);
    }
}

@keyframes stat-dial-spin {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(-360deg);
    }
}

@keyframes stat-dual-flip {
    0% {
        transform: rotateY(0deg) scale(1);
    }
    38% {
        transform: rotateY(28deg) scale(1.07);
    }
    70% {
        transform: rotateY(-14deg) scale(1.04);
    }
    100% {
        transform: rotateY(0deg) scale(1.03);
    }
}

@keyframes stat-layer-ripple {
    0% {
        opacity: 0.72;
        transform: scale(0.58);
    }
    100% {
        opacity: 0;
        transform: scale(1.32);
    }
}

@keyframes stat-crs-lock {
    from {
        transform: rotate(-18deg) scale(0.92);
    }
    to {
        transform: rotate(18deg) scale(1.04);
    }
}

@keyframes stat-radar-sweep {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(360deg);
    }
}

@keyframes stat-fx-drift {
    from {
        transform: translate(-4px, 2px) scale(0.95);
    }
    to {
        transform: translate(5px, -3px) scale(1.12);
    }
}

@keyframes stat-ai-orbit {
    from {
        transform: rotate(-18deg) scale(0.96);
    }
    to {
        transform: rotate(28deg) scale(1.08);
    }
}

@keyframes stat-ai-shimmer {
    from {
        opacity: 0.86;
        transform: scale(1.02);
    }
    to {
        opacity: 1;
        transform: scale(1.09);
    }
}

@keyframes stat-dj-tap {
    0% {
        transform: translateY(0) scale(1);
    }
    18% {
        transform: translateY(2px) scale(0.94);
    }
    48% {
        transform: translateY(-6px) scale(1.07);
    }
    76% {
        transform: translateY(-1px) scale(1.01);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-dj-tap-alt {
    0% {
        transform: translateY(0) scale(1);
    }
    18% {
        transform: translateY(2px) scale(0.94);
    }
    48% {
        transform: translateY(-6px) scale(1.07);
    }
    76% {
        transform: translateY(-1px) scale(1.01);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-dj-tap-soft {
    0% {
        transform: translateY(0) scale(1);
    }
    24% {
        transform: translateY(1.5px) scale(0.96);
    }
    54% {
        transform: translateY(-4px) scale(1.045);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-dj-tap-soft-alt {
    0% {
        transform: translateY(0) scale(1);
    }
    24% {
        transform: translateY(1.5px) scale(0.96);
    }
    54% {
        transform: translateY(-4px) scale(1.045);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-dj-tap-accent {
    0% {
        transform: translateY(0) scale(1);
    }
    16% {
        transform: translateY(3px) scale(0.92);
    }
    44% {
        transform: translateY(-8px) scale(1.09);
    }
    72% {
        transform: translateY(-2px) scale(1.02);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-dj-tap-accent-alt {
    0% {
        transform: translateY(0) scale(1);
    }
    16% {
        transform: translateY(3px) scale(0.92);
    }
    44% {
        transform: translateY(-8px) scale(1.09);
    }
    72% {
        transform: translateY(-2px) scale(1.02);
    }
    100% {
        transform: translateY(0) scale(1);
    }
}

@keyframes stat-click-pulse {
    from {
        opacity: 0.85;
        transform: scale(0.96);
    }
    to {
        opacity: 0;
        transform: scale(1.42);
    }
}

@keyframes stat-click-pulse-alt {
    from {
        opacity: 0.85;
        transform: scale(0.96);
    }
    to {
        opacity: 0;
        transform: scale(1.42);
    }
}

.stat-value {
    position: relative;
    font-family: var(--font-num);
    font-size: 2rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.5px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    color: transparent;
    transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.stat-label {
    position: relative;
    font-size: 0.78rem;
    color: var(--text-muted);
    padding-bottom: 4px;
    transition: color 0.25s ease;
}

.stat-label::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 0;
    width: 22px;
    height: 1.5px;
    border-radius: 999px;
    background: linear-gradient(
        90deg,
        transparent,
        var(--brand-gold),
        transparent
    );
    transform: translateX(-50%) scaleX(0);
    opacity: 0;
    transition: transform 0.28s cubic-bezier(0.22, 0.61, 0.36, 1), opacity 0.25s ease;
}

.stat-item:is(:hover, :focus-visible, .is-active, .is-beat) .stat-label {
    color: var(--brand-primary-dark);
}

.stat-item:is(:hover, :focus-visible, .is-active, .is-beat) .stat-label::after {
    transform: translateX(-50%) scaleX(1);
    opacity: 1;
}

.hero-section.is-offscreen .hero-bg,
.hero-section.is-offscreen .hero-bg__grid::before,
.hero-section.is-offscreen .hero-bg__blob,
.hero-section.is-offscreen .hero-bg__ring,
.hero-section.is-offscreen .hero-bg__ring::after,
.hero-section.is-offscreen .hero-bg__ring-compass,
.hero-section.is-offscreen .stat-face,
.hero-section.is-offscreen .stat-face::before,
.hero-section.is-offscreen .stat-face::after,
.hero-section.is-offscreen .stat-face__fx,
.hero-section.is-offscreen .stat-item--basemaps .stat-face__fx::before,
.hero-section.is-offscreen .stat-value {
    animation-play-state: paused;
}

@media (prefers-reduced-motion: reduce) {
    .hero-play-hint,
    .stat-note-pop,
    .stat-face {
        transition: none;
    }
}

@media (hover: none), (pointer: coarse) {
    .hero-bg__grid::before,
    .hero-bg__blob--1,
    .hero-bg__blob--2 {
        animation: none;
    }

    .hero-play-hint__label,
    .hero-play-hint__kbd,
    .stat-note-pop__key {
        display: none;
    }

    .hero-play-hint__btn {
        min-height: 40px;
        min-width: 40px;
        padding: 0.35rem 0.78rem;
        justify-content: center;
        font-size: 0.78rem;
    }
}

@media (max-width: 768px) {
    .hero-play-hint__label,
    .hero-play-hint__kbd,
    .stat-note-pop__key {
        display: none;
    }

    .hero-play-hint {
        width: min(360px, 100%);
        padding: 0.36rem 0.65rem;
        margin: 0 auto 1.15rem;
    }

    .hero-play-hint.is-audio-open {
        padding: 0.36rem 0.65rem 0.42rem;
    }

    .hero-play-hint__row {
        max-width: 100%;
    }

    .hero-play-hint__btn--track {
        min-width: 0;
        max-width: 100%;
    }

    .hero-play-hint__btn--track span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .hero-section::before,
    .hero-section::after {
        content: '';
        display: block;
    }

    .hero-section::before {
        flex: 0.65 1 0;
        max-height: clamp(1rem, 6vh, 3.5rem);
        max-height: clamp(1rem, 6svh, 3.5rem);
    }

    .hero-section::after {
        flex: 1 1 0;
    }

    .hero-inner {
        margin: 0 auto;
        padding-top: 0;
    }

    .hero-eyebrow {
        margin-bottom: 1.25rem;
    }

    .hero-title::after {
        margin-top: 0.75rem;
    }

    .hero-actions {
        margin-top: 0.9rem;
        margin-bottom: 1rem;
        gap: 0.85rem;
    }

    .github-live {
        margin-bottom: 0;
    }

    .hero-inner .hero-stats {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        justify-items: center;
        gap: 0.75rem 0.5rem;
        max-width: 280px;
        margin-bottom: 1rem;
    }

    .hero-stats .stat-note-pop {
        bottom: calc(100% + 6px);
        padding: 0.18rem 0.42rem;
        font-size: 0.65rem;
    }

    .hero-stats .stat-item {
        width: 82px;
    }

    .hero-stats .stat-item:nth-child(even) {
        margin-top: 10px;
    }

    .hero-stats .stat-face {
        width: 58px;
        height: 58px;
    }

    .hero-stats .stat-value {
        font-size: 1rem;
    }

    .hero-stats .stat-label {
        font-size: 0.66rem;
    }

    .hero-bg__rings {
        transform: translateY(-146px);
    }
}

@media (prefers-reduced-motion: no-preference) {
    .stat-item {
        animation: hero-rise 0.7s cubic-bezier(0.22, 0.61, 0.36, 1) backwards;
    }

    .stat-item:nth-child(1) {
        animation-delay: 0.32s;
    }

    .stat-item:nth-child(2) {
        animation-delay: 0.26s;
    }

    .stat-item:nth-child(3) {
        animation-delay: 0.2s;
    }

    .stat-item:nth-child(4) {
        animation-delay: 0.2s;
    }

    .stat-item:nth-child(5) {
        animation-delay: 0.26s;
    }

    .stat-item:nth-child(6) {
        animation-delay: 0.32s;
    }
}

@media (max-width: 768px) {
    .hero-section {
        padding: 0.75rem 1rem 1rem;
    }

    .hero-title {
        margin-bottom: 0.95rem;
        font-size: 1.8rem;
    }

    .hero-subtitle {
        max-width: 34rem;
        padding: 0 0.5rem;
        margin-bottom: 1.65rem;
        font-size: 0.88rem;
        line-height: 1.75;
    }

    .hero-subtitle__line {
        text-wrap: balance;
    }

    .hero-subtitle__line + .hero-subtitle__line {
        margin-top: 0.4rem;
    }

    .hero-actions {
        flex-direction: column;
        width: 100%;
    }

    .btn-large,
    .btn-outline {
        width: 100%;
        justify-content: center;
    }
}

@media (max-width: 480px) {
    .hero-inner .hero-stats {
        max-width: 264px;
        gap: 0.65rem 0.35rem;
    }
}
</style>
