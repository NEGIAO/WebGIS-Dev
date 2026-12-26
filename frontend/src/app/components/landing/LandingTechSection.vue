<template>
    <section
        id="tech"
        class="tech-section"
    >
        <div
            class="section-bg"
            aria-hidden="true"
        ></div>
        <div class="tech-inner">
            <SectionTitle
                :eyebrow="t('landing.techEyebrow')"
                :title="t('landing.techTitle')"
                :desc="t('landing.techDesc')"
            />

            <div class="tech-layers">
                <article
                    v-for="layer in techLayers"
                    :id="`tech-layer-${layer.no}`"
                    :key="layer.no"
                    class="tech-layer"
                >
                    <header class="tech-layer__head">
                        <span
                            class="tech-layer__no"
                            aria-hidden="true"
                        >{{ layer.no }}</span>
                        <div class="tech-layer__titles">
                            <h4 class="tech-layer__name">{{ layer.name }}</h4>
                            <p
                                class="tech-layer__en"
                                aria-hidden="true"
                            >{{ layer.en }}</p>
                        </div>
                    </header>

                    <p class="tech-layer__role">{{ layer.role }}</p>

                    <ul class="tech-layer__items">
                        <li
                            v-for="item in layer.items"
                            :key="item.label"
                            class="tech-layer__item"
                        >
                            <span class="tech-layer__icon">
                                <BrandIcon
                                    v-if="item.brand"
                                    :name="item.brand"
                                    :size="14"
                                />
                                <component
                                    :is="item.icon"
                                    v-else
                                    :size="14"
                                />
                            </span>
                            <div class="tech-layer__body">
                                <p class="tech-layer__label">{{ item.label }}</p>
                                <p class="tech-layer__duty">{{ item.duty }}</p>
                            </div>
                        </li>
                    </ul>

                    <p class="tech-layer__tags">{{ layer.tags }}</p>
                </article>
            </div>

            <p class="tech-stack-caption">{{ t('landing.techStackCaption') }}</p>
            <div class="tech-badges">
                <div
                    v-for="(row, rowIndex) in techBadgeRows"
                    :key="rowIndex"
                    class="tech-badges__row"
                >
                    <span
                        v-for="tech in row"
                        :key="tech.label"
                        class="tech-badge"
                    >
                        <BrandIcon
                            v-if="tech.brand"
                            :name="tech.brand"
                            :size="16"
                        />
                        <component
                            :is="tech.icon"
                            v-else
                            :size="16"
                        />
                        {{ tech.label }}
                    </span>
                </div>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue';
import type { BrandIconName } from '@common/ui/BrandIcon';
import BrandIcon from '@common/ui/BrandIcon.vue';
import SectionTitle from '../SectionTitle.vue';

interface TechItemView {
    brand?: BrandIconName;
    icon?: Component;
    label: string;
    duty: string;
}

const props = defineProps<{
    techLayers: Array<{
        no: string;
        en: string;
        name: string;
        role: string;
        tags: string;
        items: TechItemView[];
    }>;
    techStack: ReadonlyArray<{
        brand?: BrandIconName;
        icon?: Component;
        label: string;
    }>;
    t: (key: string, params?: Record<string, any>) => string;
}>();

/** 移动端固定 2-3-3 分行；桌面端 .tech-badges__row 为 display: contents，不改变原排布 */
const techBadgeRows = computed(() => {
    const items = props.techStack;
    if (items.length !== 8) return [items];
    return [items.slice(0, 2), items.slice(2, 5), items.slice(5, 8)];
});
</script>

<style scoped>
.tech-section {
    position: relative;
    isolation: isolate;
    width: 100%;
    margin: 0 auto;
    padding: 4rem 0 0;
}

.tech-inner {
    max-width: 1200px;
    margin: 0 auto;
    padding: 0 2rem;
}

.tech-layers {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1.25rem;
}

.tech-layer {
    position: relative;
    display: flex;
    flex-direction: column;
    padding: 1.75rem 1.5rem 1.4rem;
    border-radius: 16px;
    background: var(--bg-primary);
    border: 0;
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.03),
        0 12px 28px -24px rgba(20, 45, 25, 0.5);
    overflow: hidden;
    transition: box-shadow 0.25s ease, transform 0.25s ease;
}

.tech-layer::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 3px;
    background: linear-gradient(90deg, var(--brand-primary), var(--brand-primary-light));
    opacity: 0;
    transition: opacity 0.25s ease;
}

.tech-layer::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: linear-gradient(
        100deg,
        rgba(var(--brand-primary-rgb), 0.07),
        rgba(var(--brand-gold-rgb), 0.07) 55%,
        transparent 100%
    );
    transform: scaleX(0);
    transform-origin: left center;
    transition: transform 0.8s cubic-bezier(0.22, 0.61, 0.36, 1);
    pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
    .tech-layer::after {
        transition: none;
    }
}

.tech-layer:hover {
    transform: translateY(-3px);
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.04),
        0 22px 40px -26px rgba(20, 45, 25, 0.55);
}

.tech-layer:hover::before {
    opacity: 1;
}

.tech-layer:hover::after {
    transform: scaleX(1);
}

.tech-layer__head {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 1rem;
}

.tech-layer__no {
    flex: none;
    width: 48px;
    height: 48px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.3);
    background: radial-gradient(
        circle closest-side,
        rgba(var(--brand-gold-rgb), 0.12),
        transparent
    );
    font-family: var(--font-num);
    font-size: 1.25rem;
    font-weight: 800;
    line-height: 1;
    color: var(--brand-gold-dark);
    transition: font-size 0.25s ease;
}

.tech-layer:active .tech-layer__no {
    font-size: 1.55rem;
}

@media (hover: hover) and (pointer: fine) {
    .tech-layer:hover .tech-layer__no {
        font-size: 1.55rem;
    }
}

@media (prefers-reduced-motion: reduce) {
    .tech-layer__no {
        transition: none;
    }
}

.tech-layer__titles {
    min-width: 0;
}

.tech-layer__name {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 1.1rem;
    font-weight: 700;
    line-height: 1.3;
    color: var(--text-primary);
}

.tech-layer__en {
    margin: 3px 0 0;
    font-size: 0.68rem;
    font-weight: 600;
    letter-spacing: 1.2px;
    text-transform: uppercase;
    color: var(--text-muted);
}

.tech-layer__role {
    margin: 0 0 1.2rem;
    font-size: 0.84rem;
    line-height: 1.7;
    color: var(--text-secondary);
}

.tech-layer__items {
    list-style: none;
    margin: 0 0 1.1rem;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
}

.tech-layer__item {
    display: flex;
    align-items: flex-start;
    gap: 10px;
}

.tech-layer__icon {
    flex: none;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: rgba(var(--brand-primary-rgb), 0.08);
    border: 0;
    color: var(--brand-primary-dark);
    font-size: 13px;
    margin-top: 1px;
}

.tech-layer__body {
    min-width: 0;
}

.tech-layer__label {
    margin: 0;
    font-size: 0.85rem;
    font-weight: 700;
    line-height: 1.4;
    color: var(--text-primary);
}

.tech-layer__duty {
    margin: 3px 0 0;
    font-size: 0.78rem;
    line-height: 1.65;
    color: var(--text-secondary);
}

.tech-layer__tags {
    margin: auto 0 0;
    padding-top: 0.9rem;
    border-top: 1px dashed var(--border-light);
    font-size: 0.72rem;
    letter-spacing: 0.2px;
    line-height: 1.6;
    color: var(--text-secondary);
}

.tech-layer__tags::before {
    content: '';
    display: inline-block;
    width: 5px;
    height: 5px;
    margin-right: 7px;
    border-radius: 50%;
    background: var(--brand-gold);
    vertical-align: 2px;
}

.tech-stack-caption {
    margin: 2.5rem 0 0.9rem;
    text-align: center;
    font-size: 0.7rem;
    font-weight: 600;
    letter-spacing: 2px;
    color: var(--text-secondary);
}

.tech-badges {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.8rem;
    flex-wrap: wrap;
}

.tech-badges__row {
    display: contents;
}

.tech-badge {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0.55rem 1.2rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    border: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
    font-weight: 600;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.tech-badge svg {
    color: var(--brand-primary);
}

.tech-badge:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.tech-badge:hover svg {
    color: var(--brand-gold-dark);
}

@media (max-width: 768px) {
    .tech-section {
        padding: 2.5rem 0 0;
    }

    .tech-inner {
        padding: 0 1rem;
    }

    .tech-layers {
        grid-template-columns: 1fr;
        gap: 1rem;
    }

    .tech-layer {
        padding: 1.5rem 1.25rem 1.25rem;
    }

    .tech-badges {
        flex-direction: column;
        gap: 0.5rem;
    }

    .tech-badges__row {
        display: flex;
        justify-content: center;
        align-items: center;
        flex-wrap: nowrap;
        gap: 0.45rem;
        width: 100%;
    }

    .tech-badge {
        gap: 5px;
        padding: 0.45rem 0.68rem;
        font-size: 0.76rem;
        white-space: nowrap;
    }
}

@media (max-width: 359px) {
    .tech-badges__row {
        flex-wrap: wrap;
    }
}
</style>
