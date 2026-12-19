<template>
    <section
        class="acc-card"
        :class="[`variant-${variant}`, { expanded: isOpen, highlight }]"
    >
        <button
            type="button"
            class="acc-head"
            :aria-expanded="isOpen"
            :aria-controls="bodyId"
            @click="toggle"
        >
            <span class="acc-head-main">
                <span
                    v-if="$slots.icon"
                    class="acc-icon"
                    aria-hidden="true"
                >
                    <slot name="icon"></slot>
                </span>
                <span class="acc-title">{{ title }}</span>
            </span>
            <span class="acc-head-side">
                <slot name="badge"></slot>
                <ChevronDown
                    class="acc-chevron"
                    :class="{ open: isOpen }"
                    :size="15"
                    :stroke-width="2.1"
                    aria-hidden="true"
                />
            </span>
        </button>

        <div
            v-show="isOpen"
            :id="bodyId"
            class="acc-body"
        >
            <slot></slot>
        </div>
    </section>
</template>

<script lang="ts" src="./AccordionCard.ts"></script>

<style scoped>
.acc-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;
}

.acc-card.variant-card {
    padding: 11px 12px;
    border: 1px solid rgba(153, 195, 170, 0.34);
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.82);
    backdrop-filter: blur(10px);
    box-shadow: 0 6px 18px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
}

.acc-card.variant-soft {
    padding: 10px 11px;
    border: 0;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.036);
}

.acc-card.highlight {
    border-color: var(--brand-primary);
    box-shadow:
        0 0 0 3px rgba(var(--brand-primary-rgb), 0.16),
        0 10px 24px -6px rgba(var(--brand-primary-rgb), 0.22);
}

.acc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
}

.acc-head:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 4px;
    border-radius: 6px;
}

.acc-head-main {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.acc-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
    flex: none;
}

.acc-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--toc-card-title-dark, var(--text-primary));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.variant-soft .acc-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
}

.acc-head-side {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    max-width: 58%;
}

.acc-chevron {
    flex: none;
    color: var(--toc-text-muted, var(--text-secondary));
    transition: transform 0.2s ease, color 0.15s ease;
}

.acc-chevron.open {
    transform: rotate(180deg);
    color: var(--brand-primary-dark);
}

.acc-head:hover .acc-chevron {
    color: var(--brand-primary-dark);
}

.acc-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    min-width: 0;
}

@media (pointer: coarse) {
    .acc-head {
        min-height: 40px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .acc-card,
    .acc-chevron {
        transition: none;
    }
}
</style>
