<template>
    <div class="panel-shell georef-panel">
        <!-- Fixed header: shared gradient banner + 4-step wizard tabs + pipeline context pills -->
        <header class="gs-head">
            <div class="panel-header-bar">
                <span class="panel-header-icon">
                    <ImagePlus :size="16" :stroke-width="1.9" aria-hidden="true" />
                </span>
                <div class="panel-header-text">
                    <div class="panel-header-title">{{ t('georef.title') }}</div>
                    <div class="panel-header-subtitle">{{ t('georef.subtitle') }}</div>
                </div>
                <button
                    type="button"
                    class="gs-ai-entry-btn"
                    :title="t('georef.aiGuidedEntryHint')"
                    @click="openAiGuidedGeoref"
                >
                    <Bot :size="13" aria-hidden="true" />
                    <span>{{ t('georef.aiGuidedEntry') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-header-close"
                    :aria-label="t('dialog.close')"
                    :title="t('dialog.close')"
                    @click="close"
                >
                    <X :size="14" />
                </button>
            </div>

            <div
                class="panel-tabs gs-mode-switch"
                role="tablist"
                :aria-label="t('georef.studioModeLabel')"
            >
                <button
                    type="button"
                    role="tab"
                    class="panel-tab gs-mode-tab"
                    :class="{ active: studioMode === 'auto' }"
                    :aria-selected="studioMode === 'auto'"
                    @click="setStudioMode('auto')"
                >
                    <Sparkles :size="13" aria-hidden="true" />
                    <span>{{ t('georef.modeAutoTab') }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="panel-tab gs-mode-tab"
                    :class="{ active: studioMode === 'manual' }"
                    :aria-selected="studioMode === 'manual'"
                    @click="setStudioMode('manual')"
                >
                    <SlidersHorizontal :size="13" aria-hidden="true" />
                    <span>{{ t('georef.modeManualTab') }}</span>
                </button>
            </div>

            <!-- Mode 1: 3-step guided readiness strip -->
            <nav
                v-show="studioMode === 'auto'"
                class="gs-auto-guide"
                :aria-label="t('georef.autoGuideLabel')"
            >
                <button
                    v-for="step in autoSteps"
                    :key="`auto-step-${step.id}`"
                    type="button"
                    class="gs-auto-step"
                    :class="`is-${step.status}`"
                    @click="jumpToAutoStep(step.id)"
                >
                    <span class="gs-auto-step-num" aria-hidden="true">
                        <Loader2 v-if="step.status === 'running'" class="spin" :size="11" />
                        <Check v-else-if="step.status === 'done'" :size="11" />
                        <template v-else>{{ step.id }}</template>
                    </span>
                    <span class="gs-auto-step-label">{{ step.label }}</span>
                </button>
            </nav>

            <div
                v-show="studioMode === 'manual'"
                class="gs-stepper"
                role="tablist"
                :aria-label="t('georef.stepNavLabel')"
                @keydown="onStepKeydown"
            >
                <button
                    v-for="step in steps"
                    :id="`georef-tab-${step.id}`"
                    :key="step.id"
                    type="button"
                    role="tab"
                    class="gs-step-tab"
                    :class="{ active: activeStep === step.id, done: step.done }"
                    :aria-selected="activeStep === step.id"
                    :aria-controls="`georef-step-${step.id}`"
                    :tabindex="activeStep === step.id ? 0 : -1"
                    @click="jumpToStep(step.id)"
                >
                    <span class="gs-step-num">
                        <CheckCircle2 v-if="step.done" :size="12" aria-hidden="true" />
                        <template v-else>{{ step.id }}</template>
                    </span>
                    <span class="gs-step-label">{{ step.shortLabel }}</span>
                </button>
            </div>

            <div v-if="studioMode === 'manual' && hasContextPills" class="gs-context-bar">
                <button
                    v-for="pill in contextPills"
                    :key="pill.id"
                    type="button"
                    class="gs-context-pill"
                    :class="`is-${pill.tone}`"
                    @click="jumpToStep(pill.step)"
                >
                    <CheckCircle2 v-if="pill.tone === 'ok'" :size="11" aria-hidden="true" />
                    <Layers v-else :size="11" aria-hidden="true" />
                    <span>{{ pill.label }}</span>
                </button>
            </div>
        </header>

        <!-- Single scroll container: shared source card stays mounted across auto/manual modes to preserve ExtentPicker overlay -->
        <div ref="bodyScrollRef" class="gs-body ui-scrollbar">
            <!-- Mode 1 Top Hero: live 4-stage pipeline progress & result delivery (always visible without scrolling) -->
            <GeorefPipelineProgress
                v-if="studioMode === 'auto'"
                :pipeline="pipeline"
                :params-expanded="autoParamsExpanded"
                @toggle-setup="toggleAutoParams"
                @fine-tune-step4="continueToVectorize"
            />

            <!-- Mode 1 Running: locked single-line parameter overview strip -->
            <div
                v-if="studioMode === 'auto' && pipeline.running.value && !autoParamsExpanded"
                class="gs-auto-summary-bar"
            >
                <span class="gs-auto-summary-text">{{ autoParamSummary }}</span>
                <button type="button" class="gs-mini-btn" @click="toggleAutoParams">
                    <ChevronDown :size="12" aria-hidden="true" />
                    <span>{{ t('georef.pipelineViewParamsBtn') }}</span>
                </button>
            </div>

            <!-- Shared Step 1 / Auto Mode Source & Extent Card (v-show preserves ExtentPicker map overlay) -->
            <section
                v-show="studioMode === 'manual' ? activeStep === 1 : showAutoSetup"
                id="georef-auto-step-1"
                class="gs-pane gs-shared-source"
            >
                <section
                    class="panel-surface gs-surface"
                    :class="{
                        'gs-source-auto': studioMode === 'auto',
                        'is-attention': studioMode === 'auto' && !pipeline.hasValidSource.value,
                    }"
                >
                    <div v-if="studioMode === 'auto'" class="gs-surface-head">
                        <div class="gs-auto-card-title-wrap">
                            <span
                                class="gs-auto-card-num"
                                :class="pipeline.hasValidSource.value ? 'is-done' : 'is-active'"
                                aria-hidden="true"
                            >
                                <Check v-if="pipeline.hasValidSource.value" :size="11" />
                                <template v-else>1</template>
                            </span>
                            <span class="gs-auto-card-title">{{ t('georef.pipelineStep1Title') }}</span>
                        </div>
                        <span
                            class="gs-state-pill"
                            :class="pipeline.hasValidSource.value ? 'is-ready' : 'is-required'"
                        >
                            {{ pipeline.hasValidSource.value ? t('georef.badgeSelected') : t('georef.badgeRequired') }}
                        </span>
                    </div>
                    <div v-else class="gs-surface-head">
                        <span class="panel-surface-title">
                            <i class="gs-dot"></i>
                            {{ t('georef.sectionSourceExtent') }}
                        </span>
                    </div>

                    <div
                        class="panel-tabs"
                        :class="{ 'gs-tabs-compact': studioMode === 'auto' }"
                        role="tablist"
                        :aria-label="t('georef.step1SourceLabel')"
                    >
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: tiffSource.sourceMode.value === 'basemap' }"
                            :aria-selected="tiffSource.sourceMode.value === 'basemap'"
                            @click="tiffSource.selectSourceMode('basemap')"
                        >
                            <Layers :size="13" aria-hidden="true" />
                            <span>{{ t('georef.sourceBasemap') }}</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: tiffSource.sourceMode.value === 'localTif' }"
                            :aria-selected="tiffSource.sourceMode.value === 'localTif'"
                            @click="tiffSource.selectSourceMode('localTif')"
                        >
                            <Upload :size="13" aria-hidden="true" />
                            <span>{{ t('georef.sourceLocalTif') }}</span>
                        </button>
                    </div>

                    <!-- Online basemap branch: required extent picker first, auto-synced basemap selector second -->
                    <template v-if="tiffSource.sourceMode.value === 'basemap'">
                        <div class="panel-field">
                            <span class="gs-field-head">
                                <span>{{ t('georef.extent') }}</span>
                                <span
                                    v-if="studioMode === 'auto'"
                                    class="gs-field-tag"
                                    :class="hasExtent ? 'is-ready' : 'is-required'"
                                >
                                    {{ hasExtent ? t('georef.badgeSelected') : t('georef.badgeRequired') }}
                                </span>
                            </span>
                            <ExtentPicker
                                ref="extentPickerRef"
                                :active="isExtentPickerActive"
                                :aspect-ratio="activeAspectRatio"
                                :grid-cols="gridCols"
                                :grid-rows="gridRows"
                                @extent-change="applyExtentFromPicker"
                                @extent-clear="clearExtent"
                            />
                        </div>

                        <div v-if="estimating" class="gs-metric-bar is-loading" role="status">
                            <Loader2 class="spin" :size="13" aria-hidden="true" />
                            <span>{{ t('georef.metricZoom', { z: '...' }) }}</span>
                        </div>
                        <div
                            v-else-if="estimateMetrics && studioMode === 'auto'"
                            class="gs-metric-inline code-font"
                            :class="{ 'is-warn': isZoomUnsupported }"
                        >
                            <span>{{ t('georef.metricZoom', { z: estimateMetrics.zoom }) }}</span>
                            <span>·</span>
                            <span>{{ estimateMetrics.width }}×{{ estimateMetrics.height }}</span>
                            <span>·</span>
                            <span>{{ t('georef.metricRes', { res: estimateMetrics.res }) }}</span>
                            <span>·</span>
                            <span>{{ t('georef.metricTiles', { tiles: estimateMetrics.tiles }) }}</span>
                        </div>
                        <div v-else-if="estimateMetrics" class="gs-metric-bar">
                            <span
                                class="gs-metric-chip code-font"
                                :class="{ 'is-warn': isZoomUnsupported }"
                            >{{ t('georef.metricZoom', { z: estimateMetrics.zoom }) }}</span>
                            <span class="gs-metric-chip code-font">{{ t('georef.metricTiles', { tiles: estimateMetrics.tiles }) }}</span>
                            <span class="gs-metric-chip code-font">{{ estimateMetrics.width }}×{{ estimateMetrics.height }}</span>
                            <span class="gs-metric-chip code-font">{{ t('georef.metricRes', { res: estimateMetrics.res }) }}</span>
                            <span class="gs-metric-chip code-font">{{ t('georef.metricGround', { gw: estimateMetrics.groundW, gh: estimateMetrics.groundH }) }}</span>
                        </div>
                        <div v-else-if="estimateError" class="panel-error">
                            <TriangleAlert :size="13" aria-hidden="true" />
                            <span>{{ estimateError }}</span>
                        </div>
                        <div v-if="isZoomUnsupported" class="gs-zoom-guard" role="alert">
                            <div class="gs-zoom-guard-body">
                                <TriangleAlert :size="14" aria-hidden="true" />
                                <span>{{ zoomUnsupportedMessage }}</span>
                            </div>
                            <button
                                v-if="recommendedGooglePreset"
                                type="button"
                                class="gs-zoom-guard-btn"
                                @click="switchToGoogleBasemap"
                            >
                                {{ t('georef.switchToGoogleImagery') }}
                            </button>
                        </div>

                        <label class="panel-field" :class="{ 'gs-basemap-secondary': studioMode === 'auto' }">
                            <span class="gs-field-head">
                                <span>{{ t('georef.basemap') }}</span>
                                <span v-if="studioMode === 'auto'" class="gs-field-tag is-muted">
                                    {{ t('georef.badgeAutoSynced') }}
                                </span>
                            </span>
                            <ThemedSelect
                                :model-value="selectedPreset"
                                :options="presetOptions"
                                searchable
                                :compact="studioMode === 'auto'"
                                :aria-label="t('georef.basemap')"
                                @update:model-value="onPresetChange"
                            />
                        </label>

                        <label v-if="isCustomPreset" class="panel-field">
                            <span>{{ t('georef.customTemplate') }}</span>
                            <input
                                v-model="customTemplate"
                                class="panel-input code-font"
                                type="text"
                                placeholder="https://.../{z}/{x}/{y}.png"
                            />
                        </label>
                    </template>

                    <!-- Local GeoTIFF branch -->
                    <template v-else>
                        <div class="panel-field">
                            <span class="gs-field-head">
                                <span>{{ t('georef.localTifLabel') }}</span>
                                <span
                                    v-if="studioMode === 'auto'"
                                    class="gs-field-tag"
                                    :class="tiffSource.localTifFile.value ? 'is-ready' : 'is-required'"
                                >
                                    {{ tiffSource.localTifFile.value ? t('georef.badgeSelected') : t('georef.badgeRequired') }}
                                </span>
                            </span>
                            <div
                                class="gs-dropzone"
                                :class="{ active: tiffSource.localTifDragging.value, filled: Boolean(tiffSource.localTifFile.value) }"
                                role="button"
                                tabindex="0"
                                @click="tiffSource.openPicker"
                                @keydown.enter="tiffSource.openPicker"
                                @keydown.space.prevent="tiffSource.openPicker"
                                @dragover.prevent="tiffSource.onDragOver"
                                @dragleave.prevent="tiffSource.onDragLeave"
                                @drop.prevent="tiffSource.onDrop"
                            >
                                <span class="gs-drop-icon" aria-hidden="true">
                                    <FileText v-if="tiffSource.localTifFile.value" :size="18" />
                                    <Layers v-else :size="18" />
                                </span>
                                <div class="gs-drop-body">
                                    <span class="gs-drop-primary">
                                        {{ tiffSource.localTifFile.value ? tiffSource.localTifFile.value.name : t('georef.dropLocalTif') }}
                                    </span>
                                    <span class="gs-drop-secondary">
                                        {{ tiffSource.localTifFile.value ? tiffSource.formatFileSize(tiffSource.localTifFile.value.size) : t('georef.dropLocalTifHint') }}
                                    </span>
                                </div>
                                <button
                                    v-if="tiffSource.localTifFile.value"
                                    type="button"
                                    class="gs-zone-remove"
                                    :aria-label="t('georef.removeFile')"
                                    @click.stop="tiffSource.removeFile"
                                >
                                    <X :size="13" />
                                </button>
                                <input
                                    :ref="tiffSource.setInputEl"
                                    class="hidden-input"
                                    type="file"
                                    accept=".tif,.tiff,image/tiff"
                                    @change="tiffSource.onInput"
                                    @click.stop
                                />
                            </div>
                        </div>

                        <div v-if="tiffSource.localTifError.value" class="panel-error">
                            <TriangleAlert :size="13" aria-hidden="true" />
                            <span>{{ tiffSource.localTifError.value }}</span>
                        </div>

                        <div v-if="studioMode === 'manual'" class="panel-field">
                            <span>{{ t('georef.exportFormatLabel') }}</span>
                            <div
                                class="panel-tabs"
                                role="radiogroup"
                                :aria-label="t('georef.exportFormatLabel')"
                            >
                                <button
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: tiffSource.localTifExportMode.value === 'zip' }"
                                    :aria-checked="tiffSource.localTifExportMode.value === 'zip'"
                                    @click="tiffSource.selectExportMode('zip')"
                                >
                                    <Archive :size="12" aria-hidden="true" />
                                    <span>{{ t('georef.formatTagZip') }}</span>
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: tiffSource.localTifExportMode.value === 'png' }"
                                    :aria-checked="tiffSource.localTifExportMode.value === 'png'"
                                    @click="tiffSource.selectExportMode('png')"
                                >
                                    <ImagePlus :size="12" aria-hidden="true" />
                                    <span>{{ t('georef.formatTagPng') }}</span>
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: tiffSource.localTifExportMode.value === 'jsonOnly' }"
                                    :aria-checked="tiffSource.localTifExportMode.value === 'jsonOnly'"
                                    @click="tiffSource.selectExportMode('jsonOnly')"
                                >
                                    <FileText :size="12" aria-hidden="true" />
                                    <span>{{ t('georef.formatTagJson') }}</span>
                                </button>
                            </div>
                        </div>

                        <div v-if="studioMode === 'manual'" class="panel-field">
                            <span>{{ t('georef.gridPresetLabel') }}</span>
                            <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.gridPresetLabel')">
                                <button
                                    v-for="gp in gridPresets"
                                    :key="`tif-gp-${gp.id}`"
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: activeGridPresetId === gp.id }"
                                    :aria-checked="activeGridPresetId === gp.id"
                                    @click="setGridPreset(gp.cols, gp.rows)"
                                >
                                    {{ t(gp.labelKey) }}
                                </button>
                            </div>
                        </div>

                        <div v-if="studioMode === 'manual' && (tiffSource.localTifExportMode.value !== 'jsonOnly' || isTiled)" class="panel-field">
                            <span>{{ t('georef.maxEdge') }}</span>
                            <div
                                class="panel-tabs gs-tabs-dense"
                                role="radiogroup"
                                :aria-label="t('georef.maxEdge')"
                            >
                                <button
                                    v-for="tier in localTifEdgeTiers"
                                    :key="tier.value"
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: tiffSource.localTifMaxEdge.value === tier.value }"
                                    :aria-checked="tiffSource.localTifMaxEdge.value === tier.value"
                                    @click="tiffSource.onMaxEdgeChange(tier.value)"
                                >
                                    {{ tier.label }}
                                </button>
                            </div>
                        </div>

                        <div v-if="tiffSource.summaryText.value" class="gs-info-strip">
                            <span class="code-font">{{ tiffSource.summaryText.value }}</span>
                        </div>
                        <p v-if="tiffSource.localTifInfo.value?.northUpWarped" class="gs-inline-hint is-warn">
                            <TriangleAlert :size="12" aria-hidden="true" />
                            <span>{{ t('georef.localTifNorthUpNote') }}</span>
                        </p>

                        <AccordionCard
                            v-if="studioMode === 'manual'"
                            :title="t('georef.outputName')"
                            :default-open="false"
                            variant="soft"
                        >
                            <template #badge>
                                <span class="gs-badge-pill">{{ outputBase || t('georef.autoNameTag') }}</span>
                            </template>
                            <label class="panel-field">
                                <input
                                    v-model="outputName"
                                    class="panel-input"
                                    type="text"
                                    :placeholder="t('georef.outputNameHint')"
                                />
                            </label>
                        </AccordionCard>
                    </template>
                </section>
            </section>

            <!-- Mode 1: Steps 2-3 + Unified Optional Settings Drawer -->
            <GeorefOneClickWorkbench
                v-if="studioMode === 'auto'"
                v-show="showAutoSetup"
                :pipeline="pipeline"
                :ai-generate="aiGenerate"
                :vectorize="vectorize"
                :export-state="exportState"
                :tiff-source="tiffSource"
                :active-prompt-preset-id="activePromptPresetId"
                :disabled="exporting || restoring"
                @select-preset="selectOneClickPreset"
                @switch-manual="setStudioMode('manual')"
            />

            <!-- Mode 2: Manual / 3rd-party 4-step wizard -->
            <section
                v-show="studioMode === 'manual' && activeStep === 1"
                id="georef-step-1"
                role="tabpanel"
                aria-labelledby="georef-tab-1"
                class="gs-pane"
            >

                <!-- Online basemap frame & quality surface -->
                <section
                    v-if="tiffSource.sourceMode.value === 'basemap'"
                    class="panel-surface gs-surface"
                >
                    <div class="gs-surface-head">
                        <span class="panel-surface-title">
                            <i class="gs-dot"></i>
                            {{ t('georef.sectionOutputSpec') }}
                        </span>
                    </div>

                    <div class="panel-field">
                        <span>{{ t('georef.aspectRatio') }}</span>
                        <div
                            class="gs-ratio-grid"
                            role="radiogroup"
                            :aria-label="t('georef.aspectRatio')"
                        >
                            <button
                                v-for="preset in aspectRatioPresets"
                                :key="preset.id"
                                type="button"
                                role="radio"
                                class="gs-ratio-card"
                                :class="{ active: aspectRatioId === preset.id }"
                                :aria-checked="aspectRatioId === preset.id"
                                @click="selectAspectRatio(preset.id)"
                            >
                                <span class="gs-ratio-preview" aria-hidden="true">
                                    <span
                                        class="gs-ratio-rect"
                                        :class="{ 'is-free': preset.id === 'free' }"
                                        :style="aspectRatioPreviewStyle(preset.id)"
                                    ></span>
                                </span>
                                <span class="gs-ratio-badge code-font">{{ preset.id === 'free' ? t(preset.labelKey) : preset.badge }}</span>
                                <span v-if="preset.id !== 'free'" class="gs-ratio-sub">{{ t(preset.labelKey) }}</span>
                            </button>
                        </div>
                        <p class="gs-inline-hint" :class="{ 'is-warn': isFreeAspectRatio }">{{ aspectRatioHint }}</p>
                    </div>

                    <div class="panel-field">
                        <span>{{ t('georef.gridPresetLabel') }}</span>
                        <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.gridPresetLabel')">
                            <button
                                v-for="gp in gridPresets"
                                :key="`bm-gp-${gp.id}`"
                                type="button"
                                role="radio"
                                class="panel-tab"
                                :class="{ active: activeGridPresetId === gp.id }"
                                :aria-checked="activeGridPresetId === gp.id"
                                @click="setGridPreset(gp.cols, gp.rows)"
                            >
                                {{ t(gp.labelKey) }}
                            </button>
                        </div>
                        <p v-if="isTiled" class="gs-inline-hint">
                            {{ t('georef.gridManualExportHint', { cols: gridCols, rows: gridRows, count: subCount }) }}
                        </p>
                    </div>

                    <div class="panel-field">
                        <span>{{ t('georef.maxEdge') }}</span>
                        <div
                            class="panel-tabs"
                            role="radiogroup"
                            :aria-label="t('georef.maxEdge')"
                        >
                            <button
                                v-for="tier in qualityTiers"
                                :key="tier.value"
                                type="button"
                                role="radio"
                                class="panel-tab"
                                :class="{ active: maxEdge === tier.value }"
                                :aria-checked="maxEdge === tier.value"
                                @click="onEdgeChange(tier.value)"
                            >
                                {{ tier.label }}
                            </button>
                        </div>
                    </div>

                    <AccordionCard
                        :title="t('georef.sectionOutputOptions')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="gs-badge-pill">{{ outputSummaryBadge }}</span>
                        </template>

                        <div v-if="studioMode === 'manual'" class="panel-field">
                            <span>{{ t('georef.exportFormatLabel') }}</span>
                            <div
                                class="gs-format-grid"
                                role="radiogroup"
                                :aria-label="t('georef.exportFormatLabel')"
                            >
                                <button
                                    type="button"
                                    role="radio"
                                    class="gs-format-card"
                                    :class="{ active: exportFormat === 'zip' }"
                                    :aria-checked="exportFormat === 'zip'"
                                    @click="selectExportFormat('zip')"
                                >
                                    <Archive :size="14" aria-hidden="true" />
                                    <span class="gs-format-copy">
                                        <span class="gs-format-title">{{ t('georef.exportFormatZip') }}</span>
                                        <span class="gs-format-sub">{{ t('georef.exportFormatZipSub') }}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    class="gs-format-card"
                                    :class="{ active: exportFormat === 'png' }"
                                    :aria-checked="exportFormat === 'png'"
                                    @click="selectExportFormat('png')"
                                >
                                    <ImagePlus :size="14" aria-hidden="true" />
                                    <span class="gs-format-copy">
                                        <span class="gs-format-title">{{ t('georef.exportFormatPng') }}</span>
                                        <span class="gs-format-sub">{{ t('georef.exportFormatPngSub') }}</span>
                                    </span>
                                </button>
                            </div>
                        </div>

                        <label class="panel-field">
                            <span>{{ t('georef.outputName') }}</span>
                            <input
                                v-model="outputName"
                                class="panel-input"
                                type="text"
                                :placeholder="t('georef.outputNameHint')"
                            />
                        </label>

                        <p class="gs-inline-hint">{{ t('georef.qualityHint') }}</p>
                    </AccordionCard>
                </section>

                <!-- Export ready card -->
                <section v-if="exported" class="gs-result-card">
                    <div class="gs-result-head">
                        <CheckCircle2 :size="15" aria-hidden="true" />
                        <span>{{ t('georef.exportReadyTitle') }}</span>
                    </div>
                    <p class="gs-inline-hint">{{ t('georef.sidecarHint') }}</p>
                    <div class="gs-chip-actions">
                        <button
                            v-if="exported.pngBlob"
                            type="button"
                            class="panel-btn panel-btn-ghost gs-btn-compact"
                            @click="downloadZip"
                        >
                            <Archive :size="13" aria-hidden="true" />
                            <span>{{ t('georef.downloadZipBtn') }}</span>
                        </button>
                        <button
                            v-if="exported.pngBlob"
                            type="button"
                            class="panel-btn panel-btn-ghost gs-btn-compact"
                            @click="downloadPngOnly"
                        >
                            <Download :size="13" aria-hidden="true" />
                            <span>{{ t('georef.downloadPngBtn') }}</span>
                        </button>
                        <button
                            type="button"
                            class="panel-btn panel-btn-ghost gs-btn-compact"
                            @click="downloadSidecar"
                        >
                            <FileText :size="13" aria-hidden="true" />
                            <span>{{ t('georef.sidecarBtn') }}</span>
                        </button>
                    </div>
                    <button
                        type="button"
                        class="panel-btn panel-btn-primary gs-full-btn"
                        @click="jumpToStep(2)"
                    >
                        <span>{{ t('georef.nextStepPrompt') }}</span>
                        <ArrowRight :size="14" aria-hidden="true" />
                    </button>
                </section>
            </section>

            <!-- Step 2: Prompt direction & preview -->
            <section
                v-show="studioMode === 'manual' && activeStep === 2"
                id="georef-step-2"
                role="tabpanel"
                aria-labelledby="georef-tab-2"
                class="gs-pane"
            >
                <div v-if="!exported" class="gs-notice-strip">
                    <span class="gs-notice-text">
                        {{ t('georef.contextNoExportHint', {
                            w: expectedSize.width,
                            h: expectedSize.height,
                            ratio: aspectRatioId === 'free' ? `${expectedSize.width}:${expectedSize.height}` : aspectRatioId,
                        }) }}
                    </span>
                    <button type="button" class="gs-link-btn" @click="jumpToStep(1)">
                        {{ t('georef.backToStep1') }}
                    </button>
                </div>

                <section class="panel-surface gs-surface">
                    <div class="gs-surface-head">
                        <span class="panel-surface-title">
                            <i class="gs-dot"></i>
                            {{ t('georef.sectionPromptPreset') }}
                        </span>
                    </div>

                    <div
                        class="gs-preset-grid"
                        role="group"
                        :aria-label="t('georef.promptPresetLabel')"
                    >
                        <button
                            v-for="preset in promptPresets"
                            :key="preset.id"
                            type="button"
                            class="gs-preset-tile"
                            :class="{ active: activePromptPresetId === preset.id }"
                            :title="t(preset.hintKey)"
                            :aria-pressed="activePromptPresetId === preset.id"
                            @click="selectPromptPreset(preset.id)"
                        >
                            <component :is="preset.icon" :size="14" :stroke-width="2" aria-hidden="true" />
                            <span class="gs-preset-name">{{ t(preset.labelKey) }}</span>
                            <span
                                v-if="preset.extractColor"
                                class="gs-color-dot"
                                :style="{ backgroundColor: preset.extractColor.hex }"
                                aria-hidden="true"
                            ></span>
                        </button>
                    </div>

                    <p class="gs-preset-hint">{{ t(activePromptPreset.hintKey) }}</p>

                    <!-- Fixed land cover 6-color palette -->
                    <div v-if="activePromptPresetId === 'landCoverClassify'" class="gs-legend-box">
                        <div class="gs-legend-head">
                            <span class="gs-legend-title">{{ t('georef.landCoverPaletteNote') }}</span>
                            <span class="gs-badge-pill is-brand">{{ t('georef.syncedToStep4') }}</span>
                        </div>
                        <div class="gs-legend-grid">
                            <span v-for="entry in landCoverPalette" :key="entry.classId" class="gs-legend-item">
                                <span class="gs-legend-swatch" :style="{ backgroundColor: entry.hex }"></span>
                                <span>{{ t(entry.labelKey) }}</span>
                                <span class="gs-legend-hex code-font">{{ entry.hex }}</span>
                            </span>
                        </div>
                    </div>

                    <!-- Cropland parcel sample colors -->
                    <div v-if="activePromptPresetId === 'croplandParcel'" class="gs-legend-box">
                        <div class="gs-legend-head">
                            <span class="gs-legend-title">{{ t('georef.croplandParcelRuleNote') }}</span>
                            <span class="gs-badge-pill is-brand">{{ t('georef.syncedToStep4') }}</span>
                        </div>
                        <div class="gs-sample-row" aria-hidden="true">
                            <span
                                v-for="hex in croplandSampleColors"
                                :key="hex"
                                class="gs-sample-chip"
                                :style="{ backgroundColor: hex }"
                            ></span>
                        </div>
                    </div>

                    <!-- Single-class Chroma-Key color -->
                    <div v-if="activePromptPreset.extractColor" class="gs-legend-box">
                        <div class="gs-legend-head">
                            <span class="gs-legend-title">{{ t('georef.singleExtractColorNote') }}</span>
                            <span class="gs-badge-pill is-brand">{{ t('georef.syncedToStep4') }}</span>
                        </div>
                        <span class="gs-legend-item">
                            <span class="gs-legend-swatch" :style="{ backgroundColor: activePromptPreset.extractColor.hex }"></span>
                            <span>{{ t(activePromptPreset.extractColor.colorNameKey) }}</span>
                            <span class="gs-legend-hex code-font">
                                {{ activePromptPreset.extractColor.hex }} · RGB({{ activePromptPreset.extractColor.rgb.join(', ') }})
                            </span>
                        </span>
                    </div>
                </section>

                <section class="panel-surface gs-surface">
                    <div class="gs-surface-head">
                        <span class="panel-surface-title">
                            <i class="gs-dot"></i>
                            {{ t('georef.sectionPromptPreview') }}
                        </span>
                        <div class="gs-head-tools">
                            <button
                                type="button"
                                class="gs-mini-btn"
                                @click="togglePromptExpanded"
                            >
                                <ChevronUp v-if="promptExpanded" :size="12" aria-hidden="true" />
                                <ChevronDown v-else :size="12" aria-hidden="true" />
                                <span>{{ promptExpanded ? t('georef.promptCollapse') : t('georef.promptExpand') }}</span>
                            </button>
                            <button
                                type="button"
                                class="gs-mini-btn is-brand"
                                @click="copyPrompt"
                            >
                                <Check v-if="promptJustCopied" :size="12" aria-hidden="true" />
                                <Clipboard v-else :size="12" aria-hidden="true" />
                                <span>{{ promptJustCopied ? t('georef.promptCopiedState') : t('georef.copyPrompt') }}</span>
                            </button>
                        </div>
                    </div>
                    <pre class="gs-prompt-pre" :class="{ expanded: promptExpanded }">{{ promptText }}</pre>
                </section>

                <AccordionCard
                    :title="t('georef.sectionPlatforms')"
                    :default-open="false"
                    variant="soft"
                >
                    <template #badge>
                        <span class="gs-badge-pill is-brand">{{ t('georef.platformPrimaryBadge') }}</span>
                    </template>
                    <p class="gs-inline-hint">{{ t('georef.platformHint') }}</p>
                    <div class="gs-platform-list">
                        <span class="gs-platform-chip is-recommended">
                            <span class="gs-platform-badge">{{ t('georef.platformRecommended') }}</span>
                            GPT-image (ChatGPT)
                        </span>
                        <span class="gs-platform-chip">Gemini Nano Banana</span>
                        <span class="gs-platform-chip">{{ t('panelUx.georefPlatformQwen') }}</span>
                        <span class="gs-platform-chip">{{ t('panelUx.georefPlatformDoubao') }}</span>
                        <span class="gs-platform-chip">{{ t('panelUx.georefPlatformHunyuan') }}</span>
                    </div>
                    <p class="gs-inline-hint">{{ t('georef.platformRecommendHint') }}</p>
                </AccordionCard>

                <button
                    type="button"
                    class="panel-btn panel-btn-primary gs-full-btn"
                    @click="jumpToStep(3)"
                >
                    <Sparkles :size="14" aria-hidden="true" />
                    <span>{{ t('georef.nextStepAiRestore') }}</span>
                    <ArrowRight :size="14" aria-hidden="true" />
                </button>
            </section>

            <!-- Step 3: AI image generation / Manual upload / 3D Tiles coordinate restore -->
            <section
                v-show="studioMode === 'manual' && activeStep === 3"
                id="georef-step-3"
                role="tabpanel"
                aria-labelledby="georef-tab-3"
                class="gs-pane"
            >
                <section class="panel-surface gs-surface">
                    <div class="gs-surface-head">
                        <span class="panel-surface-title">
                            <i class="gs-dot"></i>
                            {{ t('georef.sectionRestoreSource') }}
                        </span>
                    </div>

                    <div
                        class="panel-tabs"
                        role="group"
                        :aria-label="t('georef.restoreModeLabel')"
                    >
                        <button
                            v-for="m in restoreModes"
                            :key="m.value"
                            type="button"
                            class="panel-tab"
                            :class="{ active: restoreMode === m.value }"
                            :aria-pressed="restoreMode === m.value"
                            @click="onRestoreModeChange(m.value)"
                        >
                            <component :is="restoreModeIcon(m.value)" :size="13" aria-hidden="true" />
                            <span>{{ t(m.labelKey) }}</span>
                        </button>
                    </div>

                    <!-- Raster mode: 3-channel switcher (Platform API / Custom API / Manual Upload) -->
                    <div
                        v-if="restoreMode === 'raster'"
                        class="panel-tabs gs-tabs-dense"
                        role="tablist"
                        :aria-label="t('georef.aiChannelLabel')"
                    >
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: aiGenerate.channel.value === 'platform' }"
                            :aria-selected="aiGenerate.channel.value === 'platform'"
                            @click="aiGenerate.setChannel('platform')"
                        >
                            <Sparkles :size="12" aria-hidden="true" />
                            <span>{{ t('georef.aiChannelPlatform') }}</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: aiGenerate.channel.value === 'custom' }"
                            :aria-selected="aiGenerate.channel.value === 'custom'"
                            @click="aiGenerate.setChannel('custom')"
                        >
                            <KeyRound :size="12" aria-hidden="true" />
                            <span>{{ t('georef.aiChannelCustom') }}</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: aiGenerate.channel.value === 'manual' }"
                            :aria-selected="aiGenerate.channel.value === 'manual'"
                            @click="aiGenerate.setChannel('manual')"
                        >
                            <Upload :size="12" aria-hidden="true" />
                            <span>{{ t('georef.aiChannelManual') }}</span>
                        </button>
                    </div>

                    <!-- Manual raster upload or 3D model inputs stay inside this surface -->
                    <template v-if="restoreMode === 'model3d' || aiGenerate.channel.value === 'manual'">
                    <div
                        v-if="restoreMode === 'raster'"
                        class="panel-tabs gs-tabs-dense"
                        role="tablist"
                        :aria-label="t('georef.manualSubModeLabel')"
                    >
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: manualRasterSubMode === 'single' }"
                            :aria-selected="manualRasterSubMode === 'single'"
                            @click="manualRasterSubMode = 'single'"
                        >
                            <span>{{ t('georef.manualSingleTab') }}</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            class="panel-tab"
                            :class="{ active: manualRasterSubMode === 'grid' }"
                            :aria-selected="manualRasterSubMode === 'grid'"
                            @click="manualRasterSubMode = 'grid'"
                        >
                            <span>{{ t('georef.manualGridTab') }}</span>
                        </button>
                    </div>
                    <GeorefGridRestoreBox
                        v-if="restoreMode === 'raster' && manualRasterSubMode === 'grid'"
                        :controller="gridRestore"
                        :blend-mode="blendMode"
                        :disabled="exporting || restoring"
                        @update:blend-mode="setBlendMode"
                    />
                    <template v-else>
                    <!-- Edited image or GLB dropzone with thumbnail preview -->
                    <div class="panel-field">
                        <span>{{ restoreMode === 'raster' ? t('georef.imageFile') : t('georef.modelFile') }}</span>
                        <div
                            class="gs-dropzone"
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
                            <img
                                v-if="editedFile && editedImagePreviewUrl"
                                :src="editedImagePreviewUrl"
                                :alt="editedFile.name"
                                class="gs-drop-thumb"
                            />
                            <span v-else class="gs-drop-icon" aria-hidden="true">
                                <Box v-if="restoreMode === 'model3d'" :size="18" />
                                <FileText v-else-if="editedFile" :size="18" />
                                <ImagePlus v-else :size="18" />
                            </span>
                            <div class="gs-drop-body">
                                <span class="gs-drop-primary">
                                    {{ editedFile ? editedFile.name : restoreMode === 'raster' ? t('georef.dropImage') : t('georef.dropModel') }}
                                </span>
                                <span class="gs-drop-secondary">
                                    {{ editedFile ? formatFileSize(editedFile.size) : t('georef.dropHint') }}
                                </span>
                            </div>
                            <button
                                v-if="editedFile"
                                type="button"
                                class="gs-zone-remove"
                                :aria-label="t('georef.removeFile')"
                                @click.stop="removeImage"
                            >
                                <X :size="13" />
                            </button>
                            <input
                                ref="imageInput"
                                class="hidden-input"
                                type="file"
                                :accept="restoreMode === 'raster' ? 'image/png,image/jpeg,image/webp' : '.glb'"
                                @change="onImageInput"
                                @click.stop
                            />
                        </div>
                    </div>

                    <!-- Sidecar metadata: compact auto-filled bar OR full dropzone -->
                    <div class="panel-field">
                        <span>{{ restoreMode === 'raster' ? t('georef.sidecarFile') : t('georef.sidecarFileRequired') }}</span>

                        <div v-if="sidecarAutoFilled && sidecarFile" class="gs-auto-sidecar" :title="sidecarAutoHint">
                            <CheckCircle2 :size="15" aria-hidden="true" />
                            <div class="gs-auto-sidecar-body">
                                <span class="gs-auto-sidecar-title">{{ sidecarAutoReadyTitle }}</span>
                                <span class="gs-auto-sidecar-name code-font">{{ sidecarFile.name }}</span>
                            </div>
                            <button
                                type="button"
                                class="gs-mini-btn"
                                @click="openSidecarPicker"
                            >
                                <RefreshCw :size="11" aria-hidden="true" />
                                <span>{{ t('georef.replaceFile') }}</span>
                            </button>
                            <button
                                type="button"
                                class="gs-zone-remove"
                                :aria-label="t('georef.removeFile')"
                                @click="removeSidecar"
                            >
                                <X :size="13" />
                            </button>
                        </div>

                        <div
                            v-else
                            class="gs-dropzone gs-dropzone-compact"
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
                            <span class="gs-drop-icon" aria-hidden="true">
                                <FileText :size="16" />
                            </span>
                            <div class="gs-drop-body">
                                <span class="gs-drop-primary">{{ sidecarFile ? sidecarFile.name : t('georef.dropSidecar') }}</span>
                                <span class="gs-drop-secondary">{{ sidecarFile ? formatFileSize(sidecarFile.size) : t('georef.dropHint') }}</span>
                            </div>
                            <button
                                v-if="sidecarFile"
                                type="button"
                                class="gs-zone-remove"
                                :aria-label="t('georef.removeFile')"
                                @click.stop="removeSidecar"
                            >
                                <X :size="13" />
                            </button>
                        </div>
                    </div>

                    <!-- 3D anchoring options -->
                    <div v-if="restoreMode === 'model3d'" class="gs-3d-options">
                        <label class="panel-field">
                            <span>{{ t('georef.scaleMode') }}</span>
                            <ThemedSelect
                                :model-value="scaleMode"
                                :options="scaleModeOptions"
                                @update:model-value="onScaleModeChange"
                            />
                        </label>
                        <div class="panel-grid">
                            <label class="panel-field">
                                <span>{{ t('georef.altitude') }}</span>
                                <input v-model.number="altitudeM" class="panel-input" type="number" step="0.1" />
                            </label>
                            <label class="panel-field">
                                <span>{{ t('georef.heading') }}</span>
                                <input v-model.number="headingDeg" class="panel-input" type="number" step="1" />
                            </label>
                        </div>
                    </div>

                    <AccordionCard
                        v-if="restoreMode === 'raster'"
                        :title="t('georef.sectionPlatforms')"
                        :default-open="false"
                        variant="soft"
                    >
                        <p class="gs-inline-hint">{{ t('georef.platformHint') }}</p>
                        <div class="gs-platform-list">
                            <span class="gs-platform-chip is-recommended">
                                <span class="gs-platform-badge">{{ t('georef.platformRecommended') }}</span>
                                GPT-image (ChatGPT)
                            </span>
                            <span class="gs-platform-chip">Gemini Nano Banana</span>
                            <span class="gs-platform-chip">{{ t('panelUx.georefPlatformQwen') }}</span>
                            <span class="gs-platform-chip">{{ t('panelUx.georefPlatformDoubao') }}</span>
                            <span class="gs-platform-chip">{{ t('panelUx.georefPlatformHunyuan') }}</span>
                        </div>
                    </AccordionCard>
                    </template>
                    </template>

                    <div v-if="fileError" class="panel-error">
                        <TriangleAlert :size="13" aria-hidden="true" />
                        <span>{{ fileError }}</span>
                    </div>
                    <p v-if="restoreSummary" class="gs-inline-hint is-ok">{{ restoreSummary }}</p>
                    <p v-if="aspectWarning" class="gs-inline-hint is-warn">
                        <TriangleAlert :size="12" aria-hidden="true" />
                        <span>{{ t('georef.aspectWarn') }}</span>
                    </p>
                    <p v-if="downscaledWarning" class="gs-inline-hint is-warn">
                        <TriangleAlert :size="12" aria-hidden="true" />
                        <span>{{ t('georef.restoreDownscaledWarn') }}</span>
                    </p>
                    <p v-if="alphaPreserved" class="gs-inline-hint is-ok">
                        <CheckCircle2 :size="12" aria-hidden="true" />
                        <span>{{ t('georef.restoreAlphaPreserved') }}</span>
                    </p>
                </section>

                <!-- Always-mounted hidden sidecar input shared by AI workbench & manual upload -->
                <input
                    ref="sidecarInput"
                    class="hidden-input"
                    type="file"
                    accept=".json,application/json,.zip,application/zip"
                    @change="onSidecarInput"
                    @click.stop
                />

                <!-- Platform / Custom AI Image Generation Workbench -->
                <GeorefAiGenerateWorkbench
                    v-if="restoreMode === 'raster' && aiGenerate.channel.value !== 'manual'"
                    :controller="aiGenerate"
                    :sidecar-file="sidecarFile"
                    :sidecar-auto-filled="sidecarAutoFilled"
                    :sidecar-auto-ready-title="sidecarAutoReadyTitle"
                    :sidecar-dragging="sidecarDragging"
                    :preset-label="t(activePromptPreset.labelKey)"
                    :disabled="exporting || restoring"
                    @go-step1="jumpToStep(1)"
                    @go-step2="jumpToStep(2)"
                    @switch-channel="aiGenerate.setChannel"
                    @open-sidecar-picker="openSidecarPicker"
                    @remove-sidecar="removeSidecar"
                    @sidecar-drag-over="onDragOver($event, 'sidecar')"
                    @sidecar-drag-leave="onDragLeave($event, 'sidecar')"
                    @sidecar-drop="onSidecarDrop"
                />

                <!-- Staged GeoTIFF ready card -->
                <section
                    v-if="restoreMode === 'raster' && lastRestoredRaster"
                    class="gs-result-card"
                >
                    <div class="gs-result-head">
                        <HardDrive :size="15" aria-hidden="true" />
                        <span class="gs-result-name">{{ lastRestoredRaster.filename }}</span>
                    </div>
                    <div class="gs-result-meta code-font">
                        <span>{{ lastRestoredRaster.width }}×{{ lastRestoredRaster.height }}</span>
                        <span>{{ formatFileSize(lastRestoredRaster.sizeBytes) }}</span>
                        <span>{{ t('georef.stagedReadyMeta') }}</span>
                    </div>
                    <button
                        type="button"
                        class="panel-btn panel-btn-primary gs-full-btn"
                        @click="continueToVectorize"
                    >
                        <Shapes :size="14" aria-hidden="true" />
                        <span>{{ t('georef.continueVectorize') }}</span>
                        <ArrowRight :size="14" aria-hidden="true" />
                    </button>
                    <div class="gs-staged-sub">
                        <button
                            type="button"
                            class="panel-btn panel-btn-ghost gs-btn-compact"
                            :disabled="downloadingStaged"
                            @click="downloadStagedRaster"
                        >
                            <Loader2 v-if="downloadingStaged" class="spin" :size="13" aria-hidden="true" />
                            <Download v-else :size="13" aria-hidden="true" />
                            <span>{{ t('georef.downloadStagedBtn') }}</span>
                        </button>
                        <button
                            type="button"
                            class="panel-btn panel-btn-ghost gs-btn-compact"
                            :disabled="loadingStaged"
                            @click="loadStagedRasterToMap"
                        >
                            <Loader2 v-if="loadingStaged" class="spin" :size="13" aria-hidden="true" />
                            <Layers v-else :size="13" aria-hidden="true" />
                            <span>{{ t('georef.loadStagedBtn') }}</span>
                        </button>
                    </div>
                </section>
            </section>

            <!-- Step 4: Raster-to-vector workbench (uses shared footer CTA) -->
            <section
                v-show="studioMode === 'manual' && activeStep === 4"
                id="georef-step-4"
                role="tabpanel"
                aria-labelledby="georef-tab-4"
                class="gs-pane"
            >
                <p class="gs-step4-hint">{{ t('georef.step4Hint') }}</p>
                <GeorefVectorizeWorkbench
                    :controller="vectorize"
                    :disabled="exporting"
                    :hide-action-bar="true"
                    :available-staged-raster="availableStep3StagedRaster"
                    @use-staged="reuseStep3StagedRaster"
                    @clear-staged="onDismissStagedRaster"
                />
            </section>
        </div>

        <!-- Sticky bottom action dock -->
        <footer v-if="studioMode === 'auto'" class="gs-foot">
            <div class="gs-foot-status" :class="{ busy: pipeline.running.value }">
                <Loader2 v-if="pipeline.running.value" class="spin" :size="12" aria-hidden="true" />
                <span class="gs-foot-status-text">{{ pipeline.statusText.value }}</span>
            </div>
            <div class="gs-foot-actions">
                <button
                    v-if="pipeline.running.value"
                    type="button"
                    class="panel-btn gs-nav-btn"
                    :disabled="pipeline.cancelling.value"
                    @click="pipeline.cancelPipeline()"
                >
                    <XCircle :size="14" aria-hidden="true" />
                    <span>{{ t('georef.pipelineCancelBtn') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn panel-btn-primary gs-primary-cta"
                    :disabled="pipeline.running.value || !pipeline.canStart.value"
                    @click="pipeline.startPipeline()"
                >
                    <Loader2 v-if="pipeline.running.value" class="spin" :size="14" aria-hidden="true" />
                    <RefreshCw v-else-if="pipeline.snapshot.value?.state === 'completed'" :size="14" aria-hidden="true" />
                    <Sparkles v-else :size="14" aria-hidden="true" />
                    <span class="gs-cta-text">
                        {{
                            pipeline.running.value
                                ? t('georef.pipelineRunningBtn')
                                : pipeline.snapshot.value?.state === 'completed'
                                    ? t('georef.pipelineRerunBtn')
                                    : t('georef.pipelineStartBtn')
                        }}
                    </span>
                </button>
            </div>
        </footer>
        <footer v-else class="gs-foot">
            <div class="gs-foot-status" :class="{ busy: isFooterBusy }">
                <Loader2 v-if="isFooterBusy" class="spin" :size="12" aria-hidden="true" />
                <span class="gs-foot-status-text">{{ footerStatusText }}</span>
            </div>
            <div class="gs-foot-actions">
                <button
                    type="button"
                    class="panel-btn gs-nav-btn"
                    :disabled="activeStep === 1"
                    :aria-label="t('georef.prevStep')"
                    @click="prevStep"
                >
                    <ArrowLeft :size="14" aria-hidden="true" />
                    <span>{{ t('georef.prevStep') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn panel-btn-primary gs-primary-cta"
                    :disabled="!canRunFooterPrimary"
                    @click="handleFooterPrimary"
                >
                    <Loader2 v-if="isFooterBusy" class="spin" :size="14" aria-hidden="true" />
                    <Check v-else-if="activeStep === 2 && promptJustCopied" :size="14" aria-hidden="true" />
                    <Clipboard v-else-if="activeStep === 2" :size="14" aria-hidden="true" />
                    <Sparkles v-else-if="activeStep === 3 && isAiChannelActive" :size="14" aria-hidden="true" />
                    <Upload v-else-if="activeStep === 3" :size="14" aria-hidden="true" />
                    <Shapes v-else-if="activeStep === 4" :size="14" aria-hidden="true" />
                    <Archive v-else-if="(tiffSource.sourceMode.value === 'basemap' && exportFormat === 'zip') || (tiffSource.sourceMode.value === 'localTif' && tiffSource.localTifExportMode.value === 'zip')" :size="14" aria-hidden="true" />
                    <FileText v-else-if="tiffSource.sourceMode.value === 'localTif' && tiffSource.localTifExportMode.value === 'jsonOnly'" :size="14" aria-hidden="true" />
                    <Download v-else :size="14" aria-hidden="true" />
                    <span class="gs-cta-text">{{ footerPrimaryLabel }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn gs-nav-btn"
                    :class="{ 'is-ready': currentStepDone && activeStep < 4 }"
                    :disabled="activeStep === 4"
                    :aria-label="t('georef.nextStep')"
                    @click="nextStep"
                >
                    <span>{{ t('georef.nextStep') }}</span>
                    <ArrowRight :size="14" aria-hidden="true" />
                </button>
            </div>
        </footer>
    </div>
</template>

<script lang="ts" src="./GeorefStudio.ts"></script>

<style scoped>
/* 共享骨架见 assets/tool-panel-theme.css；此处仅承载四步向导面板布局与特有控件 */
.georef-panel {
    height: 100%;
    min-height: 0;
    min-width: 0;
    gap: 10px;
    overflow: hidden;
    container-type: inline-size;
    container-name: georef-panel;
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb), 0.07) 0%,
            rgba(var(--brand-primary-rgb), 0.025) 100%
        ),
        var(--bg-primary);
}

/* ── Fixed header + 4-step wizard bar ── */
.gs-head {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}

.gs-mode-switch {
    padding: 3px;
    border-radius: 10px;
}

.gs-mode-tab {
    min-height: 30px;
    font-weight: 600;
}

.gs-ai-entry-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 0 9px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.28);
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.16s ease, border-color 0.16s ease;
}

.gs-ai-entry-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.18);
    border-color: rgba(var(--brand-primary-rgb), 0.45);
}

.gs-ai-entry-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.gs-shared-source {
    margin-bottom: 10px;
}

/* ── Auto mode: 3-step guided readiness strip ── */
.gs-auto-guide {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 5px;
    padding: 3px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.gs-auto-step {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    min-height: 28px;
    padding: 3px 6px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.gs-auto-step:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.gs-auto-step:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.gs-auto-step.is-active,
.gs-auto-step.is-running {
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-weight: 700;
    box-shadow: 0 1px 3px rgba(var(--brand-primary-dark-rgb), 0.16);
}

.gs-auto-step.is-warn {
    background: var(--warning-bg);
    color: var(--warning-dark);
    font-weight: 700;
}

.gs-auto-step.is-done {
    color: var(--brand-primary-dark);
}

.gs-auto-step-num {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 17px;
    height: 17px;
    border-radius: 50%;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.gs-auto-step.is-active .gs-auto-step-num,
.gs-auto-step.is-running .gs-auto-step-num {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.gs-auto-step.is-done .gs-auto-step-num {
    background: rgba(var(--brand-primary-rgb), 0.16);
    color: var(--brand-primary-dark);
}

.gs-auto-step.is-warn .gs-auto-step-num {
    background: var(--warning-border);
    color: var(--warning-dark);
}

.gs-auto-step-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ── Auto mode: locked param summary & Step 1 hierarchy ── */
.gs-auto-summary-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    padding: 7px 10px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.gs-auto-summary-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-source-auto.is-attention {
    box-shadow:
        0 0 0 1.5px rgba(var(--brand-primary-rgb), 0.35),
        var(--shadow-float);
}

.gs-auto-card-title-wrap {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
}

.gs-auto-card-num {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.gs-auto-card-num.is-active {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.gs-auto-card-num.is-done {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.gs-auto-card-title {
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 700;
}

.gs-state-pill {
    flex: none;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 700;
}

.gs-state-pill.is-required {
    background: var(--warning-bg);
    color: var(--warning-dark);
    box-shadow: inset 0 0 0 1px var(--warning-border);
}

.gs-state-pill.is-ready {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.gs-tabs-compact {
    padding: 2px;
}

.gs-tabs-compact .panel-tab {
    padding: 4px 6px;
    font-size: 11px;
}

.gs-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.gs-field-tag {
    padding: 0 6px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 700;
}

.gs-field-tag.is-required {
    background: var(--warning-bg);
    color: var(--warning-dark);
}

.gs-field-tag.is-ready {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.gs-field-tag.is-muted {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-weight: 600;
}

.gs-metric-inline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    padding: 5px 8px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.gs-metric-inline.is-warn {
    background: var(--warning-bg);
    color: var(--warning-dark);
}

.gs-basemap-secondary {
    padding-top: 6px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

/* Auto mode: highlight primary box-pick action, tone down secondary file/TOC pickers */
.gs-source-auto.is-attention :deep(.pick-btn) {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    font-weight: 700;
}

.gs-source-auto.is-attention :deep(.pick-btn:hover:not(:disabled)) {
    filter: brightness(1.06);
    color: var(--text-on-brand);
}

.gs-source-auto :deep(.extent-dropzone) {
    flex-direction: row;
    justify-content: center;
    gap: 6px;
    padding: 5px 8px;
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.03);
    color: var(--text-secondary);
    font-size: 10.5px;
}

.gs-source-auto :deep(.extent-dropzone:hover) {
    border-color: rgba(var(--brand-primary-rgb), 0.45);
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--brand-primary-dark);
}

.gs-source-auto :deep(.extent-dropzone-sub) {
    display: none;
}

.gs-source-auto :deep(.toc-btn) {
    height: 27px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    color: var(--text-secondary);
    font-size: 10.5px;
}

.gs-source-auto :deep(.toc-btn:hover:not(:disabled)) {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.gs-stepper {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    border-radius: 11px;
    background: rgba(var(--brand-primary-rgb), 0.085);
}

.gs-step-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    min-height: 32px;
    padding: 4px 5px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
}

.gs-step-tab:hover {
    color: var(--brand-primary-dark);
}

.gs-step-tab:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.gs-step-tab.active {
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-weight: 700;
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.18);
}

.gs-step-num {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.gs-step-tab.active .gs-step-num {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.gs-step-tab.done .gs-step-num {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.gs-step-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ── Context pills bar ── */
.gs-context-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.gs-context-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    border: 0;
    border-radius: 999px;
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.gs-context-pill.is-info {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--text-primary);
}

.gs-context-pill.is-ok {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.gs-context-pill:hover {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--brand-primary-dark);
}

/* ── Single scroll body ── */
.gs-body {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    padding: 2px 2px 8px 0;
}

.gs-pane {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
}

.gs-surface {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 14px;
    min-width: 0;
}

.gs-surface > * {
    min-width: 0;
}

.gs-surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.gs-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.gs-head-tools {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
}

.gs-badge-pill {
    max-width: 140px;
    padding: 1px 8px;
    overflow: hidden;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-badge-pill.is-brand {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.gs-tabs-dense .panel-tab {
    padding: 5px 4px;
    font-size: 11px;
    white-space: nowrap;
}

/* Override ExtentPicker inside this surface to match BuildingFetchPanel */
.gs-surface :deep(.extent-btn) {
    height: 30px;
    padding: 0 10px;
    border: none;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-accent-dark);
    font-size: 12px;
    transition: background-color 0.18s ease, color 0.18s ease;
}

.gs-surface :deep(.extent-btn:hover:not(:disabled)) {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--brand-accent-dark);
}

.gs-surface :deep(.view-btn) {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
}

.gs-surface :deep(.view-btn:hover:not(:disabled)) {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    color: var(--text-primary);
}

.gs-surface :deep(.clear-btn) {
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger-dark);
}

.gs-surface :deep(.hint-picking) {
    color: var(--danger-dark);
}

.gs-surface :deep(.hint-success) {
    color: var(--brand-accent-dark);
    font-size: 11px;
}

/* ── Metric chips & info strips ── */
.gs-metric-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    padding: 7px 9px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.065);
    color: var(--brand-primary-dark);
    font-size: 11px;
}

.gs-metric-bar.is-loading {
    gap: 6px;
}

.gs-metric-chip {
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 10px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.gs-metric-chip.is-warn {
    background: rgba(var(--color-warning-rgb, 217, 119, 6), 0.16);
    color: var(--color-warning-dark, #b45309);
    border: 1px solid rgba(var(--color-warning-rgb, 217, 119, 6), 0.38);
}

.gs-zoom-guard {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 10px;
    border-radius: 10px;
    background: rgba(var(--color-warning-rgb, 217, 119, 6), 0.1);
    border: 1px solid rgba(var(--color-warning-rgb, 217, 119, 6), 0.32);
    color: var(--color-warning-dark, #92400e);
    font-size: 11px;
    line-height: 1.5;
}

.gs-zoom-guard-body {
    display: flex;
    align-items: flex-start;
    gap: 6px;
}

.gs-zoom-guard-body svg {
    flex: none;
    margin-top: 2px;
}

.gs-zoom-guard-btn {
    align-self: flex-start;
    padding: 5px 11px;
    border: 1px solid rgba(var(--color-warning-rgb, 217, 119, 6), 0.42);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--color-warning-dark, #92400e);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, border-color 0.16s ease;
}

.gs-zoom-guard-btn:hover {
    background: rgba(var(--color-warning-rgb, 217, 119, 6), 0.16);
    border-color: rgba(var(--color-warning-rgb, 217, 119, 6), 0.6);
}

@media (pointer: coarse) {
    .gs-zoom-guard-btn {
        min-height: 40px;
        padding: 8px 14px;
    }
}

.gs-info-strip {
    padding: 7px 9px;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.065);
    color: var(--brand-primary-dark);
    font-size: 11px;
    line-height: 1.5;
    word-break: break-word;
}

.gs-notice-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 11px;
    border-radius: 12px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    font-size: 11px;
    color: var(--text-secondary);
}

.gs-notice-text {
    min-width: 0;
    line-height: 1.45;
}

.gs-link-btn {
    flex: none;
    padding: 3px 9px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.16s ease;
}

.gs-link-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.2);
}

.gs-inline-hint {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    margin: 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
    word-break: break-word;
}

.gs-inline-hint.is-warn {
    color: var(--brand-gold-dark, var(--warning-dark));
}

.gs-inline-hint.is-ok {
    color: var(--brand-primary-dark);
}

.gs-step4-hint {
    margin: 0 2px;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
}

/* ── Aspect ratio cards with mini frame preview ── */
.gs-ratio-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
}

.gs-ratio-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: 58px;
    padding: 7px 6px;
    border: 0;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    color: var(--text-secondary);
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
}

.gs-ratio-card:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.gs-ratio-card:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.gs-ratio-card.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.gs-ratio-preview {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 20px;
}

.gs-ratio-rect {
    border-radius: 2px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    box-shadow: inset 0 0 0 1.5px currentColor;
}

.gs-ratio-rect.is-free {
    background: transparent;
    border: 1.5px dashed currentColor;
    box-shadow: none;
}

.gs-ratio-card.active .gs-ratio-rect {
    background: rgba(var(--brand-primary-rgb), 0.24);
}

.gs-ratio-badge {
    font-size: 11px;
    font-weight: 700;
    line-height: 1.2;
}

.gs-ratio-sub {
    font-size: 10px;
    line-height: 1.2;
    opacity: 0.85;
}

/* ── Format cards inside AccordionCard ── */
.gs-format-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.gs-format-card {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 9px;
    border: 0;
    border-radius: 9px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    transition: background-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
}

.gs-format-card:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.gs-format-card.active {
    background: rgba(var(--brand-primary-rgb), 0.11);
    color: var(--brand-primary-dark);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.gs-format-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.gs-format-title {
    font-size: 11px;
    font-weight: 700;
    color: var(--text-primary);
}

.gs-format-sub {
    font-size: 10px;
    line-height: 1.3;
    color: var(--text-secondary);
}

/* ── Dropzones & thumbnails ── */
.gs-dropzone {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 60px;
    padding: 10px 12px;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.42);
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.04);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.18s ease, border-color 0.18s ease;
}

.gs-dropzone-compact {
    min-height: 46px;
    padding: 8px 10px;
}

.gs-dropzone:hover,
.gs-dropzone.active {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.gs-dropzone.filled {
    border-style: solid;
    border-color: rgba(var(--brand-primary-rgb), 0.25);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
}

.gs-drop-icon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.gs-drop-thumb {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 8px;
    object-fit: cover;
    box-shadow: 0 1px 4px rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
}

.gs-drop-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.gs-drop-primary {
    overflow: hidden;
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-drop-secondary {
    font-size: 11px;
    color: var(--text-secondary);
}

.gs-zone-remove {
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

.gs-zone-remove:hover {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.gs-auto-sidecar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.09);
    color: var(--brand-primary-dark);
}

.gs-auto-sidecar-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.gs-auto-sidecar-title {
    font-size: 11px;
    font-weight: 700;
}

.gs-auto-sidecar-name {
    overflow: hidden;
    color: var(--text-secondary);
    font-size: 10px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-3d-options {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

/* ── Prompt presets & legend ── */
.gs-preset-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.gs-preset-tile {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 6px 9px;
    border: 0;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.gs-preset-tile:hover {
    background: rgba(var(--brand-primary-rgb), 0.09);
    color: var(--brand-primary-dark);
}

.gs-preset-tile:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.gs-preset-tile.active {
    background: rgba(var(--brand-primary-rgb), 0.13);
    color: var(--brand-primary-dark);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.gs-preset-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-color-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
}

.gs-preset-hint {
    margin: 0;
    padding: 7px 9px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
}

.gs-legend-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 10px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.038);
}

.gs-legend-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
}

.gs-legend-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
}

.gs-legend-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
}

.gs-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: 11px;
    color: var(--text-primary);
}

.gs-legend-swatch {
    flex: none;
    width: 11px;
    height: 11px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
}

.gs-legend-hex {
    margin-left: auto;
    font-size: 10px;
    color: var(--text-secondary);
}

.gs-sample-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.gs-sample-chip {
    width: 18px;
    height: 14px;
    border-radius: 4px;
    box-shadow: inset 0 0 0 1.5px var(--text-primary);
}

.gs-prompt-pre {
    margin: 0;
    padding: 10px;
    max-height: 140px;
    overflow: auto;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
}

.gs-prompt-pre.expanded {
    max-height: 460px;
}

.gs-mini-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 26px;
    padding: 3px 8px;
    border: 0;
    border-radius: 7px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.gs-mini-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.11);
    color: var(--text-primary);
}

.gs-mini-btn.is-brand {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.gs-mini-btn.is-brand:hover {
    background: rgba(var(--brand-primary-rgb), 0.2);
}

/* ── AI platforms inside AccordionCard ── */
.gs-platform-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.gs-platform-chip {
    padding: 4px 9px;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-size: 11px;
    font-weight: 500;
}

.gs-platform-chip.is-recommended {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-weight: 600;
}

.gs-platform-badge {
    padding: 1px 5px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
    color: var(--text-on-brand);
    font-size: 10px;
    font-weight: 700;
}

/* ── Result ready cards ── */
.gs-result-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border-radius: 14px;
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.gs-result-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--brand-primary-dark);
    font-size: 12.5px;
    font-weight: 700;
}

.gs-result-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-result-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 10.5px;
    color: var(--text-secondary);
}

.gs-chip-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.gs-staged-sub {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.gs-btn-compact {
    min-height: 30px;
    padding: 0 10px;
    font-size: 11px;
}

.gs-full-btn {
    width: 100%;
    min-height: 36px;
}

/* ── Sticky bottom action dock ── */
.gs-foot {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding-top: 9px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    background: var(--bg-primary);
}

.gs-foot-status {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--text-secondary);
    font-size: 11px;
}

.gs-foot-status.busy {
    color: var(--brand-primary-dark);
}

.gs-foot-status-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.gs-foot-actions {
    display: flex;
    align-items: center;
    gap: 6px;
}

.gs-nav-btn {
    flex: none;
    min-height: 36px;
    padding: 0 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--text-secondary);
    font-size: 11.5px;
    font-weight: 600;
}

.gs-nav-btn:hover:not(:disabled) {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    color: var(--text-primary);
}

.gs-nav-btn.is-ready {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.gs-primary-cta {
    flex: 1;
    min-width: 0;
    min-height: 36px;
    padding: 0 10px;
    font-weight: 700;
}

.gs-cta-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.code-font {
    font-family: var(--font-mono);
}

.hidden-input {
    display: none;
}

.spin {
    animation: georef-spin 1s linear infinite;
}

@keyframes georef-spin {
    to { transform: rotate(360deg); }
}

@container georef-panel (min-width: 460px) {
    .gs-preset-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
    }
}

@container georef-panel (max-width: 340px) {
    .gs-format-grid {
        grid-template-columns: 1fr;
    }

    .gs-nav-btn span {
        display: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .spin { animation: none; }
}

@media (pointer: coarse) {
    .gs-step-tab,
    .gs-mode-tab,
    .gs-ai-entry-btn,
    .gs-auto-step,
    .gs-context-pill,
    .gs-ratio-card,
    .gs-format-card,
    .gs-preset-tile,
    .gs-mini-btn,
    .gs-link-btn,
    .gs-nav-btn,
    .gs-primary-cta,
    .gs-btn-compact,
    .gs-full-btn {
        min-height: 40px;
    }

    .gs-zone-remove {
        min-width: 40px;
        min-height: 40px;
    }

    .gs-dropzone {
        min-height: 64px;
    }
}
</style>
