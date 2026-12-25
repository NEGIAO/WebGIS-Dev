<template>
    <div
        id="admin-panel-agent"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="admin-tab-agent"
    >
        <!-- 卡片 1：LLM 对话参数配置 -->
        <section class="card">
            <div class="card-header">
                <div class="card-head-main">
                    <h3 class="card-title">
                        <MonitorDot
                            :size="16"
                            aria-hidden="true"
                        />
                        {{ t('admin.llmConfigTitle') }}
                    </h3>
                </div>
                <div
                    v-if="loadingAgentConfig"
                    class="status-indicator"
                >
                    <span class="spinner"></span>
                    {{ t('admin.loadingAgentConfig') }}
                </div>
            </div>
            <p class="card-note">{{ t('admin.llmConfigDesc') }}</p>

            <div
                v-if="!loadingAgentConfig"
                class="form-stack"
            >
                <div class="section">
                    <h4 class="section-title">{{ t('admin.agentEndpointSection') }}</h4>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-base-url"
                            >Base URL</label>
                            <input
                                id="agent-base-url"
                                :value="agentConfigDraft.base_url"
                                class="form-input"
                                type="text"
                                placeholder="https://api.example.com/v1"
                                @input="updateText('base_url', $event)"
                            />
                        </div>
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-model"
                            >{{ t('admin.agentModelLabel') }}</label>
                            <input
                                id="agent-model"
                                :value="agentConfigDraft.model"
                                class="form-input"
                                type="text"
                                :placeholder="t('admin.modelRandomPlaceholder')"
                                @input="updateText('model', $event)"
                            />
                        </div>
                    </div>
                    <div class="form-group">
                        <label
                            class="field-label"
                            for="agent-available-models"
                        >{{ t('admin.availableModels') }}</label>
                        <textarea
                            id="agent-available-models"
                            :value="agentConfigDraft.available_models_text"
                            class="form-textarea monospace"
                            rows="2"
                            placeholder="qwen-plus&#10;deepseek-chat&#10;gpt-4o-mini"
                            @input="updateText('available_models_text', $event)"
                        ></textarea>
                    </div>
                </div>

                <div class="section">
                    <h4 class="section-title">{{ t('admin.agentHyperSection') }}</h4>
                    <div class="form-grid-4">
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-timeout"
                            >Timeout (s)</label>
                            <input
                                id="agent-timeout"
                                :value="agentConfigDraft.timeout_seconds"
                                class="form-input"
                                type="number"
                                min="5"
                                max="180"
                                @input="updateNumber('timeout_seconds', $event)"
                            />
                        </div>
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-max-tokens"
                            >Max Tokens</label>
                            <input
                                id="agent-max-tokens"
                                :value="agentConfigDraft.max_tokens"
                                class="form-input"
                                type="number"
                                min="1"
                                max="131072"
                                @input="updateNumber('max_tokens', $event)"
                            />
                        </div>
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-temperature"
                            >Temperature</label>
                            <input
                                id="agent-temperature"
                                :value="agentConfigDraft.temperature"
                                class="form-input"
                                type="number"
                                min="0"
                                max="2"
                                step="0.1"
                                @input="updateNumber('temperature', $event)"
                            />
                        </div>
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-top-p"
                            >Top P</label>
                            <input
                                id="agent-top-p"
                                :value="agentConfigDraft.top_p"
                                class="form-input"
                                type="number"
                                min="0"
                                max="1"
                                step="0.01"
                                @input="updateNumber('top_p', $event)"
                            />
                        </div>
                    </div>
                </div>

                <div class="section">
                    <h4 class="section-title">{{ t('admin.agentPromptSection') }}</h4>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-system-prompt"
                            >{{ t('admin.agentSystemPromptLabel') }}</label>
                            <textarea
                                id="agent-system-prompt"
                                :value="agentConfigDraft.system_prompt"
                                class="form-textarea"
                                rows="3"
                                :placeholder="t('admin.systemPromptPlaceholder')"
                                @input="updateText('system_prompt', $event)"
                            ></textarea>
                        </div>
                        <div class="form-group">
                            <label
                                class="field-label"
                                for="agent-extra-body"
                            >{{ t('admin.agentExtraBodyLabel') }}</label>
                            <textarea
                                id="agent-extra-body"
                                :value="agentConfigDraft.extra_body"
                                class="form-textarea monospace"
                                rows="3"
                                placeholder="{}"
                                @input="updateText('extra_body', $event)"
                            ></textarea>
                        </div>
                    </div>
                </div>

                <div class="form-actions-right border-top-pt">
                    <button
                        class="btn btn-soft"
                        type="button"
                        :disabled="submittingAgentConfig"
                        @click="emit('load-agent-config')"
                    >
                        <RefreshCw
                            :size="14"
                            aria-hidden="true"
                        />
                        {{ t('admin.reload') }}
                    </button>
                    <button
                        class="btn btn-primary"
                        type="button"
                        :disabled="submittingAgentConfig"
                        @click="emit('save-agent-config')"
                    >
                        <Save
                            :size="14"
                            aria-hidden="true"
                        />
                        {{
                            submittingAgentConfig
                                ? t('common.saving')
                                : t('admin.saveLLMParams')
                        }}
                    </button>
                </div>
            </div>
        </section>

        <!-- 卡片 2：地图默认底图配置 -->
        <section class="card">
            <div class="card-header">
                <div class="card-head-main">
                    <h3 class="card-title">
                        <Globe
                            :size="16"
                            aria-hidden="true"
                        />
                        {{ t('admin.mapDefaultConfig') }}
                    </h3>
                </div>
                <div
                    v-if="loadingBasemap"
                    class="status-indicator"
                >
                    <span class="spinner"></span>
                    {{ t('admin.loadingBasemap') }}
                </div>
            </div>
            <p class="card-note">{{ t('admin.mapDefaultDesc') }}</p>

            <div
                v-if="!loadingBasemap"
                class="form-inline-action"
            >
                <div class="form-group flex-1">
                    <span class="field-label">{{ t('admin.defaultBasemapPreset') }}</span>
                    <ThemedSelect
                        class="basemap-select"
                        :model-value="defaultBasemapIndex"
                        :options="basemapSelectOptions"
                        :aria-label="t('admin.defaultBasemapPreset')"
                        @change="emit('select-basemap', Number($event))"
                    />
                </div>
                <div class="inline-buttons">
                    <button
                        class="btn btn-soft"
                        type="button"
                        :disabled="submittingBasemap"
                        @click="emit('reset-default-basemap')"
                    >
                        <RotateCcw
                            :size="14"
                            aria-hidden="true"
                        />
                        {{ t('admin.resetDefault') }}
                    </button>
                    <button
                        class="btn btn-primary"
                        type="button"
                        :disabled="submittingBasemap"
                        @click="emit('save-default-basemap')"
                    >
                        <Save
                            :size="14"
                            aria-hidden="true"
                        />
                        {{ submittingBasemap ? t('common.saving') : t('admin.save') }}
                    </button>
                </div>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import { Globe, MonitorDot, RefreshCw, RotateCcw, Save } from '@lucide/vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';

defineProps<{
    agentConfigDraft: Record<string, any>;
    loadingAgentConfig: boolean;
    submittingAgentConfig: boolean;
    loadingBasemap: boolean;
    submittingBasemap: boolean;
    defaultBasemapIndex: number;
    basemapSelectOptions: Array<{ value: number; label: string }>;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'update-draft', key: string, value: string | number): void;
    (e: 'load-agent-config'): void;
    (e: 'save-agent-config'): void;
    (e: 'select-basemap', index: number): void;
    (e: 'reset-default-basemap'): void;
    (e: 'save-default-basemap'): void;
}>();

function updateText(key: string, event: Event) {
    emit('update-draft', key, (event.target as HTMLInputElement | HTMLTextAreaElement).value);
}

function updateNumber(key: string, event: Event) {
    const raw = (event.target as HTMLInputElement).value;
    const parsed = parseFloat(raw);
    emit('update-draft', key, Number.isNaN(parsed) ? raw : parsed);
}
</script>
