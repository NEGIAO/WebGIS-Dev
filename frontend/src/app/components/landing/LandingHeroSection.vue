<template>
    <section class="hero-section">
        <div
            ref="heroBgEl"
            class="hero-bg"
            aria-hidden="true"
        >
            <div class="hero-bg__grid"></div>
            <div class="hero-bg__sun"></div>
            <div class="hero-bg__rings">
                <div class="hero-bg__ring hero-bg__ring--outer"></div>
                <div class="hero-bg__ring hero-bg__ring--mid"></div>
                <div class="hero-bg__ring hero-bg__ring--inner"></div>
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
                            'is-pulsing': pulsingStatKey === stat.labelKey,
                        },
                    ]"
                    :aria-pressed="activeStatKey === stat.labelKey || undefined"
                    @pointermove="onStatPointerMove"
                    @pointerleave="resetStatTilt"
                    @click="onStatClick(stat.labelKey)"
                >
                    <span class="stat-face">
                        <span
                            v-if="pulsingStatKey === stat.labelKey"
                            :key="pulseSeq"
                            class="stat-pulse"
                            aria-hidden="true"
                            @animationend="clearStatPulse(stat.labelKey)"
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
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { GitFork, MapPinned, Rocket, Star } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';

const STAT_VARIANTS = ['dual', 'basemaps', 'analysis', 'ai'] as const;

defineProps<{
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

const heroBgEl = ref<HTMLElement | null>(null);
const heroStatsEl = ref<HTMLElement | null>(null);
const activeStatKey = ref<string | null>(null);
const pulsingStatKey = ref<string | null>(null);
const pulseSeq = ref(0);
let pulseTimer: number | null = null;

const matchesQuery = (query: string) =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches;

const isTouchMode = () => matchesQuery('(hover: none), (pointer: coarse)');
const prefersReducedMotion = () => matchesQuery('(prefers-reduced-motion: reduce)');

const onStatPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || isTouchMode() || prefersReducedMotion()) return;
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const py = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    el.style.setProperty('--stat-tilt-x', `${((0.5 - py) * 18).toFixed(2)}deg`);
    el.style.setProperty('--stat-tilt-y', `${((px - 0.5) * 18).toFixed(2)}deg`);
    el.style.setProperty('--stat-glow-x', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--stat-glow-y', `${(py * 100).toFixed(1)}%`);
};

const resetStatTilt = (event: PointerEvent) => {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    el.style.removeProperty('--stat-tilt-x');
    el.style.removeProperty('--stat-tilt-y');
    el.style.removeProperty('--stat-glow-x');
    el.style.removeProperty('--stat-glow-y');
};

const clearStatPulse = (key?: string) => {
    if (key && pulsingStatKey.value !== key) return;
    pulsingStatKey.value = null;
    if (pulseTimer !== null) {
        window.clearTimeout(pulseTimer);
        pulseTimer = null;
    }
};

const onStatClick = (key: string) => {
    if (!prefersReducedMotion()) {
        pulseSeq.value += 1;
        pulsingStatKey.value = key;
        if (pulseTimer !== null) window.clearTimeout(pulseTimer);
        pulseTimer = window.setTimeout(() => clearStatPulse(key), 700);
    }
    if (isTouchMode()) {
        activeStatKey.value = activeStatKey.value === key ? null : key;
    }
};

const handleOutsideStatPointerDown = (event: PointerEvent) => {
    if (!activeStatKey.value) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.stat-item')) {
        activeStatKey.value = null;
    }
};

onMounted(() => {
    document.addEventListener('pointerdown', handleOutsideStatPointerDown);
});

onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', handleOutsideStatPointerDown);
    clearStatPulse();
});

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
    background-image:
        linear-gradient(rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px);
    background-size: 42px 42px;
    -webkit-mask-image: radial-gradient(ellipse 80% 70% at 50% 30%, #000 20%, transparent 100%);
    mask-image: radial-gradient(ellipse 80% 70% at 50% 30%, #000 20%, transparent 100%);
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
    .hero-bg__grid {
        animation: hero-grid-drift 10s linear infinite;
    }
}

@keyframes hero-grid-drift {
    from {
        background-position: 0 0, 0 0;
    }
    to {
        background-position: 42px 42px, 42px 42px;
    }
}

.hero-bg__blob {
    position: absolute;
    border-radius: 50%;
    filter: blur(80px);
    opacity: 0.35;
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
    width: min(960px, 86vw);
    height: min(960px, 86vw);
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
    width: min(680px, 60vw);
    height: min(680px, 60vw);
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
    width: min(420px, 40vw);
    height: min(420px, 40vw);
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.28);
}

.hero-bg__ring--inner::before {
    background-size: 90% 90%;
    opacity: 0.55;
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
    width: 420px;
    height: 420px;
    top: -120px;
    left: -100px;
    background: rgba(var(--brand-primary-rgb), 0.25);
}

.hero-bg__blob--2 {
    width: 380px;
    height: 380px;
    bottom: -80px;
    right: -80px;
    background: rgba(var(--brand-accent-rgb, 87, 184, 97), 0.2);
}

@media (max-width: 768px) {
    .hero-bg__ring--outer {
        width: min(86vw, 70vh);
        height: min(86vw, 70vh);
        border-color: rgba(var(--brand-primary-rgb), 0.45);
    }

    .hero-bg__ring--mid {
        width: min(60vw, 48.9vh);
        height: min(60vw, 48.9vh);
        border-color: rgba(var(--brand-primary-rgb), 0.35);
    }

    .hero-bg__ring--inner {
        width: min(40vw, 32.6vh);
        height: min(40vw, 32.6vh);
        border-color: rgba(var(--brand-primary-rgb), 0.28);
    }

    .hero-bg__ring--outer::after,
    .hero-bg__ring--mid::after {
        display: none;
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

    .hero-bg__grid {
        animation: none;
    }

    .hero-bg__blob {
        filter: blur(48px);
    }

    .hero-bg__blob--1 {
        width: 300px;
        height: 300px;
    }

    .hero-bg__blob--2 {
        width: 260px;
        height: 260px;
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
        animation-delay: 0.42s;
    }

    .hero-inner > :nth-child(6) {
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
        0 1px 2px rgba(20, 45, 25, 0.05),
        0 10px 22px -18px rgba(20, 45, 25, 0.55);
}

.btn-outline:hover {
    color: var(--brand-primary-dark);
    transform: translateY(-2px);
    box-shadow:
        0 2px 4px rgba(20, 45, 25, 0.06),
        0 18px 30px -20px rgba(20, 45, 25, 0.6);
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
    gap: 0.5rem 2rem;
    flex-wrap: wrap;
    max-width: 860px;
    margin: 0 auto 2.5rem;
}

.stat-item {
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
    perspective: 420px;
    appearance: none;
    -webkit-tap-highlight-color: transparent;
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
        0 4px 14px rgba(20, 45, 25, 0.07);
    transform-style: preserve-3d;
    will-change: transform;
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

/* 共享激活态（桌面悬停 / 键盘聚焦 / 触控点击） */
.stat-item:hover .stat-face,
.stat-item:focus-visible .stat-face,
.stat-item.is-active .stat-face {
    box-shadow:
        0 0 0 1px rgba(var(--brand-gold-rgb), 0.52),
        0 12px 26px -8px rgba(var(--brand-primary-rgb), 0.28),
        0 6px 14px rgba(20, 45, 25, 0.09);
}

.stat-item:hover .stat-face::before,
.stat-item:focus-visible .stat-face::before,
.stat-item.is-active .stat-face::before {
    opacity: 1;
    transform: scale(1) rotate(0deg);
}

.stat-item:hover .stat-face::after,
.stat-item:focus-visible .stat-face::after,
.stat-item.is-active .stat-face::after {
    border-color: rgba(var(--brand-gold-rgb), 0.58);
}

.stat-item:hover .stat-face__fx,
.stat-item:focus-visible .stat-face__fx,
.stat-item.is-active .stat-face__fx,
.stat-item:hover .stat-face__glow,
.stat-item:focus-visible .stat-face__glow,
.stat-item.is-active .stat-face__glow {
    opacity: 1;
}

/* 差异化表盘纹理底效：分别对应 2D/3D、400+、8、AI 语义 */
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

.stat-item--analysis .stat-face__fx {
    background: conic-gradient(
        from 0deg,
        rgba(var(--brand-primary-rgb), 0.24) 0deg 58deg,
        rgba(var(--brand-gold-rgb), 0.12) 58deg 82deg,
        transparent 82deg 360deg
    );
}

.stat-item--ai .stat-face__fx {
    background:
        radial-gradient(circle at 28% 26%, rgba(var(--brand-gold-rgb), 0.26), transparent 56%),
        radial-gradient(circle at 74% 76%, rgba(var(--brand-primary-rgb), 0.24), transparent 58%);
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

    .stat-item:hover .stat-face::before,
    .stat-item:focus-visible .stat-face::before,
    .stat-item.is-active .stat-face::before {
        animation: stat-ring-orbit 5.2s linear infinite;
    }

    .stat-item:hover .stat-face::after,
    .stat-item:focus-visible .stat-face::after,
    .stat-item.is-active .stat-face::after {
        animation: stat-dial-spin 11s linear infinite;
    }

    .stat-item--dual:hover .stat-value,
    .stat-item--dual:focus-visible .stat-value,
    .stat-item--dual.is-active .stat-value {
        animation: stat-dual-flip 0.72s cubic-bezier(0.22, 0.61, 0.36, 1) 1;
    }

    .stat-item--basemaps:hover .stat-face__fx::before,
    .stat-item--basemaps:focus-visible .stat-face__fx::before,
    .stat-item--basemaps.is-active .stat-face__fx::before {
        animation: stat-layer-ripple 1.8s ease-out infinite;
    }

    .stat-item--basemaps:hover .stat-value,
    .stat-item--basemaps:focus-visible .stat-value,
    .stat-item--basemaps.is-active .stat-value {
        transform: scale(1.08);
    }

    .stat-item--analysis:hover .stat-face__fx,
    .stat-item--analysis:focus-visible .stat-face__fx,
    .stat-item--analysis.is-active .stat-face__fx {
        animation: stat-radar-sweep 2.8s linear infinite;
    }

    .stat-item--analysis:hover .stat-value,
    .stat-item--analysis:focus-visible .stat-value,
    .stat-item--analysis.is-active .stat-value {
        transform: scale(1.1);
    }

    .stat-item--ai:hover .stat-face__fx,
    .stat-item--ai:focus-visible .stat-face__fx,
    .stat-item--ai.is-active .stat-face__fx {
        animation: stat-ai-orbit 3.6s ease-in-out infinite alternate;
    }

    .stat-item--ai:hover .stat-value,
    .stat-item--ai:focus-visible .stat-value,
    .stat-item--ai.is-active .stat-value {
        animation: stat-ai-shimmer 1.8s ease-in-out infinite alternate;
    }

    .stat-item.is-pulsing .stat-pulse {
        animation: stat-click-pulse 0.65s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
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

@keyframes stat-radar-sweep {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(360deg);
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
        filter: brightness(1);
        transform: scale(1.02);
    }
    to {
        filter: brightness(1.18);
        transform: scale(1.09);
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
    transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.28s ease;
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

.stat-item:hover .stat-label,
.stat-item:focus-visible .stat-label,
.stat-item.is-active .stat-label {
    color: var(--brand-primary-dark);
}

.stat-item:hover .stat-label::after,
.stat-item:focus-visible .stat-label::after,
.stat-item.is-active .stat-label::after {
    transform: translateX(-50%) scaleX(1);
    opacity: 1;
}

@media (max-width: 768px) {
    .hero-inner {
        padding-top: 3.5rem;
    }

    .hero-actions {
        margin-top: 3.5rem;
    }

    .hero-inner .hero-stats {
        gap: 0.5rem 5px;
    }

    .hero-stats .stat-item {
        flex: 0 0 auto;
        width: 66px;
    }

    .hero-stats .stat-item:nth-child(even) {
        margin-top: 14px;
    }

    .hero-stats .stat-face {
        width: 56px;
        height: 56px;
    }

    .hero-stats .stat-value {
        font-size: 1rem;
    }

    .hero-stats .stat-label {
        font-size: 0.65rem;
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
        animation-delay: 0.3s;
    }

    .stat-item:nth-child(2) {
        animation-delay: 0.22s;
    }

    .stat-item:nth-child(3) {
        animation-delay: 0.22s;
    }

    .stat-item:nth-child(4) {
        animation-delay: 0.3s;
    }
}

@media (max-width: 768px) {
    .hero-section {
        padding: 3rem 1rem 0;
    }

    .hero-title {
        font-size: 1.8rem;
    }

    .hero-subtitle {
        max-width: 34rem;
        padding: 0 0.5rem;
        margin-bottom: 2rem;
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

    .hero-stats {
        gap: 0.5rem 1rem;
    }

    .stat-item {
        width: 88px;
    }

    .stat-face {
        width: 76px;
        height: 76px;
    }

    .stat-value {
        font-size: 1.35rem;
    }
}

@media (max-width: 480px) {
    .hero-stats {
        flex-wrap: wrap;
    }

    .stat-item {
        flex: 1 1 40%;
    }

    .stat-item:nth-child(even) {
        margin-top: 12px;
    }
}
</style>
