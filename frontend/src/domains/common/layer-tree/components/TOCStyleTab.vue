<template>
    <div class="style-panel">
        <!-- 样式模板 -->
        <div class="eco-section">
            <div class="section-header">
                <span class="section-icon"><Palette :size="12" /></span>
                <span class="section-title">{{ t('layer.styleTemplates') }}</span>
            </div>
            <div class="template-swatch-grid">
                <button
                    v-for="tpl in styleTemplates"
                    :key="tpl.id"
                    class="tpl-swatch"
                    :title="tpl.color"
                    @click="applyTemplate(tpl.id)"
                >
                    <span
                        class="swatch-dot"
                        :style="{ background: tpl.color }"
                    ></span>
                    <span class="swatch-name">{{ tpl.name }}</span>
                </button>
            </div>
        </div>

        <!-- 样式编辑 -->
        <div class="eco-section">
            <div class="section-header">
                <span class="section-icon"><SlidersHorizontal :size="12" /></span>
                <span class="section-title">{{ t('layer.styleEdit') }}</span>
            </div>

            <div class="join-bar">
                <span class="join-lead">
                    <Layers
                        :size="13"
                        :stroke-width="1.9"
                    />
                </span>
                <ThemedSelect
                    v-model="selectedEditLayerId"
                    class="style-select"
                    :placeholder="t('layer.noEditableLayers')"
                    :disabled="!editableLayers.length"
                    :options="editableLayers.map((layer: any) => ({ value: layer.id, label: layer.name }))"
                    searchable
                />
            </div>

            <div class="field-grid mt-8">
                <label class="color-card">
                    <input
                        v-model="styleForm.fillColor"
                        type="color"
                        class="style-color"
                    />
                    <span class="color-meta">
                        <span class="color-label">{{ t('layer.fillColor') }}</span>
                        <span class="color-hex">{{ styleForm.fillColor }}</span>
                    </span>
                </label>
                <label class="color-card">
                    <input
                        v-model="styleForm.strokeColor"
                        type="color"
                        class="style-color"
                    />
                    <span class="color-meta">
                        <span class="color-label">{{ t('layer.strokeColor') }}</span>
                        <span class="color-hex">{{ styleForm.strokeColor }}</span>
                    </span>
                </label>
            </div>

            <div class="field-grid mt-8">
                <div class="field">
                    <div class="slider-head">
                        <label>{{ t('layer.fillOpacity') }}</label>
                        <span class="slider-value">{{ styleForm.fillOpacityPct }}%</span>
                    </div>
                    <input
                        v-model.number="styleForm.fillOpacityPct"
                        class="style-slider"
                        type="range"
                        min="0"
                        max="100"
                        :style="{ '--fill': `${styleForm.fillOpacityPct}%` }"
                    />
                </div>
                <div class="field">
                    <div class="slider-head">
                        <label>{{ t('layer.strokeWidth') }}</label>
                        <span class="slider-value">{{ styleForm.strokeWidth }}px</span>
                    </div>
                    <input
                        v-model.number="styleForm.strokeWidth"
                        class="style-slider"
                        type="range"
                        min="1"
                        max="8"
                        step="0.5"
                        :style="{ '--fill': `${((styleForm.strokeWidth - 1) / 7) * 100}%` }"
                    />
                </div>
            </div>
        </div>

        <button
            class="apply-btn"
            @click="applyStyle"
        >
            <Paintbrush
                :size="14"
                :stroke-width="2"
            />
            {{ t('layer.applyStyle') }}
        </button>
    </div>
</template>

<script lang="ts" src="./TOCStyleTab.ts"></script>

<style scoped>
svg {
    flex: none;
}

.mt-8 {
    margin-top: 8px;
}

.style-panel {
    padding: 2px 2px 4px;
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.eco-section {
    display: flex;
    flex-direction: column;
}

.section-header {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 10px;
}

.section-icon {
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    border-radius: 6px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow:
        0 2px 6px rgba(var(--brand-primary-dark-rgb), 0.26),
        inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.section-title {
    font-size: var(--toc-font-md);
    font-weight: 700;
    color: var(--toc-card-title-dark);
    letter-spacing: 0.3px;
}

.template-swatch-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
}

.tpl-swatch {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 10px 2px 8px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.18);
    background: rgba(255, 255, 255, 0.72);
    border-radius: 12px;
    cursor: pointer;
    transition:
        transform 0.16s ease,
        border-color 0.16s ease,
        background 0.16s ease,
        box-shadow 0.16s ease;
}

.tpl-swatch:hover {
    background: var(--bg-primary);
    border-color: rgba(var(--brand-primary-dark-rgb), 0.42);
    transform: translateY(-2px);
    box-shadow: 0 6px 14px rgba(var(--brand-primary-rgb), 0.15);
}

.tpl-swatch:active {
    transform: scale(0.96);
}

.swatch-dot {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    box-shadow:
        inset 0 0 0 2px rgba(255, 255, 255, 0.65),
        0 2px 6px rgba(0, 0, 0, 0.18);
}

.swatch-name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 10px;
    color: var(--toc-text-secondary);
}

.join-bar {
    display: flex;
    align-items: stretch;
    min-height: 34px;
    background: rgba(255, 255, 255, 0.82);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.22);
    border-radius: 11px;
    overflow: hidden;
    transition:
        border-color var(--toc-transition-slow),
        box-shadow var(--toc-transition-slow),
        background var(--toc-transition-slow);
}

.join-bar:focus-within {
    border-color: var(--toc-primary-light);
    background: rgba(255, 255, 255, 0.95);
    box-shadow: 0 0 0 3px var(--toc-primary-bg-hover);
}

.join-lead {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    padding-left: 11px;
    color: var(--toc-text-light);
    transition: color var(--toc-transition-normal);
}

.join-bar:focus-within .join-lead {
    color: var(--toc-primary);
}

.style-select {
    flex: 1;
    min-width: 0;
}

.style-select :deep(.themed-select-trigger) {
    min-height: 32px;
    border: 0;
    border-radius: 0;
    background: transparent;
    padding: 6px 8px 6px 4px;
    font-size: var(--toc-font-sm);
    color: var(--toc-text-primary);
}

@media (pointer: coarse) {
    .style-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 13px;
    }
}

.field-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
}

.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
}

.field input[type='range'],
.field input[type='color'] {
    width: 100%;
}

.color-card {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.16);
    background: rgba(255, 255, 255, 0.72);
    border-radius: 11px;
    cursor: pointer;
    transition:
        border-color var(--toc-transition-fast),
        background var(--toc-transition-fast);
}

.color-card:hover {
    border-color: rgba(var(--brand-primary-dark-rgb), 0.42);
    background: var(--bg-primary);
}

.style-color {
    -webkit-appearance: none;
    appearance: none;
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    background: none;
    cursor: pointer;
}

.style-color::-webkit-color-swatch-wrapper {
    padding: 0;
}

.style-color::-webkit-color-swatch {
    border-radius: 8px;
    border: 2px solid var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.28),
        0 2px 5px rgba(0, 0, 0, 0.14);
}

.style-color::-moz-color-swatch {
    border-radius: 8px;
    border: 2px solid var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.28),
        0 2px 5px rgba(0, 0, 0, 0.14);
}

.color-meta {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.color-label {
    font-size: 11px;
    color: var(--toc-text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.color-hex {
    font-size: 10px;
    color: var(--toc-text-light);
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
}

.slider-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: var(--toc-font-sm);
    color: var(--toc-text-secondary);
}

.slider-value {
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    color: var(--toc-primary);
    background: var(--toc-primary-bg);
    border-radius: 999px;
    padding: 1px 7px;
    font-variant-numeric: tabular-nums;
}

.style-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    border-radius: 999px;
    outline: none;
    cursor: pointer;
    accent-color: var(--toc-primary-light);
    background: linear-gradient(
        90deg,
        var(--brand-primary-light) var(--fill, 50%),
        rgba(var(--brand-primary-rgb), 0.16) var(--fill, 50%)
    );
}

.style-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--bg-primary);
    border: 2px solid var(--brand-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.32);
    transition: transform 0.15s ease;
}

.style-slider::-webkit-slider-thumb:hover {
    transform: scale(1.15);
}

.style-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--bg-primary);
    border: 2px solid var(--brand-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.32);
}

.apply-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 10px;
    border: none;
    border-radius: 12px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    box-shadow:
        0 4px 12px rgba(var(--brand-primary-dark-rgb), 0.28),
        inset 0 1px 0 rgba(255, 255, 255, 0.25);
    transition:
        filter var(--toc-transition-normal),
        transform var(--toc-transition-normal),
        box-shadow var(--toc-transition-normal);
}

.apply-btn:hover {
    filter: brightness(1.06);
    transform: translateY(-1px);
    box-shadow: 0 6px 15px rgba(var(--brand-primary-dark-rgb), 0.36);
}

.apply-btn:active {
    transform: scale(0.96);
}

@media (max-width: 768px) {
    .field-grid {
        grid-template-columns: 1fr;
    }

    .template-swatch-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
