<template>
    <div class="georef-studio">
        <div class="eco-section">
            <div class="section-header">
                <span class="section-icon"><ImagePlus :size="13" /></span>
                <span class="section-title">{{ t('georef.title') }}</span>
                <div class="header-actions">
                    <button class="icon-btn" type="button" :aria-label="t('dialog.close')" @click="close">
                        <X :size="16" />
                    </button>
                </div>
            </div>
            <p class="head-subtitle">{{ t('georef.subtitle') }}</p>
        </div>

        <!-- 步骤 1：导出无坐标 PNG -->
        <section class="eco-section step-section">
            <div class="section-header">
                <span class="step-badge">1</span>
                <span class="section-title">{{ t('georef.step1') }}</span>
            </div>
            <div class="card">
                <div class="form-field">
                    <label class="field-label">{{ t('georef.basemap') }}</label>
                    <ThemedSelect
                        :model-value="selectedPreset"
                        :options="presetOptions"
                        :aria-label="t('georef.basemap')"
                        @update:model-value="onPresetChange"
                    />
                </div>

                <div v-if="isCustomPreset" class="form-field mt-12">
                    <label class="field-label">{{ t('georef.customTemplate') }}</label>
                    <input v-model="customTemplate" class="form-input code-font" type="text" placeholder="https://.../{z}/{x}/{y}.png" />
                </div>

                <div class="form-field mt-12">
                    <label class="field-label">{{ t('georef.maxEdge') }}</label>
                    <ThemedSelect
                        :model-value="maxEdge"
                        :options="edgeOptions"
                        :aria-label="t('georef.maxEdge')"
                        @update:model-value="onEdgeChange"
                    />
                    <span class="field-hint">{{ t('georef.qualityHint') }}</span>
                </div>

                <div class="form-field mt-12">
                    <label class="field-label">{{ t('georef.aspectRatio') }}</label>
                    <div class="ratio-grid" role="radiogroup" :aria-label="t('georef.aspectRatio')">
                        <button
                            v-for="preset in aspectRatioPresets"
                            :key="preset.id"
                            type="button"
                            role="radio"
                            class="ratio-btn"
                            :class="{ active: aspectRatioId === preset.id }"
                            :aria-checked="aspectRatioId === preset.id"
                            @click="selectAspectRatio(preset.id)"
                        >
                            <span class="ratio-badge">{{ preset.id === 'free' ? t(preset.labelKey) : preset.badge }}</span>
                            <span v-if="preset.id !== 'free'" class="ratio-sub">{{ t(preset.labelKey) }}</span>
                        </button>
                    </div>
                    <span class="field-hint" :class="{ warning: isFreeAspectRatio }">{{ aspectRatioHint }}</span>
                </div>

                <div class="form-field mt-12">
                    <label class="field-label">{{ t('georef.extent') }}</label>
                    <ExtentPicker :aspect-ratio="activeAspectRatio" @extent-change="applyExtentFromPicker" @extent-clear="clearExtent" />
                    <span class="field-hint">{{ hasExtent ? extentLabel : t('georef.extentHint') }}</span>
                </div>

                <!-- 估算行只在「估算中 / 有结果 / 有错误」时出现，避免与上方 extentHint 重复同一句提示 -->
                <div v-if="estimating || estimateText" class="estimate-row mt-12">
                    <Loader2 v-if="estimating" class="spin" :size="14" />
                    <span>{{ estimateText }}</span>
                </div>

                <div class="form-field mt-12">
                    <label class="field-label">{{ t('georef.outputName') }}</label>
                    <input v-model="outputName" class="form-input" type="text" :placeholder="t('georef.outputNameHint')" />
                </div>

                <div class="action-row mt-12">
                    <button class="primary-btn" type="button" :disabled="!canExport" @click="exportPng">
                        <Loader2 v-if="exporting" class="spin" :size="15" />
                        <Download v-else :size="15" />
                        {{ t('georef.exportBtn') }}
                    </button>
                    <button
                        v-if="exported"
                        class="ghost-btn"
                        type="button"
                        @click="downloadSidecar"
                    >
                        {{ t('georef.sidecarBtn') }}
                    </button>
                </div>
                <p v-if="exporting" class="field-hint progress mt-8">
                    <Loader2 class="spin" :size="12" /> {{ progressText }}
                </p>
                <p v-if="exported" class="field-hint warning mt-8">{{ t('georef.sidecarHint') }}</p>
                <p class="field-hint mt-8">{{ t('georef.quotaFree') }}</p>
            </div>
        </section>

        <!-- 步骤 2：外部平台编辑引导 -->
        <section class="eco-section step-section">
            <div class="section-header">
                <span class="step-badge">2</span>
                <span class="section-title">{{ t('georef.step2') }}</span>
                <button class="ghost-btn compact" type="button" @click="copyPrompt">
                    <Clipboard :size="13" />
                    {{ t('georef.copyPrompt') }}
                </button>
            </div>
            <div class="card">
                <p class="body-text">{{ t('georef.platformHint') }}</p>
                <div class="platform-list">
                    <span class="platform-chip platform-chip--recommended">
                        <span class="platform-chip-badge">{{ t('georef.platformRecommended') }}</span>
                        GPT-image（ChatGPT）
                    </span>
                    <span class="platform-chip">Gemini Nano Banana</span>
                    <span class="platform-chip">{{ t('panelUx.georefPlatformQwen') }}</span>
                    <span class="platform-chip">{{ t('panelUx.georefPlatformDoubao') }}</span>
                    <span class="platform-chip">{{ t('panelUx.georefPlatformHunyuan') }}</span>
                </div>
                <p class="field-hint mt-8">{{ t('georef.platformRecommendHint') }}</p>
                <!-- 提示词方向：点击即切换并复制；1–5 条硬约束恒定，仅替换第 6 条任务描述 -->
                <div class="prompt-preset-block">
                    <span class="prompt-preset-label">{{ t('georef.promptPresetLabel') }}</span>
                    <div
                        class="prompt-preset-row"
                        role="group"
                        :aria-label="t('georef.promptPresetLabel')"
                    >
                        <button
                            v-for="preset in promptPresets"
                            :key="preset.id"
                            type="button"
                            class="prompt-preset-chip"
                            :class="{ active: activePromptPresetId === preset.id }"
                            :title="t(preset.hintKey)"
                            :aria-pressed="activePromptPresetId === preset.id"
                            @click="selectPromptPreset(preset.id)"
                        >
                            <component
                                :is="preset.icon"
                                :size="12"
                                :stroke-width="2"
                                aria-hidden="true"
                            />
                            <span>{{ t(preset.labelKey) }}</span>
                        </button>
                    </div>
                </div>
                <pre class="prompt-box">{{ promptText }}</pre>
            </div>
        </section>

        <!-- 步骤 3：回注坐标 -->
        <section class="eco-section step-section">
            <div class="section-header">
                <span class="step-badge">3</span>
                <span class="section-title">{{ t('georef.step3') }}</span>
            </div>
            <div class="card">
                <div class="restore-mode-grid" role="group" :aria-label="t('georef.restoreModeLabel')">
                    <button
                        v-for="m in restoreModes"
                        :key="m.value"
                        type="button"
                        class="mode-grid-btn"
                        :class="{ active: restoreMode === m.value }"
                        :aria-pressed="restoreMode === m.value"
                        @click="onRestoreModeChange(m.value)"
                    >
                        <component :is="restoreModeIcon(m.value)" :size="14" aria-hidden="true" />
                        <span>{{ t(m.labelKey) }}</span>
                    </button>
                </div>

                <!-- 影像矢量化工作台 -->
                <GeorefVectorizeWorkbench
                    v-if="restoreMode === 'vectorize'"
                    :controller="vectorize"
                    :disabled="exporting"
                />

                <!-- 既有栅格 / 2D 矢量 / 3D 模型回注表单 -->
                <template v-else>
                <div class="form-field">
                    <label class="field-label">{{ restoreMode === 'raster' ? t('georef.imageFile') : restoreMode === 'vector' ? t('georef.vectorFile') : t('georef.modelFile') }}</label>
                    <div
                        class="dropzone"
                        :class="{ active: imageDragging, filled: Boolean(editedFile) }"
                        role="button"
                        tabindex="0"
                        @click="openImagePicker"
                        @keydown.enter="openImagePicker"
                        @keydown.space.prevent="openImagePicker"
                        @dragover.prevent="onDragOver($event, 'image')"
                        @dragleave.prevent="onDragLeave($event, 'image')"
                        @drop.prevent="onImageDrop"
                    >
                        <ImagePlus v-if="!editedFile" :size="18" />
                        <FileText v-else :size="18" />
                        <div class="drop-body">
                            <span class="drop-primary">{{ editedFile ? editedFile.name : restoreMode === 'raster' ? t('georef.dropImage') : restoreMode === 'vector' ? t('georef.dropVector') : t('georef.dropModel') }}</span>
                            <span class="drop-secondary">{{ editedFile ? formatFileSize(editedFile.size) : t('georef.dropHint') }}</span>
                        </div>
                        <button
                            v-if="editedFile"
                            class="zone-remove"
                            type="button"
                            :aria-label="t('georef.removeFile')"
                            @click.stop="removeImage"
                        >
                            <X :size="13" />
                        </button>
                        <input
                            ref="imageInput"
                            class="hidden-input"
                            type="file"
                            accept="image/png,image/jpeg,image/webp,.geojson,.json,.glb"
                            @change="onImageInput"
                            @click.stop
                        />
                    </div>
                </div>
                <div class="form-field mt-12">
                    <label class="field-label">{{ restoreMode === 'raster' ? t('georef.sidecarFile') : t('georef.sidecarFileRequired') }}</label>
                    <div
                        class="dropzone"
                        :class="{ active: sidecarDragging, filled: Boolean(sidecarFile) }"
                        role="button"
                        tabindex="0"
                        @click="openSidecarPicker"
                        @keydown.enter="openSidecarPicker"
                        @keydown.space.prevent="openSidecarPicker"
                        @dragover.prevent="onDragOver($event, 'sidecar')"
                        @dragleave.prevent="onDragLeave($event, 'sidecar')"
                        @drop.prevent="onSidecarDrop"
                    >
                        <FileText :size="18" />
                        <div class="drop-body">
                            <span class="drop-primary">{{ sidecarFile ? sidecarFile.name : t('georef.dropSidecar') }}</span>
                            <span class="drop-secondary">{{ sidecarFile ? formatFileSize(sidecarFile.size) : t('georef.dropHint') }}</span>
                        </div>
                        <button
                            v-if="sidecarFile"
                            class="zone-remove"
                            type="button"
                            :aria-label="t('georef.removeFile')"
                            @click.stop="removeSidecar"
                        >
                            <X :size="13" />
                        </button>
                        <input
                            ref="sidecarInput"
                            class="hidden-input"
                            type="file"
                            accept=".json,application/json"
                            @change="onSidecarInput"
                            @click.stop
                        />
                    </div>
                    <span v-if="sidecarAutoFilled" class="field-hint auto">{{ sidecarAutoHint }}</span>
                </div>
                <div v-if="restoreMode === 'vector'" class="restore-options">
                    <label class="field-label">{{ t('georef.coordSpace') }}</label>
                    <ThemedSelect
                        :model-value="coordSpace"
                        :options="coordSpaceOptions"
                        @update:model-value="onCoordSpaceChange"
                    />
                </div>
                <div v-if="restoreMode === 'model3d'" class="restore-options">
                    <label class="field-label">{{ t('georef.scaleMode') }}</label>
                    <ThemedSelect
                        :model-value="scaleMode"
                        :options="scaleModeOptions"
                        @update:model-value="onScaleModeChange"
                    />
                    <div class="option-pair">
                        <label class="field-label">{{ t('georef.altitude') }}</label>
                        <input v-model.number="altitudeM" class="text-input" type="number" step="0.1" />
                        <label class="field-label">{{ t('georef.heading') }}</label>
                        <input v-model.number="headingDeg" class="text-input" type="number" step="1" />
                    </div>
                </div>
                <p v-if="fileError" class="field-hint warning mt-8">{{ fileError }}</p>
                <div class="action-row mt-12">
                    <button class="primary-btn" type="button" :disabled="!canRestore" @click="restoreTif">
                        <Upload v-if="!restoring" :size="15" />
                        <Loader2 v-else class="spin" :size="15" />
                        {{ restoreBtnLabel }}
                    </button>
                </div>
                <p v-if="restoreSummary" class="field-hint mt-8">{{ restoreSummary }}</p>
                <p v-if="restoring" class="field-hint progress mt-8">
                    <Loader2 class="spin" :size="12" /> {{ progressText }}
                </p>
                <p v-if="aspectWarning" class="field-hint warning mt-8">
                    <TriangleAlert :size="13" /> {{ t('georef.aspectWarn') }}
                </p>
                <p v-if="downscaledWarning" class="field-hint warning mt-8">
                    <TriangleAlert :size="13" /> {{ t('georef.restoreDownscaledWarn') }}
                </p>
                <p v-if="alphaPreserved" class="field-hint mt-8">
                    <CheckCircle2 :size="13" /> {{ t('georef.restoreAlphaPreserved') }}
                </p>
                <!-- 栅格回注结果摘要卡 + 一键继续矢量化 -->
                <div v-if="restoreMode === 'raster' && lastRestoredRaster" class="restore-result-card mt-12">
                    <div class="restore-result-info">
                        <CheckCircle2 :size="14" />
                        <span class="restore-result-name">{{ lastRestoredRaster.filename }}</span>
                    </div>
                    <button
                        type="button"
                        class="continue-vec-btn"
                        @click="continueToVectorize"
                    >
                        <Shapes :size="14" />
                        <span>{{ t('georef.continueVectorize') }}</span>
                        <ArrowRight :size="13" />
                    </button>
                </div>
                </template>
            </div>
        </section>
    </div>
</template>
<script lang="ts" src="./GeorefStudio.ts"></script>
<style scoped>
.georef-studio {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 24px;
    min-width: 0;
}

.eco-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.section-header {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
}

.section-icon,
.step-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
}

.section-title {
    flex: 1;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
}

.header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
}

.head-subtitle,
.body-text {
    margin: 0;
    font-size: 12px;
    line-height: 1.55;
    color: var(--text-secondary);
}

.card {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px;
    border-radius: 10px;
    background: var(--bg-primary);
    box-shadow:
        0 1px 2px rgba(var(--shadow-rgb), 0.05),
        0 10px 22px -18px rgba(var(--shadow-rgb), 0.5);
}

.form-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
}

.field-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
}

.field-hint {
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
    word-break: break-all;
}

.field-hint.warning {
    color: var(--brand-gold-dark, var(--text-secondary));
}

.field-hint.progress {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
}

/* 自动回填提示：用主色区分「系统已带入」与普通灰提示 */
.field-hint.auto {
    color: var(--brand-primary-dark);
}

.form-input {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 7px 9px;
    border-radius: 6px;
    border: 1px solid var(--border-light);
    background: var(--bg-secondary, var(--bg-primary));
    color: var(--text-primary);
    font-size: 12px;
}

.ratio-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
}

.ratio-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-height: 40px;
    padding: 5px 6px;
    border-radius: 6px;
    border: 1px solid var(--border-light);
    background: var(--bg-secondary, var(--bg-primary));
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}

.ratio-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--text-primary);
}

.ratio-btn.active {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.ratio-badge {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
    line-height: 1.2;
}

.ratio-sub {
    font-size: 10px;
    line-height: 1.2;
    opacity: 0.85;
}

.code-font {
    font-family: var(--font-mono);
}

.dropzone {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 58px;
    padding: 10px 12px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.045);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.dropzone:hover,
.dropzone.active {
    background: rgba(var(--brand-primary-rgb), 0.1);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.28);
}

.dropzone.filled {
    background: rgba(var(--shadow-rgb), 0.05);
}

.drop-body {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
    gap: 3px;
}

.drop-primary {
    overflow: hidden;
    color: var(--text-primary);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.drop-secondary {
    font-size: 11px;
    color: var(--text-secondary);
}

.zone-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb), 0.08);
    color: var(--text-secondary);
    cursor: pointer;
}

.zone-remove:hover {
    background: rgba(var(--shadow-rgb), 0.16);
    color: var(--text-primary);
}

.hidden-input {
    display: none;
}

.estimate-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 18px;
    font-size: 11px;
    color: var(--text-secondary);
}

.action-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.primary-btn,
.ghost-btn,
.icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}

.primary-btn {
    background: var(--brand-primary);
    color: var(--text-on-brand);
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb), 0.06), 0 10px 22px -18px rgba(var(--shadow-rgb), 0.55);
}

.primary-btn:hover:not(:disabled) {
    background: var(--brand-primary-dark);
}

.ghost-btn {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.ghost-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.ghost-btn.compact {
    min-height: 28px;
    padding: 4px 8px;
    font-size: 11px;
}

.icon-btn {
    min-width: 34px;
    min-height: 34px;
    padding: 4px;
    background: rgba(var(--shadow-rgb), 0.05);
    color: var(--text-secondary);
}

.icon-btn:hover {
    background: rgba(var(--shadow-rgb), 0.1);
    color: var(--text-primary);
}

.primary-btn:disabled,
.ghost-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.platform-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
}

.platform-chip {
    padding: 4px 9px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.07);
    color: var(--brand-primary-dark);
    font-size: 11px;
}

/* 首选平台：实底品牌色 + 前置「推荐」徽标，让用户在扫读时第一眼落在 GPT-image 上 */
.platform-chip--recommended {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 1px solid var(--brand-primary);
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-weight: 600;
}

.platform-chip-badge {
    padding: 1px 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.22);
    color: var(--text-on-brand);
    font-size: 10px;
    font-weight: 700;
    line-height: 1.5;
    letter-spacing: 0.02em;
}

/* 提示词方向芯片行：沿用 .platform-chip 的胶囊语言，但作为可交互控件补齐边框与焦点态 */
.prompt-preset-block {
    margin-top: 10px;
}

.prompt-preset-label {
    display: block;
    margin-bottom: 6px;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.prompt-preset-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.prompt-preset-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.18);
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font: inherit;
    font-size: 11px;
    line-height: 1.4;
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease;
}

.prompt-preset-chip:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.4);
    background: rgba(var(--brand-primary-rgb), 0.07);
    color: var(--brand-primary-dark);
}

.prompt-preset-chip:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.prompt-preset-chip.active {
    border-color: var(--brand-primary);
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-weight: 600;
}

.prompt-box {
    margin: 10px 0 0;
    padding: 10px;
    max-height: 180px;
    overflow: auto;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb), 0.05);
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
}

.spin {
    animation: georef-spin 1s linear infinite;
}

@keyframes georef-spin {
    to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
    .spin { animation: none; }
}

.mt-8 { margin-top: 8px; }
.mt-12 { margin-top: 12px; }

@media (pointer: coarse) {
    .primary-btn,
    .ghost-btn,
    .icon-btn {
        min-height: 40px;
        min-width: 40px;
        padding: 8px 14px;
    }

    /* 提示词方向芯片：触屏命中区抬到 ≥40px，字号同步放大避免过小 */
    .prompt-preset-chip {
        min-height: 40px;
        padding: 8px 12px;
        font-size: 12px;
    }

    .ghost-btn.compact {
        min-height: 40px;
        padding: 8px 12px;
    }

    .form-input {
        min-height: 40px;
    }

    .dropzone {
        min-height: 64px;
    }

    .zone-remove {
        width: 40px;
        height: 40px;
    }

    .ratio-btn {
        min-height: 44px;
    }
}

/* Step 3：2×2 回注/转换模式网格与栅格→矢量化快捷衔接卡片 */
.restore-mode-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 12px;
}

.mode-grid-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 6px 10px;
    border: 0;
    border-radius: 8px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
}

.mode-grid-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.09);
    color: var(--brand-primary-dark);
}

.mode-grid-btn.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.35);
}

.restore-result-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 10px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.07);
}

.restore-result-info {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--brand-primary-dark);
}

.restore-result-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.continue-vec-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    box-shadow:
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.25);
    transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.continue-vec-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    box-shadow:
        0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.42);
}

.restore-options {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 10px;
}

.restore-options .option-pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 8px;
    align-items: center;
}

.restore-options .text-input {
    width: 100%;
    min-height: 32px;
    padding: 4px 8px;
    border: 1px solid var(--border-light);
    border-radius: 6px;
    background: var(--bg-secondary, var(--bg-primary));
    color: inherit;
}

@media (pointer: coarse) {
    .mode-grid-btn,
    .continue-vec-btn,
    .restore-options .text-input {
        min-height: 40px;
    }
}
</style>
