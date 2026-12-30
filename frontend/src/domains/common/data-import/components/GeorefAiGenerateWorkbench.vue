<template>
    <div class="ai-wb">
        <!-- 1. API 配置（平台 / 自定义） -->
        <section class="panel-surface ai-card">
            <div class="ai-card-head">
                <span class="panel-surface-title">
                    <i class="ai-dot"></i>
                    {{ controller.channel.value === 'platform' ? t('georef.aiPlatformCardTitle') : t('georef.aiCustomCardTitle') }}
                </span>
                <button
                    v-if="controller.channel.value === 'platform'"
                    type="button"
                    class="ai-mini-btn"
                    :disabled="controller.loadingPlatformConfig.value"
                    @click="controller.loadPlatformConfig()"
                >
                    <Loader2 v-if="controller.loadingPlatformConfig.value" class="spin" :size="11" aria-hidden="true" />
                    <RefreshCw v-else :size="11" aria-hidden="true" />
                    <span>{{ t('georef.aiRefresh') }}</span>
                </button>
                <button
                    v-else
                    type="button"
                    class="ai-mini-btn"
                    :disabled="disabled || controller.generating.value"
                    @click="controller.clearSavedCustomConfig()"
                >
                    <Trash2 :size="11" aria-hidden="true" />
                    <span>{{ t('georef.aiClearConfig') }}</span>
                </button>
            </div>

            <!-- 平台 API 状态视图 -->
            <template v-if="controller.channel.value === 'platform'">
                <div
                    class="ai-platform-box"
                    :class="{ 'is-ready': controller.platformConfig.value.is_configured }"
                >
                    <div class="ai-platform-head">
                        <CheckCircle2
                            v-if="controller.platformConfig.value.is_configured"
                            :size="15"
                            aria-hidden="true"
                        />
                        <AlertCircle v-else :size="15" aria-hidden="true" />
                        <span class="ai-platform-title">
                            {{
                                controller.platformConfig.value.is_configured
                                    ? t('georef.aiPlatformReady')
                                    : t('georef.aiPlatformMissing')
                            }}
                        </span>
                    </div>
                    <div v-if="controller.platformConfig.value.is_configured" class="ai-chip-row">
                        <span v-if="controller.platformConfig.value.api_host" class="ai-meta-chip code-font">
                            {{ controller.platformConfig.value.api_host }}
                        </span>
                        <span v-if="controller.platformConfig.value.model" class="ai-meta-chip code-font">
                            {{ controller.platformConfig.value.model }}
                        </span>
                        <span class="ai-meta-chip">
                            {{ platformProtocolLabel }}
                        </span>
                        <span class="ai-meta-chip is-brand">
                            {{ t('georef.aiPlatformQuotaChip', { cost: controller.platformConfig.value.quota_cost ?? 10 }) }}
                        </span>
                    </div>
                    <div v-else class="ai-quick-switches">
                        <button type="button" class="ai-mini-btn is-brand" @click="onSwitchCustom">
                            <KeyRound :size="11" aria-hidden="true" />
                            <span>{{ t('georef.aiChannelCustom') }}</span>
                        </button>
                        <button type="button" class="ai-mini-btn" @click="onSwitchManual">
                            <Upload :size="11" aria-hidden="true" />
                            <span>{{ t('georef.aiChannelManual') }}</span>
                        </button>
                    </div>
                </div>
                <label v-if="controller.platformConfig.value.is_configured" class="panel-field">
                    <span>{{ t('georef.aiSizeLabel') }}</span>
                    <input
                        v-model="controller.size.value"
                        class="panel-input code-font"
                        type="text"
                        placeholder="2048x2048"
                        :disabled="disabled || controller.generating.value"
                    />
                </label>
            </template>

            <!-- 自定义 API 表单视图 -->
            <template v-else>
                <label class="panel-field">
                    <span>{{ t('georef.aiUrlLabel') }}</span>
                    <input
                        v-model="controller.apiUrl.value"
                        class="panel-input code-font"
                        type="text"
                        autocomplete="off"
                        autocorrect="off"
                        autocapitalize="off"
                        spellcheck="false"
                        :placeholder="t('georef.aiUrlPlaceholder')"
                        :disabled="disabled || controller.generating.value"
                    />
                </label>

                <label class="panel-field">
                    <span>{{ t('georef.aiTokenLabel') }}</span>
                    <div class="ai-token-wrap">
                        <!-- 避开 type="password"，防浏览器密码管理器把登录密码误填进 API Token -->
                        <input
                            v-model="controller.apiToken.value"
                            type="text"
                            class="panel-input code-font ai-token-input"
                            :class="{ 'is-masked': !controller.tokenRevealed.value }"
                            name="georef-custom-ai-token"
                            autocomplete="off"
                            autocorrect="off"
                            autocapitalize="off"
                            spellcheck="false"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-bwignore="true"
                            :placeholder="t('georef.aiTokenPlaceholder')"
                            :disabled="disabled || controller.generating.value"
                        />
                        <button
                            type="button"
                            class="ai-eye-btn"
                            :aria-label="controller.tokenRevealed.value ? t('georef.aiHideToken') : t('georef.aiShowToken')"
                            @click="controller.toggleTokenRevealed()"
                        >
                            <EyeOff v-if="controller.tokenRevealed.value" :size="14" aria-hidden="true" />
                            <Eye v-else :size="14" aria-hidden="true" />
                        </button>
                    </div>
                </label>

                <div class="ai-grid-2">
                    <label class="panel-field">
                        <span>{{ t('georef.aiProtocolLabel') }}</span>
                        <ThemedSelect
                            :model-value="controller.protocol.value"
                            :options="controller.protocolOptions.value"
                            :aria-label="t('georef.aiProtocolLabel')"
                            @update:model-value="controller.onProtocolChange"
                        />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.aiModelLabel') }}</span>
                        <input
                            v-model="controller.model.value"
                            class="panel-input code-font"
                            type="text"
                            autocomplete="off"
                            :placeholder="t('georef.aiModelPlaceholder')"
                            :disabled="disabled || controller.generating.value"
                        />
                    </label>
                </div>

                <label class="ai-check-row">
                    <input v-model="controller.rememberCustomConfig.value" type="checkbox" />
                    <span>{{ t('georef.aiRememberLocal') }}</span>
                </label>

                <AccordionCard
                    :title="t('georef.aiAdvancedTitle')"
                    :default-open="false"
                    variant="soft"
                >
                    <label class="panel-field">
                        <span>{{ t('georef.aiSizeLabel') }}</span>
                        <input
                            v-model="controller.size.value"
                            class="panel-input code-font"
                            type="text"
                            placeholder="1024x1024"
                            :disabled="disabled || controller.generating.value"
                        />
                    </label>
                    <label class="panel-field">
                        <span>{{ t('georef.aiExtraBodyLabel') }}</span>
                        <textarea
                            v-model="controller.extraBodyText.value"
                            class="panel-input code-font ai-textarea-sm"
                            rows="2"
                            placeholder='{"quality":"high"}'
                            :disabled="disabled || controller.generating.value"
                        ></textarea>
                    </label>
                    <p class="ai-hint">{{ t('georef.aiProxySafetyHint') }}</p>
                </AccordionCard>
            </template>
        </section>

        <!-- 2. 参照图 -->
        <section class="panel-surface ai-card">
            <div class="ai-card-head">
                <span class="panel-surface-title">
                    <i class="ai-dot"></i>
                    {{ t('georef.aiRefTitle') }}
                </span>
                <div class="ai-head-tools">
                    <button
                        v-if="!controller.isRefAutoFromStep1.value && controller.customRefFile.value"
                        type="button"
                        class="ai-mini-btn"
                        @click="controller.restoreStep1Ref()"
                    >
                        <RefreshCw :size="11" aria-hidden="true" />
                        <span>{{ t('georef.aiRefRestoreStep1') }}</span>
                    </button>
                    <button
                        v-if="controller.activeRefFile.value"
                        type="button"
                        class="ai-mini-btn"
                        @click="controller.openRefPicker()"
                    >
                        <Upload :size="11" aria-hidden="true" />
                        <span>{{ t('georef.replaceFile') }}</span>
                    </button>
                </div>
            </div>

            <div
                v-if="controller.activeRefFile.value"
                class="ai-ref-card"
            >
                <img
                    v-if="controller.refPreviewUrl.value"
                    :src="controller.refPreviewUrl.value"
                    :alt="controller.activeRefFile.value.name"
                    class="ai-ref-thumb"
                />
                <div class="ai-ref-body">
                    <span class="ai-ref-badge">
                        {{ controller.isRefAutoFromStep1.value ? t('georef.aiRefAutoBadge') : t('georef.aiRefCustomBadge') }}
                    </span>
                    <span class="ai-ref-name code-font">{{ controller.activeRefFile.value.name }}</span>
                    <span class="ai-ref-size code-font">{{ controller.formatFileSize(controller.activeRefFile.value.size) }}</span>
                </div>
            </div>
            <div
                v-else
                class="ai-dropzone"
                :class="{ active: controller.refDragging.value }"
                role="button"
                tabindex="0"
                @click="controller.openRefPicker()"
                @keydown.enter="controller.openRefPicker()"
                @keydown.space.prevent="controller.openRefPicker()"
                @dragover.prevent="controller.onRefDragOver"
                @dragleave.prevent="controller.onRefDragLeave"
                @drop.prevent="controller.onRefDrop"
            >
                <span class="ai-drop-icon" aria-hidden="true">
                    <ImagePlus :size="17" />
                </span>
                <div class="ai-drop-copy">
                    <span class="ai-drop-primary">{{ t('georef.aiRefDropPrompt') }}</span>
                    <span class="ai-drop-secondary">{{ t('georef.aiRefDropHint') }}</span>
                </div>
                <button type="button" class="ai-link-btn" @click.stop="onGoStep1">
                    {{ t('georef.backToStep1') }}
                </button>
            </div>

            <input
                :ref="controller.setRefInput"
                class="hidden-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                @change="controller.onRefInput"
                @click.stop
            />
            <p v-if="controller.refError.value" class="panel-error">
                <TriangleAlert :size="13" aria-hidden="true" />
                <span>{{ controller.refError.value }}</span>
            </p>
        </section>

        <!-- 3. 提示词 -->
        <section class="panel-surface ai-card">
            <div class="ai-card-head">
                <span class="panel-surface-title">
                    <i class="ai-dot"></i>
                    {{ t('georef.aiPromptTitle') }}
                </span>
                <div class="ai-head-tools">
                    <span v-if="presetLabel" class="ai-meta-chip is-brand">{{ presetLabel }}</span>
                    <button
                        v-if="controller.promptCustomized.value"
                        type="button"
                        class="ai-mini-btn"
                        @click="controller.resetPromptFromStep2()"
                    >
                        <RefreshCw :size="11" aria-hidden="true" />
                        <span>{{ t('georef.aiSyncStep2') }}</span>
                    </button>
                    <button type="button" class="ai-link-btn" @click="onGoStep2">
                        {{ t('georef.aiChoosePreset') }}
                    </button>
                </div>
            </div>
            <textarea
                :value="controller.promptDraft.value"
                class="panel-input ai-prompt-textarea"
                rows="4"
                :placeholder="t('georef.aiPromptPlaceholder')"
                :disabled="disabled || controller.generating.value"
                @input="onPromptChange"
            ></textarea>
        </section>

        <!-- 4. 坐标元数据（用于一次往返自动回注 GeoTIFF） -->
        <section class="panel-surface ai-card">
            <div class="ai-card-head">
                <span class="panel-surface-title">
                    <i class="ai-dot"></i>
                    {{ t('georef.aiCoordsTitle') }}
                </span>
                <span class="ai-meta-chip" :class="{ 'is-brand': Boolean(sidecarFile) }">
                    {{ sidecarFile ? t('georef.aiAutoRestoreOn') : t('georef.aiAutoRestoreOptional') }}
                </span>
            </div>

            <div v-if="sidecarAutoFilled && sidecarFile" class="ai-auto-sidecar">
                <CheckCircle2 :size="14" aria-hidden="true" />
                <div class="ai-sidecar-copy">
                    <span class="ai-sidecar-title">{{ sidecarAutoReadyTitle }}</span>
                    <span class="ai-sidecar-name code-font">{{ sidecarFile.name }}</span>
                </div>
                <button type="button" class="ai-mini-btn" @click="onOpenSidecarPicker">
                    <RefreshCw :size="11" aria-hidden="true" />
                    <span>{{ t('georef.replaceFile') }}</span>
                </button>
                <button
                    type="button"
                    class="ai-icon-x"
                    :aria-label="t('georef.removeFile')"
                    @click="onRemoveSidecar"
                >
                    <X :size="13" />
                </button>
            </div>
            <div
                v-else
                class="ai-dropzone ai-dropzone-sm"
                :class="{ active: sidecarDragging, filled: Boolean(sidecarFile) }"
                role="button"
                tabindex="0"
                @click="onOpenSidecarPicker"
                @keydown.enter="onOpenSidecarPicker"
                @keydown.space.prevent="onOpenSidecarPicker"
                @dragover.prevent="onSidecarDragOver"
                @dragleave.prevent="onSidecarDragLeave"
                @drop.prevent="onSidecarDrop"
            >
                <span class="ai-drop-icon" aria-hidden="true">
                    <FileText :size="15" />
                </span>
                <div class="ai-drop-copy">
                    <span class="ai-drop-primary">{{ sidecarFile ? sidecarFile.name : t('georef.dropSidecar') }}</span>
                    <span class="ai-drop-secondary">{{ t('georef.aiCoordsAutoHint') }}</span>
                </div>
                <button
                    v-if="sidecarFile"
                    type="button"
                    class="ai-icon-x"
                    :aria-label="t('georef.removeFile')"
                    @click.stop="onRemoveSidecar"
                >
                    <X :size="13" />
                </button>
            </div>
        </section>

        <div v-if="controller.generateError.value" class="panel-error">
            <TriangleAlert :size="13" aria-hidden="true" />
            <span>{{ controller.generateError.value }}</span>
        </div>

        <!-- 生成结果对比预览卡 -->
        <section v-if="controller.lastGeneration.value" class="ai-result-card">
            <div class="ai-card-head">
                <span class="panel-surface-title">
                    <Sparkles :size="13" aria-hidden="true" />
                    {{ t('georef.aiCompareTitle') }}
                </span>
                <span class="ai-meta-chip is-brand">{{ protocolBadge }}</span>
            </div>

            <div class="ai-compare-grid">
                <figure v-if="controller.refPreviewUrl.value" class="ai-compare-item">
                    <img :src="controller.refPreviewUrl.value" :alt="t('georef.aiCompareBefore')" />
                    <figcaption>{{ t('georef.aiCompareBefore') }}</figcaption>
                </figure>
                <figure class="ai-compare-item">
                    <img :src="controller.lastGeneration.value.previewDataUrl" :alt="t('georef.aiCompareAfter')" />
                    <figcaption class="code-font">
                        {{ t('georef.aiCompareAfter') }} · {{ controller.lastGeneration.value.width }}×{{ controller.lastGeneration.value.height }}
                    </figcaption>
                </figure>
            </div>

            <p v-if="controller.lastGeneration.value.textNote" class="ai-hint">
                {{ controller.lastGeneration.value.textNote }}
            </p>
            <div class="ai-result-actions">
                <button
                    type="button"
                    class="panel-btn panel-btn-ghost ai-compact-btn"
                    :disabled="controller.downloadingRaw.value"
                    @click="controller.downloadGeneratedImage()"
                >
                    <Loader2 v-if="controller.downloadingRaw.value" class="spin" :size="13" aria-hidden="true" />
                    <Download v-else :size="13" aria-hidden="true" />
                    <span>{{ t('georef.aiDownloadRawBtn') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn panel-btn-ghost ai-compact-btn"
                    :disabled="!controller.canGenerate.value"
                    @click="controller.generateAndRestore()"
                >
                    <RefreshCw :size="13" aria-hidden="true" />
                    <span>{{ t('georef.aiRegenerateBtn') }}</span>
                </button>
            </div>
        </section>
    </div>
</template>

<script lang="ts" src="./GeorefAiGenerateWorkbench.ts"></script>

<style scoped>
.ai-wb {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
}

.ai-card {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 12px 13px;
    min-width: 0;
}

.ai-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.ai-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.ai-head-tools {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    justify-content: flex-end;
}

.ai-meta-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 600;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ai-meta-chip.is-brand {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.ai-mini-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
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

.ai-mini-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.ai-mini-btn.is-brand {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.ai-mini-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.ai-link-btn {
    padding: 2px 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.16s ease;
}

.ai-link-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.ai-platform-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 11px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-primary);
}

.ai-platform-box.is-ready {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.ai-platform-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
}

.ai-chip-row,
.ai-quick-switches {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.ai-token-wrap {
    position: relative;
    display: flex;
    align-items: center;
}

.ai-token-input {
    padding-right: 34px;
}

.ai-token-input.is-masked {
    -webkit-text-security: disc;
}

.ai-eye-btn {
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

.ai-eye-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    color: var(--text-primary);
}

.ai-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.ai-check-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
    font-size: 11px;
    cursor: pointer;
}

.ai-textarea-sm {
    min-height: 52px;
    resize: vertical;
}

.ai-prompt-textarea {
    min-height: 88px;
    resize: vertical;
    line-height: 1.5;
    font-size: 12px;
}

.ai-ref-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.055);
}

.ai-ref-thumb {
    flex-shrink: 0;
    width: 56px;
    height: 56px;
    border-radius: 8px;
    object-fit: cover;
    box-shadow: 0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
}

.ai-ref-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.ai-ref-badge {
    align-self: flex-start;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-size: 10px;
    font-weight: 600;
}

.ai-ref-name {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ai-ref-size {
    font-size: 11px;
    color: var(--text-secondary);
}

.ai-dropzone {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 10px 11px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    cursor: pointer;
    transition: background-color 0.16s ease, box-shadow 0.16s ease;
}

.ai-dropzone-sm {
    padding: 8px 10px;
}

.ai-dropzone.active,
.ai-dropzone:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.35);
}

.ai-dropzone.filled {
    background: rgba(var(--brand-primary-rgb), 0.06);
}

.ai-drop-icon {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.ai-drop-copy {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.ai-drop-primary {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ai-drop-secondary {
    font-size: 11px;
    color: var(--text-secondary);
}

.ai-auto-sidecar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.ai-sidecar-copy {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.ai-sidecar-title {
    font-size: 11px;
    font-weight: 700;
}

.ai-sidecar-name {
    font-size: 10px;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ai-icon-x {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.ai-icon-x:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.ai-result-card {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 12px 13px;
    border-radius: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05),
        0 12px 28px -22px rgba(var(--shadow-rgb, 20, 45, 25), 0.5);
}

.ai-compare-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.ai-compare-item {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.ai-compare-item img {
    width: 100%;
    aspect-ratio: 1 / 1;
    object-fit: cover;
    border-radius: 8px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

.ai-compare-item figcaption {
    font-size: 10px;
    color: var(--text-secondary);
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ai-result-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.ai-compact-btn {
    min-height: 32px;
    padding: 5px 8px;
    font-size: 12px;
}

.ai-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--text-secondary);
}

.hidden-input {
    display: none;
}

.spin {
    animation: ai-wb-spin 1s linear infinite;
}

@keyframes ai-wb-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
}

@media (pointer: coarse) {
    .ai-mini-btn,
    .ai-link-btn,
    .ai-eye-btn,
    .ai-icon-x,
    .ai-compact-btn {
        min-height: 40px;
        min-width: 40px;
        justify-content: center;
    }
}
</style>
