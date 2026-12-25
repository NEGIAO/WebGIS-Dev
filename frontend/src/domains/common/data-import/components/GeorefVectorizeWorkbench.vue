<template>
    <div class="vec-workbench">
        <!-- 文件投放区 -->
        <div class="form-field">
            <label class="field-label">{{ t('georef.vectorizeFileLabel') }}</label>
            <div
                class="dropzone"
                :class="{ active: controller.imageDragging.value, filled: Boolean(controller.imageFile.value) }"
                role="button"
                tabindex="0"
                @click="openImagePicker"
                @keydown.enter="openImagePicker"
                @keydown.space.prevent="openImagePicker"
                @dragover.prevent="onImageDragOver"
                @dragleave.prevent="onImageDragLeave"
                @drop.prevent="onImageDrop"
            >
                <ImagePlus v-if="!controller.imageFile.value" :size="18" />
                <FileText v-else :size="18" />
                <div class="drop-body">
                    <span class="drop-primary">{{ controller.imageFile.value ? controller.imageFile.value.name : t('georef.dropVectorize') }}</span>
                    <span class="drop-secondary">{{ controller.imageFile.value ? controller.formatFileSize(controller.imageFile.value.size) : t('georef.dropVectorizeHint') }}</span>
                </div>
                <button
                    v-if="controller.imageFile.value"
                    class="zone-remove"
                    type="button"
                    :aria-label="t('georef.removeFile')"
                    @click.stop="onRemoveImage"
                >
                    <X :size="13" />
                </button>
                <input
                    ref="imageInput"
                    class="hidden-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/tiff,.tif,.tiff,.png,.jpg,.jpeg,.webp"
                    @change="onImageInput"
                    @click.stop
                />
            </div>
        </div>

        <!-- 预检中 -->
        <div v-if="controller.inspecting.value" class="status-strip status-strip--loading">
            <Loader2 class="spin" :size="14" />
            <span>{{ t('georef.vectorizeInspecting') }}</span>
        </div>

        <!-- 预检错误 -->
        <p v-if="controller.inspectError.value" class="field-hint warning">
            <TriangleAlert :size="13" />
            <span>{{ controller.inspectError.value }}</span>
        </p>

        <!-- 图像与坐标状态条 -->
        <div
            v-if="controller.inspectResult.value"
            class="status-strip"
            :class="controller.inspectResult.value.has_georef ? 'status-strip--ok' : 'status-strip--warn'"
        >
            <div class="status-meta">
                <span>{{ controller.inspectResult.value.width }}×{{ controller.inspectResult.value.height }}</span>
                <span v-if="controller.inspectResult.value.crs">{{ controller.inspectResult.value.crs }}</span>
                <span v-if="pixelSizeLabel">{{ pixelSizeLabel }}</span>
            </div>
            <div class="status-georef">
                <CheckCircle2 v-if="controller.inspectResult.value.has_georef" :size="13" />
                <TriangleAlert v-else :size="13" />
                <span>{{ georefStatusText }}</span>
            </div>
        </div>

        <!-- 仅普通图缺少坐标或正在使用 sidecar 时展开紧凑 sidecar 投放区 -->
        <div v-if="controller.needsSidecar.value" class="form-field mt-8">
            <label class="field-label">{{ t('georef.vectorizeSidecarLabel') }}</label>
            <div
                class="dropzone dropzone--compact"
                :class="{ active: controller.sidecarDragging.value, filled: Boolean(controller.sidecarFile.value) }"
                role="button"
                tabindex="0"
                @click="openSidecarPicker"
                @keydown.enter="openSidecarPicker"
                @keydown.space.prevent="openSidecarPicker"
                @dragover.prevent="onSidecarDragOver"
                @dragleave.prevent="onSidecarDragLeave"
                @drop.prevent="onSidecarDrop"
            >
                <FileText :size="16" />
                <div class="drop-body">
                    <span class="drop-primary">{{ controller.sidecarFile.value ? controller.sidecarFile.value.name : t('georef.dropSidecar') }}</span>
                    <span class="drop-secondary">{{ controller.sidecarFile.value ? controller.formatFileSize(controller.sidecarFile.value.size) : t('georef.dropHint') }}</span>
                </div>
                <button
                    v-if="controller.sidecarFile.value"
                    class="zone-remove"
                    type="button"
                    :aria-label="t('georef.removeFile')"
                    @click.stop="onRemoveSidecar"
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
        </div>

        <!-- 提取模式切换与配置工作台 -->
        <template v-if="controller.inspectResult.value">
            <div class="extract-mode-row" role="tablist" :aria-label="t('georef.vectorizeExtractModeLabel')">
                <button
                    type="button"
                    role="tab"
                    class="mode-pill"
                    :class="{ active: controller.extractMode.value === 'alpha' }"
                    :aria-selected="controller.extractMode.value === 'alpha'"
                    :disabled="!controller.inspectResult.value.has_alpha"
                    @click="controller.setExtractMode('alpha')"
                >
                    <Sparkles :size="13" />
                    <span>{{ t('georef.vectorizeModeAlpha') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="mode-pill"
                    :class="{ active: controller.extractMode.value === 'color_classes' }"
                    :aria-selected="controller.extractMode.value === 'color_classes'"
                    @click="controller.setExtractMode('color_classes')"
                >
                    <Palette :size="13" />
                    <span>{{ t('georef.vectorizeModeColors') }}</span>
                </button>
            </div>

            <!-- 模式 A：透明前景极简视图 -->
            <div v-if="controller.extractMode.value === 'alpha'" class="mode-panel">
                <div class="option-pair">
                    <div class="form-field">
                        <label class="field-label">{{ t('georef.vectorizeAlphaName') }}</label>
                        <input
                            :value="controller.alphaClassCn.value"
                            class="form-input"
                            type="text"
                            :placeholder="t('georef.vectorizeClassNamePlaceholder')"
                            @input="onAlphaCnInput"
                        />
                    </div>
                    <div class="form-field">
                        <label class="field-label">{{ t('georef.vectorizeAlphaKey') }}</label>
                        <input
                            :value="controller.alphaClassId.value"
                            class="form-input code-font"
                            type="text"
                            :placeholder="t('georef.vectorizeClassKeyPlaceholder')"
                            @input="onAlphaIdInput"
                        />
                    </div>
                </div>
                <div class="form-field mt-8">
                    <label class="field-label">{{ t('georef.vectorizeAlphaThreshold', { val: controller.alphaThreshold.value }) }}</label>
                    <input
                        class="range-input"
                        type="range"
                        min="1"
                        max="255"
                        :value="controller.alphaThreshold.value"
                        @input="onAlphaThresholdInput"
                    />
                </div>
            </div>

            <!-- 模式 B：交互式主色色卡工作台 -->
            <div v-else class="mode-panel">
                <div class="swatch-toolbar">
                    <span class="field-label">
                        {{ t('georef.vectorizePaletteTitle', { selected: controller.selectedSwatchCount.value, total: controller.swatchGroups.value.length }) }}
                    </span>
                    <div class="swatch-toolbar-actions">
                        <button type="button" class="mini-btn" @click="controller.selectAllSwatches">{{ t('georef.vectorizeSelectAll') }}</button>
                        <button type="button" class="mini-btn" @click="controller.clearAllSwatches">{{ t('georef.vectorizeClearAll') }}</button>
                    </div>
                </div>
                <p class="field-hint">{{ t('georef.vectorizeBgCompeteHint') }}</p>

                <div v-if="controller.swatchGroups.value.length" class="swatch-list">
                    <div
                        v-for="group in controller.swatchGroups.value"
                        :key="group.id"
                        class="swatch-card"
                        :class="{ selected: group.selected }"
                    >
                        <div class="swatch-top-row">
                            <input
                                type="checkbox"
                                class="swatch-check"
                                :checked="group.selected"
                                :aria-label="group.classCn || group.displayColor"
                                @change="controller.toggleSwatchSelected(group.id)"
                            />
                            <div class="swatch-chips">
                                <span
                                    v-for="hex in group.colors"
                                    :key="hex"
                                    class="swatch-chip"
                                    :style="{ backgroundColor: hex }"
                                    :title="hex"
                                />
                            </div>
                            <span class="swatch-ratio code-font">{{ formatRatioPct(group.totalRatio) }}</span>
                            <div class="swatch-bar-track" aria-hidden="true">
                                <span
                                    class="swatch-bar-fill"
                                    :style="{ width: ratioBarWidth(group), backgroundColor: group.displayColor }"
                                />
                            </div>
                        </div>

                        <div class="swatch-edit-row">
                            <input
                                :value="group.classCn"
                                class="form-input swatch-name-input"
                                type="text"
                                :placeholder="t('georef.vectorizeClassNamePlaceholder')"
                                @input="onClassCnInput(group.id, $event)"
                            />
                            <div v-if="controller.swatchGroups.value.length > 1" class="swatch-merge-wrap">
                                <ThemedSelect
                                    model-value=""
                                    :options="mergeOptionsFor(group.id)"
                                    :placeholder="t('georef.vectorizeMergePlaceholder')"
                                    :aria-label="t('georef.vectorizeMergeInto')"
                                    @update:model-value="onMergeSelect(group.id, $event)"
                                />
                            </div>
                        </div>

                        <div v-if="group.colors.length > 1" class="merged-tags">
                            <span class="merged-label"><Merge :size="11" /> {{ t('georef.vectorizeMergedColors') }}</span>
                            <button
                                v-for="hex in group.colors"
                                :key="hex"
                                type="button"
                                class="color-tag code-font"
                                :title="t('georef.vectorizeSplitColor')"
                                @click="controller.splitSwatchColor(group.id, hex)"
                            >
                                <span class="tag-dot" :style="{ backgroundColor: hex }" />
                                <span>{{ hex }}</span>
                                <X :size="10" />
                            </button>
                        </div>
                    </div>
                </div>
                <p v-else class="field-hint">{{ t('georef.vectorizePaletteEmpty') }}</p>
            </div>

            <!-- 可折叠高级设置 -->
            <div class="advanced-box">
                <button
                    type="button"
                    class="advanced-toggle"
                    :aria-expanded="controller.advancedOpen.value"
                    @click="toggleAdvanced"
                >
                    <span class="advanced-title">{{ t('georef.vectorizeAdvanced') }}</span>
                    <span class="advanced-summary code-font">{{ advancedSummary }}</span>
                    <ChevronUp v-if="controller.advancedOpen.value" :size="14" />
                    <ChevronDown v-else :size="14" />
                </button>
                <div v-if="controller.advancedOpen.value" class="advanced-body">
                    <div class="option-pair">
                        <div class="form-field">
                            <label class="field-label">{{ t('georef.vectorizeMinArea') }}</label>
                            <input v-model.number="controller.minAreaM2.value" class="form-input" type="number" min="0" step="1" />
                        </div>
                        <div class="form-field">
                            <label class="field-label">{{ t('georef.vectorizeSimplifyPx') }}</label>
                            <input v-model.number="controller.simplifyPx.value" class="form-input" type="number" min="0" max="20" step="0.1" />
                        </div>
                    </div>
                    <div v-if="controller.extractMode.value === 'color_classes'" class="form-field mt-8">
                        <label class="field-label">{{ t('georef.vectorizeColorTolerance', { val: controller.colorTolerance.value }) }}</label>
                        <input
                            v-model.number="controller.colorTolerance.value"
                            class="form-input"
                            type="number"
                            min="1"
                            max="200"
                            step="1"
                        />
                        <span class="field-hint">{{ t('georef.vectorizeColorToleranceHint') }}</span>
                    </div>
                    <div class="form-field mt-8">
                        <label class="field-label">{{ t('georef.vectorizeConnectivity') }}</label>
                        <ThemedSelect
                            :model-value="controller.connectivity.value"
                            :options="connectivityOptions"
                            :aria-label="t('georef.vectorizeConnectivity')"
                            @update:model-value="onConnectivityChange"
                        />
                    </div>
                    <div class="toggle-row mt-8">
                        <label class="check-label">
                            <input v-model="controller.morphClean.value" type="checkbox" />
                            <span>{{ t('georef.vectorizeMorphClean') }}</span>
                        </label>
                        <label class="check-label">
                            <input v-model="controller.smoothContour.value" type="checkbox" />
                            <span>{{ t('georef.vectorizeSmoothContour') }}</span>
                        </label>
                        <label class="check-label">
                            <input v-model="controller.keepHoles.value" type="checkbox" />
                            <span>{{ t('georef.vectorizeKeepHoles') }}</span>
                        </label>
                    </div>
                </div>
            </div>
        </template>

        <p v-if="controller.fileError.value" class="field-hint warning mt-8">{{ controller.fileError.value }}</p>

        <div class="action-row mt-12">
            <button
                class="primary-btn"
                type="button"
                :disabled="!controller.canVectorize.value || disabled"
                @click="onRunVectorize"
            >
                <Loader2 v-if="controller.vectorizing.value" class="spin" :size="15" />
                <Shapes v-else :size="15" />
                <span>{{ t('georef.vectorizeBtn') }}</span>
            </button>
        </div>
        <p v-if="controller.vectorizing.value" class="field-hint progress mt-8">
            <Loader2 class="spin" :size="12" /> {{ controller.progressText.value }}
        </p>

        <!-- 矢量化结果摘要 -->
        <div v-if="controller.resultSummary.value" class="result-card mt-12">
            <div class="result-head">
                <CheckCircle2 :size="14" />
                <span>
                    {{ t('georef.vectorizeSummary', {
                        features: controller.resultSummary.value.featureCount,
                        area: controller.formatAreaMetric(controller.resultSummary.value.totalAreaM2),
                    }) }}
                </span>
            </div>
            <div v-if="controller.resultSummary.value.repairedCount" class="field-hint">
                {{ t('georef.vectorizeRepairedHint', { count: controller.resultSummary.value.repairedCount }) }}
            </div>
            <div v-if="controller.resultSummary.value.classes.length" class="result-classes">
                <div
                    v-for="cls in controller.resultSummary.value.classes"
                    :key="cls.class"
                    class="result-class-row"
                >
                    <span class="tag-dot" :style="{ backgroundColor: cls.color }" />
                    <span class="result-class-name">{{ cls.class_cn }}</span>
                    <span class="result-class-meta code-font">{{ cls.count }} · {{ controller.formatAreaMetric(cls.area_m2) }}</span>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./GeorefVectorizeWorkbench.ts"></script>

<style scoped>
.vec-workbench {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.form-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
}

.field-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
}

.field-hint {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--text-secondary);
    word-break: break-word;
}

.field-hint.warning {
    color: var(--brand-gold-dark, var(--text-secondary));
}

.field-hint.progress {
    color: var(--brand-primary-dark);
}

.form-input {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-light);
    background: var(--bg-secondary, var(--bg-primary));
    color: var(--text-primary);
    font-size: 12px;
}

.code-font {
    font-family: var(--font-mono);
}

.dropzone {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 9px 11px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.045);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.dropzone--compact {
    min-height: 44px;
    padding: 7px 10px;
}

.dropzone:hover,
.dropzone.active {
    background: rgba(var(--brand-primary-rgb), 0.1);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.28);
}

.dropzone.filled {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

.drop-body {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
    gap: 2px;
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
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-secondary);
    cursor: pointer;
}

.zone-remove:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    color: var(--text-primary);
}

.hidden-input {
    display: none;
}

.status-strip {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 7px 9px;
    border-radius: 8px;
    font-size: 11px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-secondary);
}

.status-strip--loading {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
}

.status-strip--ok {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.status-strip--warn {
    background: rgba(var(--brand-gold-rgb), 0.12);
    color: var(--brand-gold-dark, var(--text-primary));
}

.status-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-family: var(--font-mono);
    font-size: 10px;
}

.status-georef {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
}

.extract-mode-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.mode-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 32px;
    padding: 5px 8px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.mode-pill:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.mode-pill.active {
    background: rgba(var(--brand-primary-rgb), 0.16);
    color: var(--brand-primary-dark);
}

.mode-pill:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.mode-panel {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border-radius: 8px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.03);
}

.option-pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.range-input {
    width: 100%;
    accent-color: var(--brand-primary);
}

.swatch-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.swatch-toolbar-actions {
    display: flex;
    gap: 4px;
}

.mini-btn {
    padding: 3px 7px;
    border: 0;
    border-radius: 5px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-size: 11px;
    cursor: pointer;
    transition: background-color 0.2s ease;
}

.mini-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.swatch-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 280px;
    overflow-y: auto;
}

.swatch-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 7px 8px;
    border-radius: 7px;
    background: var(--bg-primary);
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.swatch-card.selected {
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.35),
        0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.swatch-top-row {
    display: flex;
    align-items: center;
    gap: 6px;
}

.swatch-check {
    width: 15px;
    height: 15px;
    accent-color: var(--brand-primary);
    cursor: pointer;
}

.swatch-chips {
    display: flex;
    align-items: center;
    gap: 2px;
}

.swatch-chip {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
}

.swatch-ratio {
    min-width: 38px;
    font-size: 11px;
    color: var(--text-secondary);
}

.swatch-bar-track {
    flex: 1;
    height: 6px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    overflow: hidden;
}

.swatch-bar-fill {
    display: block;
    height: 100%;
    border-radius: inherit;
}

.swatch-edit-row {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
    gap: 6px;
    align-items: center;
}

.swatch-name-input {
    padding: 4px 7px;
    font-size: 11px;
}

.swatch-merge-wrap {
    min-width: 0;
}

.merged-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
}

.merged-label {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    color: var(--text-secondary);
}

.color-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 10px;
    cursor: pointer;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.color-tag:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    color: var(--text-primary);
}

.tag-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
}

.advanced-box {
    border-radius: 8px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
    overflow: hidden;
}

.advanced-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 32px;
    padding: 6px 9px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-size: 11px;
    cursor: pointer;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.advanced-toggle:hover {
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--text-primary);
}

.advanced-title {
    font-weight: 600;
}

.advanced-summary {
    flex: 1;
    overflow: hidden;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 10px;
}

.advanced-body {
    padding: 4px 9px 10px;
}

.toggle-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
}

.check-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--text-primary);
    cursor: pointer;
}

.check-label input {
    accent-color: var(--brand-primary);
}

.action-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.primary-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 6px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    transition: background-color 0.2s ease, opacity 0.2s ease;
}

.primary-btn:hover:not(:disabled) {
    background: var(--brand-primary-dark);
}

.primary-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.result-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 10px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.07);
    color: var(--text-primary);
}

.result-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--brand-primary-dark);
}

.result-classes {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.result-class-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
}

.result-class-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.result-class-meta {
    color: var(--text-secondary);
    font-size: 10px;
}

.spin {
    animation: vec-spin 1s linear infinite;
}

@keyframes vec-spin {
    to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
    .spin { animation: none; }
}

.mt-8 { margin-top: 8px; }
.mt-12 { margin-top: 12px; }

.primary-btn:focus-visible,
.mode-pill:focus-visible,
.mini-btn:focus-visible,
.advanced-toggle:focus-visible,
.color-tag:focus-visible,
.zone-remove:focus-visible,
.dropzone:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

@media (pointer: coarse) {
    .primary-btn,
    .mode-pill,
    .mini-btn,
    .advanced-toggle,
    .color-tag,
    .form-input,
    .range-input {
        min-height: 40px;
    }

    .zone-remove {
        width: 40px;
        height: 40px;
    }

    .swatch-top-row {
        min-height: 40px;
    }

    .swatch-check {
        width: 24px;
        height: 24px;
        margin: 8px 4px;
    }

    .check-label {
        min-height: 40px;
    }
}
</style>
