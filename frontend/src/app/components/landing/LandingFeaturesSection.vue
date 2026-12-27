<template>
    <section
        id="features"
        class="features-section"
    >
        <div
            class="section-bg"
            aria-hidden="true"
        ></div>
        <SectionTitle
            :eyebrow="t('landing.featuresEyebrow')"
            :title="t('landing.featuresTitle')"
            :desc="t('landing.featuresDesc')"
        />

        <div
            ref="featuresGridEl"
            class="features-grid"
        >
            <div
                v-for="feature in features"
                :id="`feature-${feature.no}`"
                :key="feature.key"
                class="feature-card"
                :class="{
                    'feature-card--hero': feature.hero,
                    'feature-card--wide': feature.wide,
                    'is-active': activeFeatureKey === feature.key,
                }"
                @click="handleCardClick(feature.key, $event)"
            >
                <span
                    class="feature-no"
                    aria-hidden="true"
                >{{ feature.no }}</span>
                <div class="feature-icon">
                    <component
                        :is="feature.icon"
                        :size="22"
                    />
                </div>
                <h4>{{ feature.title }}</h4>
                <p>{{ feature.desc }}</p>
                <div
                    v-if="(feature.tryUrl && feature.tryLabel) || (feature.linkUrl && feature.linkLabel)"
                    class="feature-links"
                >
                    <a
                        v-if="feature.tryUrl && feature.tryLabel"
                        :href="feature.tryUrl"
                        class="feature-link feature-link--try"
                    >
                        <span>{{ feature.tryLabel }}</span>
                        <ArrowUpRight
                            :size="13"
                            aria-hidden="true"
                        />
                    </a>
                    <a
                        v-if="feature.linkUrl && feature.linkLabel"
                        :href="feature.linkUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="feature-link"
                    >
                        <BrandIcon
                            class="icon-github"
                            name="github"
                            :size="14"
                        />
                        <span>{{ feature.linkLabel }}</span>
                        <ExternalLink
                            :size="13"
                            aria-hidden="true"
                        />
                    </a>
                </div>
                <ul
                    v-if="feature.tags.length"
                    class="feature-tags"
                >
                    <li
                        v-for="tag in feature.tags"
                        :key="tag"
                    >{{ tag }}</li>
                </ul>
                <div
                    v-if="feature.hero"
                    class="feature-hero-preview"
                >
                    <img
                        :src="feature.previewKey === 'georef' ? georefPreviewUrl : previewUrl"
                        :alt="feature.title"
                        class="feature-hero-preview__img"
                        :loading="feature.previewKey === 'georef' ? 'lazy' : undefined"
                        decoding="async"
                        width="540"
                        height="313"
                        draggable="false"
                    />
                </div>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, type Component } from 'vue';
import { ArrowUpRight, ExternalLink } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';
import SectionTitle from '../SectionTitle.vue';

defineProps<{
    features: Array<{
        key: string;
        icon: Component;
        hero?: boolean;
        previewKey?: 'main' | 'georef';
        wide?: boolean;
        no: string;
        title: string;
        desc: string;
        tags: string[];
        tryUrl?: string;
        tryLabel?: string;
        linkUrl?: string;
        linkLabel?: string;
    }>;
    previewUrl: string;
    georefPreviewUrl: string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const featuresGridEl = ref<HTMLElement | null>(null);
const activeFeatureKey = ref<string | null>(null);

const isTouchMode = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none), (pointer: coarse)').matches;

const handleCardClick = (key: string, event: MouseEvent) => {
    if (!isTouchMode()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a')) return;
    activeFeatureKey.value = activeFeatureKey.value === key ? null : key;
};

const handleOutsidePointerDown = (event: PointerEvent) => {
    if (!activeFeatureKey.value) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.feature-card')) {
        activeFeatureKey.value = null;
    }
};

onMounted(() => {
    document.addEventListener('pointerdown', handleOutsidePointerDown);
});

onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', handleOutsidePointerDown);
});

defineExpose({ featuresGridEl });
</script>

<style scoped>
.features-section {
    position: relative;
    isolation: isolate;
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 4rem 2rem 0;
}

.features-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1.5rem;
}

@keyframes ring-spin {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(360deg);
    }
}

@media (prefers-reduced-motion: no-preference) {
    .features-reveal .feature-card {
        opacity: 0;
        will-change: transform, opacity;
    }

    .features-reveal .feature-card:nth-child(3n + 1),
    .features-reveal .feature-card:nth-child(3n + 2) {
        transform: translateX(-30px);
    }

    .features-reveal .feature-card:nth-child(3n) {
        transform: translateX(30px);
    }

    .features-reveal .feature-card.feature-card--wide {
        transform: translateY(30px);
    }

    .features-reveal.in-view .feature-card {
        opacity: 1;
        transform: none;
        transition: opacity 0.6s ease, transform 0.6s ease;
    }

    .features-reveal.in-view .feature-card:hover {
        transform: translateY(-4px);
    }
}

.feature-card--hero {
    background: linear-gradient(
        135deg,
        rgba(var(--brand-primary-rgb), 0.07),
        rgba(var(--brand-primary-rgb), 0.02)
    );
    border-color: rgba(var(--brand-primary-rgb), 0.28);
}

.feature-card--hero::before {
    opacity: 1;
}

.feature-hero-preview {
    --hero-preview-edge-fade: 22px;
    overflow: hidden;
    isolation: isolate;
    -webkit-mask-image:
        linear-gradient(
            to bottom,
            transparent 0,
            transparent 2px,
            rgb(0, 0, 0) var(--hero-preview-edge-fade),
            rgb(0, 0, 0) calc(100% - var(--hero-preview-edge-fade)),
            transparent calc(100% - 2px),
            transparent 100%
        ),
        linear-gradient(
            to right,
            transparent 0,
            transparent 2px,
            rgb(0, 0, 0) var(--hero-preview-edge-fade),
            rgb(0, 0, 0) calc(100% - var(--hero-preview-edge-fade)),
            transparent calc(100% - 2px),
            transparent 100%
        );
    -webkit-mask-composite: source-in;
    mask-image:
        linear-gradient(
            to bottom,
            transparent 0,
            transparent 2px,
            rgb(0, 0, 0) var(--hero-preview-edge-fade),
            rgb(0, 0, 0) calc(100% - var(--hero-preview-edge-fade)),
            transparent calc(100% - 2px),
            transparent 100%
        ),
        linear-gradient(
            to right,
            transparent 0,
            transparent 2px,
            rgb(0, 0, 0) var(--hero-preview-edge-fade),
            rgb(0, 0, 0) calc(100% - var(--hero-preview-edge-fade)),
            transparent calc(100% - 2px),
            transparent 100%
        );
    mask-composite: intersect;
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
    pointer-events: none;
}

@media (min-width: 1025px) {
    .feature-card--hero {
        grid-column: span 2;
        grid-row: span 2;
        padding: 2.2rem 2rem;
    }

    .feature-card--hero .feature-icon {
        width: 64px;
        height: 64px;
        margin-bottom: 1.2rem;
        background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
        color: #fff;
        border-color: transparent;
        box-shadow: 0 6px 16px rgba(var(--brand-primary-rgb), 0.32);
    }

    .feature-card--hero .feature-icon::after {
        opacity: 1;
        transform: scale(1);
    }

    .feature-card--hero .feature-icon,
    .feature-card--hero h4,
    .feature-card--hero p,
    .feature-card--hero .feature-links,
    .feature-card--hero .feature-tags {
        position: relative;
        z-index: var(--z-local-content);
    }

    .feature-card--hero h4 {
        font-size: 1.3rem;
    }

    .feature-card--hero {
        min-height: 400px;
    }

    .feature-card--hero p {
        font-size: 0.92rem;
        max-width: 34%;
        margin-bottom: 1.1rem;
    }

    .feature-hero-preview {
        position: absolute;
        right: 0;
        bottom: 0;
        width: min(62%, 490px);
        height: auto;
    }

    .feature-hero-preview__img {
        display: block;
        width: 100%;
        height: auto;
        object-fit: contain;
        background: none;
        border: 0;
        border-radius: 0;
        box-shadow: none;
        transition: transform 6s cubic-bezier(0.25, 0.1, 0.25, 1);
    }

    .feature-card--hero:hover .feature-hero-preview__img {
        transform: scale(1.05);
    }

    @media (prefers-reduced-motion: reduce) {
        .feature-hero-preview__img {
            transition: none;
        }

        .feature-card--hero:hover .feature-hero-preview__img {
            transform: none;
        }
    }

    .feature-hero-preview::after {
        content: '';
        position: absolute;
        inset: 0;
        pointer-events: none;
        background: radial-gradient(
            circle at center,
            rgba(255, 255, 255, 0) 0%,
            rgba(255, 255, 255, 0) 28%,
            var(--bg-primary) 88%
        );
    }
}

@media (prefers-reduced-motion: no-preference) {
    .feature-card--hero .feature-icon::after {
        animation: ring-spin 24s linear infinite;
    }
}

.feature-card {
    background: var(--bg-primary);
    border: 0;
    border-radius: 16px;
    padding: 1.8rem 1.6rem;
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.03),
        0 12px 28px -24px rgba(20, 45, 25, 0.5);
    transition: box-shadow 0.25s ease, transform 0.25s ease, background-color 0.25s ease;
    position: relative;
    overflow: hidden;
}

.feature-no {
    position: absolute;
    top: 1.15rem;
    right: 1.3rem;
    font-family: var(--font-num);
    font-size: 1.25rem;
    font-weight: 800;
    line-height: 1;
    letter-spacing: 0.06em;
    color: var(--brand-gold-dark);
    transform-origin: right top;
    transition: transform 0.25s ease;
}

.feature-card.is-active .feature-no {
    transform: scale(1.24);
}

@media (hover: hover) and (pointer: fine) {
    .feature-card:hover .feature-no {
        transform: scale(1.24);
    }
}

@media (prefers-reduced-motion: reduce) {
    .feature-no {
        transition: none;
    }
}

.feature-no::before {
    content: '';
    position: absolute;
    top: 50%;
    right: calc(100% + 8px);
    width: 14px;
    height: 1px;
    background: rgba(var(--brand-gold-dark-rgb), 0.4);
}

.feature-card::before {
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

.feature-card:hover {
    transform: translateY(-3px);
    box-shadow:
        0 1px 2px rgba(20, 45, 25, 0.04),
        0 22px 40px -26px rgba(20, 45, 25, 0.55);
}

.feature-card:hover::before {
    opacity: 1;
}

.feature-card::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 40%;
    background: linear-gradient(
        100deg,
        transparent 0%,
        rgba(var(--brand-primary-rgb), 0.06) 40%,
        rgba(var(--brand-gold-rgb), 0.1) 55%,
        transparent 100%
    );
    transform: translateX(-120%);
    opacity: 0;
    pointer-events: none;
}

.feature-card:hover::after {
    animation: feature-sheen 0.6s cubic-bezier(0.33, 0, 0.2, 1);
}

@keyframes feature-sheen {
    0% {
        transform: translateX(-120%);
        opacity: 0;
    }
    15%,
    85% {
        opacity: 1;
    }
    100% {
        transform: translateX(320%);
        opacity: 0;
    }
}

@media (prefers-reduced-motion: reduce) {
    .feature-card:hover::after {
        animation: none;
    }
}

.feature-icon {
    position: relative;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: rgba(var(--brand-primary-rgb), 0.1);
    border: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    color: var(--brand-primary-dark);
    margin-bottom: 1rem;
    transition: background 0.25s ease, color 0.25s ease, border-color 0.25s ease,
        box-shadow 0.25s ease;
}

.feature-icon::after {
    content: '';
    position: absolute;
    inset: -7px;
    border-radius: 50%;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.42);
    opacity: 0;
    transform: scale(0.8);
    transition: opacity 0.3s ease, transform 0.3s ease;
}

@media (prefers-reduced-motion: no-preference) {
    .feature-card:hover .feature-icon::after {
        opacity: 1;
        transform: scale(1);
        animation: ring-spin 24s linear infinite;
    }
}

@media (prefers-reduced-motion: reduce) {
    .feature-card:hover .feature-icon::after {
        opacity: 1;
        transform: scale(1);
    }
}

.feature-card:hover .feature-icon {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: #fff;
    border-color: transparent;
    box-shadow: 0 4px 12px rgba(var(--brand-primary-rgb), 0.3);
}

.feature-card h4 {
    margin: 0 0 0.6rem;
    font-size: 1.05rem;
    font-weight: 700;
    color: var(--text-primary);
}

.feature-card p {
    margin: 0;
    font-size: 0.88rem;
    line-height: 1.7;
    color: var(--text-secondary);
}

.feature-links {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.45rem 0.55rem;
    margin-top: 0.85rem;
}

.feature-link {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    width: fit-content;
    max-width: 100%;
    padding: 0.4rem 0.82rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.3;
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
    transition: background-color 0.2s ease, color 0.2s ease, transform 0.2s ease;
}

/* 窄屏长文案（英文案例外链）允许在胶囊内折行，不横向溢出卡片 */
.feature-link > span {
    min-width: 0;
    overflow-wrap: anywhere;
}

.feature-link svg {
    flex: none;
}

.feature-link--try {
    background: var(--brand-primary);
    color: var(--bg-primary);
    opacity: 0;
    pointer-events: none;
    transform: translateY(4px);
    transition:
        opacity 0.2s ease,
        transform 0.2s ease,
        background-color 0.2s ease,
        color 0.2s ease;
}

.feature-card.is-active .feature-link--try,
.feature-card:focus-within .feature-link--try {
    opacity: 1;
    pointer-events: auto;
    transform: translateY(0);
}

/* 触屏设备无悬停态，常显直达入口按钮避免出现空白占位 */
@media (hover: none), (pointer: coarse) {
    .feature-link--try {
        opacity: 1;
        pointer-events: auto;
        transform: translateY(0);
    }
}

/* 悬停态只在真鼠标 / 触控笔下生效，避免触屏点击后 hover 粘滞成“一直浮起” */
@media (hover: hover) and (pointer: fine) {
    .feature-card:hover .feature-link--try {
        opacity: 1;
        pointer-events: auto;
        transform: translateY(0);
    }

    .feature-link--try:hover {
        background: var(--brand-primary-dark);
        color: var(--bg-primary);
    }

    .feature-link:not(.feature-link--try):hover {
        background: rgba(var(--brand-primary-rgb), 0.18);
        color: var(--brand-primary-dark);
    }

    .feature-link:hover {
        transform: translateY(-1px);
    }
}

/* 按压反馈：触屏与鼠标共用 */
.feature-link:active {
    transform: translateY(1px);
}

.feature-link--try:active {
    background: var(--brand-primary-dark);
    color: var(--bg-primary);
}

.feature-link:not(.feature-link--try):active {
    background: rgba(var(--brand-primary-rgb), 0.24);
    color: var(--brand-primary-dark);
}

.feature-card--hero .feature-links {
    max-width: 38%;
    margin-top: 0;
    margin-bottom: 0.5rem;
}

.feature-card--hero .feature-tags {
    max-width: 38%;
}

@media (max-width: 1024px) {
    .feature-card--hero .feature-links,
    .feature-card--hero .feature-tags {
        max-width: min(44%, 34ch);
    }
}

@media (max-width: 768px) {
    .feature-card--hero .feature-links,
    .feature-card--hero .feature-tags {
        max-width: none;
        margin-top: 0;
        margin-bottom: 1rem;
    }

    .feature-card--hero .feature-tags {
        margin-bottom: 0.75rem;
    }
}

@media (min-width: 1025px) {
    .feature-card--wide .feature-links {
        grid-area: links;
        margin-top: 0;
    }
}

@media (prefers-reduced-motion: reduce) {
    .feature-link {
        transition: none;
    }

    .feature-link:hover,
    .feature-link:active {
        transform: none;
    }
}

/* 触屏档：胶囊视觉与桌面端保持一致（细小），不再撑高撑宽；
   可点击目标用透明热区补到 ≥40px（符合仓库 pointer: coarse 基线），行距同步拉开避免热区互相重叠 */
@media (pointer: coarse) {
    .feature-links {
        gap: 1.15rem 0.55rem;
    }

    .feature-link::after {
        content: '';
        position: absolute;
        inset: -8px -2px;
    }
}

.feature-card--wide {
    grid-column: 1 / -1;
}

@media (min-width: 1025px) {
    .feature-card--wide {
        display: grid;
        grid-template-columns: auto auto minmax(0, 1fr);
        grid-template-areas:
            'icon title desc'
            'links links links'
            'tags tags tags';
        align-items: center;
        column-gap: 1rem;
        row-gap: 1.15rem;
        padding: 1.9rem 2rem;
    }

    .feature-card--wide .feature-icon {
        grid-area: icon;
        margin-bottom: 0;
    }

    .feature-card--wide h4 {
        grid-area: title;
        margin-bottom: 0;
        font-size: 1.2rem;
        white-space: nowrap;
    }

    .feature-card--wide > p {
        grid-area: desc;
        padding-left: clamp(1rem, 3.5vw, 3.25rem);
        padding-right: 3rem;
    }

    .feature-card--wide .feature-tags {
        grid-area: tags;
        margin-top: 0;
    }
}

.feature-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem 0.5rem;
    margin: 1rem 0 0;
    padding: 0;
    list-style: none;
}

.feature-tags li {
    padding: 0.22rem 0.75rem;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.5;
    letter-spacing: 0.01em;
    white-space: nowrap;
}

@media (max-width: 1024px) {
    .features-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .feature-card--hero {
        grid-column: 1 / -1;
        grid-row: auto;
        min-height: 320px;
    }

    .feature-card--hero .feature-icon,
    .feature-card--hero h4,
    .feature-card--hero p,
    .feature-card--hero .feature-links,
    .feature-card--hero .feature-tags {
        position: relative;
        z-index: var(--z-local-content);
    }

    .feature-card--hero p {
        max-width: min(40%, 30ch);
        margin-bottom: 1.25rem;
    }

    .feature-hero-preview {
        --hero-preview-edge-fade: 20px;
        position: absolute;
        right: 0;
        bottom: 0;
        width: min(56%, 440px);
        height: auto;
    }

    .feature-hero-preview__img {
        display: block;
        width: 100%;
        height: auto;
        object-fit: contain;
        background: none;
        border: 0;
        border-radius: 0;
        box-shadow: none;
    }

    .feature-hero-preview::after {
        content: '';
        position: absolute;
        inset: 0;
        pointer-events: none;
        background: radial-gradient(
            circle at center,
            rgba(255, 255, 255, 0) 0%,
            rgba(255, 255, 255, 0) 28%,
            var(--bg-primary) 88%
        );
    }
}

@media (max-width: 768px) {
    .features-grid {
        grid-template-columns: 1fr;
        gap: 1rem;
    }

    .feature-card--hero {
        min-height: auto;
    }

    .feature-card--hero p {
        max-width: none;
        margin-bottom: 1rem;
    }

    .feature-hero-preview {
        --hero-preview-edge-fade: 14px;
        position: relative;
        right: auto;
        bottom: auto;
        width: 100%;
        border-radius: 10px;
    }

    .features-section {
        padding: 3rem 1rem 0;
    }
}
</style>
