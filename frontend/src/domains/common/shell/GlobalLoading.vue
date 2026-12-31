<template>
    <Teleport to="body">
        <transition name="loading-fade">
            <div
                v-if="loading"
                ref="maskRef"
                class="global-loading-mask"
                :class="{
                    'has-imports': !overlayOpen && importActivity.activeImportTasks.value.length > 0,
                    'has-overlay': overlayOpen,
                    [`is-tone-${overlayOptions?.tone || 'default'}`]: overlayOpen,
                }"
                :role="overlayOpen ? 'dialog' : 'status'"
                :aria-modal="overlayOpen ? 'true' : undefined"
                :aria-label="overlayOpen ? (overlayOptions?.title || t('dialog.title')) : undefined"
                :aria-live="overlayOpen ? undefined : 'polite'"
                :aria-busy="overlayOpen || pendingPromptCount > 0 ? 'false' : 'true'"
                @pointerdown.self="onOverlayBackdropPointerDown"
            >
                <!-- ========== 统一数据驱动交互弹层模板（确认 / 提示 / 输入 / 选择 / 详情 / 校验） ========== -->
                <div
                    v-if="overlayOpen && overlayOptions"
                    class="loading-shell overlay-shell"
                    :class="[
                        `is-size-${overlayOptions.size || 'sm'}`,
                        `is-tone-${overlayOptions.tone || 'default'}`,
                    ]"
                >
                    <div
                        class="hud-loader overlay-hud-loader"
                        :class="`is-tone-${overlayOptions.tone || 'default'}`"
                        aria-hidden="true"
                    >
                        <div class="sci-fi-ring sci-fi-ring-css">
                            <span class="ring-outer-css"></span>
                            <span class="ring-middle-css"></span>
                        </div>
                        <div class="radar-sweep"></div>
                        <div class="core-glow"></div>
                        <component
                            :is="resolveIcon(overlayOptions.icon)"
                            class="import-upload-icon overlay-loader-icon"
                            :size="28"
                            :stroke-width="1.9"
                            aria-hidden="true"
                        />
                    </div>
                    <section
                        class="hud-text-container hud-overlay-card"
                        tabindex="-1"
                    >
                        <header class="hud-overlay-head">
                            <div
                                class="hud-overlay-badge"
                                :class="`is-tone-${overlayOptions.tone || 'default'}`"
                            >
                                <component
                                    :is="resolveIcon(overlayOptions.icon)"
                                    :size="20"
                                    :stroke-width="2"
                                    aria-hidden="true"
                                />
                            </div>
                            <div class="hud-overlay-heading">
                                <div class="hud-overlay-title-row">
                                    <h2 class="hud-overlay-title">{{ overlayOptions.title || t('dialog.title') }}</h2>
                                    <span
                                        v-if="overlayOptions.tag"
                                        class="hud-tag"
                                    >{{ overlayOptions.tag }}</span>
                                </div>
                                <p
                                    v-if="overlayOptions.subtitle"
                                    class="hud-overlay-subtitle"
                                >{{ overlayOptions.subtitle }}</p>
                            </div>
                            <button
                                v-if="overlayOptions.showClose !== false"
                                type="button"
                                class="hud-overlay-close"
                                :aria-label="t('dialog.close')"
                                :title="t('dialog.close')"
                                @click="closeOverlay"
                            >
                                <X :size="15" :stroke-width="2.2" aria-hidden="true" />
                            </button>
                        </header>

                        <div class="hud-overlay-body">
                            <p
                                v-if="overlayOptions.message"
                                class="hud-overlay-message"
                            >{{ overlayOptions.message }}</p>

                            <div
                                v-if="overlayOptions.countdown"
                                class="hud-overlay-countdown"
                                :class="{ 'is-expired': overlayOptions.countdownExpired }"
                                role="timer"
                            >{{ overlayOptions.countdown }}</div>

                            <div
                                v-if="overlayOptions.chips?.length"
                                class="hud-overlay-chips"
                            >
                                <span
                                    v-for="(chip, idx) in overlayOptions.chips"
                                    :key="`chip_${idx}`"
                                    class="hud-chip"
                                >
                                    <component
                                        :is="resolveIcon(chip.icon)"
                                        v-if="chip.icon"
                                        :size="11"
                                        aria-hidden="true"
                                    />
                                    {{ chip.label }}
                                </span>
                            </div>

                            <div
                                v-if="overlayOptions.stats?.length"
                                class="hud-overlay-stats"
                            >
                                <div
                                    v-for="(stat, idx) in overlayOptions.stats"
                                    :key="`stat_${idx}`"
                                    class="hud-stat"
                                >
                                    <span class="hud-stat-label">{{ stat.label }}</span>
                                    <span
                                        class="hud-stat-value"
                                        :class="stat.tone ? `is-${stat.tone}` : undefined"
                                    >{{ stat.value }}</span>
                                    <span
                                        v-if="typeof stat.progress === 'number'"
                                        class="hud-stat-bar"
                                    >
                                        <i :style="{ width: `${Math.max(0, Math.min(100, stat.progress))}%` }" />
                                    </span>
                                </div>
                            </div>

                            <dl
                                v-if="overlayOptions.rows?.length"
                                class="hud-overlay-rows"
                            >
                                <div
                                    v-for="(row, idx) in overlayOptions.rows"
                                    :key="`row_${idx}`"
                                    class="hud-row"
                                >
                                    <dt>{{ row.label }}</dt>
                                    <dd :class="{ mono: row.mono }">{{ row.value }}</dd>
                                </div>
                            </dl>

                            <div
                                v-if="overlayOptions.choices?.length"
                                class="hud-overlay-choices"
                            >
                                <button
                                    v-for="choice in overlayOptions.choices"
                                    :key="choice.id"
                                    type="button"
                                    class="hud-choice-btn"
                                    @click="onOverlayChoiceClick(choice.id)"
                                >
                                    <span class="hud-choice-icon">
                                        <component
                                            :is="resolveIcon(choice.icon)"
                                            :size="17"
                                            aria-hidden="true"
                                        />
                                    </span>
                                    <span class="hud-choice-text">
                                        <span class="hud-choice-label">
                                            {{ choice.label }}
                                            <span v-if="choice.badge" class="crs-rec-badge">{{ choice.badge }}</span>
                                        </span>
                                        <span v-if="choice.description" class="hud-choice-desc">{{ choice.description }}</span>
                                    </span>
                                    <ChevronRight class="hud-choice-arrow" :size="15" aria-hidden="true" />
                                </button>
                            </div>

                            <p
                                v-if="overlayOptions.warning"
                                class="import-crs-warning"
                                role="alert"
                            >
                                <AlertTriangle :size="13" aria-hidden="true" />
                                <span>{{ overlayOptions.warning }}</span>
                            </p>

                            <div
                                v-if="visibleFields.length"
                                class="hud-overlay-fields"
                                :class="{ 'has-section': !!overlayOptions.sectionTitle }"
                            >
                                <div
                                    v-if="overlayOptions.sectionTitle || overlayOptions.sectionHint"
                                    class="hud-section-head"
                                >
                                    <strong v-if="overlayOptions.sectionTitle">{{ overlayOptions.sectionTitle }}</strong>
                                    <span v-if="overlayOptions.sectionHint">{{ overlayOptions.sectionHint }}</span>
                                </div>

                                <div
                                    v-for="field in visibleFields"
                                    :key="field.key"
                                    class="hud-field"
                                >
                                    <label
                                        v-if="field.label"
                                        :for="`hud-field-${field.key}`"
                                        class="hud-field-label"
                                    >{{ field.label }}</label>

                                    <div
                                        v-if="field.type === 'readonly'"
                                        class="hud-readonly-wrap"
                                    >
                                        <input
                                            :id="`hud-field-${field.key}`"
                                            class="hud-input mono"
                                            type="text"
                                            readonly
                                            :value="overlayState.values[field.key] ?? ''"
                                            :data-overlay-autofocus="field.autofocus ? 'true' : undefined"
                                            @focus="onReadonlyFocus"
                                        />
                                        <button
                                            v-if="field.copyable !== false"
                                            type="button"
                                            class="hud-copy-btn"
                                            :aria-label="t('common.copy') || '复制'"
                                            @click="copyFieldValue(field.key)"
                                        >
                                            <Check v-if="copiedFieldKey === field.key" :size="14" aria-hidden="true" />
                                            <Copy v-else :size="14" aria-hidden="true" />
                                        </button>
                                    </div>

                                    <textarea
                                        v-else-if="field.type === 'textarea'"
                                        :id="`hud-field-${field.key}`"
                                        class="hud-input hud-textarea"
                                        :rows="field.rows || 4"
                                        :placeholder="field.placeholder"
                                        :disabled="field.disabled"
                                        :value="overlayState.values[field.key] ?? ''"
                                        :data-overlay-autofocus="field.autofocus ? 'true' : undefined"
                                        @input="onFieldEventInput(field.key, $event)"
                                    ></textarea>

                                    <div
                                        v-else-if="field.type === 'select'"
                                        class="hud-select-wrap"
                                    >
                                        <button
                                            :id="`hud-field-${field.key}`"
                                            type="button"
                                            class="hud-input hud-select-trigger"
                                            :class="{ 'is-open': openSelectKey === field.key }"
                                            :disabled="field.disabled"
                                            :aria-expanded="openSelectKey === field.key ? 'true' : 'false'"
                                            aria-haspopup="listbox"
                                            :data-overlay-autofocus="field.autofocus ? 'true' : undefined"
                                            @click="toggleSelectField(field.key, field.disabled)"
                                        >
                                            <span class="hud-select-label">{{ getSelectedOptionLabel(field) }}</span>
                                            <ChevronRight class="hud-select-caret" :size="14" aria-hidden="true" />
                                        </button>
                                        <div
                                            v-if="openSelectKey === field.key"
                                            class="hud-select-menu"
                                            role="listbox"
                                            :aria-labelledby="`hud-field-${field.key}`"
                                        >
                                            <button
                                                v-for="opt in groupFieldOptions(field.options).ungrouped"
                                                :key="opt.value"
                                                type="button"
                                                role="option"
                                                class="hud-select-option"
                                                :class="{ 'is-active': String(overlayState.values[field.key] ?? '') === String(opt.value) }"
                                                :aria-selected="String(overlayState.values[field.key] ?? '') === String(opt.value) ? 'true' : 'false'"
                                                @click="pickSelectOption(field.key, String(opt.value))"
                                            >{{ opt.label }}</button>
                                            <template
                                                v-for="grp in groupFieldOptions(field.options).groups"
                                                :key="grp.label"
                                            >
                                                <div class="hud-select-group-label">{{ grp.label }}</div>
                                                <button
                                                    v-for="opt in grp.items"
                                                    :key="opt.value"
                                                    type="button"
                                                    role="option"
                                                    class="hud-select-option"
                                                    :class="{ 'is-active': String(overlayState.values[field.key] ?? '') === String(opt.value) }"
                                                    :aria-selected="String(overlayState.values[field.key] ?? '') === String(opt.value) ? 'true' : 'false'"
                                                    @click="pickSelectOption(field.key, String(opt.value))"
                                                >{{ opt.label }}</button>
                                            </template>
                                        </div>
                                    </div>

                                    <div
                                        v-else-if="field.type === 'segmented'"
                                        class="hud-segmented"
                                        role="group"
                                        :aria-label="field.label"
                                    >
                                        <button
                                            v-for="opt in field.options || []"
                                            :key="opt.value"
                                            type="button"
                                            class="hud-seg-btn"
                                            :class="{ active: overlayState.values[field.key] === opt.value }"
                                            :aria-pressed="overlayState.values[field.key] === opt.value"
                                            @click="onFieldInput(field.key, opt.value)"
                                        >{{ opt.label }}</button>
                                    </div>

                                    <input
                                        v-else
                                        :id="`hud-field-${field.key}`"
                                        class="hud-input"
                                        :type="field.type"
                                        :min="field.min"
                                        :max="field.max"
                                        :step="field.step"
                                        :placeholder="field.placeholder"
                                        :disabled="field.disabled"
                                        :value="overlayState.values[field.key] ?? ''"
                                        :data-overlay-autofocus="field.autofocus ? 'true' : undefined"
                                        @input="onFieldEventInput(field.key, $event)"
                                        @keydown.enter.prevent="onFieldEnter"
                                    />

                                    <span
                                        v-if="overlayState.fieldErrors[field.key]"
                                        class="hud-field-error"
                                        role="alert"
                                    >{{ overlayState.fieldErrors[field.key] }}</span>
                                    <span
                                        v-else-if="field.hint"
                                        class="hud-field-hint"
                                    >{{ field.hint }}</span>
                                </div>

                                <p
                                    v-if="overlayOptions.sectionWarning"
                                    class="import-crs-warning"
                                >
                                    <AlertTriangle :size="13" aria-hidden="true" />
                                    <span>{{ overlayOptions.sectionWarning }}</span>
                                </p>
                            </div>

                            <div
                                v-if="overlayOptions.portalTarget"
                                :id="overlayPortalId"
                                class="hud-overlay-portal"
                            ></div>

                            <p
                                v-if="overlayOptions.error"
                                class="hud-overlay-status is-error"
                                role="alert"
                            >{{ overlayOptions.error }}</p>
                            <p
                                v-if="overlayOptions.success"
                                class="hud-overlay-status is-success"
                                role="status"
                            >{{ overlayOptions.success }}</p>
                            <p
                                v-if="overlayOptions.hint"
                                class="import-crs-hint"
                            >{{ overlayOptions.hint }}</p>
                        </div>

                        <footer
                            v-if="overlayOptions.buttons?.length"
                            class="import-crs-actions hud-overlay-actions"
                            :class="[
                                overlayOptions.buttonLayout === 'stack' ? 'is-stack' : '',
                                overlayOptions.buttonLayout === 'dual-mode' ? 'is-dual-mode' : '',
                            ]"
                        >
                            <button
                                v-for="(btn, idx) in overlayOptions.buttons"
                                :key="btn.id || `btn_${idx}`"
                                type="button"
                                class="import-crs-btn"
                                :class="[
                                    btn.variant || 'secondary',
                                    { 'is-cancel-full': btn.fullWidth },
                                ]"
                                :disabled="isButtonDisabled(btn)"
                                :data-overlay-autofocus="btn.autofocus ? 'true' : undefined"
                                @click="onOverlayButtonClick(btn)"
                            >
                                <Loader2
                                    v-if="btn.loading || (overlayBusyButtonId && overlayBusyButtonId === (btn.id || btn.label))"
                                    :size="14"
                                    class="hud-btn-spin"
                                    aria-hidden="true"
                                />
                                <component
                                    :is="resolveIcon(btn.icon)"
                                    v-else-if="btn.icon"
                                    :size="14"
                                    aria-hidden="true"
                                />
                                <span>{{ btn.label }}</span>
                                <span v-if="btn.badge" class="crs-rec-badge">{{ btn.badge }}</span>
                            </button>
                        </footer>
                    </section>
                </div>

                <!-- ========== 默认全局 HUD 加载与导入任务遮罩 ========== -->
                <div
                    v-else
                    class="loading-shell"
                >
                    <div class="hud-loader">
                        <svg
                            class="sci-fi-ring"
                            viewBox="0 0 100 100"
                        >
                            <circle
                                class="ring-outer"
                                cx="50"
                                cy="50"
                                r="45"
                            ></circle>
                            <circle
                                class="ring-middle"
                                cx="50"
                                cy="50"
                                r="36"
                            ></circle>
                            <polygon
                                v-if="!importActivity.activeImportTasks.value.length"
                                class="ring-inner"
                                points="50,20 76,65 24,65"
                            ></polygon>
                        </svg>
                        <div class="radar-sweep"></div>
                        <div class="core-glow"></div>
                        <Upload v-if="importActivity.activeImportTasks.value.length" class="import-upload-icon" :size="30" :stroke-width="1.8" aria-hidden="true" />
                    </div>
                    <div class="hud-text-container">
                        <div class="loading-title">
                            <span
                                class="glitch"
                                :data-text="resolvedLoadingText"
                                >{{ resolvedLoadingText }}</span
                            >
                        </div>
                        <div v-if="!importActivity.activeImportTasks.value.length" class="loading-subtitle">
                            <span>{{ loadingHint.replace(/\.+$/, '') }}</span>
                            <span class="dots">{{ '.'.repeat(dotFrame % 4) }}</span>
                        </div>
                        <div v-else class="import-loading-tasks">
                            <article v-for="entry in activeTaskEntries" :key="entry.task.taskId" class="import-loading-task">
                                <div class="import-loading-heading">
                                    <strong :title="entry.task.displayName">{{ entry.task.displayName }}</strong>
                                    <button type="button" class="import-cancel" :aria-label="`${t('common.cancel')} ${entry.task.displayName}`" @click="importActivity.cancelImportTask(entry.task.taskId)">
                                        <X :size="14" aria-hidden="true" />{{ t('common.cancel') }}
                                    </button>
                                </div>
                                <template v-if="entry.largeFilePrompt">
                                    <div
                                        class="import-crs-card"
                                        :class="{ 'is-critical': entry.largeFilePrompt.fileInfo.severity === 'critical' }"
                                        role="group"
                                        aria-live="assertive"
                                        :aria-label="entry.largeFilePrompt.fileInfo.title || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeTitleCritical') : t('common.importLargeTitleWarning'))"
                                    >
                                        <div class="import-crs-head" :class="{ 'is-critical': entry.largeFilePrompt.fileInfo.severity === 'critical' }">
                                            <AlertTriangle :size="15" aria-hidden="true" />
                                            <span>{{ entry.largeFilePrompt.fileInfo.title || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeTitleCritical') : t('common.importLargeTitleWarning')) }}</span>
                                        </div>
                                        <div class="import-crs-title">
                                            <strong>{{ entry.largeFilePrompt.fileInfo.datasetName }}</strong>
                                            <span class="hud-tag">{{ formatLargeSize(entry.largeFilePrompt.fileInfo.totalBytes) }}</span>
                                        </div>
                                        <div class="import-crs-meta">
                                            <span>{{ t('common.importLargeTotal', { size: formatLargeSize(entry.largeFilePrompt.fileInfo.totalBytes) }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.fileCount > 1">{{ t('common.importLargeCount', { count: entry.largeFilePrompt.fileInfo.fileCount }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.fileCount > 1 && entry.largeFilePrompt.fileInfo.largestFileName">{{ t('common.importLargeLargest', { name: entry.largeFilePrompt.fileInfo.largestFileName, size: formatLargeSize(entry.largeFilePrompt.fileInfo.maxFileBytes) }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.detail">{{ entry.largeFilePrompt.fileInfo.detail }}</span>
                                        </div>
                                        <p class="import-crs-hint">
                                            {{ entry.largeFilePrompt.fileInfo.hint || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeHintCritical', { limit: entry.largeFilePrompt.fileInfo.thresholdMB }) : t('common.importLargeHintWarning')) }}
                                        </p>
                                        <div class="import-crs-actions">
                                            <button
                                                type="button"
                                                class="import-crs-btn primary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.largeFilePrompt, 'confirm')"
                                            >
                                                <Check :size="14" aria-hidden="true" />
                                                {{ t('common.importLargeContinue') }}
                                            </button>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.largeFilePrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importLargeCancel') }}
                                            </button>
                                        </div>
                                    </div>
                                </template>
                                <template v-else-if="entry.crsPrompt">
                                    <div class="import-crs-card" role="group" aria-live="assertive" :aria-label="t('common.importCrsConfirmTitle')">
                                        <div class="import-crs-head">
                                            <Globe :size="15" aria-hidden="true" />
                                            <span>{{ t('common.importCrsConfirmTitle') }}</span>
                                        </div>
                                        <div class="import-crs-title">
                                            <strong>{{ entry.crsPrompt.crsInfo.label }}</strong>
                                            <span class="hud-tag">{{ entry.crsPrompt.crsInfo.code }}</span>
                                        </div>
                                        <div class="import-crs-meta">
                                            <span>{{ t('common.importCrsType', { value: entry.crsPrompt.crsInfo.family }) }}</span>
                                            <span>{{ t('common.importCrsSource', { value: entry.crsPrompt.crsInfo.sourceLabel }) }}</span>
                                            <span v-if="entry.crsPrompt.crsInfo.detail">{{ entry.crsPrompt.crsInfo.detail }}</span>
                                            <span v-if="formatCrsScale(entry.crsPrompt.crsInfo)">{{ t('common.importCrsSize', { value: formatCrsScale(entry.crsPrompt.crsInfo) }) }}</span>
                                        </div>
                                        <p v-if="entry.crsPrompt.crsInfo.datumWarning" class="import-crs-warning">
                                            <AlertTriangle :size="13" aria-hidden="true" />
                                            <span>{{ entry.crsPrompt.crsInfo.datumWarning }}</span>
                                        </p>
                                        <p class="import-crs-hint">
                                            {{ entry.crsPrompt.crsInfo.reprojectChoice ? t(rasterHintKey(entry.crsPrompt.crsInfo.reprojectChoice.reason)) : t('common.importCrsConfirmHint') }}
                                        </p>
                                        <div v-if="entry.crsPrompt.crsInfo.reprojectChoice" class="import-crs-actions is-dual-mode">
                                            <template v-if="entry.crsPrompt.crsInfo.reprojectChoice.recommended === 'backend'">
                                                <button
                                                    type="button"
                                                    class="import-crs-btn primary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'backend')"
                                                >
                                                    <Server :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeBackend') }}</span>
                                                    <span class="crs-rec-badge">{{ t('common.importCrsRecommended') }}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn secondary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'frontend')"
                                                >
                                                    <Monitor :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeFrontend') }}</span>
                                                </button>
                                            </template>
                                            <template v-else>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn primary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'frontend')"
                                                >
                                                    <Monitor :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeFrontend') }}</span>
                                                    <span class="crs-rec-badge">{{ t('common.importCrsRecommended') }}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn secondary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'backend')"
                                                >
                                                    <Server :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeBackend') }}</span>
                                                </button>
                                            </template>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary is-cancel-full"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmCancel') }}
                                            </button>
                                        </div>
                                        <div v-else class="import-crs-actions">
                                            <button
                                                type="button"
                                                class="import-crs-btn primary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm')"
                                            >
                                                <Check :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmContinue') }}
                                            </button>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmCancel') }}
                                            </button>
                                        </div>
                                    </div>
                                </template>
                                <template v-else>
                                    <div class="import-loading-meta">
                                        <span class="hud-tag">{{ t(`common.importStage_${entry.task.stage}`) }}</span>
                                        <span class="import-progress-counter">{{ importActivity.formatImportProgress(entry.task.progress) || (importActivity.importProgressPercent(entry.task.progress) !== undefined ? `${importActivity.importProgressPercent(entry.task.progress)}%` : '') }}</span>
                                    </div>
                                    <div
                                        class="import-progress-bar"
                                        :class="{ 'is-indeterminate': importActivity.importProgressPercent(entry.task.progress) === undefined }"
                                        role="progressbar"
                                        aria-valuemin="0"
                                        aria-valuemax="100"
                                        :aria-valuenow="importActivity.importProgressPercent(entry.task.progress)"
                                        :aria-label="`${entry.task.displayName} · ${t(`common.importStage_${entry.task.stage}`)}`"
                                    >
                                        <span
                                            class="import-progress-fill"
                                            :style="importActivity.importProgressPercent(entry.task.progress) !== undefined ? { width: `${importActivity.importProgressPercent(entry.task.progress)}%` } : undefined"
                                        ></span>
                                    </div>
                                    <p v-if="entry.task.progress?.message" class="import-progress-message">{{ entry.task.progress.message }}</p>
                                </template>
                            </article>
                        </div>
                        <!-- 通用长任务进度模式：实时进度条 + 已加载/总量 + 百分比（体积云/资源下载/导出等） -->
                        <div
                            v-if="!importActivity.activeImportTasks.value.length && (loadingProgress !== null || loadingProgressDetail)"
                            class="generic-progress"
                        >
                            <div class="generic-progress-meta">
                                <span v-if="loadingProgressDetail?.label" class="hud-tag">{{ loadingProgressDetail.label }}</span>
                                <span v-if="progressDetailText" class="import-progress-counter">{{ progressDetailText }}</span>
                                <span v-else-if="loadingProgress !== null" class="import-progress-counter">{{ progressPercent }}%</span>
                            </div>
                            <p v-if="loadingProgressDetail?.message" class="import-progress-message">{{ loadingProgressDetail.message }}</p>
                            <progress
                                v-if="loadingProgress !== null"
                                :value="progressPercent"
                                max="100"
                                :aria-label="resolvedLoadingText"
                            ></progress>
                        </div>
                        <!-- 统一取消操作栏：母组件集中封装，所有可取消的通用加载/下载/导出遮罩共用 -->
                        <div
                            v-if="canCancelGenericLoading"
                            class="loading-cancel-bar"
                        >
                            <button
                                type="button"
                                class="loading-cancel-btn"
                                :aria-label="t('common.cancel')"
                                @click="cancelLoading"
                            >
                                <X :size="14" aria-hidden="true" />
                                <span>{{ t('common.cancel') }}</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </transition>
    </Teleport>
</template>

<script lang="ts" src="./GlobalLoading.ts"></script>

<style scoped>
.global-loading-mask {
    position: fixed;
    inset: 0;
    /* 永远高于全站面板/模态，但严格低于 Message toast（--z-toast） */
    z-index: calc(var(--z-toast) - 1);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    box-sizing: border-box;
    pointer-events: none; /* 非交互加载态允许点击穿透 */
    background: radial-gradient(
        circle at center,
        rgba(10, 20, 15, 0.6) 0%,
        rgba(10, 20, 15, 0.4) 25%,
        transparent 70%
    );
}

.global-loading-mask.has-overlay {
    pointer-events: auto;
    background:
        radial-gradient(circle at center, rgba(10, 24, 17, 0.64) 0%, rgba(7, 14, 11, 0.72) 100%);
    backdrop-filter: blur(5px) saturate(1.1);
    -webkit-backdrop-filter: blur(5px) saturate(1.1);
}

.loading-shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    max-width: calc(100vw - 32px);
    min-width: 0;
    filter: drop-shadow(0 15px 35px rgba(0, 0, 0, 0.6));
}

.overlay-shell {
    width: min(440px, calc(100vw - 28px));
    max-height: min(92vh, 860px);
    pointer-events: auto;
}

.overlay-hud-loader {
    flex: none;
    width: 82px;
    height: 82px;
    margin-bottom: 16px;
}

.overlay-hud-loader.is-tone-warning {
    filter: drop-shadow(0 0 15px rgba(var(--warning-rgb), 0.45));
}

.overlay-hud-loader.is-tone-warning .ring-outer {
    stroke: rgba(var(--warning-rgb), 0.42);
}

.overlay-hud-loader.is-tone-warning .ring-middle {
    stroke: var(--warning);
    filter: drop-shadow(0 0 8px var(--warning));
}

.overlay-hud-loader.is-tone-warning .radar-sweep {
    background: conic-gradient(from 0deg, transparent 70%, rgba(var(--warning-rgb), 0.5) 100%);
}

.overlay-hud-loader.is-tone-warning .core-glow {
    background: var(--warning);
}

.overlay-hud-loader.is-tone-warning .overlay-loader-icon {
    color: var(--warning);
    filter: drop-shadow(0 0 6px rgba(var(--warning-rgb), 0.8));
}

.overlay-hud-loader.is-tone-danger {
    filter: drop-shadow(0 0 15px rgba(var(--danger-rgb), 0.45));
}

.overlay-hud-loader.is-tone-danger .ring-outer {
    stroke: rgba(var(--danger-rgb), 0.42);
}

.overlay-hud-loader.is-tone-danger .ring-middle {
    stroke: var(--danger);
    filter: drop-shadow(0 0 8px var(--danger));
}

.overlay-hud-loader.is-tone-danger .radar-sweep {
    background: conic-gradient(from 0deg, transparent 70%, rgba(var(--danger-rgb), 0.5) 100%);
}

.overlay-hud-loader.is-tone-danger .core-glow {
    background: var(--danger);
}

.overlay-hud-loader.is-tone-danger .overlay-loader-icon {
    color: color-mix(in srgb, var(--danger) 75%, white);
    filter: drop-shadow(0 0 6px rgba(var(--danger-rgb), 0.8));
}

.sci-fi-ring-css {
    position: relative;
}

.ring-outer-css,
.ring-middle-css {
    position: absolute;
    border-radius: 50%;
    pointer-events: none;
}

.ring-outer-css {
    inset: 4px;
    border: 1.5px solid transparent;
    border-top-color: currentColor;
    border-right-color: currentColor;
    opacity: 0.72;
    animation: rotate-clockwise 15s linear infinite;
}

.ring-middle-css {
    inset: 11px;
    border: 1.5px dashed currentColor;
    opacity: 0.45;
    animation: rotate-counter-clockwise 3s cubic-bezier(0.68, -0.15, 0.265, 1.15) infinite;
}

.overlay-shell.is-size-md {
    width: min(540px, calc(100vw - 28px));
}

.overlay-shell.is-size-lg {
    width: min(680px, calc(100vw - 28px));
}

/* HUD Loader Container */
.hud-loader {
    position: relative;
    width: 90px;
    height: 90px;
    margin-bottom: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 0 15px rgba(var(--brand-accent-light-rgb), 0.4));
}

.sci-fi-ring {
    width: 100%;
    height: 100%;
    position: absolute;
    top: 0;
    left: 0;
    overflow: visible;
}

.ring-outer {
    fill: none;
    stroke: rgba(var(--brand-accent-light-rgb), 0.4);
    stroke-width: 1.5;
    stroke-dasharray: 4 4 12 4;
    transform-origin: center;
    animation: rotate-clockwise 15s linear infinite;
}

.ring-middle {
    fill: none;
    stroke: var(--brand-accent-light);
    stroke-width: 2.5;
    stroke-dasharray: 40 20 60 20;
    transform-origin: center;
    animation: rotate-counter-clockwise 3s cubic-bezier(0.68, -0.15, 0.265, 1.15) infinite;
    filter: drop-shadow(0 0 8px var(--brand-accent-light));
}

.ring-inner {
    fill: rgba(var(--brand-accent-rgb), 0.15);
    stroke: var(--brand-accent);
    stroke-width: 1.5;
    transform-origin: center;
    animation: pulse-triangle 2.5s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

.radar-sweep {
    position: absolute;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: conic-gradient(from 0deg, transparent 70%, rgba(var(--brand-accent-light-rgb), 0.5) 100%);
    animation: rotate-clockwise 1.5s linear infinite;
    mask-image: radial-gradient(circle, transparent 40%, black 100%);
    -webkit-mask-image: radial-gradient(circle, transparent 40%, black 100%);
}

.core-glow {
    position: absolute;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--brand-accent-light);
    filter: blur(10px);
    animation: core-pulse 2s ease-in-out infinite;
}

/* Text / Overlay HUD Card */
.hud-text-container {
    display: flex;
    flex-direction: column;
    align-items: center;
    background: rgba(14, 28, 20, 0.72);
    padding: 12px 28px;
    border-radius: 6px;
    border-left: 2px solid var(--brand-accent-light);
    border-right: 2px solid rgba(var(--brand-accent-light-rgb), 0.3);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    box-shadow:
        0 8px 32px rgba(0, 0, 0, 0.45),
        inset 0 0 18px rgba(var(--brand-accent-light-rgb), 0.14);
    position: relative;
    overflow: hidden;
    max-width: 100%;
    box-sizing: border-box;
    clip-path: polygon(
        10px 0,
        100% 0,
        100% calc(100% - 10px),
        calc(100% - 10px) 100%,
        0 100%,
        0 10px
    );
}

/* ========== 统一弹层卡片（复用 GlobalLoading 视觉基因） ========== */
.hud-overlay-card {
    width: 100%;
    max-height: min(calc(90vh - 102px), 700px);
    align-items: stretch;
    padding: 16px 20px 18px;
    background: rgba(12, 24, 18, 0.9);
    color: var(--text-on-brand);
    gap: 12px;
    outline: none;
}

.overlay-shell.is-tone-danger .hud-overlay-card {
    border-left-color: var(--danger);
    border-right-color: rgba(var(--danger-rgb), 0.35);
    box-shadow:
        0 12px 38px rgba(0, 0, 0, 0.52),
        inset 0 0 22px rgba(var(--danger-rgb), 0.14);
}

.overlay-shell.is-tone-warning .hud-overlay-card {
    border-left-color: var(--warning);
    border-right-color: rgba(var(--warning-rgb), 0.35);
    box-shadow:
        0 12px 38px rgba(0, 0, 0, 0.52),
        inset 0 0 22px rgba(var(--warning-rgb), 0.12);
}

.overlay-shell.is-tone-success .hud-overlay-card {
    border-left-color: var(--success);
    border-right-color: rgba(var(--brand-accent-light-rgb), 0.35);
}

.hud-overlay-head {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
}

.hud-overlay-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 38px;
    border-radius: 8px;
    background: rgba(var(--brand-accent-light-rgb), 0.16);
    color: var(--brand-accent-light);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.36);
}

.hud-overlay-badge.is-tone-danger {
    background: rgba(var(--danger-rgb), 0.18);
    color: color-mix(in srgb, var(--danger) 75%, white);
    box-shadow: inset 0 0 0 1px rgba(var(--danger-rgb), 0.45);
}

.hud-overlay-badge.is-tone-warning {
    background: rgba(var(--warning-rgb), 0.16);
    color: var(--warning);
    box-shadow: inset 0 0 0 1px rgba(var(--warning-rgb), 0.42);
}

.hud-overlay-badge.is-tone-success {
    background: rgba(var(--brand-accent-light-rgb), 0.2);
    color: var(--brand-accent-light);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.42);
}

.hud-overlay-heading {
    flex: 1;
    min-width: 0;
}

.hud-overlay-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-wrap: wrap;
}

.hud-overlay-title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 700;
    letter-spacing: 0.4px;
    line-height: 1.35;
    color: var(--text-on-brand);
    text-shadow: 0 0 8px rgba(var(--brand-accent-light-rgb), 0.28);
    overflow: hidden;
    text-overflow: ellipsis;
}

.overlay-shell.is-tone-warning .hud-overlay-title {
    text-shadow: 0 0 8px rgba(var(--warning-rgb), 0.3);
}

.overlay-shell.is-tone-danger .hud-overlay-title {
    text-shadow: 0 0 8px rgba(var(--danger-rgb), 0.32);
}

.hud-overlay-subtitle {
    margin: 2px 0 0;
    font-size: 12px;
    color: rgba(215, 240, 226, 0.72);
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hud-overlay-close {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.1);
    color: rgba(232, 248, 240, 0.85);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.hud-overlay-close:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.24);
    color: var(--text-on-brand);
}

.hud-overlay-close:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}

.hud-overlay-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-right: 2px;
}

.hud-overlay-body::-webkit-scrollbar {
    width: 5px;
}

.hud-overlay-body::-webkit-scrollbar-thumb {
    background: rgba(var(--brand-accent-light-rgb), 0.28);
    border-radius: 999px;
}

.hud-overlay-message {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.65;
    color: rgba(238, 250, 244, 0.94);
    white-space: pre-wrap;
    word-break: break-word;
}

.hud-overlay-countdown {
    align-self: center;
    padding: 4px 12px;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), 0.14);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.35);
    color: var(--brand-accent-light);
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.hud-overlay-countdown.is-expired {
    background: rgba(var(--danger-rgb), 0.18);
    box-shadow: inset 0 0 0 1px rgba(var(--danger-rgb), 0.45);
    color: color-mix(in srgb, var(--danger) 70%, white);
}

.hud-overlay-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.hud-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 500;
    color: var(--brand-accent-light);
    background: rgba(var(--brand-accent-light-rgb), 0.12);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.28);
}

.hud-overlay-stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
    gap: 8px;
}

.hud-stat {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 10px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.22);
}

.hud-stat-label {
    font-size: 11px;
    color: rgba(210, 238, 224, 0.72);
}

.hud-stat-value {
    font-size: 14px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-on-brand);
}

.hud-stat-value.is-on {
    color: var(--brand-accent-light);
}

.hud-stat-value.is-off {
    color: rgba(210, 230, 220, 0.62);
}

.hud-stat-bar {
    height: 4px;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), 0.16);
    overflow: hidden;
}

.hud-stat-bar i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--brand-accent-light);
}

.hud-overlay-rows {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.06);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.2);
}

.hud-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    line-height: 1.45;
}

.hud-row dt {
    flex: none;
    color: rgba(205, 236, 220, 0.72);
}

.hud-row dd {
    margin: 0;
    text-align: right;
    color: rgba(242, 252, 247, 0.94);
    word-break: break-all;
}

.mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.hud-overlay-choices {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.hud-choice-btn {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 11px 12px;
    border: 0;
    border-radius: 6px;
    text-align: left;
    background: rgba(var(--brand-accent-light-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.26);
    color: var(--text-on-brand);
    cursor: pointer;
    transition: background-color 0.16s ease, box-shadow 0.16s ease, transform 0.12s ease;
}

.hud-choice-btn:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.18);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.52);
    transform: translateX(2px);
}

.hud-choice-btn:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}

.hud-choice-icon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.14);
    color: var(--brand-accent-light);
}

.hud-choice-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.hud-choice-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-on-brand);
}

.hud-choice-desc {
    font-size: 11.5px;
    color: rgba(208, 236, 222, 0.72);
    line-height: 1.4;
}

.hud-choice-arrow {
    flex: none;
    color: rgba(var(--brand-accent-light-rgb), 0.7);
}

.hud-overlay-fields {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.hud-overlay-fields.has-section {
    padding: 10px 12px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.06);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.22);
}

.hud-section-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.hud-section-head strong {
    font-size: 12.5px;
    color: var(--brand-accent-light);
}

.hud-section-head span {
    font-size: 11px;
    color: rgba(208, 236, 222, 0.72);
}

.hud-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.hud-field-label {
    font-size: 12px;
    font-weight: 600;
    color: rgba(220, 245, 232, 0.88);
}

.hud-input {
    width: 100%;
    box-sizing: border-box;
    min-height: 36px;
    padding: 7px 10px;
    border: 0;
    border-radius: 6px;
    background: rgba(4, 12, 8, 0.62);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.32);
    color: var(--text-on-brand);
    font-family: inherit;
    font-size: 13px;
    line-height: 1.45;
    outline: none;
    transition: box-shadow 0.15s ease, background-color 0.15s ease;
}

.hud-input::placeholder {
    color: rgba(190, 220, 204, 0.48);
}

.hud-input:focus {
    background: rgba(4, 14, 9, 0.8);
    box-shadow: inset 0 0 0 1.5px var(--brand-accent-light), 0 0 0 2px rgba(var(--brand-accent-light-rgb), 0.18);
}

.hud-textarea {
    resize: vertical;
    min-height: 86px;
}

.hud-select-wrap {
    position: relative;
    width: 100%;
}

.hud-select-trigger {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    text-align: left;
    cursor: pointer;
}

.hud-select-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hud-select-caret {
    flex: none;
    transform: rotate(90deg);
    transition: transform 0.15s ease;
    opacity: 0.78;
}

.hud-select-trigger.is-open .hud-select-caret {
    transform: rotate(-90deg);
}

.hud-select-menu {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + 4px);
    z-index: var(--z-dropdown, 200);
    max-height: 220px;
    overflow-y: auto;
    padding: 4px;
    border-radius: 6px;
    background: var(--bg-elevated, var(--brand-primary-dark));
    color: var(--text-primary, white);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.35), 0 10px 26px rgba(0, 0, 0, 0.45);
}

.hud-select-group-label {
    padding: 6px 8px 3px;
    font-size: 11px;
    font-weight: 600;
    opacity: 0.65;
}

.hud-select-option {
    display: block;
    width: 100%;
    min-height: 32px;
    padding: 6px 10px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
}

.hud-select-option:hover,
.hud-select-option.is-active {
    background: rgba(var(--brand-accent-light-rgb), 0.22);
    color: var(--brand-accent-light);
}

@media (pointer: coarse) {
    .hud-select-trigger,
    .hud-select-option {
        min-height: 40px;
    }
}

.hud-readonly-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
}

.hud-readonly-wrap .hud-input {
    flex: 1;
    min-width: 0;
}

.hud-copy-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.16);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.35);
    color: var(--brand-accent-light);
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.hud-copy-btn:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.28);
}

.hud-segmented {
    display: flex;
    gap: 6px;
}

.hud-seg-btn {
    flex: 1;
    min-height: 34px;
    padding: 6px 10px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.28);
    color: rgba(226, 246, 236, 0.82);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.hud-seg-btn.active {
    background: var(--brand-accent-light);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 12px rgba(var(--brand-accent-light-rgb), 0.35);
}

.hud-field-error {
    font-size: 11.5px;
    color: color-mix(in srgb, var(--danger) 70%, white);
    line-height: 1.4;
}

.hud-field-hint {
    font-size: 11px;
    color: rgba(var(--brand-accent-light-rgb), 0.78);
    line-height: 1.4;
}

.hud-overlay-portal {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
}

.hud-overlay-status {
    margin: 0;
    padding: 6px 10px;
    border-radius: 5px;
    font-size: 12px;
    line-height: 1.45;
    text-align: center;
}

.hud-overlay-status.is-error {
    background: rgba(var(--danger-rgb), 0.18);
    color: color-mix(in srgb, var(--danger) 62%, white);
}

.hud-overlay-status.is-success {
    background: rgba(var(--brand-accent-light-rgb), 0.18);
    color: var(--brand-accent-light);
}

.hud-overlay-actions {
    padding-top: 2px;
}

.hud-overlay-actions.is-stack {
    flex-direction: column;
    align-items: stretch;
}

.hud-overlay-actions.is-stack .import-crs-btn {
    flex: none;
    width: 100%;
}

.hud-btn-spin {
    animation: rotate-clockwise 0.9s linear infinite;
}

.has-imports .hud-loader { width: 96px; height: 96px; margin-bottom: 20px; }
.has-imports .hud-text-container {
    padding: 16px 28px 8px;
    color: var(--text-on-brand);
}
.import-upload-icon { position: relative; z-index: var(--z-local-raised); color: var(--brand-accent-light); filter: drop-shadow(0 0 6px var(--brand-accent-light)); }
.import-loading-tasks { width: min(340px, calc(100vw - 92px)); max-height: min(45dvh, 320px); min-width: 0; overflow-y: auto; overscroll-behavior: contain; pointer-events: auto; }
.import-loading-task { padding: 12px 0; }
.import-loading-task + .import-loading-task { box-shadow: 0 -1px rgba(var(--brand-accent-light-rgb), .18); }
.import-loading-heading { display: flex; align-items: center; gap: 12px; }
.import-loading-heading strong { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 13px; font-weight: 600; }
.import-loading-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; margin-top: 7px; font-size: 12px; color: var(--brand-accent-light); }
.hud-tag { font-size: 11px; padding: 2px 6px; background: rgba(var(--brand-accent-light-rgb), .15); box-shadow: 0 0 0 1px rgba(var(--brand-accent-light-rgb), .35); color: var(--brand-accent-light); border-radius: 3px; white-space: nowrap; }
.import-progress-counter { font-variant-numeric: tabular-nums; }
.import-progress-message { margin: 8px 0 0; color: var(--brand-accent-light); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.import-cancel {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 30px;
    padding: 4px 7px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--brand-accent-light);
    cursor: pointer;
    transition: background-color .15s ease;
}
.import-cancel:hover { background: rgba(var(--brand-accent-light-rgb), .15); color: var(--text-on-brand); }
.import-cancel:active { background: rgba(var(--brand-accent-light-rgb), .25); }
.import-cancel:focus-visible { outline: 2px solid var(--brand-accent-light); outline-offset: 2px; }
.import-cancel:disabled { cursor: default; opacity: .5; }
.import-progress-bar {
    position: relative;
    width: 100%;
    height: 6px;
    margin-top: 10px;
    overflow: hidden;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), .16);
}
.import-progress-fill {
    position: relative;
    display: block;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--brand-accent), var(--brand-accent-light));
    box-shadow: 0 0 8px rgba(var(--brand-accent-light-rgb), .55);
    transition: width .22s ease-out;
    overflow: hidden;
}
.import-progress-fill::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .45), transparent);
    animation: import-sheen 1.4s ease-in-out infinite;
}
.import-progress-bar.is-indeterminate .import-progress-fill {
    position: absolute;
    top: 0;
    left: 0;
    width: 38%;
    transition: none;
    animation: import-indeterminate 1.25s cubic-bezier(.4, 0, .2, 1) infinite;
}
.import-progress-bar.is-indeterminate .import-progress-fill::after {
    animation: none;
}
@keyframes import-indeterminate {
    0% { transform: translateX(-115%); }
    100% { transform: translateX(285%); }
}
@keyframes import-sheen {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(100%); }
}
@media (prefers-reduced-motion: reduce) {
    .import-progress-fill { transition: none; }
    .import-progress-fill::after,
    .import-progress-bar.is-indeterminate .import-progress-fill { animation: none; }
    .import-progress-bar.is-indeterminate .import-progress-fill { width: 100%; opacity: .55; }
}
/* 非原生坐标系遮罩确认卡片 */
.import-crs-card {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.32);
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12px;
}
.import-crs-card.is-critical {
    background: rgba(var(--danger-rgb), 0.14);
    box-shadow: inset 0 0 0 1px rgba(var(--danger-rgb), 0.45);
}
.import-crs-head {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--warning);
    font-weight: 600;
}
.import-crs-head.is-critical {
    color: var(--danger);
}
.import-crs-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
}
.import-crs-title strong {
    font-size: 13px;
    color: var(--text-on-brand);
}
.import-crs-meta {
    display: flex;
    flex-direction: column;
    gap: 3px;
    color: var(--brand-accent-light);
    font-size: 11.5px;
    line-height: 1.45;
    overflow-wrap: anywhere;
}
.import-crs-warning {
    margin: 0;
    padding: 6px 8px;
    border-radius: 4px;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    background: rgba(var(--warning-rgb), 0.16);
    color: var(--text-on-brand);
    font-size: 11px;
    line-height: 1.45;
}
.import-crs-warning svg {
    flex: none;
    margin-top: 1px;
}
.import-crs-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: rgba(var(--brand-accent-light-rgb), 0.85);
}
.import-crs-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
}
.import-crs-actions.is-dual-mode {
    flex-wrap: wrap;
}
.import-crs-btn.is-cancel-full {
    flex: 1 1 100%;
}
.crs-rec-badge {
    font-size: 10px;
    line-height: 1;
    padding: 2px 5px;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.18);
    color: currentColor;
    white-space: nowrap;
}
.import-crs-btn {
    flex: 1 1 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 6px;
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, filter 0.15s ease, transform 0.12s ease;
    white-space: nowrap;
}
.import-crs-btn:active:not(:disabled) {
    transform: scale(0.98);
}
.import-crs-btn:disabled {
    opacity: 0.52;
    cursor: not-allowed;
}
.import-crs-btn.primary {
    background: var(--brand-accent-light);
    color: var(--brand-primary-dark);
}
.import-crs-btn.primary:hover:not(:disabled) {
    filter: brightness(1.08);
}
.import-crs-btn.danger {
    background: linear-gradient(135deg, var(--danger), var(--danger-dark));
    color: var(--text-on-brand);
}
.import-crs-btn.danger:hover:not(:disabled) {
    filter: brightness(1.08);
}
.import-crs-btn.secondary {
    background: rgba(var(--brand-accent-light-rgb), 0.12);
    color: var(--text-on-brand);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.35);
}
.import-crs-btn.secondary:hover:not(:disabled) {
    background: rgba(var(--brand-accent-light-rgb), 0.22);
}
.import-crs-btn.ghost {
    background: transparent;
    color: rgba(220, 244, 232, 0.85);
}
.import-crs-btn.ghost:hover:not(:disabled) {
    background: rgba(var(--brand-accent-light-rgb), 0.12);
}
.import-crs-btn:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}
.import-crs-btn.danger:focus-visible {
    outline-color: var(--danger);
}
/* 通用长任务进度块（体积云资源加载/导出/下载等） */
.generic-progress { width: min(340px, calc(100vw - 92px)); min-width: 0; margin-top: 10px; pointer-events: auto; }
.generic-progress-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--brand-accent-light); }
.generic-progress progress { display: block; width: 100%; height: 5px; margin-top: 8px; border: 0; border-radius: 2px; accent-color: var(--brand-accent-light); background: rgba(var(--brand-accent-light-rgb), .12); }
.generic-progress progress::-webkit-progress-bar { background: rgba(var(--brand-accent-light-rgb), .12); border-radius: 2px; }
.generic-progress progress::-webkit-progress-value { background: var(--brand-accent-light); border-radius: 2px; }
.generic-progress progress::-moz-progress-bar { background: var(--brand-accent-light); border-radius: 2px; }
/* 统一取消操作栏 */
.loading-cancel-bar {
    display: flex;
    justify-content: center;
    margin-top: 12px;
    pointer-events: auto;
}
.loading-cancel-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 88px;
    min-height: 30px;
    padding: 5px 14px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), 0.14);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.42);
    color: var(--text-on-brand);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.5px;
    cursor: pointer;
    transition: background-color .15s ease, box-shadow .15s ease;
}
.loading-cancel-btn:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.24);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.65);
}
.loading-cancel-btn:active {
    background: rgba(var(--brand-accent-light-rgb), 0.32);
}
.loading-cancel-btn:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}
@media (pointer: coarse) {
    .import-cancel { min-width: 40px; min-height: 40px; }
    .import-cancel svg { width: 16px; height: 16px; }
    .hud-overlay-close { width: 40px; height: 40px; }
    .hud-input { min-height: 42px; font-size: 14px; }
    .hud-copy-btn { width: 42px; height: 42px; }
    .hud-seg-btn { min-height: 40px; font-size: 13.5px; }
    .loading-cancel-btn { min-width: 104px; min-height: 40px; padding: 8px 18px; font-size: 13px; }
    .import-crs-btn { min-height: 42px; font-size: 13.5px; white-space: normal; }
    .loading-shell, .hud-text-container, .import-loading-tasks { min-width: 0; }
}
@media (prefers-reduced-motion: reduce) {
    .ring-outer, .ring-middle, .ring-inner, .radar-sweep, .core-glow, .hud-text-container::before, .hud-btn-spin { animation: none; }
    .loading-fade-enter-active, .loading-fade-leave-active, .import-cancel, .loading-cancel-btn, .hud-choice-btn { transition: none; }
}

.hud-text-container::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 1px;
    background: linear-gradient(90deg, transparent, var(--brand-accent-light), transparent);
    animation: scan-line 2s linear infinite;
}

.loading-title {
    color: var(--text-on-brand);
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 2px;
    text-transform: uppercase;
    text-shadow: 0 0 10px rgba(var(--brand-accent-light-rgb), 0.8);
    position: relative;
}

.loading-subtitle {
    margin-top: 6px;
    display: flex;
    color: var(--brand-primary-lighter);
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    letter-spacing: 1px;
    opacity: 0.9;
}

.dots {
    display: inline-block;
    min-width: 24px;
    text-align: left;
}

@keyframes rotate-clockwise {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
}

@keyframes rotate-counter-clockwise {
    0% { transform: rotate(360deg); }
    100% { transform: rotate(0deg); }
}

@keyframes pulse-triangle {
    0%, 100% {
        transform: scale(0.85);
        opacity: 0.6;
        filter: drop-shadow(0 0 4px rgba(var(--brand-accent-rgb), 0.5));
    }
    50% {
        transform: scale(1.05) rotate(180deg);
        opacity: 1;
        filter: drop-shadow(0 0 12px rgba(var(--brand-accent-rgb), 0.9));
    }
}

@keyframes core-pulse {
    0%, 100% { opacity: 0.4; transform: scale(0.8); }
    50% { opacity: 0.8; transform: scale(1.5); }
}

@keyframes scan-line {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(100%); }
}

.loading-fade-enter-active,
.loading-fade-leave-active {
    transition: opacity 0.25s ease, transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.loading-fade-enter-from,
.loading-fade-leave-to {
    opacity: 0;
    transform: translateY(14px) scale(0.95);
}
</style>
