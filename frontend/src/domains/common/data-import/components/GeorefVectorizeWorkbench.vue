<template>
    <div class="vec-workbench">
        <!-- Surface 1: Input source & inspection -->
        <section class="panel-surface vw-surface">
            <div class="vw-surface-head">
                <span class="panel-surface-title">
                    <i class="vw-dot"></i>
                    {{ t('georef.sectionVectorizeInput') }}
                </span>
            </div>

            <div v-if="hasReusableStagedRaster && availableStagedRaster" class="vw-staged-card is-available">
                <div class="vw-staged-head">
                    <HardDrive :size="15" aria-hidden="true" />
                    <span class="vw-staged-title">{{ t('georef.stagedAvailableTitle') }}</span>
                </div>
                <div class="vw-staged-meta code-font">
                    <span>{{ availableStagedRaster.filename }}</span>
                    <span>
                        {{ availableStagedRaster.width }}×{{ availableStagedRaster.height }} ·
                        {{ controller.formatFileSize(availableStagedRaster.sizeBytes) }}
                    </span>
                </div>
                <button
                    type="button"
                    class="panel-btn panel-btn-primary vw-reuse-btn"
                    :disabled="disabled || controller.vectorizing.value"
                    @click="onUseStagedRaster"
                >
                    <HardDrive :size="13" aria-hidden="true" />
                    <span>{{ t('georef.stagedReuseBtn') }}</span>
                </button>
            </div>

            <div v-if="controller.stagedRaster.value" class="vw-staged-card">
                <div class="vw-staged-head">
                    <HardDrive :size="15" aria-hidden="true" />
                    <span class="vw-staged-title">{{ t('georef.stagedSourceTitle') }}</span>
                </div>
                <div class="vw-staged-meta code-font">
                    <span>{{ controller.stagedRaster.value.filename }}</span>
                    <span>
                        {{ controller.stagedRaster.value.width }}×{{ controller.stagedRaster.value.height }} ·
                        {{ controller.formatFileSize(controller.stagedRaster.value.sizeBytes) }}
                    </span>
                </div>
                <button
                    type="button"
                    class="vw-mini-btn"
                    @click="onClearStagedRaster"
                >
                    {{ t('georef.stagedUseLocalBtn') }}
                </button>
            </div>

            <div v-else class="panel-field">
                <span>{{ t('georef.vectorizeFileLabel') }}</span>
                <div
                    class="vw-dropzone"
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
                    <span class="vw-drop-icon" aria-hidden="true">
                        <FileText v-if="controller.imageFile.value" :size="18" />
                        <ImagePlus v-else :size="18" />
                    </span>
                    <div class="vw-drop-body">
                        <span class="vw-drop-primary">
                            {{ controller.imageFile.value ? controller.imageFile.value.name : t('georef.dropVectorize') }}
                        </span>
                        <span class="vw-drop-secondary">
                            {{ controller.imageFile.value ? controller.formatFileSize(controller.imageFile.value.size) : t('georef.dropVectorizeHint') }}
                        </span>
                    </div>
                    <button
                        v-if="controller.imageFile.value"
                        type="button"
                        class="vw-zone-remove"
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

            <div v-if="controller.inspecting.value" class="vw-status is-loading" role="status">
                <Loader2 class="spin" :size="14" aria-hidden="true" />
                <span>{{ t('georef.vectorizeInspecting') }}</span>
            </div>

            <div v-if="controller.inspectError.value" class="panel-error">
                <TriangleAlert :size="13" aria-hidden="true" />
                <span>{{ controller.inspectError.value }}</span>
            </div>

            <div
                v-if="controller.inspectResult.value"
                class="vw-status"
                :class="controller.inspectResult.value.has_georef ? 'is-ok' : 'is-warn'"
            >
                <div class="vw-status-meta">
                    <span class="vw-meta-chip">{{ controller.inspectResult.value.width }}×{{ controller.inspectResult.value.height }}</span>
                    <span v-if="controller.inspectResult.value.crs" class="vw-meta-chip">{{ controller.inspectResult.value.crs }}</span>
                    <span v-if="pixelSizeLabel" class="vw-meta-chip">{{ pixelSizeLabel }}</span>
                </div>
                <div class="vw-status-georef">
                    <CheckCircle2 v-if="controller.inspectResult.value.has_georef" :size="13" aria-hidden="true" />
                    <TriangleAlert v-else :size="13" aria-hidden="true" />
                    <span>{{ georefStatusText }}</span>
                </div>
            </div>

            <button
                v-if="controller.inspectResult.value && parcelCandidatePct >= 8 && controller.extractMode.value !== 'parcel_instances'"
                type="button"
                class="vw-tip-btn"
                @click="controller.setExtractMode('parcel_instances')"
            >
                <LayoutGrid :size="13" aria-hidden="true" />
                <span>{{ t('georef.vectorizeParcelCandidateTip', { pct: parcelCandidatePct }) }}</span>
            </button>

            <div v-if="controller.needsSidecar.value" class="panel-field">
                <span>{{ t('georef.vectorizeSidecarLabel') }}</span>
                <div
                    class="vw-dropzone vw-dropzone-compact"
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
                    <span class="vw-drop-icon" aria-hidden="true">
                        <FileText :size="16" />
                    </span>
                    <div class="vw-drop-body">
                        <span class="vw-drop-primary">
                            {{ controller.sidecarFile.value ? controller.sidecarFile.value.name : t('georef.dropSidecar') }}
                        </span>
                        <span class="vw-drop-secondary">
                            {{ controller.sidecarFile.value ? controller.formatFileSize(controller.sidecarFile.value.size) : t('georef.dropHint') }}
                        </span>
                    </div>
                    <button
                        v-if="controller.sidecarFile.value"
                        type="button"
                        class="vw-zone-remove"
                        :aria-label="t('georef.removeFile')"
                        @click.stop="onRemoveSidecar"
                    >
                        <X :size="13" />
                    </button>
                    <input
                        ref="sidecarInput"
                        class="hidden-input"
                        type="file"
                        accept=".json,application/json,.zip,application/zip"
                        @change="onSidecarInput"
                        @click.stop
                    />
                </div>
            </div>

            <div v-if="controller.fileError.value" class="panel-error">
                <TriangleAlert :size="13" aria-hidden="true" />
                <span>{{ controller.fileError.value }}</span>
            </div>
        </section>

        <!-- Surface 2: Extraction mode, rules, and advanced AccordionCard -->
        <section v-if="controller.inspectResult.value" class="panel-surface vw-surface">
            <div class="vw-surface-head">
                <span class="panel-surface-title">
                    <i class="vw-dot"></i>
                    {{ t('georef.sectionVectorizeConfig') }}
                </span>
            </div>

            <div
                class="panel-tabs vw-mode-grid"
                role="tablist"
                :aria-label="t('georef.vectorizeExtractModeLabel')"
            >
                <button
                    type="button"
                    role="tab"
                    class="panel-tab"
                    :class="{ active: controller.extractMode.value === 'rgb_direct' }"
                    :aria-selected="controller.extractMode.value === 'rgb_direct'"
                    @click="controller.setExtractMode('rgb_direct')"
                >
                    <Pipette :size="13" aria-hidden="true" />
                    <span>{{ t('georef.vectorizeModeRgbDirect') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="panel-tab"
                    :class="{ active: controller.extractMode.value === 'parcel_instances' }"
                    :aria-selected="controller.extractMode.value === 'parcel_instances'"
                    @click="controller.setExtractMode('parcel_instances')"
                >
                    <LayoutGrid :size="13" aria-hidden="true" />
                    <span>{{ t('georef.vectorizeModeParcel') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="panel-tab"
                    :class="{ active: controller.extractMode.value === 'alpha' }"
                    :aria-selected="controller.extractMode.value === 'alpha'"
                    :disabled="!controller.inspectResult.value.has_alpha"
                    @click="controller.setExtractMode('alpha')"
                >
                    <Sparkles :size="13" aria-hidden="true" />
                    <span>{{ t('georef.vectorizeModeAlpha') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="panel-tab"
                    :class="{ active: controller.extractMode.value === 'color_classes' }"
                    :aria-selected="controller.extractMode.value === 'color_classes'"
                    @click="controller.setExtractMode('color_classes')"
                >
                    <Palette :size="13" aria-hidden="true" />
                    <span>{{ t('georef.vectorizeModeColors') }}</span>
                </button>
            </div>

            <!-- Mode 1: Direct RGB -->
            <div v-if="controller.extractMode.value === 'rgb_direct'" class="vw-mode-body">
                <p class="vw-hint">{{ t('georef.vectorizeRgbHint') }}</p>
                <div class="vw-toolbar">
                    <button type="button" class="vw-mini-btn" @click="controller.applyLandCoverRgbPreset">
                        {{ t('georef.vectorizeRgbApplyLandCover') }}
                    </button>
                    <button
                        v-if="controller.inspectResult.value.palette.length"
                        type="button"
                        class="vw-mini-btn"
                        @click="controller.importPaletteToDirectRgb"
                    >
                        {{ t('georef.vectorizeRgbImportPalette') }}
                    </button>
                    <button type="button" class="vw-mini-btn" @click="controller.addDirectRgbRule">
                        <Plus :size="11" aria-hidden="true" />
                        <span>{{ t('georef.vectorizeRgbAddRule') }}</span>
                    </button>
                </div>

                <div v-if="controller.directRgbRules.value.length" class="vw-swatch-list">
                    <div
                        v-for="rule in controller.directRgbRules.value"
                        :key="rule.id"
                        class="vw-swatch-card"
                        :class="{ selected: rule.selected }"
                    >
                        <div class="vw-rgb-top">
                            <input
                                type="checkbox"
                                class="vw-check"
                                :checked="rule.selected"
                                :aria-label="rule.classCn || rule.hex"
                                @change="controller.toggleDirectRgbRule(rule.id)"
                            />
                            <input
                                type="color"
                                class="vw-color-swatch"
                                :value="rule.hex"
                                :aria-label="rule.hex"
                                @input="onRgbColorPickerInput(rule.id, $event)"
                            />
                            <input
                                :value="rule.hex"
                                class="panel-input code-font vw-hex-input"
                                type="text"
                                :placeholder="t('georef.vectorizeRgbHexPlaceholder')"
                                @change="onRgbHexTextChange(rule.id, $event)"
                            />
                            <span class="vw-rgb-tuple code-font">{{ rgbHintText(rule.hex) }}</span>
                            <button
                                type="button"
                                class="vw-zone-remove"
                                :aria-label="t('georef.removeFile')"
                                @click="controller.removeDirectRgbRule(rule.id)"
                            >
                                <Trash2 :size="12" />
                            </button>
                        </div>
                        <div class="vw-swatch-edit">
                            <input
                                :value="rule.classCn"
                                class="panel-input vw-name-input"
                                type="text"
                                :placeholder="t('georef.vectorizeClassNamePlaceholder')"
                                @input="onRgbClassCnInput(rule.id, $event)"
                            />
                            <input
                                :value="rule.classId"
                                class="panel-input code-font vw-name-input"
                                type="text"
                                :placeholder="t('georef.vectorizeClassKeyPlaceholder')"
                                @input="onRgbClassIdInput(rule.id, $event)"
                            />
                        </div>
                    </div>
                </div>
                <p v-else class="vw-hint">{{ t('georef.vectorizeRgbEmpty') }}</p>

                <div class="vw-slider-field">
                    <div class="vw-slider-head">
                        <span>{{ t('georef.vectorizeColorTolerance', { val: controller.colorTolerance.value }) }}</span>
                        <span class="vw-value-pill code-font">{{ controller.colorTolerance.value }}</span>
                    </div>
                    <input
                        class="vw-range"
                        type="range"
                        min="1"
                        max="120"
                        :value="controller.colorTolerance.value"
                        :style="sliderFillStyle(controller.colorTolerance.value, 1, 120)"
                        @input="onColorToleranceRangeInput"
                    />
                </div>
            </div>

            <!-- Mode 2: Parcel instances -->
            <div v-else-if="controller.extractMode.value === 'parcel_instances'" class="vw-mode-body">
                <p class="vw-hint">{{ t('georef.vectorizeParcelHint') }}</p>
                <div class="panel-grid">
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeAlphaName') }}</span>
                        <input
                            v-model="controller.parcelClassCn.value"
                            class="panel-input"
                            type="text"
                            :placeholder="t('georef.vectorizeParcelDefaultName')"
                        />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeAlphaKey') }}</span>
                        <input
                            v-model="controller.parcelClassId.value"
                            class="panel-input code-font"
                            type="text"
                            placeholder="cropland"
                        />
                    </label>
                </div>

                <div class="vw-slider-field">
                    <div class="vw-slider-head">
                        <span>{{ t('georef.vectorizeParcelSaturation', { val: controller.parcelMinSaturation.value }) }}</span>
                        <span class="vw-value-pill code-font">{{ controller.parcelMinSaturation.value }}</span>
                    </div>
                    <input
                        class="vw-range"
                        type="range"
                        min="0"
                        max="240"
                        :value="controller.parcelMinSaturation.value"
                        :style="sliderFillStyle(controller.parcelMinSaturation.value, 0, 240)"
                        @input="onParcelSatInput"
                    />
                </div>

                <div class="vw-slider-field">
                    <div class="vw-slider-head">
                        <span>{{ t('georef.vectorizeParcelFlatTol', { val: controller.parcelFlatTol.value }) }}</span>
                        <span class="vw-value-pill code-font">{{ controller.parcelFlatTol.value }}</span>
                    </div>
                    <input
                        class="vw-range"
                        type="range"
                        min="4"
                        max="80"
                        :value="controller.parcelFlatTol.value"
                        :style="sliderFillStyle(controller.parcelFlatTol.value, 4, 80)"
                        @input="onParcelFlatTolInput"
                    />
                </div>

                <label class="panel-field">
                    <span>{{ t('georef.vectorizeParcelExpandPx') }}</span>
                    <ThemedSelect
                        :model-value="controller.parcelBorderExpandPx.value"
                        :options="borderExpandOptions"
                        :aria-label="t('georef.vectorizeParcelExpandPx')"
                        @update:model-value="onBorderExpandChange"
                    />
                </label>
            </div>

            <!-- Mode 3: Alpha foreground -->
            <div v-else-if="controller.extractMode.value === 'alpha'" class="vw-mode-body">
                <div class="panel-grid">
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeAlphaName') }}</span>
                        <input
                            :value="controller.alphaClassCn.value"
                            class="panel-input"
                            type="text"
                            :placeholder="t('georef.vectorizeClassNamePlaceholder')"
                            @input="onAlphaCnInput"
                        />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeAlphaKey') }}</span>
                        <input
                            :value="controller.alphaClassId.value"
                            class="panel-input code-font"
                            type="text"
                            :placeholder="t('georef.vectorizeClassKeyPlaceholder')"
                            @input="onAlphaIdInput"
                        />
                    </label>
                </div>

                <div class="vw-slider-field">
                    <div class="vw-slider-head">
                        <span>{{ t('georef.vectorizeAlphaThreshold', { val: controller.alphaThreshold.value }) }}</span>
                        <span class="vw-value-pill code-font">{{ controller.alphaThreshold.value }}</span>
                    </div>
                    <input
                        class="vw-range"
                        type="range"
                        min="1"
                        max="255"
                        :value="controller.alphaThreshold.value"
                        :style="sliderFillStyle(controller.alphaThreshold.value, 1, 255)"
                        @input="onAlphaThresholdInput"
                    />
                </div>
            </div>

            <!-- Mode 4: Color palette swatches -->
            <div v-else class="vw-mode-body">
                <div class="vw-swatch-toolbar">
                    <span class="vw-label">
                        {{ t('georef.vectorizePaletteTitle', { selected: controller.selectedSwatchCount.value, total: controller.swatchGroups.value.length }) }}
                    </span>
                    <div class="vw-toolbar">
                        <button type="button" class="vw-mini-btn" @click="controller.selectAllSwatches">
                            {{ t('georef.vectorizeSelectAll') }}
                        </button>
                        <button type="button" class="vw-mini-btn" @click="controller.clearAllSwatches">
                            {{ t('georef.vectorizeClearAll') }}
                        </button>
                    </div>
                </div>
                <p class="vw-hint">{{ t('georef.vectorizeBgCompeteHint') }}</p>

                <div v-if="controller.swatchGroups.value.length" class="vw-swatch-list">
                    <div
                        v-for="group in controller.swatchGroups.value"
                        :key="group.id"
                        class="vw-swatch-card"
                        :class="{ selected: group.selected }"
                    >
                        <div class="vw-swatch-top">
                            <input
                                type="checkbox"
                                class="vw-check"
                                :checked="group.selected"
                                :aria-label="group.classCn || group.displayColor"
                                @change="controller.toggleSwatchSelected(group.id)"
                            />
                            <div class="vw-chips">
                                <span
                                    v-for="hex in group.colors"
                                    :key="hex"
                                    class="vw-chip"
                                    :style="{ backgroundColor: hex }"
                                    :title="hex"
                                ></span>
                            </div>
                            <span class="vw-ratio code-font">{{ formatRatioPct(group.totalRatio) }}</span>
                            <div class="vw-bar-track" aria-hidden="true">
                                <span
                                    class="vw-bar-fill"
                                    :style="{ width: ratioBarWidth(group), backgroundColor: group.displayColor }"
                                ></span>
                            </div>
                        </div>

                        <div class="vw-swatch-edit">
                            <input
                                :value="group.classCn"
                                class="panel-input vw-name-input"
                                type="text"
                                :placeholder="t('georef.vectorizeClassNamePlaceholder')"
                                @input="onClassCnInput(group.id, $event)"
                            />
                            <div v-if="controller.swatchGroups.value.length > 1" class="vw-merge-wrap">
                                <ThemedSelect
                                    model-value=""
                                    compact
                                    :options="mergeOptionsFor(group.id)"
                                    :placeholder="t('georef.vectorizeMergePlaceholder')"
                                    :aria-label="t('georef.vectorizeMergeInto')"
                                    @update:model-value="onMergeSelect(group.id, $event)"
                                />
                            </div>
                        </div>

                        <div v-if="group.colors.length > 1" class="vw-merged-tags">
                            <span class="vw-merged-label">
                                <Merge :size="11" aria-hidden="true" />
                                {{ t('georef.vectorizeMergedColors') }}
                            </span>
                            <button
                                v-for="hex in group.colors"
                                :key="hex"
                                type="button"
                                class="vw-color-tag code-font"
                                :title="t('georef.vectorizeSplitColor')"
                                @click="controller.splitSwatchColor(group.id, hex)"
                            >
                                <span class="vw-tag-dot" :style="{ backgroundColor: hex }"></span>
                                <span>{{ hex }}</span>
                                <X :size="10" aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                </div>
                <p v-else class="vw-hint">{{ t('georef.vectorizePaletteEmpty') }}</p>
            </div>

            <!-- Collapsible advanced settings -->
            <AccordionCard
                :title="t('georef.vectorizeAdvanced')"
                :model-value="controller.advancedOpen.value"
                variant="soft"
                @update:model-value="onAdvancedModelUpdate"
            >
                <template #icon>
                    <SlidersHorizontal :size="12" aria-hidden="true" />
                </template>
                <template #badge>
                    <span class="vw-adv-pill code-font">{{ advancedSummary }}</span>
                </template>

                <div class="panel-grid">
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeMinArea') }}</span>
                        <input v-model.number="controller.minAreaM2.value" class="panel-input" type="number" min="0" step="1" />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeSimplifyPx') }}</span>
                        <input v-model.number="controller.simplifyPx.value" class="panel-input" type="number" min="0" max="20" step="0.1" />
                    </label>
                </div>

                <label v-if="controller.extractMode.value === 'color_classes'" class="panel-field">
                    <span>{{ t('georef.vectorizeColorTolerance', { val: controller.colorTolerance.value }) }}</span>
                    <input
                        v-model.number="controller.colorTolerance.value"
                        class="panel-input"
                        type="number"
                        min="1"
                        max="200"
                        step="1"
                    />
                    <span class="vw-hint">{{ t('georef.vectorizeColorToleranceHint') }}</span>
                </label>

                <label v-if="controller.extractMode.value !== 'parcel_instances'" class="panel-field">
                    <span>{{ t('georef.vectorizeConnectivity') }}</span>
                    <ThemedSelect
                        :model-value="controller.connectivity.value"
                        :options="connectivityOptions"
                        :aria-label="t('georef.vectorizeConnectivity')"
                        @update:model-value="onConnectivityChange"
                    />
                </label>

                <div class="vw-toggle-list">
                    <label
                        v-if="controller.extractMode.value === 'rgb_direct' || controller.extractMode.value === 'color_classes'"
                        class="vw-check-row"
                    >
                        <input v-model="controller.seamless.value" type="checkbox" class="vw-check" />
                        <span>{{ t('georef.vectorizeSeamless') }}</span>
                    </label>
                    <p
                        v-if="(controller.extractMode.value === 'rgb_direct' || controller.extractMode.value === 'color_classes') && controller.seamless.value"
                        class="vw-hint"
                    >
                        {{ t('georef.vectorizeSeamlessHint') }}
                    </p>
                    <label v-if="controller.extractMode.value !== 'parcel_instances'" class="vw-check-row">
                        <input v-model="controller.morphClean.value" type="checkbox" class="vw-check" />
                        <span>{{ t('georef.vectorizeMorphClean') }}</span>
                    </label>
                    <label class="vw-check-row">
                        <input v-model="controller.smoothContour.value" type="checkbox" class="vw-check" />
                        <span>{{ t('georef.vectorizeSmoothContour') }}</span>
                    </label>
                    <label class="vw-check-row">
                        <input v-model="controller.keepHoles.value" type="checkbox" class="vw-check" />
                        <span>{{ t('georef.vectorizeKeepHoles') }}</span>
                    </label>
                </div>
            </AccordionCard>
        </section>

        <!-- Standalone action bar (hidden when embedded in GeorefStudio sticky footer) -->
        <template v-if="!hideActionBar">
            <button
                type="button"
                class="panel-btn panel-btn-primary vw-run-btn"
                :disabled="!controller.canVectorize.value || disabled"
                @click="onRunVectorize"
            >
                <Loader2 v-if="controller.vectorizing.value" class="spin" :size="15" aria-hidden="true" />
                <Shapes v-else :size="15" aria-hidden="true" />
                <span>{{ t('georef.vectorizeBtn') }}</span>
            </button>
            <p v-if="controller.vectorizing.value" class="vw-hint is-progress">
                <Loader2 class="spin" :size="12" aria-hidden="true" />
                <span>{{ controller.progressText.value }}</span>
            </p>
        </template>

        <!-- Surface 3: Result summary -->
        <section v-if="controller.resultSummary.value" class="panel-surface vw-result-card">
            <div class="vw-result-head">
                <CheckCircle2 :size="14" aria-hidden="true" />
                <span>
                    {{ t('georef.vectorizeSummary', {
                        features: controller.resultSummary.value.featureCount,
                        area: controller.formatAreaMetric(controller.resultSummary.value.totalAreaM2),
                    }) }}
                </span>
            </div>
            <p v-if="controller.resultSummary.value.repairedCount" class="vw-hint">
                {{ t('georef.vectorizeRepairedHint', { count: controller.resultSummary.value.repairedCount }) }}
            </p>
            <div v-if="controller.resultSummary.value.classes.length" class="vw-result-classes">
                <div
                    v-for="cls in controller.resultSummary.value.classes"
                    :key="cls.class"
                    class="vw-result-row"
                >
                    <span class="vw-tag-dot" :style="{ backgroundColor: cls.color }"></span>
                    <span class="vw-result-name">{{ cls.class_cn }}</span>
                    <span class="vw-result-meta code-font">{{ cls.count }} · {{ controller.formatAreaMetric(cls.area_m2) }}</span>
                </div>
            </div>
        </section>
    </div>
</template>

<script lang="ts" src="./GeorefVectorizeWorkbench.ts"></script>

<style scoped>
/* 与 GeorefStudio / CompassControlPanel 统一使用 panel-surface / panel-tabs / AccordionCard 语汇 */
.vec-workbench {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
}

.vw-surface {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 14px;
    min-width: 0;
}

.vw-surface > * {
    min-width: 0;
}

.vw-surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.vw-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.vw-staged-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 11px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.085);
}

.vw-staged-card.is-available {
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.3);
}

.vw-reuse-btn {
    width: 100%;
    min-height: 34px;
    font-size: 12px;
    font-weight: 600;
}

.vw-staged-head {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
}

.vw-staged-title {
    min-width: 0;
}

.vw-staged-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 10.5px;
    color: var(--text-secondary);
    word-break: break-all;
}

.vw-tip-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 7px 10px;
    border: 0;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.09);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.25);
    transition: background-color 0.18s ease;
}

.vw-tip-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.15);
}

.vw-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
}

.vw-hint {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0;
    font-size: 11px;
    line-height: 1.48;
    color: var(--text-secondary);
    word-break: break-word;
}

.vw-hint.is-progress {
    color: var(--brand-primary-dark);
}

.vw-dropzone {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 56px;
    padding: 9px 11px;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.42);
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.04);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.18s ease, border-color 0.18s ease;
}

.vw-dropzone-compact {
    min-height: 44px;
    padding: 7px 10px;
}

.vw-dropzone:hover,
.vw-dropzone.active {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.vw-dropzone.filled {
    border-style: solid;
    border-color: rgba(var(--brand-primary-rgb), 0.25);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
}

.vw-drop-icon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.vw-drop-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.vw-drop-primary {
    overflow: hidden;
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.vw-drop-secondary {
    font-size: 11px;
    color: var(--text-secondary);
}

.vw-zone-remove {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.vw-zone-remove:hover {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.vw-status {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-secondary);
    font-size: 11px;
}

.vw-status.is-loading {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
}

.vw-status.is-ok {
    background: rgba(var(--brand-primary-rgb), 0.085);
    color: var(--brand-primary-dark);
}

.vw-status.is-warn {
    background: rgba(var(--brand-gold-rgb), 0.12);
    color: var(--brand-gold-dark, var(--warning-dark));
}

.vw-status-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 10px;
}

.vw-meta-chip {
    padding: 1px 6px;
    border-radius: 5px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-primary);
    font-weight: 600;
}

.vw-status-georef {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
}

.vw-mode-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.vw-mode-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032);
}

.vw-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}

.vw-swatch-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
}

.vw-mini-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: 26px;
    padding: 3px 8px;
    border: 0;
    border-radius: 7px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease;
}

.vw-mini-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.18);
}

.vw-swatch-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 280px;
    overflow-y: auto;
}

.vw-swatch-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 9px;
    border-radius: 9px;
    background: var(--bg-primary);
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    transition: box-shadow 0.16s ease;
}

.vw-swatch-card.selected {
    box-shadow:
        inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.36),
        0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.vw-rgb-top,
.vw-swatch-top {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.vw-check {
    width: 15px;
    height: 15px;
    margin: 0;
    accent-color: var(--brand-primary);
    cursor: pointer;
    flex-shrink: 0;
}

.vw-color-swatch {
    -webkit-appearance: none;
    appearance: none;
    flex-shrink: 0;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 0;
    background: none;
    cursor: pointer;
}

.vw-color-swatch::-webkit-color-swatch-wrapper {
    padding: 0;
}

.vw-color-swatch::-webkit-color-swatch {
    border: 0;
    border-radius: 7px;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2),
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.15);
}

.vw-color-swatch::-moz-color-swatch {
    border: 0;
    border-radius: 7px;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2),
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.15);
}

.vw-hex-input {
    flex: 1;
    min-width: 0;
    height: 26px;
    font-size: 11px;
}

.vw-rgb-tuple {
    font-size: 10px;
    color: var(--text-secondary);
    white-space: nowrap;
}

.vw-swatch-edit {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
    gap: 6px;
    align-items: center;
}

.vw-name-input {
    height: 26px;
    font-size: 11px;
}

.vw-merge-wrap {
    min-width: 0;
}

.vw-chips {
    display: flex;
    align-items: center;
    gap: 3px;
}

.vw-chip {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
}

.vw-ratio {
    min-width: 38px;
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.vw-bar-track {
    flex: 1;
    height: 6px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    overflow: hidden;
}

.vw-bar-fill {
    display: block;
    height: 100%;
    border-radius: inherit;
}

.vw-merged-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
}

.vw-merged-label {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10px;
    color: var(--text-secondary);
}

.vw-color-tag {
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
    transition: background-color 0.16s ease, color 0.16s ease;
}

.vw-color-tag:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    color: var(--text-primary);
}

.vw-tag-dot {
    flex: none;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
}

/* ── Filled-track sliders matching CompassControlPanel ── */
.vw-slider-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.vw-slider-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--text-secondary);
    font-size: 11px;
}

.vw-value-pill {
    flex: none;
    padding: 0 7px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.11);
    color: var(--brand-primary-dark);
    font-size: 10.5px;
    font-weight: 700;
    line-height: 18px;
    font-variant-numeric: tabular-nums;
}

.vw-range {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    margin: 4px 0;
    border-radius: 999px;
    cursor: pointer;
    background: linear-gradient(
        90deg,
        var(--brand-primary-light) var(--fill, 50%),
        rgba(var(--brand-primary-rgb), 0.18) var(--fill, 50%)
    );
}

.vw-range::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border: 2px solid var(--brand-primary);
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.3);
    transition: transform 0.15s ease;
}

.vw-range::-webkit-slider-thumb:hover {
    transform: scale(1.14);
}

.vw-range::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: 2px solid var(--brand-primary);
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.3);
}

.vw-range:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.vw-adv-pill {
    max-width: 170px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 10px;
    color: var(--text-secondary);
}

.vw-toggle-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.vw-check-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--text-secondary);
    cursor: pointer;
}

.vw-run-btn {
    width: 100%;
    min-height: 36px;
}

.vw-result-card {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 11px 13px;
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.vw-result-head {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
}

.vw-result-classes {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.vw-result-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
}

.vw-result-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.vw-result-meta {
    font-size: 10px;
    color: var(--text-secondary);
    white-space: nowrap;
}

.code-font {
    font-family: var(--font-mono);
}

.hidden-input {
    display: none;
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

@media (pointer: coarse) {
    .vw-run-btn,
    .vw-reuse-btn,
    .vw-mini-btn,
    .vw-tip-btn,
    .vw-hex-input,
    .vw-name-input,
    .vw-color-tag {
        min-height: 40px;
    }

    .vw-zone-remove {
        min-width: 40px;
        min-height: 40px;
    }

    .vw-dropzone {
        min-height: 60px;
    }

    .vw-color-tag {
        padding: 4px 10px;
    }

    .vw-color-swatch {
        width: 36px;
        height: 36px;
    }
}
</style>
