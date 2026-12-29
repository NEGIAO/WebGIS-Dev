<template>
    <section
        id="oss"
        class="oss-section"
    >
        <div
            class="section-bg"
            aria-hidden="true"
        ></div>
        <SectionTitle
            :eyebrow="t('landing.ossEyebrow')"
            :title="t('landing.ossTitle')"
            compact
        >
            <p class="oss-origin">{{ ossOriginText }}</p>
        </SectionTitle>

        <div class="oss-support">
            <p class="oss-support-text">
                <span>{{ t('landing.ossSupportText1') }}</span>
                <span>{{ t('landing.ossSupportText2') }}</span>
            </p>
            <div class="oss-support-actions">
                <a
                    :href="githubPageUrl"
                    target="_blank"
                    rel="noopener"
                    class="oss-support-btn oss-support-btn--star"
                >
                    <Star :size="16" />
                    {{ t('landing.ossStarBtn') }}
                    <span class="oss-support-btn-value">{{ formattedStars }}</span>
                </a>
                <a
                    :href="`${githubPageUrl}/fork`"
                    target="_blank"
                    rel="noopener"
                    class="oss-support-btn oss-support-btn--fork"
                >
                    <GitFork :size="16" />
                    {{ t('landing.ossForkBtn') }}
                    <span class="oss-support-btn-value">{{ formattedForks }}</span>
                </a>
                <a
                    :href="githubPageUrl"
                    target="_blank"
                    rel="noopener"
                    class="oss-repo-link"
                >
                    <span
                        class="live-dot"
                        :class="{ on: githubIsLive }"
                    ></span>
                    {{ githubIsLive ? t('landing.ossLive') : t('landing.ossCached') }}
                    <span
                        v-if="githubUpdatedParts"
                        class="oss-date"
                        :aria-label="t('landing.ossUpdatedAt', {
                            time: `${githubUpdatedParts.ym}.${githubUpdatedParts.day}`,
                        })"
                    >
                        <b
                            class="oss-date__day"
                            aria-hidden="true"
                        >{{ githubUpdatedParts.day }}</b>
                        <span
                            class="oss-date__ym"
                            aria-hidden="true"
                        >{{ githubUpdatedParts.ym }}</span>
                    </span>
                    <ExternalLink :size="14" />
                    {{ t('landing.ossViewRepo') }}
                </a>
            </div>
        </div>

        <a
            v-if="!chartDead && starChartSrc"
            :href="starHistoryPageUrl"
            target="_blank"
            rel="noopener"
            class="oss-chart-link"
        >
            <img
                :src="starChartSrc"
                :alt="t('landing.ossChartAlt')"
                width="800"
                height="450"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                @error="emit('chart-error')"
            />
            <span class="oss-chart-caption">{{ t('landing.ossChartCaption') }}</span>
        </a>
        <p
            v-else
            class="oss-chart-unavailable"
        >
            {{ t('landing.ossChartUnavailable') }}
        </p>
    </section>
</template>

<script setup lang="ts">
import { ExternalLink, GitFork, Star } from '@lucide/vue';
import SectionTitle from '../SectionTitle.vue';

defineProps<{
    ossOriginText: string;
    githubPageUrl: string;
    starHistoryPageUrl: string;
    formattedStars: string;
    formattedForks: string;
    githubIsLive: boolean;
    githubUpdatedParts: { day: string; ym: string } | null;
    chartDead: boolean;
    starChartSrc: string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'chart-error'): void;
}>();
</script>

<style scoped>
.oss-section {
    position: relative;
    isolation: isolate;
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 4rem 2rem 0;
    content-visibility: auto;
    contain-intrinsic-size: auto 640px;
}

.oss-repo-link {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-secondary);
    text-decoration: none;
    padding: 0.5rem 1rem;
    border-radius: 999px;
    border: 0;
    background: rgba(var(--brand-primary-rgb), 0.05);
    transition: background-color 0.2s ease, color 0.2s ease;
}

.oss-repo-link:hover {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.oss-repo-link svg {
    transition: transform 0.25s ease;
}

.oss-repo-link:hover svg {
    transform: translateX(2px);
}

@media (prefers-reduced-motion: reduce) {
    .oss-repo-link svg {
        transition: none;
    }

    .oss-repo-link:hover svg {
        transform: none;
    }
}

.oss-date {
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.05;
    margin: 0 2px;
}

.oss-date__day {
    font-family: var(--font-num);
    font-size: 1.05rem;
    font-weight: 500;
    color: var(--brand-gold-dark);
}

.oss-date__ym {
    font-size: 0.62rem;
    letter-spacing: 0.5px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}

.oss-chart-link {
    display: block;
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    text-decoration: none;
    border-radius: 14px;
    overflow: hidden;
    border: 0;
    background: #fff;
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.03),
        0 16px 32px -26px rgba(20, 45, 25, 0.5);
    transition: box-shadow 0.25s ease, transform 0.25s ease;
}

.oss-chart-link:hover {
    transform: translateY(-2px);
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.04),
        0 24px 40px -26px rgba(20, 45, 25, 0.55);
}

.oss-chart-link picture,
.oss-chart-link img {
    display: block;
    width: 100%;
    height: auto;
    background: #fff;
}

.oss-chart-caption {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 0.8rem 1rem;
    font-size: 0.82rem;
    color: var(--text-muted);
    background: var(--bg-primary);
}

.oss-chart-link:hover .oss-chart-caption {
    color: var(--brand-primary-dark);
}

.oss-chart-unavailable {
    width: 100%;
    max-width: 760px;
    margin: 0 auto;
    padding: 2rem 1rem;
    text-align: center;
    font-size: 0.85rem;
    color: var(--text-muted);
    border: 1px dashed var(--border-light);
    border-radius: 14px;
    background: rgba(var(--brand-primary-rgb), 0.04);
}

.oss-support {
    width: 100%;
    max-width: 760px;
    margin: 0 auto 1.4rem;
    text-align: center;
}

.oss-support-text {
    margin: 0 auto 1.1rem;
    max-width: 600px;
    font-size: 0.92rem;
    line-height: 1.8;
    color: var(--text-primary);
    font-weight: 600;
    text-wrap: balance;
}

.oss-support-text span {
    display: block;
}

.oss-support-actions {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.8rem;
    flex-wrap: wrap;
}

.oss-support-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0.65rem 1.6rem;
    border-radius: 10px;
    font-weight: 600;
    font-size: 0.9rem;
    text-decoration: none;
    transition:
        color 0.2s ease,
        filter 0.2s ease,
        box-shadow 0.2s ease,
        transform 0.2s ease;
}

.oss-support-btn-value {
    display: inline-flex;
    align-items: center;
    margin-left: 2px;
    padding: 0.1rem 0.55rem;
    border-radius: 999px;
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
}

.oss-support-btn--star .oss-support-btn-value {
    background: rgba(255, 255, 255, 0.22);
    color: #fff;
}

.oss-support-btn--fork .oss-support-btn-value {
    background: var(--bg-secondary);
    border: 0;
    color: var(--text-secondary);
}

.oss-support-btn--star {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: #fff;
    box-shadow: 0 4px 12px rgba(var(--brand-primary-rgb), 0.3);
}

.oss-support-btn--star:hover {
    filter: brightness(1.06);
    transform: translateY(-2px);
    box-shadow: 0 6px 16px rgba(var(--brand-primary-rgb), 0.4);
}

.oss-support-btn--fork {
    background: var(--bg-primary);
    color: var(--text-primary);
    border: 0;
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.05),
        0 10px 22px -18px rgba(20, 45, 25, 0.55);
}

.oss-support-btn--fork:hover {
    color: var(--brand-primary-dark);
    transform: translateY(-2px);
    box-shadow:
        0 2px 4px rgba(20, 45, 25, 0.06),
        0 18px 30px -20px rgba(20, 45, 25, 0.6);
}

.oss-origin {
    margin: 0.6rem auto 0;
    max-width: 640px;
    font-size: 0.85rem;
    line-height: 1.7;
    color: var(--text-muted);
}

.oss-support-btn:focus-visible,
.oss-repo-link:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

@media (max-width: 768px) {
    .oss-section {
        padding: 2.5rem 1rem 0;
    }
}
</style>
