<template>
    <div class="user-config-panel">
        <!-- ── 接入凭据 ── -->
        <section class="cfg-card">
            <div
                class="cfg-card-head"
                role="button"
                tabindex="0"
                @click="toggleSection('credentials')"
                @keydown.enter.prevent="toggleSection('credentials')"
            >
                <KeyRound
                    :size="14"
                    class="cfg-card-icon"
                />
                <span class="cfg-card-title">{{ t('chat.configTitle') }}</span>
                <span
                    v-if="config.isPersonalMode"
                    class="cfg-badge"
                >{{ t('chat.personalKeyEnabled') }}</span>
                <ChevronDown
                    :size="14"
                    class="cfg-collapse-icon"
                    :class="{ open: openSections.credentials }"
                />
            </div>

            <div v-show="openSections.credentials">
                <label class="cfg-field">
                    <span class="cfg-label">API Key</span>
                    <div class="cfg-input-wrap">
                        <input
                            ref="apiKeyInputRef"
                            v-model="config.userConfigDraft.api_key"
                            :type="showKey ? 'text' : 'password'"
                            class="cfg-input"
                            :placeholder="t('chat.apiKeyPlaceholder')"
                            name="agent-personal-api-key"
                            autocomplete="new-password"
                        />
                        <button
                            type="button"
                            class="cfg-input-btn"
                            :title="showKey ? t('chat.hide') : t('chat.show')"
                            @click="showKey = !showKey"
                        >
                            <EyeOff
                                v-if="showKey"
                                :size="14"
                            />
                            <Eye
                                v-else
                                :size="14"
                            />
                        </button>
                    </div>
                    <span class="cfg-hint">{{ t('chat.apiKeyHint') }}</span>
                </label>

                <label class="cfg-field">
                    <span class="cfg-label">Base URL</span>
                    <div class="cfg-input-wrap">
                        <Globe
                            :size="13"
                            class="cfg-input-icon"
                        />
                        <input
                            v-model="config.userConfigDraft.base_url"
                            class="cfg-input with-icon"
                            placeholder="https://api.xxx.com/v1"
                        />
                    </div>
                </label>

                <div class="cfg-field cfg-switch-field">
                    <div class="cfg-switch-row">
                        <span class="cfg-label">{{ t('chat.directBrowserLabel') }}</span>
                        <button
                            type="button"
                            role="switch"
                            class="cfg-switch"
                            :class="{ on: config.directBrowser !== false }"
                            :aria-checked="config.directBrowser !== false"
                            :aria-label="t('chat.directBrowserLabel')"
                            @click="toggleDirectBrowser"
                        >
                            <span class="cfg-switch-thumb" />
                        </button>
                    </div>
                    <span class="cfg-hint">{{ t('chat.directBrowserHint') }}</span>
                </div>
            </div>
        </section>

        <!-- ── 模型 ── -->
        <section class="cfg-card">
            <div
                class="cfg-card-head"
                role="button"
                tabindex="0"
                @click="toggleSection('model')"
                @keydown.enter.prevent="toggleSection('model')"
            >
                <Boxes
                    :size="14"
                    class="cfg-card-icon"
                />
                <span class="cfg-card-title">{{ t('chat.model') }}</span>
                <button
                    type="button"
                    class="cfg-head-btn"
                    :disabled="config.isLoadingModels"
                    :title="t('chat.refreshModels')"
                    @click.stop="refreshModels"
                >
                    <RefreshCw
                        :size="13"
                        :class="{ spin: config.isLoadingModels }"
                    />
                </button>
                <ChevronDown
                    :size="14"
                    class="cfg-collapse-icon"
                    :class="{ open: openSections.model }"
                />
            </div>

            <div
                v-show="openSections.model"
                class="cfg-field"
            >
                <div class="cfg-input-wrap model-combo">
                    <input
                        ref="modelInputRef"
                        v-model="config.userConfigDraft.model"
                        class="cfg-input"
                        :placeholder="t('chat.modelPlaceholder')"
                        autocomplete="off"
                        @focus="openModelDropdown"
                        @blur="onModelInputBlur"
                        @input="onModelQueryInput"
                    />
                    <button
                        type="button"
                        class="cfg-input-btn"
                        :title="t('chat.expandModels')"
                        @click.stop="toggleModelDropdown"
                    >
                        <ChevronDown
                            :size="14"
                            :class="['combo-chevron', { open: showModelDropdown }]"
                        />
                    </button>
                    <div
                        v-if="showModelDropdown && filteredModels.length"
                        class="model-dropdown"
                        @mousedown.prevent
                    >
                        <div
                            v-for="m in filteredModels"
                            :key="m.id"
                            class="model-dropdown-item"
                            :class="{ selected: m.id === config.userConfigDraft.model }"
                            @mousedown.prevent="pickModel(m.id)"
                        >
                            <span class="model-name">{{ m.name || m.id }}</span>
                            <span
                                v-if="m._isFallback"
                                class="model-tag"
                            >{{ t('chat.currentTag') }}</span>
                            <span
                                v-else-if="m.source === 'upstream'"
                                class="model-tag upstream"
                            >{{ t('chat.upstreamTag') }}</span>
                        </div>
                    </div>
                    <!-- 模型列表骨架（V3.7.25）：拉取中且尚无结果时，下拉框原本完全不渲染，
                         用户点开只看到空白。这里按 .model-dropdown-item 的行高预占 3 行。 -->
                    <div
                        v-if="showModelDropdown && !filteredModels.length && config.isLoadingModels"
                        class="model-dropdown model-dropdown--skeleton"
                        role="status"
                        aria-busy="true"
                        :aria-label="t('chat.refreshModels')"
                    >
                        <div
                            v-for="i in 3"
                            :key="`sk-model-${i}`"
                            class="model-sk-row"
                            aria-hidden="true"
                        >
                            <span
                                class="sk sk-line"
                                :style="{ width: `${58 - i * 8}%` }"
                            ></span>
                            <span class="sk sk-pill model-sk-tag"></span>
                        </div>
                    </div>
                </div>
                <span class="cfg-hint">{{ config.modelLoadHint || t('chat.modelLoadHint') }}</span>
            </div>
        </section>

        <!-- ── 生成参数 ── -->
        <section class="cfg-card">
            <div
                class="cfg-card-head"
                role="button"
                tabindex="0"
                @click="toggleSection('params')"
                @keydown.enter.prevent="toggleSection('params')"
            >
                <SlidersHorizontal
                    :size="14"
                    class="cfg-card-icon"
                />
                <span class="cfg-card-title">{{ t('chat.generateParams') }}</span>
                <ChevronDown
                    :size="14"
                    class="cfg-collapse-icon"
                    :class="{ open: openSections.params }"
                />
            </div>

            <div v-show="openSections.params">
                <div class="cfg-field">
                    <div class="cfg-label-row">
                        <span class="cfg-label">Temperature</span>
                        <span class="cfg-value-chip">{{ Number(config.userConfigDraft.temperature ?? 1).toFixed(1)
                            }}</span>
                    </div>
                    <input
                        v-model.number="config.userConfigDraft.temperature"
                        type="range"
                        min="0"
                        max="2"
                        step="0.1"
                        class="cfg-slider"
                    />
                    <div class="cfg-slider-marks">
                        <span>{{ t('chat.precise') }}</span>
                        <span>{{ t('chat.balanced') }}</span>
                        <span>{{ t('chat.creative') }}</span>
                    </div>
                </div>

                <div class="cfg-grid-2">
                    <label class="cfg-field">
                        <span class="cfg-label">Max Tokens</span>
                        <input
                            v-model.number="config.userConfigDraft.max_tokens"
                            type="number"
                            min="1"
                            max="131072"
                            class="cfg-input"
                        />
                    </label>
                    <label class="cfg-field">
                        <span class="cfg-label">{{ t('chat.timeout') }}</span>
                        <input
                            v-model.number="config.userConfigDraft.timeout_seconds"
                            type="number"
                            min="5"
                            max="180"
                            class="cfg-input"
                        />
                    </label>
                </div>

                <!-- V3.7.25：流式模式（default 跟随管理员配置，用户可覆盖）
                     V3.7.25 CR：用 ThemedSelect 替代原生 <select>——CheckUiConventions 门禁
                     统计「原生 <select>」为只降不增的棘轮指标，本批新增会直接导致门禁失败，
                     且原生下拉在触屏档无法保证 ≥40px 触达区。 -->
                <label class="cfg-field">
                    <span class="cfg-label">{{ t('panelUx.streamMode') }}</span>
                    <ThemedSelect
                        :model-value="config.streamMode"
                        :options="streamModeOptions"
                        :aria-label="t('panelUx.streamMode')"
                        @change="onStreamModeChange"
                    />
                    <span class="cfg-hint">{{ config.adminStreamMode === 'off' ? t('panelUx.streamModeAdminOff') :
                        t('panelUx.streamModeHint') }}</span>
                </label>

                <!-- V3.7.8：Extra Body（高级）——自备端点的思考开关等上游特定参数注入通道 -->
                <label class="cfg-field">
                    <span class="cfg-label">{{ t('panelUx.extraBodyAdvanced') }}</span>
                    <textarea
                        class="cfg-input cfg-extra-body"
                        rows="3"
                        :value="extraBodyText"
                        :placeholder="t('chat.extraBodyPlaceholder')"
                        @input="onExtraBodyInput($event)"
                    ></textarea>
                    <span class="cfg-hint">{{ t('chat.extraBodyHint') }}</span>
                </label>
            </div>
        </section>

        <!-- ── 系统提示词 ── -->
        <section class="cfg-card">
            <div
                class="cfg-card-head"
                role="button"
                tabindex="0"
                @click="toggleSection('prompt')"
                @keydown.enter.prevent="toggleSection('prompt')"
            >
                <MessageSquareText
                    :size="14"
                    class="cfg-card-icon"
                />
                <span class="cfg-card-title">{{ t('chat.systemPrompt') }}</span>
                <span class="cfg-card-caption">{{ t('chat.systemPromptCaption') }}</span>
                <ChevronDown
                    :size="14"
                    class="cfg-collapse-icon"
                    :class="{ open: openSections.prompt }"
                />
            </div>
            <div v-show="openSections.prompt">
                <textarea
                    v-model="config.userConfigDraft.system_prompt"
                    rows="2"
                    class="cfg-textarea"
                    :placeholder="t('chat.systemPromptPlaceholder')"
                ></textarea>
            </div>
        </section>

        <!-- ── 操作区 ── -->
        <div class="cfg-actions">
            <button
                type="button"
                class="cfg-primary-btn"
                :disabled="config.userConfigSaving"
                @click="config.saveUserConfig()"
            >
                <Save :size="16" />
                {{ config.userConfigSaving ? t('chat.saving') : t('chat.saveConfig') }}
            </button>
            <button
                type="button"
                class="cfg-text-btn"
                :disabled="config.userConfigSaving"
                :title="t('chat.clearKeyTitle')"
                @click="config.clearPersonalKey()"
            >
                <Trash2 :size="15" />
                {{ t('chat.clearKey') }}
            </button>
            <button
                type="button"
                class="cfg-text-btn"
                :disabled="config.userConfigSaving"
                :title="t('chat.resetDefaultTitle')"
                @click="config.resetProviderOverrides()"
            >
                <RotateCcw :size="15" />
                {{ t('chat.resetDefault') }}
            </button>
        </div>
    </div>
</template>

<script lang="ts" src="./ChatConfigPanel.ts"></script>

<style scoped>
.user-config-panel {
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    background: var(--bg-secondary);
    padding: 10px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

/* ========== 分组卡片 ========== */
.cfg-card {
    background: var(--bg-primary);
    border-radius: 10px;
    padding: 10px 12px 11px;
    box-shadow: var(--shadow-float);
}

.cfg-card-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
    cursor: pointer;
    user-select: none;
}

.cfg-collapse-icon {
    margin-left: auto;
    flex-shrink: 0;
    color: var(--text-muted);

    transition: transform 0.18s ease;
}

.cfg-collapse-icon.open {
    transform: rotate(180deg);
}

.cfg-card-icon {
    color: var(--brand-primary);
    flex-shrink: 0;
}

.cfg-card-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-primary);
}

.cfg-card-caption {
    font-size: 11px;
    color: var(--text-muted);
    margin-left: auto;
}

.cfg-badge {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.3);
    border-radius: 999px;
    padding: 1px 8px;
}

.cfg-head-btn {
    width: 24px;
    height: 24px;
    border: none;
    background: none;
    border-radius: 6px;
    color: var(--text-secondary);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;

    transition: background 0.15s, border-radius 0.15s, color 0.15s, height 0.15s, width 0.15s;
}

.cfg-head-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.cfg-head-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.spin {
    animation: cfgSpin 0.9s linear infinite;
}

@keyframes cfgSpin {
    to {
        transform: rotate(360deg);
    }
}

/* ========== 字段 ========== */
.cfg-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 8px;
}

.cfg-card .cfg-field:last-child,
.cfg-card .cfg-grid-2:last-child {
    margin-bottom: 0;
}

.cfg-label {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--text-secondary);
}

.cfg-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.cfg-value-chip {
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-radius: 6px;
    padding: 1px 8px;
    font-variant-numeric: tabular-nums;
}

.cfg-hint {
    font-size: 10.5px;
    line-height: 1.5;
    color: var(--text-muted);
}

.cfg-grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 8px;
}

/* ========== 输入控件 ========== */
.cfg-input-wrap {
    position: relative;
    display: flex;
    align-items: center;
}

.cfg-input {
    width: 100%;
    border: 1px solid var(--border-light);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12.5px;
    font-family: inherit;
    color: var(--text-primary);
    background: var(--bg-secondary);
    box-sizing: border-box;
    transition: border-color 0.15s, box-shadow 0.15s, background-color 0.15s;
}

.cfg-input.with-icon {
    padding-left: 28px;
}

/* V3.7.25 CR：原 .cfg-select（原生 <select> 行高对齐）已随控件换成 ThemedSelect 而删除——
   ThemedSelect 自带主题样式与触屏档 ≥40px 触达区，无需再叠一层。 */

.cfg-input:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.5);
}

.cfg-input:focus {
    outline: none;
    border-color: var(--brand-primary);
    background: var(--bg-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.1);
}

.cfg-input-icon {
    position: absolute;
    left: 9px;
    color: var(--text-muted);
    pointer-events: none;
}

/* 输入框内嵌按钮（显隐 Key / 下拉箭头） */
.cfg-input-btn {
    position: absolute;
    right: 4px;
    width: 24px;
    height: 24px;
    border: none;
    background: none;
    border-radius: 6px;
    color: var(--text-muted);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;

    transition: background 0.15s, border-radius 0.15s, color 0.15s, height 0.15s, right 0.15s, width 0.15s;
}

.cfg-input-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.combo-chevron {
    transition: transform 0.18s ease;
}

.combo-chevron.open {
    transform: rotate(180deg);
}

.cfg-textarea {
    width: 100%;
    border: 1px solid var(--border-light);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12.5px;
    line-height: 1.55;
    font-family: inherit;
    color: var(--text-primary);
    background: var(--bg-secondary);
    box-sizing: border-box;
    resize: vertical;
    min-height: 62px;
    transition: border-color 0.15s, box-shadow 0.15s, background-color 0.15s;
}

.cfg-textarea:focus {
    outline: none;
    border-color: var(--brand-primary);
    background: var(--bg-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.1);
}

/* ========== Temperature 滑杆 ========== */
.cfg-slider {
    width: 100%;
    accent-color: var(--brand-primary);
    cursor: pointer;
    margin: 2px 0 0;
}

.cfg-slider-marks {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--text-muted);
    user-select: none;
}

/* ========== 模型下拉 ========== */
.model-combo .cfg-input {
    padding-right: 30px;
}

.model-dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    background: var(--bg-primary);
    border-radius: 8px;
    max-height: 200px;
    overflow-y: auto;
    z-index: var(--z-float);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 10px 24px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
}

.model-dropdown-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;

    transition: background 0.12s;
}

.model-dropdown-item:hover {
    background: rgba(var(--brand-primary-rgb), 0.07);
}

.model-dropdown-item.selected {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.model-dropdown-item.selected .model-name {
    color: var(--brand-primary-dark);
    font-weight: 600;
}

/* 模型列表骨架（V3.7.25）：行高对齐 .model-dropdown-item 的 7px 内边距 + 12px 字号 */
.model-sk-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 10px;
    min-height: 30px;
}

.model-sk-tag {
    width: 34px;
    height: 12px;
    margin-left: auto;
    border-radius: 4px;
}

.model-name {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-primary);
}

.model-tag {
    flex-shrink: 0;
    font-size: 10px;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-radius: 4px;
    padding: 0 5px;
    line-height: 16px;
}

.model-tag.upstream {
    color: var(--info-dark);
    background: var(--state-info-bg);
}

/* ========== 操作区 ========== */
.cfg-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

.cfg-primary-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: none;
    border-radius: 8px;
    padding: 8px 14px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(var(--brand-primary-rgb), 0.3);

    transition: background 0.15s, border-radius 0.15s, box-shadow 0.15s, color 0.15s, font-size 0.15s, font-weight 0.15s, gap 0.15s, padding 0.15s;
}

.cfg-primary-btn:hover:not(:disabled) {
    filter: brightness(1.06);
    transform: translateY(-1px);
}

.cfg-primary-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
}

.cfg-text-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: none;
    background: none;
    border-radius: 7px;
    padding: 7px 8px;
    color: var(--text-secondary);
    font-size: 11.5px;
    cursor: pointer;

    transition: background 0.15s, border-radius 0.15s, color 0.15s, font-size 0.15s, gap 0.15s, padding 0.15s;
}

.cfg-text-btn:hover:not(:disabled) {
    background: rgba(var(--danger-rgb), 0.07);
    color: var(--danger);
}

.cfg-text-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.cfg-switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.cfg-switch {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 38px;
    height: 22px;
    padding: 2px;
    border: none;
    border-radius: 999px;
    background: var(--border-primary);
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.16s ease;
}

.cfg-switch.on {
    background: var(--brand-primary);
}

.cfg-switch-thumb {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
    transform: translateX(0);
    transition: transform 0.16s ease;
}

.cfg-switch.on .cfg-switch-thumb {
    transform: translateX(16px);
}

.cfg-switch:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

@media (pointer: coarse) {

    .cfg-head-btn,
    .cfg-input-btn,
    .cfg-primary-btn,
    .cfg-text-btn,
    .cfg-switch {
        min-height: 40px;
        min-width: 40px;
    }

    .cfg-switch {
        justify-content: flex-start;
        width: 52px;
        background: transparent;
    }

    .cfg-switch::before {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        top: 50%;
        height: 24px;
        transform: translateY(-50%);
        border-radius: 999px;
        background: var(--border-primary);
        transition: background-color 0.16s ease;
    }

    .cfg-switch.on::before {
        background: var(--brand-primary);
    }

    .cfg-switch-thumb {
        position: relative;
        margin-left: 1px;
    }

    .cfg-switch.on .cfg-switch-thumb {
        transform: translateX(28px);
    }
}
</style>
