<template>
    <Teleport to="body">
        <aside
            v-if="props.open"
            class="showcase-dock"
            role="dialog"
            aria-modal="false"
            :aria-label="t('portrayal.showcaseTitle')"
        >
            <header class="dock-header">
                <div class="dock-title-wrap">
                    <Sparkles :size="16" class="dock-icon" />
                    <div class="dock-title-text">
                        <h3>{{ t('portrayal.showcaseTitle') }}</h3>
                        <span class="engine-pill">{{ engineBadge }}</span>
                    </div>
                </div>
                <button
                    type="button"
                    class="icon-close-btn"
                    :aria-label="t('portrayal.cancel')"
                    @click="close"
                >
                    <X :size="16" />
                </button>
            </header>

            <div class="dock-actions">
                <button
                    type="button"
                    class="primary-btn"
                    :disabled="busy"
                    @click="loadShowcase(true)"
                >
                    <Compass :size="14" />
                    <span>{{ isLoaded ? t('portrayal.showcaseReload') : t('portrayal.showcaseLoadAll') }}</span>
                </button>
                <button
                    type="button"
                    class="secondary-btn"
                    :disabled="busy || !isLoaded"
                    @click="clearShowcase"
                >
                    <Trash2 :size="14" />
                    <span>{{ t('portrayal.showcaseClear') }}</span>
                </button>
            </div>

            <p v-if="statusMessage" class="status-note" role="status">{{ statusMessage }}</p>

            <section class="dock-section">
                <div class="section-head">
                    <span class="section-label">{{ t('portrayal.showcaseLabelsHeading') }}</span>
                    <span class="section-sub">{{ t('portrayal.showcaseLabelsHint') }}</span>
                </div>
                <div class="label-grid">
                    <button
                        v-for="item in labelTemplates"
                        :key="item.id"
                        type="button"
                        class="label-chip"
                        :class="{ selected: selectedLabelId === item.id }"
                        :disabled="busy"
                        :title="item.description"
                        @click="selectLabelTemplate(item.id)"
                    >
                        <Sun v-if="item.basemapTone === 'light'" :size="13" />
                        <Moon v-else :size="13" />
                        <span class="chip-name">{{ item.name }}</span>
                        <Check v-if="selectedLabelId === item.id" :size="12" class="chip-check" />
                    </button>
                </div>
            </section>

            <section class="dock-section">
                <div class="section-head">
                    <span class="section-label">{{ t('portrayal.showcaseFontsHeading') }}</span>
                    <span class="section-sub">{{ t('portrayal.showcaseFontsHint') }}</span>
                </div>
                <div class="label-grid">
                    <button
                        v-for="font in fontPresets"
                        :key="font.id"
                        type="button"
                        class="label-chip"
                        :class="{ selected: selectedFontId === font.id }"
                        :disabled="busy"
                        :title="font.description"
                        :style="{ fontFamily: font.fontFamily }"
                        @click="selectFontPreset(font.id)"
                    >
                        <Type :size="13" />
                        <span class="chip-name">{{ font.name }}</span>
                        <Check v-if="selectedFontId === font.id" :size="12" class="chip-check" />
                    </button>
                </div>
            </section>

            <section class="dock-section">
                <div class="section-head">
                    <span class="section-label">{{ t('portrayal.showcaseSymbolsHeading') }}</span>
                    <span class="section-sub">
                        {{ focusedTemplateId ? t('portrayal.showcaseClickToReset') : t('portrayal.showcaseClickToFocus') }}
                    </span>
                </div>
                <div class="template-grid">
                    <button
                        v-for="card in symbolCards"
                        :key="card.template.id"
                        type="button"
                        class="tpl-card"
                        :class="{ selected: focusedTemplateId === card.template.id }"
                        :disabled="busy"
                        :title="`${card.template.name} · ${card.template.category}`"
                        @click="toggleTemplateFocus(card.template.id)"
                    >
                        <div class="tpl-visual">
                            <span
                                class="poly-chip"
                                :style="{
                                    backgroundColor: card.template.polygon.fillColor,
                                    opacity: card.template.polygon.fillOpacity + 0.18,
                                    boxShadow: `inset 0 0 0 2px ${card.template.polygon.strokeColor}`,
                                }"
                            ></span>
                            <img
                                v-if="card.iconUrl"
                                class="pt-icon"
                                :src="card.iconUrl"
                                :alt="card.template.name"
                            />
                        </div>
                        <div
                            class="line-strip"
                            :style="{
                                borderTopStyle: card.dashCss,
                                borderTopColor: card.template.line.strokeColor,
                                boxShadow: `0 0 0 1px ${card.template.line.casingColor}`,
                            }"
                        ></div>
                        <div class="tpl-meta">
                            <span class="tpl-name">{{ card.template.name }}</span>
                            <span class="tpl-tag">{{ card.archetypeLabel }} · {{ card.opacityPct }}%</span>
                        </div>
                    </button>
                </div>
            </section>

            <footer class="dock-footer">
                <Layers :size="13" />
                <span>{{ t('portrayal.showcaseTocTip') }}</span>
            </footer>
        </aside>
    </Teleport>
</template>

<script lang="ts" src="./PortrayalShowcasePanel.ts"></script>

<style scoped>
.showcase-dock {
    position: fixed;
    top: 72px;
    right: 18px;
    z-index: var(--z-panel, 100);
    width: 368px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 96px);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    border-radius: 16px;
    background: var(--bg-primary);
    color: var(--text-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05),
        0 20px 44px -22px rgba(var(--shadow-rgb, 20, 45, 25), 0.55);
}

.dock-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.dock-title-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.dock-icon {
    color: var(--brand-primary);
    flex: none;
}

.dock-title-text {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
}

.dock-title-text h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    line-height: 1.3;
}

.engine-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    color: var(--brand-primary);
    background: var(--bg-hover);
}

.icon-close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.icon-close-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
}

.dock-actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
}

.primary-btn,
.secondary-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 7px 12px;
    border: 0;
    border-radius: 999px;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.primary-btn {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: var(--shadow-sm);
}

.primary-btn:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: var(--shadow-md);
}

.secondary-btn {
    border-radius: 6px;
    background: var(--bg-hover);
    color: var(--text-primary);
}

.secondary-btn:hover:not(:disabled) {
    background: var(--bg-secondary);
}

.status-note {
    margin: 0;
    padding: 7px 10px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.45;
    background: var(--bg-secondary);
    color: var(--text-secondary);
}

.dock-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
}

.section-label {
    font-size: 12px;
    font-weight: 700;
    color: var(--text-primary);
}

.section-sub {
    font-size: 11px;
    color: var(--text-secondary);
}

.label-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.label-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    padding: 6px 9px;
    border: 0;
    border-radius: 6px;
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.label-chip:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
}

.label-chip.selected {
    background: var(--bg-primary);
    color: var(--brand-primary);
    font-weight: 600;
    box-shadow:
        0 0 0 1px var(--brand-primary),
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.chip-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.chip-check {
    flex: none;
}

.template-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
}

.tpl-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 8px;
    border: 0;
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font: inherit;
    cursor: pointer;
    text-align: left;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.tpl-card:hover:not(:disabled) {
    background: var(--bg-hover);
    transform: translateY(-1px);
    box-shadow: 0 8px 18px -12px rgba(var(--shadow-rgb, 20, 45, 25), 0.45);
}

.tpl-card.selected {
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1.5px var(--brand-primary),
        0 8px 20px -14px rgba(var(--shadow-rgb, 20, 45, 25), 0.5);
}

.tpl-visual {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 36px;
    border-radius: 6px;
    overflow: hidden;
    background: var(--bg-primary);
}

.poly-chip {
    position: absolute;
    inset: 4px;
    border-radius: 5px;
}

.pt-icon {
    position: relative;
    width: 28px;
    height: 28px;
    object-fit: contain;
}

.line-strip {
    height: 0;
    border-top-width: 3px;
    border-radius: 999px;
}

.tpl-meta {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.tpl-name {
    font-size: 12px;
    font-weight: 600;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.tpl-tag {
    font-size: 10.5px;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.dock-footer {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--text-secondary);
    line-height: 1.4;
}

button:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

button:disabled {
    opacity: 0.55;
    cursor: default;
}

@media (max-width: 480px) {
    .template-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@media (pointer: coarse) {
    .showcase-dock {
        top: auto;
        bottom: 12px;
        right: 12px;
        left: 12px;
        width: auto;
        min-width: 0;
        max-height: 70vh;
    }

    .icon-close-btn,
    .primary-btn,
    .secondary-btn,
    .label-chip {
        min-height: 40px;
    }

    .icon-close-btn {
        width: 40px;
    }

    .template-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@media (prefers-reduced-motion: reduce) {
    .primary-btn,
    .secondary-btn,
    .label-chip,
    .tpl-card,
    .icon-close-btn {
        transition: none;
    }
}
</style>
