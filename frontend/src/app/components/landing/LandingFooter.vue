<template>
    <footer class="footer">
        <div class="footer-inner">
            <ul class="footer-quick">
                <li>
                    <span class="footer-link-pop">
                        <a
                            :href="githubPageUrl"
                            target="_blank"
                            rel="noopener"
                            class="footer-entry"
                            :aria-label="t('landing.githubSource')"
                        >
                            <BrandIcon
                                class="icon-github"
                                name="github"
                                :size="15"
                            />
                        </a>
                        <span
                            class="footer-pop"
                            role="tooltip"
                        >github.com/NEGIAO/WebGIS-Dev</span>
                    </span>
                </li>
                <li>
                    <span class="footer-link-pop">
                        <a
                            href="https://www.negiao.cn"
                            target="_blank"
                            rel="noopener"
                            class="footer-entry"
                            :aria-label="t('landing.homepage')"
                        >
                            <IdCard
                                :size="17"
                                aria-hidden="true"
                            />
                        </a>
                        <span
                            class="footer-pop"
                            role="tooltip"
                        >negiao.cn</span>
                    </span>
                </li>
                <li>
                    <span class="footer-link-pop">
                        <a
                            href="https://webgis.negiao.cn"
                            target="_blank"
                            rel="noopener"
                            class="footer-entry"
                            :aria-label="t('landing.officialSite')"
                        >
                            <Globe
                                :size="17"
                                aria-hidden="true"
                            />
                        </a>
                        <span
                            class="footer-pop"
                            role="tooltip"
                        >webgis.negiao.cn</span>
                    </span>
                </li>
                <li>
                    <span class="footer-link-pop">
                        <a
                            :href="statsReportUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="footer-entry"
                            :aria-label="t('landing.statsReport')"
                        >
                            <ChartArea
                                :size="17"
                                aria-hidden="true"
                            />
                        </a>
                        <span
                            class="footer-pop"
                            role="tooltip"
                        >{{ t('landing.statsReport') }}</span>
                    </span>
                </li>
                <li>
                    <span class="footer-link-pop">
                        <a
                            :href="moteUrl"
                            class="footer-entry"
                            :aria-label="t('landing.motePlay')"
                            :title="t('landing.motePlayTitle')"
                        >
                            <Orbit
                                :size="17"
                                aria-hidden="true"
                            />
                        </a>
                        <span
                            class="footer-pop"
                            role="tooltip"
                        >{{ t('landing.motePlay') }}</span>
                    </span>
                </li>
            </ul>
            <div
                v-if="visitorStats.length"
                class="footer-visitor"
            >
                <span class="footer-visitor__title">{{ t('landing.visitorTitle') }}</span>
                <span
                    v-for="row in visitorStats"
                    :key="row.label"
                    class="footer-visitor__item"
                >
                    <span class="footer-visitor__label">{{ row.label }}</span>
                    <b class="footer-visitor__value">{{ row.text }}</b>
                </span>
                <span
                    v-if="visitorUpdatedAt"
                    class="footer-visitor__stamp"
                >{{ t('landing.visitorUpdatedAt', { time: visitorUpdatedAt }) }}</span>
            </div>
            <div
                class="footer-rule"
                aria-hidden="true"
            ></div>
            <div class="footer-meta">
                <p class="footer-copyright">
                    {{ t('landing.copyright', { year: currentYear }) }}
                </p>
                <div class="footer-links">
                    <router-link to="/privacy">
                        <span class="cjk-break">{{ cjkBreak(t('landing.privacy')) }}</span>
                    </router-link>
                    <span
                        class="divider"
                        aria-hidden="true"
                    >|</span>
                    <router-link to="/terms">
                        <span class="cjk-break">{{ cjkBreak(t('landing.terms')) }}</span>
                    </router-link>
                </div>
            </div>
        </div>
    </footer>
</template>

<script setup lang="ts">
import { ChartArea, Globe, IdCard, Orbit } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';

defineProps<{
    githubPageUrl: string;
    statsReportUrl: string;
    moteUrl: string;
    visitorStats: Array<{ key: string; label: string; text: string }>;
    visitorUpdatedAt: string;
    cjkBreak: (text: string) => string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const currentYear = new Date().getFullYear();
</script>

<style scoped>
.footer {
    position: relative;
    padding: 2.6rem 2rem 2rem;
    background: var(--bg-primary);
    content-visibility: auto;
    contain-intrinsic-size: auto 260px;
}

.footer::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 72px;
    background: linear-gradient(
        to bottom,
        rgba(255, 255, 255, 1),
        rgba(255, 255, 255, 0) 100%
    );
    pointer-events: none;
}

.footer-inner {
    position: relative;
    z-index: var(--z-local-content);
    max-width: 1200px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1.35rem;
}

.footer svg {
    flex: none;
}

.footer-quick {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 1.15rem;
    list-style: none;
    margin: 0;
    padding: 0;
}

.footer-quick li {
    display: flex;
}

.footer-entry {
    width: 46px;
    height: 46px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary-dark);
    border: 0;
    background: rgba(var(--brand-primary-rgb), 0.07);
    transition:
        border-color 0.2s ease,
        background 0.2s ease,
        color 0.2s ease,
        transform 0.2s ease,
        box-shadow 0.2s ease;
}

.footer-entry .icon-github {
    width: 17px;
    height: 17px;
}

.footer-entry:hover {
    background: rgba(var(--brand-gold-rgb), 0.14);
    color: var(--brand-gold-dark);
    transform: translateY(-3px);
    box-shadow: 0 8px 18px rgba(20, 45, 25, 0.1);
}

.footer-visitor {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: center;
    gap: 2px 0;
    margin: 26px 0 12px;
    font-size: 12px;
    line-height: 1.9;
    color: var(--text-muted);
}

.footer-visitor__title {
    padding: 0 14px 0 0;
    color: var(--text-secondary);
    font-weight: 600;
}

.footer-visitor__item {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    padding: 0 14px;
}

.footer-visitor__value {
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.footer-visitor__stamp {
    padding: 0 0 0 14px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}

.footer-rule {
    position: relative;
    align-self: stretch;
    height: 1px;
    background: linear-gradient(
        90deg,
        transparent,
        var(--border-light),
        transparent
    );
}

.footer-rule::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: 5px;
    height: 5px;
    transform: translate(-50%, -50%);
    border-radius: 50%;
    background: var(--brand-gold);
    opacity: 0.75;
}

.footer-meta {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    flex-wrap: wrap;
}

.footer-copyright {
    margin: 0;
    font-size: 0.85rem;
    color: var(--text-muted);
}

.footer-links {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.85rem;
}

.footer-links a {
    color: var(--text-secondary);
    text-decoration: none;
    transition: color 0.2s;
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.footer-links a:hover {
    color: var(--brand-primary);
}

.footer-links a:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.divider {
    color: var(--border-light);
}

.footer-link-pop {
    position: relative;
    display: inline-flex;
    align-items: center;
}

.footer-pop {
    position: absolute;
    bottom: calc(100% + 10px);
    left: 50%;
    transform: translate(-50%, 6px);
    padding: 0.4rem 0.7rem;
    border-radius: 8px;
    background: var(--bg-primary);
    border: 0;
    box-shadow: 0 8px 20px rgba(20, 45, 25, 0.12);
    color: var(--text-secondary);
    font-size: 0.72rem;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition: opacity 0.2s ease, transform 0.2s ease, visibility 0.2s;
    z-index: calc(var(--z-panel) - 1);
}

.footer-pop::after {
    content: '';
    position: absolute;
    top: 100%;
    left: 50%;
    margin-left: -5px;
    border: 5px solid transparent;
    border-top-color: var(--bg-primary);
    filter: drop-shadow(0 1px 0 var(--border-light));
}

.footer-link-pop:hover .footer-pop,
.footer-link-pop:focus-within .footer-pop {
    opacity: 1;
    visibility: visible;
    transform: translate(-50%, 0);
}

@media (max-width: 768px) {
    .footer-inner {
        gap: 1.1rem;
    }

    .footer-meta {
        justify-content: center;
        text-align: center;
    }
}

@media (pointer: coarse) {
    .footer-links a {
        padding: 8px 4px;
    }
}

.cjk-break {
    white-space: pre-line;
}

@media (max-width: 768px) {
    .footer-links {
        flex-wrap: wrap;
        justify-content: center;
        column-gap: 0.75rem;
        row-gap: 0.4rem;
    }

    .footer-links .divider {
        align-self: center;
        color: var(--border-light);
    }

    .footer-links a {
        padding: 8px 4px;
        line-height: 1.5;
        flex-shrink: 0;
    }
}
</style>
