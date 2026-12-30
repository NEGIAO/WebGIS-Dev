<template>
    <div class="api-keys-container">
        <div class="keys-header">
            <h2>
                <KeyRound
                    :size="20"
                    aria-hidden="true"
                />{{ t('apiKeys.title') }}
            </h2>
            <p class="subtitle">{{ t('apiKeys.subtitle') }}</p>
            <p class="subtitle layer-note">{{ t('apiKeys.keyNote') }}</p>
        </div>

        <div class="keys-section">
            <!-- 密钥卡骨架（V3.7.25）：按 .keys-grid 的列模板预占 3 张卡，
                 每张卡复刻「头部标题 + 状态徽标 + 两行内容」的真实结构 -->
            <div
                v-if="loading"
                class="keys-grid keys-skeleton"
                role="status"
                aria-busy="true"
                :aria-label="t('apiKeys.loading')"
            >
                <div
                    v-for="i in 3"
                    :key="`sk-key-${i}`"
                    class="sk-card"
                    aria-hidden="true"
                >
                    <div class="sk-row">
                        <span class="sk sk-line-lg sk-w-40"></span>
                        <span class="sk sk-pill keys-sk-badge"></span>
                    </div>
                    <div class="sk-stack">
                        <span class="sk sk-line sk-w-90"></span>
                        <span class="sk sk-line sk-w-60"></span>
                        <span class="sk sk-bar sk-w-70"></span>
                    </div>
                </div>
            </div>

            <div
                v-else
                class="keys-grid"
            >
                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <MapPinned
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.amapKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.amap_key?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.amap_key?.is_set ? t('apiKeys.configured') : t('apiKeys.notConfigured') }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'amap_key'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.amap_key"
                                :placeholder="t('apiKeys.amapKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('amap_key')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('amap_key') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.amap_key?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('amap_key')"
                                >
                                    {{ isRevealed('amap_key') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.amap_key?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('amap_key')"
                                >
                                    {{ copiedKey === 'amap_key' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('amap_key')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.amap_key?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('amap_key')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">
                                {{ t('apiKeys.getAmapKey') }}
                                <a
                                    href="https://lbs.amap.com/api/webservice/guide/create-project/api-key"
                                    target="_blank"
                                >
                                    {{ t('apiKeys.amapPlatform') }}
                                </a>
                            </p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.amap_key?.updated_at) }) }}
                    </div>
                </div>

                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <Bot
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.agentKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.agent_api_key?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.agent_api_key?.is_set ? t('apiKeys.configured') : t('apiKeys.notConfigured')
                            }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'agent_api_key'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.agent_api_key"
                                :placeholder="t('apiKeys.agentKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('agent_api_key')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('agent_api_key') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.agent_api_key?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('agent_api_key')"
                                >
                                    {{ isRevealed('agent_api_key') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.agent_api_key?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('agent_api_key')"
                                >
                                    {{ copiedKey === 'agent_api_key' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('agent_api_key')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.agent_api_key?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('agent_api_key')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">{{ t('apiKeys.agentKeyHint') }}</p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.agent_api_key?.updated_at) }) }}
                    </div>
                </div>

                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <Globe2
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.tiandituKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.tianditu_tk?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.tianditu_tk?.is_set ? t('apiKeys.configured') : t('apiKeys.notConfigured') }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'tianditu_tk'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.tianditu_tk"
                                :placeholder="t('apiKeys.tiandituKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('tianditu_tk')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('tianditu_tk') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.tianditu_tk?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('tianditu_tk')"
                                >
                                    {{ isRevealed('tianditu_tk') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.tianditu_tk?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('tianditu_tk')"
                                >
                                    {{ copiedKey === 'tianditu_tk' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('tianditu_tk')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.tianditu_tk?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('tianditu_tk')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">{{ t('apiKeys.tiandituKeyHint') }}</p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.tianditu_tk?.updated_at) }) }}
                    </div>
                </div>

                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <KeyRound
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.ovitalKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.ovital_tdtkey?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.ovital_tdtkey?.is_set ? t('apiKeys.configured') : t('apiKeys.notConfigured')
                            }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'ovital_tdtkey'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.ovital_tdtkey"
                                :placeholder="t('apiKeys.ovitalKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('ovital_tdtkey')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('ovital_tdtkey') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.ovital_tdtkey?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('ovital_tdtkey')"
                                >
                                    {{ isRevealed('ovital_tdtkey') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.ovital_tdtkey?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('ovital_tdtkey')"
                                >
                                    {{ copiedKey === 'ovital_tdtkey' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('ovital_tdtkey')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.ovital_tdtkey?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('ovital_tdtkey')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">{{ t('apiKeys.ovitalKeyHint') }}</p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.ovital_tdtkey?.updated_at) }) }}
                    </div>
                </div>

                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <KeyRound
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.henuArcgisKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.henu_arcgis_token?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.henu_arcgis_token?.is_set ? t('apiKeys.configured') :
                                t('apiKeys.notConfigured') }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'henu_arcgis_token'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.henu_arcgis_token"
                                :placeholder="t('apiKeys.henuArcgisKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('henu_arcgis_token')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('henu_arcgis_token') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.henu_arcgis_token?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('henu_arcgis_token')"
                                >
                                    {{ isRevealed('henu_arcgis_token') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.henu_arcgis_token?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('henu_arcgis_token')"
                                >
                                    {{ copiedKey === 'henu_arcgis_token' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('henu_arcgis_token')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.henu_arcgis_token?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('henu_arcgis_token')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">{{ t('apiKeys.henuArcgisKeyHint') }}</p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.henu_arcgis_token?.updated_at) }) }}
                    </div>
                </div>

                <div class="key-card">
                    <div class="key-header">
                        <h3>
                            <Snowflake
                                :size="16"
                                aria-hidden="true"
                            />{{ t('apiKeys.cesiumKey') }}
                        </h3>
                        <span :class="['status-badge', keysStatus.cesium_ion_token?.is_set ? 'set' : 'unset']">
                            {{ keysStatus.cesium_ion_token?.is_set ? t('apiKeys.configured') :
                                t('apiKeys.notConfigured') }}
                        </span>
                    </div>
                    <div class="key-body">
                        <div
                            v-if="editingKey === 'cesium_ion_token'"
                            class="edit-form"
                        >
                            <textarea
                                v-model="editValues.cesium_ion_token"
                                :placeholder="t('apiKeys.cesiumKeyPlaceholder')"
                                rows="3"
                                class="key-input"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveKey('cesium_ion_token')"
                                >{{ t('apiKeys.save') }}</button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelEdit"
                                >{{ t('apiKeys.cancel') }}</button>
                            </div>
                        </div>
                        <div
                            v-else
                            class="key-display"
                        >
                            <p class="key-value mono">
                                {{ displayKeyValue('cesium_ion_token') }}
                            </p>
                            <div class="key-actions">
                                <button
                                    v-if="keysStatus.cesium_ion_token?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="toggleReveal('cesium_ion_token')"
                                >
                                    {{ isRevealed('cesium_ion_token') ? t('apiKeys.hide') : t('apiKeys.reveal') }}
                                </button>
                                <button
                                    v-if="keysStatus.cesium_ion_token?.is_set"
                                    type="button"
                                    class="btn btn-edit"
                                    @click="copyKey('cesium_ion_token')"
                                >
                                    {{ copiedKey === 'cesium_ion_token' ? t('apiKeys.copied') : t('apiKeys.copy') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-edit"
                                    @click="startEdit('cesium_ion_token')"
                                >{{ t('apiKeys.edit') }}</button>
                                <button
                                    v-if="keysStatus.cesium_ion_token?.is_set"
                                    type="button"
                                    class="btn btn-delete"
                                    @click="deleteKey('cesium_ion_token')"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                            <p class="key-hint">{{ t('apiKeys.cesiumKeyHint') }}</p>
                        </div>
                    </div>
                    <div class="key-footer">
                        {{ t('apiKeys.lastUpdated', { time: formatTime(keysStatus.cesium_ion_token?.updated_at) }) }}
                    </div>
                </div>
            </div>

            <div
                v-if="!loading"
                class="backup-token-section"
            >
                <div class="section-header-row">
                    <h3>
                        <RefreshCcw
                            :size="16"
                            aria-hidden="true"
                        />{{ t('apiKeys.backupPoolTitle') }}
                    </h3>
                    <p class="config-note">{{ t('apiKeys.backupPoolNote') }}</p>
                </div>
                <div class="backup-grid">
                    <div
                        v-for="item in managedApiKeys"
                        :key="item.key"
                        class="backup-card"
                    >
                        <div class="backup-card-head">
                            <strong>{{ item.label }}</strong>
                            <span>{{ t('apiKeys.backupCount', { count: getBackupCount(item.key) }) }}</span>
                        </div>
                        <div
                            v-if="getBackups(item.key).length"
                            class="backup-list"
                        >
                            <div
                                v-for="backup in getBackups(item.key)"
                                :key="backup.id"
                                class="backup-row"
                            >
                                <span>{{ t('apiKeys.backupItemSet', { n: Number(backup.priority || 0) + 1 }) }}</span>
                                <button
                                    type="button"
                                    class="btn btn-delete btn-compact"
                                    @click="deleteBackupKey(item.key, backup.id)"
                                >
                                    {{ t('apiKeys.delete') }}
                                </button>
                            </div>
                        </div>
                        <p
                            v-else
                            class="backup-empty"
                        >{{ t('apiKeys.backupEmpty') }}</p>

                        <div
                            v-if="editingBackupKey === item.key"
                            class="backup-edit"
                        >
                            <textarea
                                v-model="backupEditValues[item.key]"
                                class="key-input"
                                rows="2"
                                :placeholder="t('apiKeys.backupPlaceholder', { label: item.label })"
                            ></textarea>
                            <div class="button-group">
                                <button
                                    type="button"
                                    class="btn btn-save"
                                    @click="saveBackupKey(item.key)"
                                >
                                    {{ t('apiKeys.saveBackup') }}
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-cancel"
                                    @click="cancelBackupEdit"
                                >
                                    {{ t('apiKeys.cancel') }}
                                </button>
                            </div>
                        </div>
                        <button
                            v-else
                            type="button"
                            class="btn btn-edit"
                            @click="startBackupEdit(item.key)"
                        >
                            {{ t('apiKeys.addBackup') }}
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <div class="agent-config-section">
            <div class="section-header-row">
                <h3>
                    <Settings2
                        :size="16"
                        aria-hidden="true"
                    />{{ t('apiKeys.agentParamsTitle') }}
                </h3>
                <div class="section-actions">
                    <button
                        type="button"
                        class="btn btn-edit"
                        @click="loadAgentConfigWrapper"
                    >{{ t('apiKeys.refresh') }}</button>
                    <button
                        v-if="!editingAgentConfig"
                        type="button"
                        class="btn btn-edit"
                        @click="startEditAgentConfig"
                    >
                        {{ t('apiKeys.editParams') }}
                    </button>
                </div>
            </div>

            <!-- 配置字段骨架（V3.7.25）：4 组「标签 + 输入框」，高度对齐 .config-item -->
            <div
                v-if="agentConfigLoading"
                class="config-skeleton"
                role="status"
                aria-busy="true"
                :aria-label="t('apiKeys.loadingConfig')"
            >
                <div
                    v-for="i in 4"
                    :key="`sk-cfg-${i}`"
                    class="sk-stack"
                    aria-hidden="true"
                >
                    <span class="sk sk-line-sm sk-w-30"></span>
                    <span class="sk sk-field"></span>
                </div>
            </div>

            <div
                v-else-if="editingAgentConfig"
                class="edit-form"
            >
                <div class="config-grid">
                    <label class="config-item">
                        <span>Base URL</span>
                        <input
                            v-model="agentConfigDraft.base_url"
                            class="key-input"
                            placeholder="https://api.xxx.com/v1"
                        />
                    </label>
                    <label class="config-item">
                        <span>Model</span>
                        <input
                            v-model="agentConfigDraft.model"
                            class="key-input"
                            :placeholder="t('admin.modelRandomPlaceholder')"
                        />
                    </label>
                    <label class="config-item config-item-full">
                        <span>{{ t('apiKeys.availableModelsLabel') }}</span>
                        <textarea
                            v-model="agentConfigDraft.available_models_text"
                            rows="3"
                            class="key-input"
                            placeholder="qwen-plus\ndeepseek-chat\ngpt-4o-mini"
                        ></textarea>
                    </label>
                    <label class="config-item">
                        <span>Timeout (seconds)</span>
                        <input
                            v-model.number="agentConfigDraft.timeout_seconds"
                            type="number"
                            min="5"
                            max="180"
                            class="key-input"
                        />
                    </label>
                    <label class="config-item">
                        <span>Max Tokens</span>
                        <input
                            v-model.number="agentConfigDraft.max_tokens"
                            type="number"
                            min="1"
                            max="32768"
                            class="key-input"
                        />
                    </label>
                    <label class="config-item">
                        <span>Temperature</span>
                        <input
                            v-model.number="agentConfigDraft.temperature"
                            type="number"
                            min="0"
                            max="2"
                            step="0.1"
                            class="key-input"
                        />
                    </label>
                    <label class="config-item">
                        <span>Top P</span>
                        <input
                            v-model.number="agentConfigDraft.top_p"
                            type="number"
                            min="0"
                            max="1"
                            step="0.01"
                            class="key-input"
                        />
                    </label>
                    <label class="config-item config-item-full">
                        <span>Extra Body (JSON)</span>
                        <textarea
                            v-model="agentConfigDraft.extra_body"
                            rows="3"
                            class="key-input"
                            placeholder='{"chat_template_kwargs":{"enable_thinking":true},"reasoning_budget":16384}'
                        ></textarea>
                    </label>
                    <label class="config-item">
                        <span>{{ t('admin.apiStreamModeLabel') }}</span>
                        <!-- V3.7.25 CR：改用 ThemedSelect——原生 <select> 是 CheckUiConventions
                             的只降不增棘轮指标，本批新增会直接导致门禁失败；ThemedSelect 同时
                             提供键盘可访问性（combobox/listbox）与触屏档 ≥40px 触达区。 -->
                        <ThemedSelect
                            v-model="agentConfigDraft.stream_mode"
                            :options="streamModeOptions"
                            :aria-label="t('admin.apiStreamModeLabel')"
                            style="margin-top: 8px;"
                        />
                        <small class="config-hint">{{ t('admin.apiStreamModeHint') }}</small>
                    </label>
                    <label class="config-item config-item-full">
                        <span>System Prompt</span>
                        <textarea
                            v-model="agentConfigDraft.system_prompt"
                            rows="4"
                            class="key-input"
                            :placeholder="t('admin.systemPromptPlaceholder')"
                        ></textarea>
                    </label>
                </div>

                <div class="button-group">
                    <button
                        type="button"
                        class="btn btn-save"
                        @click="saveAgentConfigWrapper"
                    >{{ t('apiKeys.saveParams') }}</button>
                    <button
                        type="button"
                        class="btn btn-cancel"
                        @click="cancelEditAgentConfig"
                    >{{ t('apiKeys.cancel') }}</button>
                </div>
            </div>

            <div
                v-else
                class="config-view"
            >
                <div class="config-grid">
                    <div class="config-item">
                        <span>Base URL</span>
                        <strong>{{ agentConfig.base_url || t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Model</span>
                        <strong>{{ agentConfig.model || t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item config-item-full">
                        <span>Available Models</span>
                        <strong>{{
                            (agentConfig.available_models || []).join(', ') || t('apiKeys.notConfigured')
                            }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Timeout</span>
                        <strong>{{
                            agentConfig.timeout_seconds
                                ? t('admin.secondsUnit', { n: agentConfig.timeout_seconds })
                                : '-'
                        }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Max Tokens</span>
                        <strong>{{ agentConfig.max_tokens || '-' }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Temperature</span>
                        <strong>{{ agentConfig.temperature ?? '-' }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Top P</span>
                        <strong>{{ agentConfig.top_p ?? '-' }}</strong>
                    </div>
                    <div class="config-item config-item-full">
                        <span>Extra Body</span>
                        <strong>{{
                            agentConfig.extra_body
                                ? JSON.stringify(agentConfig.extra_body)
                                : t('apiKeys.notConfigured')
                        }}</strong>
                    </div>
                    <div class="config-item">
                        <span>{{ t('admin.apiStreamModeLabel') }}</span>
                        <strong>{{ streamModeLabels[agentConfig.stream_mode || 'auto'] }}</strong>
                    </div>
                    <div class="config-item config-item-full">
                        <span>System Prompt</span>
                        <strong>{{ agentConfig.system_prompt || t('apiKeys.notConfigured') }}</strong>
                    </div>
                </div>
            </div>
        </div>

        <div class="agent-config-section">
            <div class="section-header-row">
                <h3>
                    <Bot
                        :size="16"
                        aria-hidden="true"
                    />{{ t('apiKeys.defaultAITitle') }}
                </h3>
                <span :class="['status-badge', defaultAIConfig.is_configured ? 'set' : 'unset']">
                    {{ defaultAIConfig.is_configured ? t('apiKeys.configured') : t('apiKeys.notConfigured') }}
                </span>
                <div class="section-actions">
                    <button
                        type="button"
                        class="btn btn-edit"
                        @click="loadDefaultAIConfig"
                    >{{ t('apiKeys.refresh') }}</button>
                    <button
                        v-if="!editingDefaultAI"
                        type="button"
                        class="btn btn-edit"
                        @click="startEditDefaultAI"
                    >
                        {{ t('apiKeys.editConfig') }}
                    </button>
                </div>
            </div>

            <p
                class="config-note"
                style="margin-bottom: 12px"
            >{{ t('apiKeys.defaultAIDesc') }}</p>

            <!-- 默认 AI 配置骨架：同上，字段更多（含 API Key / Base URL / 模型 / 提示词） -->
            <div
                v-if="defaultAILoading"
                class="config-skeleton"
                role="status"
                aria-busy="true"
                :aria-label="t('apiKeys.loadingConfig')"
            >
                <div
                    v-for="i in 5"
                    :key="`sk-cfg-${i}`"
                    class="sk-stack"
                    aria-hidden="true"
                >
                    <span class="sk sk-line-sm sk-w-30"></span>
                    <span class="sk sk-field"></span>
                </div>
            </div>

            <div
                v-else-if="editingDefaultAI"
                class="edit-form"
            >
                <div class="config-grid">
                    <label class="config-item config-item-full">
                        <span>API Key</span>
                        <!-- 刻意不用 type="password"：浏览器密码管理器对 password 字段忽略
                             autocomplete，会把本 origin 保存的登录密码自动填入；管理员一旦点
                             「保存」，密码就被写进 L2 密钥表（V3.6.32 同源事故）。改 text +
                             CSS 遮蔽后不再被识别为登录凭据框。 -->
                        <input
                            v-model="defaultAIDraft.api_key"
                            type="text"
                            class="key-input key-input--masked"
                            name="default-ai-api-key"
                            autocomplete="off"
                            autocorrect="off"
                            autocapitalize="off"
                            spellcheck="false"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-bwignore="true"
                            :placeholder="t('apiKeys.defaultAIKeyPlaceholder')"
                        />
                    </label>
                    <label class="config-item">
                        <span>Base URL</span>
                        <input
                            v-model="defaultAIDraft.base_url"
                            class="key-input"
                            placeholder="https://token-plan-cn.xiaomimimo.com/v1"
                        />
                    </label>
                    <label class="config-item">
                        <span>Model</span>
                        <input
                            v-model="defaultAIDraft.model"
                            class="key-input"
                            placeholder="mimo-v2.5-pro"
                        />
                    </label>
                </div>

                <div class="button-group">
                    <button
                        type="button"
                        class="btn btn-save"
                        @click="saveDefaultAIConfig"
                    >{{ t('apiKeys.saveConfig') }}</button>
                    <button
                        type="button"
                        class="btn btn-cancel"
                        @click="cancelEditDefaultAI"
                    >{{ t('apiKeys.cancel') }}</button>
                </div>
            </div>

            <div
                v-else
                class="config-view"
            >
                <div class="config-grid">
                    <div class="config-item config-item-full">
                        <span>API Key</span>
                        <strong>{{
                            defaultAIConfig.api_key ? t('apiKeys.masked') : t('apiKeys.notConfigured')
                            }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Base URL</span>
                        <strong>{{ defaultAIConfig.base_url || t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Model</span>
                        <strong>{{ defaultAIConfig.model || t('apiKeys.notConfigured') }}</strong>
                    </div>
                </div>

                <p class="config-note">
                    <CheckCircle2
                        v-if="defaultAIConfig.is_configured"
                        :size="14"
                        aria-hidden="true"
                    />
                    <AlertTriangle
                        v-else
                        :size="14"
                        aria-hidden="true"
                    />
                    {{
                        defaultAIConfig.is_configured
                            ? t('apiKeys.defaultAIReady')
                            : t('apiKeys.defaultAIMissing')
                    }}
                </p>
            </div>
        </div>

        <div class="agent-config-section">
            <div class="section-header-row">
                <h3>
                    <KeyRound
                        :size="16"
                        aria-hidden="true"
                    />{{ t('apiKeys.georefAiTitle') }}
                </h3>
                <span :class="['status-badge', georefAiConfig.is_configured ? 'set' : 'unset']">
                    {{ georefAiConfig.is_configured ? t('apiKeys.configured') : t('apiKeys.notConfigured') }}
                </span>
                <div class="section-actions">
                    <button
                        type="button"
                        class="btn btn-edit"
                        @click="loadGeorefAiConfig"
                    >{{ t('apiKeys.refresh') }}</button>
                    <button
                        v-if="!editingGeorefAi"
                        type="button"
                        class="btn btn-edit"
                        @click="startEditGeorefAi"
                    >{{ t('apiKeys.editConfig') }}</button>
                </div>
            </div>

            <p
                class="config-note"
                style="margin-bottom: 12px"
            >{{ t('apiKeys.georefAiDesc') }}</p>

            <div
                v-if="georefAiLoading"
                class="config-skeleton"
                role="status"
                aria-busy="true"
                :aria-label="t('apiKeys.loadingConfig')"
            >
                <div
                    v-for="i in 3"
                    :key="`sk-georef-ai-${i}`"
                    class="sk-stack"
                    aria-hidden="true"
                >
                    <span class="sk sk-line-sm sk-w-30"></span>
                    <span class="sk sk-field"></span>
                </div>
            </div>

            <div
                v-else-if="editingGeorefAi"
                class="edit-form"
            >
                <div class="config-grid">
                    <label class="config-item config-item-full">
                        <span>API URL</span>
                        <input
                            v-model="georefAiDraft.api_url"
                            class="key-input"
                            :placeholder="t('georef.aiUrlPlaceholder')"
                        />
                    </label>
                    <label class="config-item config-item-full">
                        <span>API Key</span>
                        <!-- 避开 type="password"，防浏览器密码管理器把登录密码自动填入密钥表 -->
                        <input
                            v-model="georefAiDraft.api_key"
                            type="text"
                            class="key-input key-input--masked"
                            name="georef-platform-ai-api-key"
                            autocomplete="off"
                            autocorrect="off"
                            autocapitalize="off"
                            spellcheck="false"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-bwignore="true"
                            :placeholder="t('georef.aiTokenPlaceholder')"
                        />
                    </label>
                    <label class="config-item">
                        <span>{{ t('georef.aiProtocolLabel') }}</span>
                        <ThemedSelect
                            v-model="georefAiDraft.protocol"
                            :options="georefAiProtocolOptions"
                            :aria-label="t('georef.aiProtocolLabel')"
                            style="margin-top: 8px;"
                        />
                    </label>
                    <label class="config-item">
                        <span>Model</span>
                        <input
                            v-model="georefAiDraft.model"
                            class="key-input"
                            :placeholder="t('georef.aiModelPlaceholder')"
                        />
                    </label>
                    <label class="config-item">
                        <span>{{ t('apiKeys.georefAiQuotaCost') }}</span>
                        <input
                            v-model.number="georefAiDraft.quota_cost"
                            type="number"
                            min="1"
                            max="1000"
                            class="key-input"
                        />
                    </label>
                    <label class="config-item config-item-full">
                        <span>Extra Body (JSON)</span>
                        <textarea
                            v-model="georefAiDraft.extra_body"
                            rows="2"
                            class="key-input"
                            placeholder='{"quality":"high"}'
                        ></textarea>
                    </label>
                </div>

                <div class="button-group">
                    <button
                        type="button"
                        class="btn btn-save"
                        @click="saveGeorefAiConfig"
                    >{{ t('apiKeys.saveConfig') }}</button>
                    <button
                        type="button"
                        class="btn btn-cancel"
                        @click="cancelEditGeorefAi"
                    >{{ t('apiKeys.cancel') }}</button>
                </div>
            </div>

            <div
                v-else
                class="config-view"
            >
                <div class="config-grid">
                    <div class="config-item config-item-full">
                        <span>API URL</span>
                        <strong>{{ georefAiConfig.api_url || t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item">
                        <span>API Key</span>
                        <strong>{{ georefAiConfig.api_key ? t('apiKeys.masked') : t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item">
                        <span>{{ t('georef.aiProtocolLabel') }}</span>
                        <strong>{{ georefAiConfig.protocol }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Model</span>
                        <strong>{{ georefAiConfig.model || t('apiKeys.notConfigured') }}</strong>
                    </div>
                    <div class="config-item">
                        <span>{{ t('apiKeys.georefAiQuotaCost') }}</span>
                        <strong>{{ georefAiConfig.quota_cost }}</strong>
                    </div>
                    <div class="config-item">
                        <span>Extra Body</span>
                        <strong>{{ georefAiConfig.extra_body || t('apiKeys.notConfigured') }}</strong>
                    </div>
                </div>
                <p class="config-note">
                    <CheckCircle2
                        v-if="georefAiConfig.is_configured"
                        :size="14"
                        aria-hidden="true"
                    />
                    <AlertTriangle
                        v-else
                        :size="14"
                        aria-hidden="true"
                    />
                    {{
                        georefAiConfig.is_configured
                            ? t('apiKeys.georefAiReady')
                            : t('apiKeys.georefAiMissing')
                    }}
                </p>
            </div>
        </div>

        <div class="warning-box">
            <span class="warning-icon">
                <AlertTriangle :size="16" />
            </span>
            <div class="warning-content">
                <p><strong>{{ t('apiKeys.securityTitle') }}</strong></p>
                <ul>
                    <li>{{ t('apiKeys.security1') }}</li>
                    <li>{{ t('apiKeys.security2') }}</li>
                    <li>{{ t('apiKeys.security3') }}</li>
                    <li>{{ t('apiKeys.security4') }}</li>
                    <li>{{ t('apiKeys.security5') }}</li>
                    <li>{{ t('apiKeys.security6') }}</li>
                </ul>
            </div>
        </div>

        <!-- 确认弹窗已收敛到全局 confirm()（V3.7.26），本组件不再自绘 -->
    </div>
</template>


<script lang="ts" src="./ApiKeysManagementPanel.ts"></script>

<style scoped>
.api-keys-container {
    padding: 20px;
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    background: rgba(255, 255, 255, 0.8);
    backdrop-filter: blur(10px);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    box-shadow: 0 8px 32px rgba(33, 74, 49, 0.05);
    border-radius: 12px;
    box-sizing: border-box;
    min-width: 0;
    container-type: inline-size;
}

.keys-header {
    margin-bottom: 30px;
    text-align: center;
}

/* 标题图标对齐：emoji 替换为 Lucide 后的统一排版基线 */
.keys-header h2,
.key-header h3,
.section-header-row h3 {
    display: inline-flex;
    align-items: center;
    gap: 6px;
}

.keys-header h2 {
    font-size: 28px;
    margin: 0 0 8px 0;
    color: var(--text-brand-dark);
}

.subtitle {
    color: var(--text-secondary);
    margin: 0;
    font-size: 14px;
}

/* 三层配置（L2/L3）说明文案 */
.subtitle.layer-note {
    margin-top: 6px;
    font-size: 12px;
    color: var(--text-muted);
    line-height: 1.5;
}

/* ===== 骨架屏（V3.7.25）=====
   密钥卡与配置字段的占位尺寸；基元（.sk / .sk-card / .sk-stack）见 assets/skeleton.css。
   原 .loading-state / .spinner / @keyframes spin 已随三处 loading 一并移除。 */
.keys-skeleton {
    margin-bottom: 30px;
}

.keys-sk-badge {
    width: 56px;
    height: 18px;
    margin-left: auto;
}

.config-skeleton {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: 14px;
    margin-bottom: 12px;
}

/* 输入框占位：对齐 .key-input 的 40px 高度 */
.sk-field {
    width: 100%;
    height: 40px;
    border-radius: 8px;
}

.keys-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
    gap: 20px;
    margin-bottom: 30px;
}

.key-card {
    background: rgba(255, 255, 255, 0.9);
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    box-shadow: 0 4px 12px rgba(33, 74, 49, 0.05);
    display: flex;
    flex-direction: column;
    min-width: 0;
    transition:
        transform 0.25s ease,
        box-shadow 0.25s ease;
}

.key-card:hover {
    transform: translateY(-3px);
    box-shadow: 0 10px 24px rgba(33, 74, 49, 0.12);
}

.key-header {
    background: linear-gradient(135deg, var(--brand-primary-light) 0%, var(--brand-primary) 100%);
    color: white;
    padding: 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
}

.key-header h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    min-width: 0;
    overflow-wrap: anywhere;
}

.status-badge {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    padding: 4px 12px;
    border-radius: 12px;
    font-weight: 500;
    white-space: nowrap;
}

.status-badge::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    flex: 0 0 auto;
}

.status-badge.set {
    background: rgba(255, 255, 255, 0.3);
    color: white;
    border: 1px solid rgba(255, 255, 255, 0.5);
}

.status-badge.unset {
    background: rgba(244, 67, 54, 0.85);
    color: white;
}

.key-body {
    padding: 16px;
    flex: 1;
    display: flex;
    flex-direction: column;
}

.key-display {
    flex: 1;
}

.key-value.mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    word-break: break-all;
    color: var(--text-primary);
    user-select: all;
}

.key-value {
    background: rgba(var(--brand-primary-rgb), 0.05);
    padding: 12px;
    border-radius: 4px;
    font-family: monospace;
    color: var(--text-brand-dark);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.1);
    margin: 0 0 12px 0;
    word-break: break-all;
}

.key-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
}

.key-hint {
    font-size: 12px;
    color: var(--text-secondary);
    margin: 0;
}

.key-hint a {
    color: var(--brand-primary);
    text-decoration: none;
    font-weight: bold;
}

.key-hint a:hover {
    text-decoration: underline;
    color: var(--brand-primary-dark);
}

.edit-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.key-input {
    width: 100%;
    min-width: 0;
    padding: 10px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.3);
    border-radius: 4px;
    font-family: monospace;
    font-size: 12px;
    resize: vertical;
    box-sizing: border-box;
    background: rgba(255, 255, 255, 0.9);
    color: var(--text-brand-dark);
}

textarea.key-input {
    min-height: 76px;
}

/* 密钥框遮蔽：用 text + CSS 文本遮蔽替代 type="password"。
   password 类型会被浏览器密码管理器强行填充（autocomplete="off" 对其无效）；
   Firefox 不支持 -webkit-text-security，退化为明文显示（仅管理员本人可见，可接受）。 */
.key-input--masked {
    -webkit-text-security: disc;
    letter-spacing: 1px;
}

.key-input:focus {
    outline: none;
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.2);
}

.button-group {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.btn {
    padding: 8px 16px;
    border: none;
    border-radius: 4px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;

    transition: border-radius 0.3s ease, font-size 0.3s ease, font-weight 0.3s ease, min-height 0.3s ease, padding 0.3s ease;
    min-width: 0;
    min-height: 36px;
    white-space: normal;
}

.button-group .btn,
.key-actions .btn {
    flex: 1 1 120px;
}

.backup-card>.btn {
    align-self: flex-start;
    flex: 0 0 auto;
}

.btn-edit {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary);
    border: 1px solid var(--brand-primary);
}

.btn-edit:hover {
    background: var(--brand-primary);
    color: white;
}

.btn-delete {
    background: rgba(244, 67, 54, 0.1);
    color: var(--danger);
    border: 1px solid var(--danger);
}

.btn-delete:hover {
    background: var(--danger);
    color: white;
}

.btn-save {
    background: var(--brand-primary);
    color: white;
}

.btn-save:hover {
    background: var(--brand-primary-dark);
}

.btn-cancel {
    background: var(--border-light);
    color: var(--text-primary);
}

.btn-cancel:hover {
    background: var(--text-disabled);
}

.key-footer {
    background: rgba(var(--brand-primary-rgb), 0.02);
    padding: 8px 16px;
    border-top: 1px solid rgba(var(--brand-primary-rgb), 0.1);
    font-size: 11px;
    color: var(--text-secondary);
}

.agent-config-section {
    margin-top: 16px;
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    border-radius: 8px;
    padding: 16px;
    min-width: 0;
    box-sizing: border-box;
}

.section-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 12px;
    min-width: 0;
}

.section-header-row h3 {
    flex: 1 1 180px;
    margin: 0;
    color: var(--text-brand-dark);
    min-width: 0;
    overflow-wrap: anywhere;
}

.section-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-left: auto;
}

.section-actions .btn {
    flex: 0 1 auto;
    min-width: 86px;
}

.config-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
    gap: 10px;
    min-width: 0;
}

.config-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    color: var(--text-brand);
    font-size: 13px;
    min-width: 0;
}

.config-item span {
    min-width: 0;
    overflow-wrap: anywhere;
}

.config-item strong {
    color: var(--text-brand-dark);
    font-weight: 600;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
}

.config-item-full {
    grid-column: 1 / -1;
}

.config-hint {
    color: currentColor;
    opacity: 0.72;
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: anywhere;
}

.edit-form,
.config-view {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
}

.config-note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.55;
    overflow-wrap: anywhere;
}

.section-header-row .config-note {
    flex: 1 1 100%;
}

.backup-token-section {
    margin-top: 18px;
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    border-radius: 8px;
    padding: 16px;
    min-width: 0;
    box-sizing: border-box;
}

.backup-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
    gap: 12px;
    min-width: 0;
}

.backup-card {
    border: 1px solid rgba(var(--brand-primary-rgb), 0.16);
    border-radius: 10px;
    padding: 12px;
    background: rgba(var(--brand-primary-rgb), 0.03);
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    transition:
        transform 0.2s ease,
        box-shadow 0.2s ease;
}

.backup-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 16px rgba(33, 74, 49, 0.08);
}

.backup-card-head,
.backup-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    min-width: 0;
}

.backup-card-head strong {
    color: var(--text-brand-dark);
    font-size: 14px;
    min-width: 0;
    overflow-wrap: anywhere;
}

.backup-card-head span,
.backup-empty,
.backup-row span {
    color: var(--text-secondary);
    font-size: 12px;
    min-width: 0;
    overflow-wrap: anywhere;
}

.backup-row span {
    flex: 1 1 150px;
}

.backup-list,
.backup-edit {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.backup-row {
    min-height: 32px;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.75);
}

.backup-empty {
    margin: 0;
}

.btn-compact {
    flex: 0 1 auto;
    padding: 5px 10px;
}

.warning-box {
    background: rgba(255, 152, 0, 0.1);
    border: 1px solid rgba(255, 152, 0, 0.3);
    border-radius: 6px;
    padding: 16px;
    display: flex;
    gap: 12px;
    margin-top: 20px;
}

.warning-icon {
    font-size: 20px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    color: var(--warning);
}

.warning-content {
    flex: 1;
}

.warning-content p {
    margin: 0 0 8px 0;
    color: var(--warning-dark);
    font-size: 13px;
    font-weight: bold;
}

.warning-content ul {
    margin: 8px 0 0 20px;
    padding: 0;
    color: var(--warning-dark);
    font-size: 13px;
}

.warning-content li {
    margin: 4px 0;
}

@media (max-width: 900px) {

    .config-grid,
    .backup-grid {
        grid-template-columns: 1fr;
    }
}

@media (max-width: 640px) {
    .api-keys-container {
        padding: 12px;
        border-radius: 10px;
    }

    .keys-header {
        margin-bottom: 18px;
    }

    .keys-header h2 {
        font-size: 20px;
        overflow-wrap: anywhere;
    }

    .keys-grid,
    .config-grid,
    .backup-grid {
        grid-template-columns: 1fr;
        gap: 12px;
    }

    .key-header,
    .section-header-row,
    .backup-card-head,
    .backup-row {
        align-items: stretch;
        flex-direction: column;
    }

    .key-header {
        padding: 14px;
    }

    .key-header h3 {
        font-size: 15px;
    }

    .status-badge {
        align-self: flex-start;
    }

    .key-body,
    .agent-config-section,
    .backup-token-section,
    .warning-box {
        padding: 12px;
    }

    .button-group,
    .key-actions,
    .section-actions {
        width: 100%;
    }

    .section-actions {
        justify-content: stretch;
        margin-left: 0;
    }

    .btn,
    .btn-compact,
    .section-actions .btn {
        min-height: 38px;
        width: 100%;
    }

    .button-group .btn,
    .key-actions .btn,
    .section-actions .btn,
    .backup-row .btn,
    .backup-card>.btn {
        flex: 1 1 auto;
    }

    .backup-card>.btn {
        align-self: stretch;
    }
}

@media (max-width: 640px),
(max-width: 900px) and (orientation: portrait) {
    .keys-grid {
        grid-template-columns: 1fr;
        gap: 12px;
        margin-bottom: 18px;
    }
}

@container (max-width: 640px) {
    .keys-header {
        margin-bottom: 18px;
    }

    .keys-header h2 {
        font-size: 20px;
        overflow-wrap: anywhere;
    }

    .keys-grid,
    .config-grid,
    .backup-grid {
        grid-template-columns: 1fr;
        gap: 12px;
    }

    .key-header,
    .section-header-row,
    .backup-card-head,
    .backup-row {
        align-items: stretch;
        flex-direction: column;
    }

    .key-header {
        padding: 14px;
    }

    .key-header h3 {
        font-size: 15px;
    }

    .status-badge {
        align-self: flex-start;
    }

    .key-body,
    .agent-config-section,
    .backup-token-section,
    .warning-box {
        padding: 12px;
    }

    .button-group,
    .key-actions,
    .section-actions {
        width: 100%;
    }

    .section-actions {
        justify-content: stretch;
        margin-left: 0;
    }

    .btn,
    .btn-compact,
    .section-actions .btn {
        min-height: 38px;
        width: 100%;
    }

    .button-group .btn,
    .key-actions .btn,
    .section-actions .btn,
    .backup-row .btn,
    .backup-card>.btn {
        flex: 1 1 auto;
    }

    .backup-card>.btn {
        align-self: stretch;
    }
}

/* 确认弹窗样式已移除：改由 GlobalLoading 统一遮罩承载 */

/* 触屏档：标题/状态注释新增图标 glyph 同步放大（判据 pointer: coarse） */
@media (pointer: coarse) {

    .keys-header h2 svg,
    .key-header h3 svg,
    .section-header-row h3 svg,
    .config-note svg {
        width: 18px;
        height: 18px;
    }
}
</style>
