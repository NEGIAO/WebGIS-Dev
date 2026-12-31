<template>
    <div class="oc-wb">
        <!-- 第 2 步：选择 AI 任务（必选，按「地物提取」与「影像增强」双组分层） -->
        <section id="georef-auto-step-2" class="panel-surface oc-card">
            <div class="oc-step-head">
                <div class="oc-step-title-wrap">
                    <span class="oc-step-badge is-done" aria-hidden="true">2</span>
                    <span class="oc-step-title">{{ t('georef.pipelineStep2Title') }}</span>
                </div>
                <span class="oc-state-pill is-ready">{{ t(activePreset.labelKey) }}</span>
            </div>

            <!-- 组 A：地物提取（默认自动矢量化） -->
            <div class="oc-task-group">
                <div class="oc-group-label">
                    <Shapes :size="11" aria-hidden="true" />
                    <span>{{ t('georef.pipelineGroupExtract') }}</span>
                </div>
                <div class="oc-preset-grid" role="radiogroup" :aria-label="t('georef.pipelineGroupExtract')">
                    <button
                        v-for="preset in extractPresets"
                        :key="preset.id"
                        type="button"
                        role="radio"
                        class="oc-preset-tile"
                        :class="{ active: activePromptPresetId === preset.id }"
                        :aria-checked="activePromptPresetId === preset.id"
                        :title="t(preset.hintKey)"
                        :disabled="isLocked"
                        @click="onSelectPreset(preset.id)"
                    >
                        <component :is="preset.icon" :size="13" :stroke-width="2" aria-hidden="true" />
                        <span class="oc-preset-name">{{ t(preset.labelKey) }}</span>
                        <span
                            v-if="preset.extractColor"
                            class="oc-color-dot"
                            :style="{ backgroundColor: preset.extractColor.hex }"
                            aria-hidden="true"
                        ></span>
                    </button>
                </div>
            </div>

            <!-- 组 B：影像增强（默认输出高精 GeoTIFF） -->
            <div class="oc-task-group">
                <div class="oc-group-label">
                    <Sparkles :size="11" aria-hidden="true" />
                    <span>{{ t('georef.pipelineGroupEnhance') }}</span>
                </div>
                <div class="oc-preset-grid oc-preset-grid-3" role="radiogroup" :aria-label="t('georef.pipelineGroupEnhance')">
                    <button
                        v-for="preset in enhancePresets"
                        :key="preset.id"
                        type="button"
                        role="radio"
                        class="oc-preset-tile"
                        :class="{ active: activePromptPresetId === preset.id }"
                        :aria-checked="activePromptPresetId === preset.id"
                        :title="t(preset.hintKey)"
                        :disabled="isLocked"
                        @click="onSelectPreset(preset.id)"
                    >
                        <component :is="preset.icon" :size="13" :stroke-width="2" aria-hidden="true" />
                        <span class="oc-preset-name">{{ t(preset.labelKey) }}</span>
                    </button>
                </div>
            </div>

            <!-- 大范围分幅网格控制 -->
            <div v-if="exportState" class="oc-task-group">
                <div class="oc-group-label">
                    <Layers :size="11" aria-hidden="true" />
                    <span>{{ t('georef.gridPresetLabel') }}</span>
                </div>
                <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.gridPresetLabel')">
                    <button
                        v-for="gp in gridPresets"
                        :key="gp.id"
                        type="button"
                        role="radio"
                        class="panel-tab"
                        :class="{ active: activeGridPresetId === gp.id }"
                        :aria-checked="activeGridPresetId === gp.id"
                        :disabled="isLocked"
                        @click="exportState.setGridPreset(gp.cols, gp.rows)"
                    >
                        {{ t(gp.labelKey) }}
                    </button>
                </div>
                <p v-if="gridQuotaSummary" class="oc-quiet-note oc-grid-summary code-font">{{ gridQuotaSummary }}</p>
            </div>

            <!-- 简洁结果预期条 + 轻量化自动矢量开关 -->
            <div class="oc-outcome-bar">
                <p class="oc-outcome-desc">{{ t(activePreset.hintKey) }}</p>
                <label class="oc-vec-switch" :class="{ active: pipeline.autoVectorize.value }">
                    <input
                        v-model="pipeline.autoVectorize.value"
                        type="checkbox"
                        :disabled="isLocked"
                    />
                    <Shapes :size="11" aria-hidden="true" />
                    <span>{{ t('georef.pipelineAutoVectorize') }}</span>
                    <span v-if="pipeline.autoVectorize.value" class="oc-vec-strategy">
                        {{ t(pipeline.vectorStrategyLabelKey.value) }}
                    </span>
                </label>
            </div>
        </section>

        <!-- 第 3 步：生图引擎（平台已就绪时弱化为单行状态条；未配置或自定义时明确标示必填项） -->
        <section
            id="georef-auto-step-3"
            class="panel-surface oc-card"
            :class="{
                'oc-engine-compact': pipeline.engineMode.value === 'platform' && isPlatformReady,
                'is-attention': !pipeline.hasValidEngine.value,
            }"
        >
            <!-- 形态 A：平台 API 已就绪 → 极简弱化单行条 -->
            <template v-if="pipeline.engineMode.value === 'platform' && isPlatformReady">
                <div class="oc-ready-row">
                    <div class="oc-ready-left">
                        <span class="oc-step-badge is-done" aria-hidden="true">
                            <Check :size="11" />
                        </span>
                        <div class="oc-ready-copy">
                            <span class="oc-ready-title">{{ t('georef.pipelineEnginePlatformCompact') }}</span>
                            <span
                                class="oc-ready-meta"
                                :title="aiGenerate.platformConfig.value.model || ''"
                            >
                                {{ t('georef.aiPlatformQuotaChip', { cost: aiGenerate.platformConfig.value.quota_cost ?? 10 }) }}
                                <template v-if="aiGenerate.platformConfig.value.model">
                                    · <span class="code-font">{{ aiGenerate.platformConfig.value.model }}</span>
                                </template>
                            </span>
                        </div>
                    </div>
                    <div class="oc-ready-actions">
                        <button
                            type="button"
                            class="oc-icon-btn"
                            :aria-label="t('georef.aiRefresh')"
                            :title="t('georef.aiRefresh')"
                            :disabled="aiGenerate.loadingPlatformConfig.value"
                            @click="aiGenerate.loadPlatformConfig()"
                        >
                            <Loader2 v-if="aiGenerate.loadingPlatformConfig.value" class="spin" :size="12" aria-hidden="true" />
                            <RefreshCw v-else :size="12" aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            class="oc-switch-pill"
                            :disabled="isLocked"
                            @click="pipeline.setEngineMode('custom')"
                        >
                            <KeyRound :size="11" aria-hidden="true" />
                            <span>{{ t('georef.pipelineUseCustomApiBtn') }}</span>
                        </button>
                    </div>
                </div>
            </template>

            <!-- 形态 B：平台未配置 → 提升层级提示出路 -->
            <template v-else-if="pipeline.engineMode.value === 'platform'">
                <div class="oc-step-head">
                    <div class="oc-step-title-wrap">
                        <span class="oc-step-badge is-warn" aria-hidden="true">3</span>
                        <span class="oc-step-title">{{ t('georef.pipelineEngineTitle') }}</span>
                    </div>
                    <span class="oc-state-pill is-required">{{ t('georef.badgeNeedConfig') }}</span>
                </div>
                <div class="oc-unconfigured-box">
                    <div class="oc-unconfigured-head">
                        <AlertCircle :size="14" aria-hidden="true" />
                        <span>{{ t('georef.aiPlatformMissing') }}</span>
                    </div>
                    <div class="oc-unconfigured-actions">
                        <button
                            type="button"
                            class="panel-btn panel-btn-primary oc-compact-cta"
                            :disabled="isLocked"
                            @click="pipeline.setEngineMode('custom')"
                        >
                            <KeyRound :size="12" aria-hidden="true" />
                            <span>{{ t('georef.pipelineConfigCustomBtn') }}</span>
                        </button>
                        <button
                            type="button"
                            class="oc-mini-btn"
                            @click="onSwitchManual"
                        >
                            <Upload :size="11" aria-hidden="true" />
                            <span>{{ t('georef.modeManualTab') }}</span>
                        </button>
                        <button
                            type="button"
                            class="oc-icon-btn"
                            :aria-label="t('georef.aiRefresh')"
                            :title="t('georef.aiRefresh')"
                            :disabled="aiGenerate.loadingPlatformConfig.value"
                            @click="aiGenerate.loadPlatformConfig()"
                        >
                            <Loader2 v-if="aiGenerate.loadingPlatformConfig.value" class="spin" :size="12" aria-hidden="true" />
                            <RefreshCw v-else :size="12" aria-hidden="true" />
                        </button>
                    </div>
                </div>
            </template>

            <!-- 形态 C：自定义 API → 严格区分「必填」与「选填」 -->
            <template v-else>
                <div class="oc-step-head">
                    <div class="oc-step-title-wrap">
                        <span
                            class="oc-step-badge"
                            :class="pipeline.hasValidEngine.value ? 'is-done' : 'is-warn'"
                            aria-hidden="true"
                        >
                            <Check v-if="pipeline.hasValidEngine.value" :size="11" />
                            <template v-else>3</template>
                        </span>
                        <span class="oc-step-title">{{ t('georef.aiCustomCardTitle') }}</span>
                    </div>
                    <div class="oc-head-right">
                        <span
                            class="oc-state-pill"
                            :class="pipeline.hasValidEngine.value ? 'is-ready' : 'is-required'"
                        >
                            {{ pipeline.hasValidEngine.value ? t('georef.badgeReady') : t('georef.badgeRequired') }}
                        </span>
                        <button
                            type="button"
                            class="oc-switch-pill"
                            :disabled="isLocked"
                            @click="pipeline.setEngineMode('platform')"
                        >
                            <Sparkles :size="11" aria-hidden="true" />
                            <span>{{ t('georef.pipelineBackPlatformBtn') }}</span>
                        </button>
                    </div>
                </div>

                <div class="oc-custom-form">
                    <label class="panel-field">
                        <span class="oc-field-head">
                            <span>{{ t('georef.aiUrlLabel') }}</span>
                            <span class="oc-req-tag">{{ t('georef.badgeRequired') }}</span>
                        </span>
                        <input
                            v-model="aiGenerate.apiUrl.value"
                            class="panel-input code-font"
                            :class="{ 'is-missing': customUrlMissing }"
                            type="text"
                            autocomplete="off"
                            autocorrect="off"
                            autocapitalize="off"
                            spellcheck="false"
                            :placeholder="t('georef.aiUrlPlaceholder')"
                            :disabled="isLocked"
                        />
                    </label>

                    <label class="panel-field">
                        <span class="oc-field-head">
                            <span>{{ t('georef.aiTokenLabel') }}</span>
                            <span class="oc-req-tag">{{ t('georef.badgeRequired') }}</span>
                        </span>
                        <div class="oc-token-wrap">
                            <!-- 避开 type="password"，防密码管理器误将登录密码自动填入 API Token -->
                            <input
                                v-model="aiGenerate.apiToken.value"
                                type="text"
                                class="panel-input code-font oc-token-input"
                                :class="{ 'is-masked': !aiGenerate.tokenRevealed.value, 'is-missing': customTokenMissing }"
                                name="georef-pipeline-custom-token"
                                autocomplete="off"
                                autocorrect="off"
                                autocapitalize="off"
                                spellcheck="false"
                                data-lpignore="true"
                                data-1p-ignore="true"
                                data-bwignore="true"
                                :placeholder="t('georef.aiTokenPlaceholder')"
                                :disabled="isLocked"
                            />
                            <button
                                type="button"
                                class="oc-eye-btn"
                                :aria-label="aiGenerate.tokenRevealed.value ? t('georef.aiHideToken') : t('georef.aiShowToken')"
                                @click="aiGenerate.toggleTokenRevealed()"
                            >
                                <EyeOff v-if="aiGenerate.tokenRevealed.value" :size="14" aria-hidden="true" />
                                <Eye v-else :size="14" aria-hidden="true" />
                            </button>
                        </div>
                    </label>

                    <!-- 常用选填：模型名与本地记住 -->
                    <label class="panel-field">
                        <span class="oc-field-head">
                            <span>{{ t('georef.pipelineModelShort') }}</span>
                            <span class="oc-opt-tag">{{ t('georef.badgeOptional') }}</span>
                        </span>
                        <input
                            v-model="aiGenerate.model.value"
                            class="panel-input code-font"
                            type="text"
                            autocomplete="off"
                            :placeholder="t('georef.aiModelPlaceholder')"
                            :disabled="isLocked"
                        />
                    </label>

                    <div class="oc-custom-foot">
                        <label class="oc-check-inline">
                            <input v-model="aiGenerate.rememberCustomConfig.value" type="checkbox" />
                            <span>{{ t('georef.aiRememberLocal') }}</span>
                        </label>
                        <button
                            type="button"
                            class="oc-mini-btn"
                            :disabled="isLocked"
                            @click="aiGenerate.clearSavedCustomConfig()"
                        >
                            <Trash2 :size="11" aria-hidden="true" />
                            <span>{{ t('georef.aiClearConfig') }}</span>
                        </button>
                    </div>

                    <!-- 低频接口参数：默认折叠弱化 -->
                    <AccordionCard
                        :title="t('georef.pipelineApiAdvancedTitle')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="oc-muted-pill">{{ customProtocolLabel }}</span>
                        </template>
                        <div class="oc-grid-2">
                            <label class="panel-field">
                                <span>{{ t('georef.aiProtocolLabel') }}</span>
                                <ThemedSelect
                                    :model-value="aiGenerate.protocol.value"
                                    :options="aiGenerate.protocolOptions.value"
                                    :aria-label="t('georef.aiProtocolLabel')"
                                    @update:model-value="aiGenerate.onProtocolChange"
                                />
                            </label>
                            <label class="panel-field">
                                <span>{{ t('georef.aiSizeLabel') }}</span>
                                <input
                                    v-model="aiGenerate.size.value"
                                    class="panel-input code-font"
                                    type="text"
                                    placeholder="2048x2048"
                                    :disabled="isLocked"
                                />
                            </label>
                        </div>
                        <label class="panel-field">
                            <span>{{ t('georef.aiExtraBodyLabel') }}</span>
                            <textarea
                                v-model="aiGenerate.extraBodyText.value"
                                class="panel-input code-font oc-textarea-sm"
                                rows="2"
                                placeholder='{"n":"1"}'
                                :disabled="isLocked"
                            ></textarea>
                        </label>
                        <p class="oc-quiet-note">{{ t('georef.pipelineCustomQuotaHint') }}</p>
                    </AccordionCard>
                </div>
            </template>
        </section>

        <!-- 统一可选参数抽屉（弱化收纳所有低频配置，默认折叠） -->
        <AccordionCard
            class="oc-optional-drawer"
            :title="t('georef.pipelineOptionalTitle')"
            :default-open="false"
            variant="soft"
        >
            <template #badge>
                <span class="oc-muted-pill">{{ optionalSummaryBadge }}</span>
            </template>

            <div class="oc-opt-body">
                <!-- 画幅与输出规格 -->
                <template v-if="exportState && !isLocalTifMode">
                    <div class="panel-field">
                        <span>{{ t('georef.aspectRatio') }}</span>
                        <div
                            class="oc-ratio-grid"
                            role="radiogroup"
                            :aria-label="t('georef.aspectRatio')"
                        >
                            <button
                                v-for="preset in exportState.aspectRatioPresets"
                                :key="`opt-${preset.id}`"
                                type="button"
                                role="radio"
                                class="oc-ratio-card"
                                :class="{ active: exportState.aspectRatioId.value === preset.id }"
                                :aria-checked="exportState.aspectRatioId.value === preset.id"
                                :disabled="isLocked"
                                @click="exportState.selectAspectRatio(preset.id)"
                            >
                                <span class="oc-ratio-preview" aria-hidden="true">
                                    <span
                                        class="oc-ratio-rect"
                                        :class="{ 'is-free': preset.id === 'free' }"
                                        :style="aspectRatioPreviewStyle(preset.id)"
                                    ></span>
                                </span>
                                <span class="oc-ratio-badge code-font">
                                    {{ preset.id === 'free' ? t(preset.labelKey) : preset.badge }}
                                </span>
                            </button>
                        </div>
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
                                :key="`opt-tier-${tier.value}`"
                                type="button"
                                role="radio"
                                class="panel-tab"
                                :class="{ active: exportState.maxEdge.value === tier.value }"
                                :aria-checked="exportState.maxEdge.value === tier.value"
                                :disabled="isLocked"
                                @click="exportState.onEdgeChange(tier.value)"
                            >
                                {{ tier.label }}
                            </button>
                        </div>
                    </div>

                    <template v-if="exportState.isTiled?.value">
                        <div class="panel-field">
                            <span>{{ t('georef.gridOverlapLabel') }}</span>
                            <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.gridOverlapLabel')">
                                <button
                                    v-for="ov in overlapPresets"
                                    :key="`ov-${ov.value}`"
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: exportState.overlapRatio.value === ov.value }"
                                    :aria-checked="exportState.overlapRatio.value === ov.value"
                                    :disabled="isLocked"
                                    @click="exportState.setOverlapRatio(ov.value)"
                                >
                                    {{ ov.label }}
                                </button>
                            </div>
                        </div>
                        <div class="panel-field">
                            <span>{{ t('georef.blendModeLabel') }}</span>
                            <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.blendModeLabel')">
                                <button
                                    v-for="bm in blendModes"
                                    :key="`bm-${bm.value}`"
                                    type="button"
                                    role="radio"
                                    class="panel-tab"
                                    :class="{ active: exportState.blendMode.value === bm.value }"
                                    :aria-checked="exportState.blendMode.value === bm.value"
                                    :disabled="isLocked"
                                    @click="exportState.setBlendMode(bm.value)"
                                >
                                    {{ t(bm.labelKey) }}
                                </button>
                            </div>
                        </div>
                    </template>
                </template>

                <div v-else-if="tiffSource && isLocalTifMode" class="panel-field">
                    <span>{{ t('georef.maxEdge') }}</span>
                    <div
                        class="panel-tabs"
                        role="radiogroup"
                        :aria-label="t('georef.maxEdge')"
                    >
                        <button
                            v-for="tier in localTifEdgeTiers"
                            :key="`opt-tif-${tier.value}`"
                            type="button"
                            role="radio"
                            class="panel-tab"
                            :class="{ active: tiffSource.localTifMaxEdge.value === tier.value }"
                            :aria-checked="tiffSource.localTifMaxEdge.value === tier.value"
                            :disabled="isLocked"
                            @click="tiffSource.onMaxEdgeChange(tier.value)"
                        >
                            {{ tier.label }}
                        </button>
                    </div>
                </div>

                <!-- 提示词微调 -->
                <div class="oc-opt-section">
                    <div class="oc-tune-head">
                        <span class="oc-mini-label">{{ t('georef.aiPromptTitle') }}</span>
                        <button
                            v-if="aiGenerate.promptCustomized.value"
                            type="button"
                            class="oc-mini-btn"
                            :disabled="isLocked"
                            @click="aiGenerate.resetPromptFromStep2()"
                        >
                            <RefreshCw :size="11" aria-hidden="true" />
                            <span>{{ t('georef.pipelineResetPrompt') }}</span>
                        </button>
                    </div>
                    <textarea
                        :value="aiGenerate.promptDraft.value"
                        class="panel-input oc-prompt-textarea"
                        rows="3"
                        :placeholder="t('georef.aiPromptPlaceholder')"
                        :disabled="isLocked"
                        @input="onPromptInput"
                    ></textarea>
                </div>

                <!-- 矢量化阈值（仅自动矢量化开启时展示） -->
                <div v-if="pipeline.autoVectorize.value" class="oc-grid-2">
                    <label class="panel-field">
                        <span>{{ t('georef.vectorizeMinArea') }}</span>
                        <input
                            :value="vectorize.minAreaM2.value"
                            class="panel-input code-font"
                            type="number"
                            min="0"
                            step="1"
                            :disabled="isLocked"
                            @input="onMinAreaInput"
                        />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.pipelineToleranceShort') }}</span>
                        <input
                            :value="vectorize.colorTolerance.value"
                            class="panel-input code-font"
                            type="number"
                            min="1"
                            max="200"
                            step="1"
                            :disabled="isLocked"
                            @input="onToleranceInput"
                        />
                    </label>
                </div>

                <!-- 上屏行为与文件名 -->
                <div class="oc-opt-bottom">
                    <label class="oc-check-inline">
                        <input
                            v-model="pipeline.autoLoadToMap.value"
                            type="checkbox"
                            :disabled="isLocked"
                        />
                        <Layers :size="12" aria-hidden="true" />
                        <span>{{ t('georef.pipelineAutoLoadMap') }}</span>
                    </label>

                    <label v-if="exportState" class="panel-field">
                        <span>{{ t('georef.outputName') }}</span>
                        <input
                            :value="exportState.outputName.value"
                            class="panel-input"
                            type="text"
                            :placeholder="t('georef.outputNameHint')"
                            :disabled="isLocked"
                            @input="onOutputNameInput"
                        />
                    </label>
                </div>
            </div>
        </AccordionCard>

        <!-- 弱化的第三方/分步模式入口 -->
        <button
            type="button"
            class="oc-manual-link"
            @click="onSwitchManual"
        >
            <SlidersHorizontal :size="12" aria-hidden="true" />
            <span>{{ t('georef.pipelineSwitchManualHint') }}</span>
            <ArrowRight :size="12" aria-hidden="true" />
        </button>
    </div>
</template>

<script lang="ts" src="./GeorefOneClickWorkbench.ts"></script>

<style scoped>
.oc-wb {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
}

.oc-card {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 12px 14px;
    min-width: 0;
}

.oc-card.oc-engine-compact {
    padding: 9px 12px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    box-shadow: none;
}

.oc-card.is-attention {
    box-shadow:
        0 0 0 1.5px rgba(var(--warning-rgb, 248, 182, 0), 0.55),
        var(--shadow-float);
}

/* ── Unified step header pattern ── */
.oc-step-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.oc-step-title-wrap {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
}

.oc-step-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.oc-step-badge.is-done {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.oc-step-badge.is-warn {
    background: var(--warning-bg);
    color: var(--warning-dark);
    box-shadow: inset 0 0 0 1px var(--warning-border);
}

.oc-step-title {
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.oc-head-right {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
}

.oc-state-pill {
    max-width: 140px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.oc-state-pill.is-ready {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.oc-state-pill.is-required {
    background: var(--warning-bg);
    color: var(--warning-dark);
    box-shadow: inset 0 0 0 1px var(--warning-border);
}

.oc-muted-pill {
    max-width: 155px;
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ── Step 2: Grouped task selector ── */
.oc-task-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.oc-group-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
}

.oc-preset-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.oc-preset-grid-3 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
}

.oc-preset-tile {
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 34px;
    padding: 5px 8px;
    border: 0;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.oc-preset-tile:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.oc-preset-tile:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.oc-preset-tile.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-weight: 700;
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.oc-preset-tile:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.oc-preset-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.oc-color-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
}

.oc-outcome-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 9px;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.055);
}

.oc-outcome-desc {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.45;
}

.oc-vec-switch {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 26px;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-vec-switch input {
    width: 12px;
    height: 12px;
    accent-color: var(--brand-primary);
    cursor: pointer;
}

.oc-vec-switch.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.oc-vec-strategy {
    padding: 1px 5px;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-size: 9.5px;
    font-weight: 700;
}

/* ── Step 3: Compact ready platform strip ── */
.oc-ready-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.oc-ready-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.oc-ready-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.oc-ready-title {
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
    line-height: 1.25;
}

.oc-ready-meta {
    color: var(--text-secondary);
    font-size: 10.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.oc-ready-actions {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.oc-switch-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 26px;
    padding: 2px 8px;
    border: 0;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-switch-pill:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.oc-switch-pill:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.oc-icon-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-icon-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

/* ── Step 3: Unconfigured warning ── */
.oc-unconfigured-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 10px;
    border-radius: 10px;
    background: var(--warning-bg);
    color: var(--warning-dark);
}

.oc-unconfigured-head {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    font-size: 11px;
    line-height: 1.45;
    font-weight: 600;
}

.oc-unconfigured-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
}

.oc-compact-cta {
    min-height: 28px;
    padding: 0 10px;
    font-size: 11px;
    font-weight: 600;
}

/* ── Step 3: Custom API required vs optional fields ── */
.oc-custom-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.oc-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.oc-req-tag {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--warning-bg);
    color: var(--warning-dark);
    font-size: 9.5px;
    font-weight: 700;
}

.oc-opt-tag {
    padding: 0 6px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 9.5px;
    font-weight: 600;
}

.panel-input.is-missing {
    border-color: var(--warning-border);
    background: var(--warning-bg);
}

.panel-input.is-missing:focus {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
}

.oc-token-wrap {
    position: relative;
    display: flex;
    align-items: center;
}

.oc-token-input {
    width: 100%;
    padding-right: 34px;
}

.oc-token-input.is-masked {
    -webkit-text-security: disc;
}

.oc-eye-btn {
    position: absolute;
    right: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-eye-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.oc-custom-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
}

.oc-check-inline {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
    font-size: 11px;
    cursor: pointer;
}

.oc-check-inline input {
    accent-color: var(--brand-primary);
}

.oc-mini-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 26px;
    padding: 3px 8px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-mini-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.oc-mini-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.oc-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.oc-textarea-sm {
    min-height: 48px;
    resize: vertical;
}

.oc-quiet-note {
    margin: 0;
    color: var(--text-secondary);
    font-size: 10.5px;
    line-height: 1.45;
}

/* ── Unified optional settings drawer ── */
.oc-optional-drawer {
    margin-top: 2px;
}

.oc-opt-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.oc-opt-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.oc-tune-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.oc-mini-label {
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.oc-prompt-textarea {
    min-height: 72px;
    resize: vertical;
    line-height: 1.5;
    font-size: 11.5px;
}

.oc-opt-bottom {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.oc-ratio-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 5px;
}

.oc-ratio-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-height: 46px;
    padding: 5px 4px;
    border: 0;
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
}

.oc-ratio-card:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.oc-ratio-card.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.oc-ratio-card:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.oc-ratio-preview {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 18px;
}

.oc-ratio-rect {
    border-radius: 2px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    box-shadow: inset 0 0 0 1.5px currentColor;
}

.oc-ratio-rect.is-free {
    background: transparent;
    border: 1.5px dashed currentColor;
    box-shadow: none;
}

.oc-ratio-card.active .oc-ratio-rect {
    background: rgba(var(--brand-primary-rgb), 0.24);
}

.oc-ratio-badge {
    font-size: 10.5px;
    font-weight: 700;
    line-height: 1.2;
}

/* ── Quiet bottom escape link ── */
.oc-manual-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 28px;
    padding: 4px 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.oc-manual-link:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--brand-primary-dark);
}

.oc-grid-summary { margin: 2px 0 0; color: var(--brand-primary-dark); font-size: 10.5px; font-weight: 600; }

.code-font {
    font-family: var(--font-mono);
}

.spin {
    animation: oc-spin 1s linear infinite;
}

@keyframes oc-spin {
    to { transform: rotate(360deg); }
}

@container georef-panel (min-width: 460px) {
    .oc-preset-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
    }
}

@container georef-panel (max-width: 320px) {
    .oc-preset-grid-3 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@media (prefers-reduced-motion: reduce) {
    .spin {
        animation: none;
    }
}

@media (pointer: coarse) {
    .oc-preset-tile,
    .oc-vec-switch,
    .oc-switch-pill,
    .oc-mini-btn,
    .oc-manual-link,
    .oc-ratio-card,
    .oc-compact-cta,
    .oc-icon-btn,
    .oc-eye-btn {
        min-height: 40px;
    }

    .oc-icon-btn,
    .oc-eye-btn {
        min-width: 40px;
    }
}
</style>
