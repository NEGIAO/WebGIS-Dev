<template>
    <section
        ref="ctaSectionEl"
        class="cta-section"
        :class="{ 'is-offscreen': !isCtaInView }"
    >
        <div class="cta-card">
            <div
                ref="ctaBgEl"
                class="cta-bg"
                aria-hidden="true"
            >
                <div class="cta-bg__grid"></div>
                <div class="cta-bg__rings">
                    <div class="cta-bg__ring cta-bg__ring--outer"></div>
                    <div class="cta-bg__ring cta-bg__ring--inner"></div>
                </div>
                <div class="cta-bg__blob cta-bg__blob--1"></div>
                <div class="cta-bg__blob cta-bg__blob--2"></div>
            </div>
            <h3>{{ t('landing.ctaTitle') }}</h3>
            <p>{{ t('landing.ctaDesc') }}</p>
            <a
                href="#/register"
                class="btn-cta"
                @mouseenter="emit('spin-start')"
                @mouseleave="emit('spin-stop')"
                @focus="emit('spin-start')"
                @blur="emit('spin-stop')"
                @pointerenter="emit('warm-register')"
                @focusin="emit('warm-register')"
                @touchstart.passive="emit('warm-register')"
                @click="emit('register-click', $event)"
            >
                <Send :size="16" />
                {{ t('landing.getStarted') }}
            </a>
            <div class="cta-login-methods">
                <span class="cta-methods-label">{{ t('landing.ctaMethods') }}</span>
                <span class="cta-method"><BrandIcon class="cta-g-logo" name="google" :size="14" />Google</span>
                <span class="cta-method"><BrandIcon class="icon-github cta-github-icon" name="github" :size="15" />GitHub</span>
                <span class="cta-method"><img
                    :src="hfLogoUrl"
                    class="cta-hf-logo"
                    alt=""
                />Hugging Face</span>
                <span class="cta-method"><Mail :size="14" />{{ t('landing.methodEmail') }}</span>
                <span class="cta-method"><UserRound :size="14" />{{ t('landing.methodGuest') }}</span>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Mail, Send, UserRound } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';

defineProps<{
    hfLogoUrl: string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'spin-start'): void;
    (e: 'spin-stop'): void;
    (e: 'warm-register'): void;
    (e: 'register-click', event: MouseEvent): void;
}>();

const ctaSectionEl = ref<HTMLElement | null>(null);
const ctaBgEl = ref<HTMLElement | null>(null);
const isCtaInView = ref(false);
let ctaInViewObserver: IntersectionObserver | null = null;

onMounted(() => {
    if (typeof IntersectionObserver !== 'function' || !ctaSectionEl.value) {
        isCtaInView.value = true;
        return;
    }
    ctaInViewObserver = new IntersectionObserver(
        (entries) => {
            isCtaInView.value = entries.some((entry) => entry.isIntersecting);
        },
        { threshold: 0.02 },
    );
    ctaInViewObserver.observe(ctaSectionEl.value);
});

onBeforeUnmount(() => {
    ctaInViewObserver?.disconnect();
    ctaInViewObserver = null;
});

defineExpose({ ctaBgEl });
</script>

<style scoped>
.cta-section {
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 4rem 2rem 4rem;
    content-visibility: auto;
    contain-intrinsic-size: auto 420px;
}

.cta-card {
    position: relative;
    text-align: center;
    padding: 3.5rem 2rem;
    border-radius: 20px;
    background:
        radial-gradient(ellipse 60% 90% at 50% -10%, rgba(var(--brand-primary-rgb), 0.14), transparent 65%),
        var(--bg-primary);
    border: 0;
    color: var(--text-primary);
    overflow: hidden;
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.03),
        0 30px 60px -40px rgba(20, 45, 25, 0.5);
}

.cta-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
    contain: layout style paint;
}

.cta-bg__grid {
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(var(--brand-primary-rgb), 0.05) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.05) 1px, transparent 1px);
    background-size: 28px 28px;
    -webkit-mask-image: radial-gradient(ellipse 90% 100% at 50% 0%, #000 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 90% 100% at 50% 0%, #000 30%, transparent 100%);
}

.cta-bg__blob {
    position: absolute;
    border-radius: 50%;
    opacity: 0.55;
    pointer-events: none;
}

.cta-bg__blob--1 {
    width: 440px;
    height: 440px;
    top: -200px;
    left: 50%;
    transform: translateX(-50%);
    background: radial-gradient(
        circle at 50% 50%,
        rgba(var(--brand-primary-rgb), 0.2) 0%,
        rgba(var(--brand-primary-rgb), 0.08) 42%,
        transparent 72%
    );
}

.cta-bg__blob--2 {
    width: 400px;
    height: 400px;
    bottom: -180px;
    right: -120px;
    background: radial-gradient(
        circle at 50% 50%,
        rgba(var(--brand-accent-rgb, 87, 184, 97), 0.16) 0%,
        rgba(var(--brand-accent-rgb, 87, 184, 97), 0.06) 42%,
        transparent 72%
    );
}

.cta-bg__rings {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
}

.cta-bg__ring {
    grid-area: 1 / 1;
    border-radius: 50%;
}

.cta-bg__ring--outer {
    width: min(560px, 88%);
    height: min(560px, 88%);
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.2);
}

.cta-bg__ring--inner {
    width: min(360px, 58%);
    height: min(360px, 58%);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.14);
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

@media (prefers-reduced-motion: no-preference) {
    .cta-bg__ring--outer {
        animation: ring-spin 170s linear infinite;
    }

    .cta-bg__ring--inner {
        animation: ring-spin-rev 96s linear infinite;
    }
}

.cta-section.is-offscreen .cta-bg__ring {
    animation-play-state: paused;
}

.cta-card h3 {
    position: relative;
    margin: 0 0 0.75rem;
    font-size: 1.6rem;
    font-weight: 700;
    color: var(--text-primary);
    text-wrap: balance;
}

.cta-card p {
    position: relative;
    margin: 0 auto 1.8rem;
    max-width: 520px;
    font-size: 0.95rem;
    line-height: 1.7;
    color: var(--text-secondary);
    text-wrap: pretty;
}

.btn-cta {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: #fff;
    padding: 0.85rem 2.2rem;
    border-radius: 10px;
    text-decoration: none;
    font-weight: 700;
    font-size: 1rem;
    box-shadow: 0 4px 16px rgba(var(--brand-primary-rgb), 0.35);
    transition:
        filter 0.2s ease,
        box-shadow 0.2s ease,
        transform 0.2s ease;
}

.btn-cta:hover {
    filter: brightness(1.06);
    transform: translateY(-2px);
    box-shadow: 0 8px 24px rgba(var(--brand-primary-rgb), 0.45);
}

.btn-cta:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.cta-login-methods {
    position: relative;
    margin: 1.6rem auto 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    font-size: 0.85rem;
    color: var(--text-secondary);
}

.cta-methods-label {
    margin-right: 0.2rem;
}

.cta-method {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0.35rem 0.85rem;
    border-radius: 999px;
    border: 0;
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-primary);
    white-space: nowrap;
}

.cta-method .icon-github {
    width: 13px;
    height: 13px;
}

.cta-method svg {
    flex: none;
    color: var(--brand-primary);
}

.cta-method .cta-g-logo {
    width: 14px;
    height: 14px;
}

.cta-method .cta-github-icon {
    color: #24292f;
}

.cta-method .cta-hf-logo {
    width: 14px;
    height: 14px;
}

@media (max-width: 768px) {
    .cta-section {
        padding: 2.5rem 1rem 3rem;
    }

    .cta-card {
        padding: 2.5rem 1.5rem;
    }

    .cta-card h3 {
        font-size: 1.3rem;
    }
}
</style>
