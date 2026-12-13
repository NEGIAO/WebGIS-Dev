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
                        @update:model-value="selectedPreset = String($event)"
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
                    <span class="platform-chip">Gemini Nano Banana</span>
                    <span class="platform-chip">ChatGPT / GPT</span>
                    <span class="platform-chip">千问</span>
                    <span class="platform-chip">豆包</span>
                    <span class="platform-chip">腾讯混元</span>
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
                <div class="form-field">
                    <label class="field-label">{{ t('georef.imageFile') }}</label>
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
                            <span class="drop-primary">{{ editedFile ? editedFile.name : t('georef.dropImage') }}</span>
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
                            accept="image/png,image/jpeg,image/webp"
                            @change="onImageInput"
                            @click.stop
                        />
                    </div>
                </div>
                <div class="form-field mt-12">
                    <label class="field-label">{{ t('georef.sidecarFile') }}</label>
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
                <p v-if="fileError" class="field-hint warning mt-8">{{ fileError }}</p>
                <div class="action-row mt-12">
                    <button class="primary-btn" type="button" :disabled="!canRestore" @click="restoreTif">
                        <Upload v-if="!restoring" :size="15" />
                        <Loader2 v-else class="spin" :size="15" />
                        {{ t('georef.restoreBtn') }}
                    </button>
                </div>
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
    border: 1px solid var(--border-color, rgba(var(--shadow-rgb), 0.16));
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
    border: 1px solid var(--border-color, rgba(var(--shadow-rgb), 0.14));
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
</style>
