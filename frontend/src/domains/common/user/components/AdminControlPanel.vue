<template>
    <div
        class="admin-layout"
        :data-active-tab="activeTab"
    >
        <!-- 顶部页签：分段控件（品牌浅底轨道 + 白底选中胶囊），窄容器下可横向拖拽 -->
        <div
            ref="tabsNavRef"
            class="tabs-nav"
            role="tablist"
            aria-label="管理后台页签"
            @mousedown="onTabsNavDragStart"
            @mousemove="onTabsNavDragMove"
            @mouseup="onTabsNavDragEnd"
            @mouseleave="onTabsNavDragEnd"
            @touchstart="onTabsNavDragStart"
            @touchmove="onTabsNavDragMove"
            @touchend="onTabsNavDragEnd"
            @click.capture="onTabsNavClickCapture"
        >
            <button
                v-for="tab in tabs"
                :id="`admin-tab-${tab.id}`"
                :key="tab.id"
                type="button"
                role="tab"
                class="tab-btn"
                :class="{ active: activeTab === tab.id }"
                :aria-selected="activeTab === tab.id"
                :aria-controls="`admin-panel-${tab.id}`"
                @click="
                    scrollTabIntoView(tab.id);
                    selectTab(tab.id);
                "
            >
                <component
                    :is="tab.icon"
                    class="tab-btn__icon"
                    :size="16"
                    aria-hidden="true"
                />
                <span class="tab-btn__body">
                    <span class="tab-btn__label">{{ tab.label }}</span>
                    <span class="tab-btn__desc">{{ tab.desc }}</span>
                </span>
            </button>
        </div>

        <!-- 主内容区域：每个页签 1~2 张表面，不再一屏多张浮卡 -->
        <main class="admin-body">
            <!-- 页签内容 1：概览与环境状态 -->
            <div
                v-show="activeTab === 'overview'"
                id="admin-panel-overview"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-overview"
            >
                <!-- KPI：单张表面内的 2×2 / 4×1 单元格，发丝线分隔 -->
                <section class="card kpi-strip">
                    <div class="kpi-grid">
                        <div class="kpi-cell">
                            <span class="kpi-icon"
                                ><Table2
                                    :size="16"
                                    aria-hidden="true"
                            /></span>
                            <span class="kpi-body">
                                <span class="kpi-value">{{ overview.table_count }}</span>
                                <span class="kpi-label">{{ t('admin.dataTable') }}</span>
                            </span>
                        </div>
                        <div class="kpi-cell">
                            <span class="kpi-icon"
                                ><Users
                                    :size="16"
                                    aria-hidden="true"
                            /></span>
                            <span class="kpi-body">
                                <span class="kpi-value">{{ overview.total_users }}</span>
                                <span class="kpi-label">{{ t('admin.users') }}</span>
                            </span>
                        </div>
                        <div class="kpi-cell">
                            <span class="kpi-icon"
                                ><Activity
                                    :size="16"
                                    aria-hidden="true"
                            /></span>
                            <span class="kpi-body">
                                <span class="kpi-value">{{ overview.total_sessions }}</span>
                                <span class="kpi-label">{{ t('admin.onlineSessions') }}</span>
                            </span>
                        </div>
                        <div class="kpi-cell">
                            <span class="kpi-icon"
                                ><MessageSquareText
                                    :size="16"
                                    aria-hidden="true"
                            /></span>
                            <span class="kpi-body">
                                <span class="kpi-value">{{ overview.total_messages }}</span>
                                <span class="kpi-label">{{ t('admin.messages') }}</span>
                            </span>
                        </div>
                    </div>
                </section>

                <!-- 环境密钥状态（L3 只读） -->
                <section class="card">
                    <div class="card-header">
                        <div class="card-head-main">
                            <h3 class="card-title">
                                <ShieldCheck
                                    :size="16"
                                    aria-hidden="true"
                                />
                                {{ t('admin.envStatusTitle') }}
                            </h3>
                            <p class="card-subtitle">{{ t('admin.envStatusDesc') }}</p>
                        </div>
                        <span
                            v-if="envSummary.total"
                            class="env-summary"
                            :class="{ 'is-complete': envSummary.configured === envSummary.total }"
                        >
                            {{
                                t('admin.envConfiguredSummary', {
                                    configured: envSummary.configured,
                                    total: envSummary.total,
                                })
                            }}
                        </span>
                    </div>
                    <p class="card-note">
                        {{ t('admin.envStatusNote') }}
                        <code>.env.example</code>
                        {{ t('admin.envStatusDocsHint') }}
                    </p>
                    <ul class="env-list">
                        <li
                            v-for="(configured, label) in overview.l3_env_status"
                            :key="label"
                            class="env-item"
                        >
                            <span class="env-name">{{ label }}</span>
                            <span
                                :class="['status-badge', configured ? 'is-configured' : 'is-unset']"
                            >
                                <span class="dot"></span>
                                {{ configured ? t('admin.configured') : t('admin.notConfigured') }}
                            </span>
                        </li>
                    </ul>
                </section>
            </div>

            <!-- 页签内容 2：系统配置 -->
            <div
                v-show="activeTab === 'system'"
                id="admin-panel-system"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-system"
            >
                <div class="grid-layout-2col">
                    <!-- 卡片 1：运营公告与联系人 -->
                    <section class="card">
                        <div class="card-header">
                            <div class="card-head-main">
                                <h3 class="card-title">
                                    <Megaphone
                                        :size="16"
                                        aria-hidden="true"
                                    />
                                    运营公告与联系人
                                </h3>
                                <p class="card-subtitle">实时更新全局系统顶部广播信息与联系通道</p>
                            </div>
                        </div>
                        <div class="form-stack">
                            <div class="form-group">
                                <label
                                    class="field-label"
                                    for="admin-contact-input"
                                    >{{ t('admin.adminContact') }}</label
                                >
                                <div class="field-action-group">
                                    <input
                                        id="admin-contact-input"
                                        v-model="adminContactText"
                                        class="form-input"
                                        type="text"
                                        :placeholder="t('admin.adminContactPlaceholder')"
                                    />
                                    <button
                                        class="btn btn-primary"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveContact"
                                    >
                                        {{ t('admin.saveContact') }}
                                    </button>
                                </div>
                            </div>
                            <div class="form-group">
                                <label
                                    class="field-label"
                                    for="admin-announcement-input"
                                    >{{ t('admin.topAnnouncement') }}</label
                                >
                                <textarea
                                    id="admin-announcement-input"
                                    v-model="announcementText"
                                    class="form-textarea"
                                    rows="3"
                                    :placeholder="t('admin.announcementPlaceholder')"
                                ></textarea>
                                <div class="form-actions-right">
                                    <button
                                        class="btn btn-primary"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handlePublishAnnouncement"
                                    >
                                        {{ t('admin.publishAnnouncement') }}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>

                    <!-- 卡片 2：资源与缓存限额设置（设置行：说明在左，控件在右） -->
                    <section class="card">
                        <div class="card-header">
                            <div class="card-head-main">
                                <h3 class="card-title">
                                    <Timer
                                        :size="16"
                                        aria-hidden="true"
                                    />
                                    资源与缓存限额设置
                                </h3>
                                <p class="card-subtitle">
                                    控制后台任务过期销毁与 AI Agent Token 单位计算
                                </p>
                            </div>
                        </div>
                        <div class="setting-list">
                            <div class="setting-row">
                                <div class="setting-copy">
                                    <label
                                        class="field-label"
                                        for="admin-download-ttl"
                                        >{{ t('admin.downloadTtlLabel') }}</label
                                    >
                                    <p class="field-hint">{{ t('admin.downloadTtlHint') }}</p>
                                </div>
                                <div class="setting-control">
                                    <input
                                        id="admin-download-ttl"
                                        v-model.number="downloadTtlMinutes"
                                        class="form-input"
                                        type="number"
                                        min="1"
                                        max="1440"
                                        :placeholder="t('admin.downloadTtlPlaceholder')"
                                    />
                                    <button
                                        class="btn btn-soft"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveDownloadTtl"
                                    >
                                        {{ t('admin.saveDownloadTtl') }}
                                    </button>
                                </div>
                            </div>
                            <div class="setting-row">
                                <div class="setting-copy">
                                    <label
                                        class="field-label"
                                        for="admin-agent-tokens"
                                        >{{ t('admin.agentTokensPerUnitLabel') }}</label
                                    >
                                    <p class="field-hint">
                                        {{ t('admin.agentTokensPerUnitHint') }}
                                    </p>
                                </div>
                                <div class="setting-control">
                                    <input
                                        id="admin-agent-tokens"
                                        v-model.number="agentTokensPerUnit"
                                        class="form-input"
                                        type="number"
                                        min="100"
                                        max="100000"
                                        :placeholder="t('admin.agentTokensPerUnitPlaceholder')"
                                    />
                                    <button
                                        class="btn btn-soft"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveAgentTokensPerUnit"
                                    >
                                        {{ t('admin.saveAgentTokensPerUnit') }}
                                    </button>
                                </div>
                            </div>
                            <div class="setting-row">
                                <div class="setting-copy">
                                    <label
                                        class="field-label"
                                        for="admin-proxy-rate-limit"
                                        >{{ t('admin.proxyRateLimitLabel') }}</label
                                    >
                                    <p class="field-hint">{{ t('admin.proxyRateLimitHint') }}</p>
                                </div>
                                <div class="setting-control">
                                    <input
                                        id="admin-proxy-rate-limit"
                                        v-model.number="proxyRateLimit"
                                        class="form-input"
                                        type="number"
                                        min="0"
                                        max="100000"
                                        :placeholder="t('admin.proxyRateLimitPlaceholder')"
                                    />
                                    <button
                                        class="btn btn-soft"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveProxyRateLimit"
                                    >
                                        {{ t('admin.saveProxyRateLimit') }}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>
                </div>
            </div>

            <!-- 页签内容 3：模型与地图 -->
            <div
                v-show="activeTab === 'agent'"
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
                            <h4 class="section-title">接口节点与模型选型</h4>
                            <div class="form-grid-2">
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-base-url"
                                        >Base URL</label
                                    >
                                    <input
                                        id="agent-base-url"
                                        v-model="agentConfigDraft.base_url"
                                        class="form-input"
                                        type="text"
                                        placeholder="https://api.example.com/v1"
                                    />
                                </div>
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-model"
                                        >Model (主模型)</label
                                    >
                                    <input
                                        id="agent-model"
                                        v-model="agentConfigDraft.model"
                                        class="form-input"
                                        type="text"
                                        :placeholder="t('admin.modelRandomPlaceholder')"
                                    />
                                </div>
                            </div>
                            <div class="form-group">
                                <label
                                    class="field-label"
                                    for="agent-available-models"
                                    >{{ t('admin.availableModels') }}</label
                                >
                                <textarea
                                    id="agent-available-models"
                                    v-model="agentConfigDraft.available_models_text"
                                    class="form-textarea monospace"
                                    rows="2"
                                    placeholder="qwen-plus&#10;deepseek-chat&#10;gpt-4o-mini"
                                ></textarea>
                            </div>
                        </div>

                        <div class="section">
                            <h4 class="section-title">生成超参数控制 (Hyperparameters)</h4>
                            <div class="form-grid-4">
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-timeout"
                                        >Timeout (s)</label
                                    >
                                    <input
                                        id="agent-timeout"
                                        v-model.number="agentConfigDraft.timeout_seconds"
                                        class="form-input"
                                        type="number"
                                        min="5"
                                        max="180"
                                    />
                                </div>
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-max-tokens"
                                        >Max Tokens</label
                                    >
                                    <input
                                        id="agent-max-tokens"
                                        v-model.number="agentConfigDraft.max_tokens"
                                        class="form-input"
                                        type="number"
                                        min="1"
                                        max="131072"
                                    />
                                </div>
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-temperature"
                                        >Temperature</label
                                    >
                                    <input
                                        id="agent-temperature"
                                        v-model.number="agentConfigDraft.temperature"
                                        class="form-input"
                                        type="number"
                                        min="0"
                                        max="2"
                                        step="0.1"
                                    />
                                </div>
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-top-p"
                                        >Top P</label
                                    >
                                    <input
                                        id="agent-top-p"
                                        v-model.number="agentConfigDraft.top_p"
                                        class="form-input"
                                        type="number"
                                        min="0"
                                        max="1"
                                        step="0.01"
                                    />
                                </div>
                            </div>
                        </div>

                        <div class="section">
                            <h4 class="section-title">扩展提示词与 Extra Body</h4>
                            <div class="form-grid-2">
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-system-prompt"
                                        >System Prompt (系统级提示词)</label
                                    >
                                    <textarea
                                        id="agent-system-prompt"
                                        v-model="agentConfigDraft.system_prompt"
                                        class="form-textarea"
                                        rows="3"
                                        :placeholder="t('admin.systemPromptPlaceholder')"
                                    ></textarea>
                                </div>
                                <div class="form-group">
                                    <label
                                        class="field-label"
                                        for="agent-extra-body"
                                        >Extra Body (扩展 JSON 参数)</label
                                    >
                                    <textarea
                                        id="agent-extra-body"
                                        v-model="agentConfigDraft.extra_body"
                                        class="form-textarea monospace"
                                        rows="3"
                                        placeholder="{}"
                                    ></textarea>
                                </div>
                            </div>
                            <label class="switch-row">
                                <input
                                    v-model="agentConfigDraft.stream"
                                    type="checkbox"
                                    role="switch"
                                />
                                <span class="switch-label">开启 Stream 流式增量响应</span>
                            </label>
                        </div>

                        <div class="form-actions-right border-top-pt">
                            <button
                                class="btn btn-soft"
                                type="button"
                                :disabled="submittingAgentConfig"
                                @click="loadAgentConfig"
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
                                @click="saveAgentConfig"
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
                                @change="selectBasemap(Number($event))"
                            />
                        </div>
                        <div class="inline-buttons">
                            <button
                                class="btn btn-soft"
                                type="button"
                                :disabled="submittingBasemap"
                                @click="resetDefaultBasemapIndex"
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
                                @click="saveDefaultBasemapIndex"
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

            <!-- 页签内容 4：数据库管理 -->
            <div
                v-show="activeTab === 'database'"
                id="admin-panel-database"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-database"
            >
                <section class="card">
                    <div class="card-header">
                        <div class="card-head-main">
                            <h3 class="card-title">
                                <Database
                                    :size="16"
                                    aria-hidden="true"
                                />
                                {{ t('admin.dbManagement') }}
                            </h3>
                            <p class="card-subtitle">实时查看、动态插入与快速维护数据表记录</p>
                        </div>
                        <div class="card-head-aside">
                            <button
                                class="btn btn-soft btn-sm"
                                type="button"
                                :disabled="loadingTables"
                                @click="loadTables"
                            >
                                <RefreshCw
                                    :size="14"
                                    :class="{ spinning: loadingTables }"
                                    aria-hidden="true"
                                />
                                {{ t('admin.refreshTables') }}
                            </button>
                        </div>
                    </div>

                    <!-- 工具栏：与卡片同层，不套底色框 -->
                    <div class="db-toolbar">
                        <div class="select-wrapper">
                            <Database
                                class="select-leading-icon"
                                :size="16"
                                aria-hidden="true"
                            />
                            <span class="sr-only">切换当前操作表：</span>
                            <ThemedSelect
                                class="table-select"
                                :model-value="selectedTable"
                                :options="tableSelectOptions"
                                :placeholder="t('admin.selectTable')"
                                :aria-label="t('admin.selectTable')"
                                @change="selectTable(String($event))"
                            />
                        </div>

                        <div class="toolbar-stats">
                            <div class="search-field">
                                <SearchIcon
                                    class="search-field-icon"
                                    :size="14"
                                    aria-hidden="true"
                                />
                                <input
                                    v-model="dbSearch"
                                    class="toolbar-search"
                                    type="text"
                                    :placeholder="t('admin.searchRows')"
                                    :aria-label="t('admin.searchRows')"
                                />
                            </div>
                            <span class="chip">{{ filteredRowCount }}</span>
                            <span
                                v-if="selectedTableMeta"
                                class="chip"
                            >
                                {{
                                    t('admin.columnCount', {
                                        count: selectedTableMeta.columns?.length || 0,
                                    })
                                }}
                            </span>
                        </div>

                        <div class="toolbar-actions">
                            <button
                                class="btn btn-ghost toolbar-action"
                                type="button"
                                :disabled="loadingRows"
                                :title="t('admin.refreshRows')"
                                :aria-label="t('admin.refreshRows')"
                                @click="loadRows"
                            >
                                <RefreshCw
                                    :size="16"
                                    :class="{ spinning: loadingRows }"
                                    aria-hidden="true"
                                />
                                <span class="toolbar-action-text">{{
                                    t('admin.refreshRows')
                                }}</span>
                            </button>
                            <button
                                class="btn btn-ghost toolbar-action"
                                type="button"
                                :disabled="exportingCsv || loadingRows"
                                :title="t('admin.exportCsv')"
                                :aria-label="t('admin.exportCsv')"
                                @click="exportCsv"
                            >
                                <span
                                    v-if="exportingCsv"
                                    class="spinner"
                                ></span>
                                <Download
                                    v-else
                                    :size="16"
                                    aria-hidden="true"
                                />
                                <span class="toolbar-action-text">{{
                                    exportingCsv ? t('admin.exportingCsv') : t('admin.exportCsv')
                                }}</span>
                            </button>
                        </div>

                        <div class="toolbar-pager">
                            <span
                                v-if="!loadingRows && rowRange && tableTotal > 0"
                                class="rows-range"
                            >
                                {{ t('admin.rowRange', { ...rowRange, total: tableTotal }) }}
                            </span>
                            <div class="pager-group">
                                <button
                                    class="btn btn-ghost toolbar-action pager-step"
                                    type="button"
                                    :disabled="loadingRows || !tablePageSize || tablePage <= 1"
                                    :title="t('admin.prevPage')"
                                    :aria-label="t('admin.prevPage')"
                                    @click="goToPage(tablePage - 1)"
                                >
                                    <ChevronLeft
                                        :size="16"
                                        aria-hidden="true"
                                    />
                                    <span class="toolbar-action-text">{{
                                        t('admin.prevPage')
                                    }}</span>
                                </button>
                                <span
                                    v-if="!loadingRows"
                                    class="pager-info"
                                >
                                    {{
                                        t('admin.pageInfo', {
                                            current: tablePage,
                                            total: totalPages,
                                        })
                                    }}
                                </span>
                                <span
                                    v-else
                                    class="spinner"
                                ></span>
                                <button
                                    class="btn btn-ghost toolbar-action pager-step"
                                    type="button"
                                    :disabled="loadingRows || !tablePageSize || tablePage >= totalPages"
                                    :title="t('admin.nextPage')"
                                    :aria-label="t('admin.nextPage')"
                                    @click="goToPage(tablePage + 1)"
                                >
                                    <span class="toolbar-action-text">{{
                                        t('admin.nextPage')
                                    }}</span>
                                    <ChevronRight
                                        :size="16"
                                        aria-hidden="true"
                                    />
                                </button>
                            </div>
                            <span class="pager-size-label">{{ t('admin.pageSizeLabel') }}</span>
                            <ThemedSelect
                                compact
                                :model-value="tablePageSize"
                                :options="pageSizeOptions"
                                :aria-label="t('admin.pageSizeLabel')"
                                @change="selectPageSize(Number($event))"
                            />
                        </div>
                    </div>

                    <!-- 行记录：.rows-container 是唯一滚动容器（表头与操作列 sticky 相对它生效） -->
                    <div class="rows-container">
                        <!-- 表格骨架屏：列数取真实列数（封顶 6），行高与真实表格对齐 -->
                        <div
                            v-if="loadingRows"
                            class="sk-table"
                            role="status"
                            aria-busy="true"
                            :aria-label="t('admin.loadingRows')"
                        >
                            <div class="sk-table-head">
                                <span
                                    v-for="c in skeletonColumnCount"
                                    :key="`sk-h-${c}`"
                                    class="sk sk-line-sm"
                                    :style="{
                                        width: skColWidths[(c - 1) % skColWidths.length],
                                    }"
                                ></span>
                            </div>
                            <div
                                v-for="r in 8"
                                :key="`sk-r-${r}`"
                                class="sk-table-row"
                                aria-hidden="true"
                            >
                                <span
                                    v-for="c in skeletonColumnCount"
                                    :key="`sk-c-${r}-${c}`"
                                    class="sk sk-line"
                                    :style="{
                                        width: skColWidths[(c - 1) % skColWidths.length],
                                    }"
                                ></span>
                            </div>
                        </div>

                        <div
                            v-else-if="sortedTableRows.length > 0"
                            class="data-table-wrapper"
                        >
                            <table class="data-table">
                                <thead>
                                    <tr>
                                        <th scope="col" class="row-index-th">#</th>
                                        <th
                                            v-for="col in selectedTableMeta?.columns"
                                            :key="col.name"
                                            scope="col"
                                            class="sortable-th"
                                            :class="{ active: dbSortKey === col.name }"
                                            @click="toggleDbSort(col.name)"
                                        >
                                            <span class="th-content">
                                                {{ col.name }}
                                                <component
                                                    :is="sortIcon(col.name)"
                                                    class="sort-icon"
                                                    :size="12"
                                                    aria-hidden="true"
                                                />
                                            </span>
                                        </th>
                                        <th scope="col" class="actions-th">操作</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <template
                                        v-for="(row, rowIndex) in sortedTableRows"
                                        :key="getRowKey(row)"
                                    >
                                        <!-- 正常浏览行 -->
                                        <tr
                                            v-if="editingRowKey !== getRowKey(row)"
                                            class="data-row"
                                            :class="{ 'row-hit': isRowHit(row) }"
                                        >
                                            <td class="row-index-cell">{{ rowStartIndex + rowIndex }}</td>
                                            <td
                                                v-for="col in selectedTableMeta?.columns"
                                                :key="col.name"
                                                :class="{
                                                    'cell-editing':
                                                        editingCell === `${getRowKey(row)}:${col.name}`,
                                                }"
                                                @click="startEditCell(row, col.name)"
                                            >
                                                <div
                                                    v-if="editingCell === `${getRowKey(row)}:${col.name}`"
                                                    class="cell-edit-wrapper"
                                                    @click.stop
                                                >
                                                    <input
                                                        :ref="setCellInputRef"
                                                        v-model="editingCellValue"
                                                        class="cell-edit-input"
                                                        type="text"
                                                        @keyup.enter="saveEditCell(row, col.name)"
                                                        @keyup.esc="cancelEditCell"
                                                    />
                                                    <button
                                                        class="btn-icon"
                                                        type="button"
                                                        title="保存"
                                                        aria-label="保存"
                                                        @click="saveEditCell(row, col.name)"
                                                    >
                                                        <Check
                                                            :size="14"
                                                            aria-hidden="true"
                                                        />
                                                    </button>
                                                    <button
                                                        class="btn-icon"
                                                        type="button"
                                                        title="取消"
                                                        aria-label="取消"
                                                        @click="cancelEditCell"
                                                    >
                                                        <X
                                                            :size="14"
                                                            aria-hidden="true"
                                                        />
                                                    </button>
                                                </div>
                                                <!-- 内容先经 escapeHtmlText 转义、再拼自产 <mark> 高亮标签，无外部 HTML 注入面 -->
                                                <!-- eslint-disable-next-line vue/no-v-html -->
                                                <span
                                                    v-else
                                                    class="cell-value"
                                                    v-html="highlightCell(row, col.name)"
                                                ></span>
                                            </td>
                                            <td class="actions-cell">
                                                <button
                                                    class="btn-text"
                                                    type="button"
                                                    :disabled="submittingTable"
                                                    @click="startEditRow(row)"
                                                >
                                                    {{ t('admin.edit') }}
                                                </button>
                                                <button
                                                    class="btn-text danger"
                                                    type="button"
                                                    :disabled="submittingTable"
                                                    @click="handleDeleteRow(row)"
                                                >
                                                    {{ t('admin.delete') }}
                                                </button>
                                            </td>
                                        </tr>
                                        <!-- 行展开编辑模式（保留行号列，内容列 colspan = 列数 + 操作列） -->
                                        <tr
                                            v-else
                                            class="data-row editing-row"
                                        >
                                            <td class="row-index-cell">{{ rowStartIndex + rowIndex }}</td>
                                            <td :colspan="(selectedTableMeta?.columns?.length || 0) + 1">
                                                <div class="edit-row-container">
                                                    <div class="edit-row-header">
                                                        <span class="edit-row-tag">
                                                            <NotebookPen
                                                                :size="13"
                                                                aria-hidden="true"
                                                            />
                                                            编辑 JSON 记录
                                                        </span>
                                                    </div>
                                                    <textarea
                                                        v-model="editingJsonText"
                                                        class="form-textarea monospace"
                                                        rows="6"
                                                        placeholder="请输入有效 JSON..."
                                                    ></textarea>
                                                    <div class="form-actions-right">
                                                        <button
                                                            class="btn btn-ghost btn-sm"
                                                            type="button"
                                                            :disabled="submittingTable"
                                                            @click="cancelEditRow"
                                                        >
                                                            取消
                                                        </button>
                                                        <button
                                                            class="btn btn-primary btn-sm"
                                                            type="button"
                                                            :disabled="submittingTable"
                                                            @click="saveEditRow(row)"
                                                        >
                                                            保存更新
                                                        </button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    </template>
                                </tbody>
                            </table>
                        </div>

                        <!-- 空状态 -->
                        <div
                            v-else
                            class="empty-state"
                        >
                            <Inbox
                                :size="20"
                                aria-hidden="true"
                            />
                            <span>{{
                                dbSearch.trim() ? t('admin.searchNoMatch') : t('admin.rowsEmpty')
                            }}</span>
                        </div>
                    </div>

                    <!-- 新增一行：字段栅格，窄容器下两列 -->
                    <div class="insert-section">
                        <div class="insert-head">
                            <h4 class="section-title">
                                {{ t('admin.addRowTitle') }}
                            </h4>
                            <button
                                class="btn-text"
                                type="button"
                                @click="showInsertRow = !showInsertRow"
                            >
                                {{ showInsertRow ? '收起' : '展开' }}
                            </button>
                        </div>
                        <div
                            v-show="showInsertRow"
                            class="insert-body"
                        >
                            <div class="insert-grid">
                                <label
                                    v-for="col in selectedTableMeta?.columns"
                                    :key="col.name"
                                    class="form-group"
                                >
                                    <span class="field-label">
                                        {{ col.name }}
                                        <em
                                            v-if="col.type"
                                            class="field-type"
                                            >{{ col.type }}</em
                                        >
                                    </span>
                                    <input
                                        v-model="insertRowData[col.name]"
                                        class="form-input"
                                        type="text"
                                        :placeholder="col.type || col.name"
                                    />
                                </label>
                            </div>
                            <div class="form-actions-right">
                                <button
                                    class="btn btn-ghost"
                                    type="button"
                                    @click="resetInsertRow"
                                >
                                    清空
                                </button>
                                <button
                                    class="btn btn-primary"
                                    type="button"
                                    :disabled="submittingTable"
                                    @click="handleInsertRow"
                                >
                                    {{ t('admin.insertToTable') }}
                                </button>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        </main>
    </div>
</template>

<script lang="ts" src="./AdminControlPanel.ts"></script>

<style scoped>
/* ==========================================================================
   AdminControlPanel —— 布局与视觉

   层次手法（与 dev-conventions「视觉层次规范」一致）：
     · 表面 = 白底 + --shadow-float + 12px 圆角，无描边、无 hover 上浮（卡内是可操作内容）
     · 表面内部用发丝线（--adm-hairline）与 4% 明度差分区，不再套第二层带底色的盒子
     · 控件统一 8px 圆角、36px 高；徽标 / 分段轨道用 999px / 10px
     · 强调色只走品牌令牌；阴影与发丝线只走 --shadow-rgb（随主题换调）

   自适应：容器查询三档（≤640 浮窗 / 641~859 单列宽卡 / ≥860 双列），与宿主
   FloatingAccountPanel 的 10px 内边距、min(430px, 96vw) 宽度对齐。
   ========================================================================== */

.admin-layout {
    --adm-surface-radius: 12px;
    --adm-control-radius: 8px;
    --adm-hairline: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    --adm-tint: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);

    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
    max-width: 1180px;
    min-height: 100%;
    margin: 0 auto;
    color: var(--text-primary);
    font-family: var(--font-base);
    container-type: inline-size;
    container-name: admin-panel;
}

/* ── 页签：分段控件 ─────────────────────────────────────────── */
.tabs-nav {
    display: flex;
    flex-wrap: nowrap;
    flex-shrink: 0;
    gap: 3px;
    padding: 3px;
    overflow-x: auto;
    overflow-y: hidden;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    scroll-behavior: smooth;
}

.tabs-nav::-webkit-scrollbar {
    height: 0;
}

.tab-btn {
    display: flex;
    flex: 1 1 0;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 0;
    min-height: 42px;
    padding: 6px 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition:
        background-color 0.18s ease,
        color 0.18s ease,
        box-shadow 0.18s ease;
}

.tab-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.07);
    color: var(--text-primary);
}

/* 轨道为白底，选中态改用品牌色浅底胶囊（白底胶囊在白轨道上不可见） */
.tab-btn.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    box-shadow: none;
}

.tab-btn__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: currentColor;
}

.tab-btn__body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.tab-btn__label {
    overflow: hidden;
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tab-btn__desc {
    overflow: hidden;
    font-size: 10.5px;
    line-height: 1.2;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ── 页签内容与表面 ─────────────────────────────────────────── */
.admin-body {
    flex: 1 1 auto;
    min-height: 0;
}

.tab-panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
}

.card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    padding: 14px;
    border: 0;
    border-radius: var(--adm-surface-radius);
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
}

.card-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 6px 10px;
}

.card-head-main {
    display: flex;
    flex: 1 1 220px;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.card-head-aside {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
}

.card-title {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 13.5px;
    font-weight: 700;
    line-height: 1.35;
    color: var(--text-primary);
}

.card-title svg {
    flex: none;
    color: var(--brand-primary);
}

.card-subtitle {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--text-secondary);
}

/* 说明块：长文档型文案降级为弱底块，不与标题挤在一起 */
.card-note {
    margin: 0;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--adm-tint);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.55;
}

.card-note code {
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    font-family: var(--font-mono);
    font-size: 10.5px;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb), 0.07);
}

.grid-layout-2col {
    display: grid;
    grid-template-columns: 1fr;
    gap: 10px;
}

.status-indicator {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--text-secondary);
}

.spinner {
    flex: none;
    width: 14px;
    height: 14px;
    border: 2px solid rgba(var(--shadow-rgb), 0.14);
    border-top-color: var(--brand-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
}

.spinning {
    animation: spin 0.8s linear infinite;
}

@keyframes spin {
    to {
        transform: rotate(360deg);
    }
}

.sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
}

/* ── 概览：KPI 条 + 环境密钥 ───────────────────────────────── */
.kpi-strip {
    gap: 0;
    padding: 0;
    overflow: hidden;
}

.kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    background: var(--adm-hairline);
}

.kpi-cell {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 12px 14px;
    background: var(--bg-primary);
}

.kpi-icon {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.kpi-body {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.kpi-value {
    font-size: 19px;
    font-weight: 700;
    line-height: 1.2;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
}

.kpi-label {
    overflow: hidden;
    font-size: 11.5px;
    color: var(--text-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.env-summary {
    flex: none;
    padding: 3px 9px;
    border-radius: 999px;
    background: rgba(var(--warning-rgb), 0.14);
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
}

.env-summary.is-complete {
    background: rgba(var(--success-rgb), 0.14);
}

.env-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 0 20px;
    margin: 0;
    padding: 0;
    list-style: none;
}

.env-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 0;
    border-bottom: 1px solid var(--adm-hairline);
}

.env-item:last-child {
    border-bottom: 0;
}

.env-name {
    overflow: hidden;
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: 11.5px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.status-badge {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
}

.status-badge .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
}

.status-badge.is-configured {
    background: rgba(var(--success-rgb), 0.12);
    color: var(--text-primary);
}

.status-badge.is-configured .dot {
    background: var(--success);
}

.status-badge.is-unset {
    background: var(--adm-tint);
    color: var(--text-secondary);
}

.status-badge.is-unset .dot {
    background: var(--text-muted);
}

/* ── 表单 ───────────────────────────────────────────────────── */
.form-stack {
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.form-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
}

.form-group.flex-1 {
    flex: 1 1 220px;
}

.field-label {
    display: flex;
    align-items: baseline;
    gap: 4px;
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
}

.field-hint {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
}

.field-type {
    font-family: var(--font-mono);
    font-size: 10px;
    font-style: normal;
    font-weight: 500;
    color: var(--text-secondary);
}

.form-input,
.form-textarea {
    width: 100%;
    padding: 7px 10px;
    border: 1px solid var(--border-light);
    border-radius: var(--adm-control-radius);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 13px;
    outline: none;
    transition:
        border-color 0.15s ease,
        box-shadow 0.15s ease;
}

.form-input {
    min-height: 36px;
}

.form-textarea {
    min-height: 72px;
    line-height: 1.5;
    resize: vertical;
}

.form-input:hover,
.form-textarea:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.4);
}

.form-input:focus,
.form-textarea:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.monospace {
    font-family: var(--font-mono);
    font-size: 12px;
}

.form-grid-2 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px 12px;
}

.form-grid-4 {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
}

.field-action-group {
    display: flex;
    align-items: center;
    gap: 8px;
}

.field-action-group .form-input {
    flex: 1 1 auto;
    min-width: 0;
}

.field-action-group .btn {
    flex: none;
}

.form-actions-right {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
}

.border-top-pt {
    padding-top: 12px;
    border-top: 1px solid var(--adm-hairline);
}

/* 表面内分组：品牌圆点标题 + 发丝线分隔 */
.section {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.section + .section {
    padding-top: 12px;
    border-top: 1px solid var(--adm-hairline);
}

.section-title {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 700;
}

.section-title::before {
    flex: none;
    width: 4px;
    height: 12px;
    border-radius: 999px;
    background: var(--brand-primary);
    content: '';
}

/* 设置行：说明在左、控件在右；窄容器下改为「说明在上、输入 + 按钮同行」 */
.setting-list {
    display: flex;
    flex-direction: column;
}

.setting-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(170px, 210px);
    align-items: start;
    gap: 14px;
    padding: 12px 0;
    border-top: 1px solid var(--adm-hairline);
}

.setting-row:first-child {
    padding-top: 0;
    border-top: 0;
}

.setting-row:last-child {
    padding-bottom: 0;
}

.setting-copy {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.setting-control {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

/* 开关行：CSS 开关，保留原生 checkbox 语义 */
.switch-row {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    user-select: none;
}

.switch-row input {
    position: relative;
    flex: none;
    width: 34px;
    height: 20px;
    margin: 0;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb), 0.2);
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
    transition: background-color 0.18s ease;
}

.switch-row input::after {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb), 0.28);
    content: '';
    transition: transform 0.18s ease;
}

.switch-row input:checked {
    background: var(--brand-primary);
}

.switch-row input:checked::after {
    transform: translateX(14px);
}

.switch-label {
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 600;
}

.form-inline-action {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 10px;
}

.inline-buttons {
    display: flex;
    flex: none;
    gap: 8px;
    margin-left: auto;
}

.select-wrapper :deep(.themed-select-trigger),
.basemap-select :deep(.themed-select-trigger) {
    min-height: 36px;
    border-radius: var(--adm-control-radius);
    font-size: 12.5px;
}

/* ── 按钮族：primary / soft / ghost 三档 ───────────────────── */
.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--adm-control-radius);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        color 0.15s ease,
        box-shadow 0.15s ease,
        transform 0.15s ease,
        opacity 0.15s ease,
        filter 0.15s ease;
}

.btn svg {
    flex: none;
}

.btn:active:not(:disabled) {
    transform: translateY(1px);
}

.btn:disabled {
    cursor: not-allowed;
    opacity: 0.5;
}

.btn-primary {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow:
        0 1px 2px rgba(var(--shadow-rgb), 0.08),
        0 8px 16px -12px rgba(var(--brand-primary-rgb), 0.6);
}

.btn-primary:hover:not(:disabled) {
    filter: brightness(1.06);
}

.btn-soft {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.btn-soft:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.btn-ghost {
    background: transparent;
    color: var(--text-secondary);
}

.btn-ghost:hover:not(:disabled) {
    background: var(--adm-tint);
    color: var(--text-primary);
}

.btn-sm {
    min-height: 30px;
    padding: 0 10px;
    font-size: 12px;
}

.btn-text {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 26px;
    padding: 0 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;
}

.btn-text:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.btn-text.danger {
    color: var(--danger-dark);
}

.btn-text.danger:hover {
    background: rgba(var(--danger-rgb), 0.1);
}

.btn-icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;
}

.btn-icon:hover {
    background: rgba(var(--brand-primary-rgb), 0.18);
}

.btn:focus-visible,
.btn-text:focus-visible,
.btn-icon:focus-visible,
.tab-btn:focus-visible,
.switch-row input:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

/* ── 数据库：工具栏 ─────────────────────────────────────────── */
.db-toolbar {
    display: grid;
    grid-template-columns: minmax(0, 260px) minmax(0, 1fr) auto;
    grid-template-areas:
        'table search actions'
        'pager pager pager';
    align-items: center;
    gap: 8px 10px;
}

.select-wrapper {
    display: flex;
    grid-area: table;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.select-leading-icon {
    flex: none;
    color: var(--text-secondary);
}

.select-wrapper .table-select {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
}

.toolbar-stats {
    display: flex;
    grid-area: search;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.search-field {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    min-width: 0;
    max-width: 320px;
}

.search-field-icon {
    position: absolute;
    left: 10px;
    color: var(--text-muted);
    pointer-events: none;
}

.toolbar-search {
    width: 100%;
    min-width: 0;
    min-height: 36px;
    padding: 0 10px 0 30px;
    border: 1px solid var(--border-light);
    border-radius: var(--adm-control-radius);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12.5px;
    outline: none;
    transition:
        border-color 0.15s ease,
        box-shadow 0.15s ease;
}

.toolbar-search:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.chip {
    flex: none;
    padding: 3px 8px;
    border-radius: 999px;
    background: var(--adm-tint);
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
}

.toolbar-actions {
    display: flex;
    grid-area: actions;
    align-items: center;
    gap: 4px;
}

.toolbar-action {
    position: relative;
    min-height: 36px;
    padding: 0 10px;
}

.toolbar-pager {
    display: flex;
    grid-area: pager;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding-top: 8px;
    border-top: 1px solid var(--adm-hairline);
}

.rows-range {
    margin-right: auto;
    color: var(--text-secondary);
    font-size: 11.5px;
    white-space: nowrap;
}

.pager-group {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
}

.pager-step {
    min-height: 32px;
    padding: 0 8px;
}

.pager-info {
    display: flex;
    align-items: center;
    padding: 0 6px;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}

.pager-size-label {
    color: var(--text-secondary);
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
}

.toolbar-pager :deep(.themed-select-trigger) {
    min-height: 32px;
    border-radius: var(--adm-control-radius);
}

/* ── 数据库：行记录表 ───────────────────────────────────────── */
.rows-container {
    position: relative;
    max-height: 480px;
    overflow: auto;
    border-radius: 10px;
    background: var(--bg-primary);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb), 0.07);
    overscroll-behavior: contain;
}

/* 单一滚动容器：表头 / 操作列的 sticky 都要相对 .rows-container 生效，
   所以这里不能再开 overflow-x（否则 sticky 会被内层滚动口截断）。 */
.data-table-wrapper {
    min-width: 0;
}

.data-table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: 12px;
}

.data-table th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 8px 10px;
    border-bottom: 1px solid rgba(var(--shadow-rgb), 0.1);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
}

.data-table td {
    padding: 6px 10px;
    border-bottom: 1px solid rgba(var(--shadow-rgb), 0.05);
    vertical-align: middle;
}

.data-table tbody tr:last-child td {
    border-bottom: 0;
}

/* 行号列：表头与单元格一律居中（与原版一致） */
.row-index-th {
    width: 46px;
    text-align: center;
    color: var(--text-muted);
}

.row-index-cell {
    text-align: center;
    color: var(--text-muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    user-select: none;
}

.sortable-th {
    cursor: pointer;
    user-select: none;
}

.sortable-th:hover {
    background: var(--bg-brand-light);
    color: var(--text-primary);
}

.sortable-th.active {
    color: var(--brand-primary-dark);
}

.th-content {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.sort-icon {
    flex: none;
    color: var(--text-muted);
}

.sortable-th.active .sort-icon {
    color: var(--brand-primary);
}

/* 操作列：固定在右侧，窄屏横滑时始终可见 */
.actions-th,
.actions-cell {
    position: sticky;
    right: 0;
    z-index: 1;
    width: 1%;
    background: var(--bg-primary);
    white-space: nowrap;
}

thead .actions-th {
    background: var(--bg-secondary);
}

.data-row:hover {
    background: var(--bg-hover);
}

.data-row:hover .actions-cell {
    background: linear-gradient(var(--bg-hover), var(--bg-hover)), var(--bg-primary);
}

.data-row.row-hit,
.data-row.row-hit:hover {
    background: rgba(var(--warning-rgb), 0.07);
}

.data-row.row-hit .actions-cell,
.data-row.row-hit:hover .actions-cell {
    background:
        linear-gradient(rgba(var(--warning-rgb), 0.07), rgba(var(--warning-rgb), 0.07)),
        var(--bg-primary);
}

.cell-value {
    display: block;
    max-width: 200px;
    padding: 2px 4px;
    overflow: hidden;
    border-radius: 5px;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
}

.cell-value:hover {
    background: var(--bg-hover);
}

.data-table td.cell-editing {
    padding: 3px 6px;
}

.cell-edit-wrapper {
    display: flex;
    align-items: center;
    gap: 4px;
}

.cell-edit-input {
    flex: 1 1 auto;
    min-width: 60px;
    height: 26px;
    padding: 0 6px;
    border: 1px solid var(--brand-primary);
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12px;
    outline: none;
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.editing-row td {
    padding: 12px;
    background: rgba(var(--brand-primary-rgb), 0.04);
}

.edit-row-container {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.edit-row-header {
    display: flex;
    align-items: center;
    gap: 8px;
}

.edit-row-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-size: 11px;
    font-weight: 600;
}

.empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 36px 16px;
    color: var(--text-secondary);
    font-size: 12.5px;
    text-align: center;
}

.empty-state svg {
    color: var(--text-muted);
}

/* ── 数据库：新增一行 ───────────────────────────────────────── */
.insert-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 12px;
    border-top: 1px solid var(--adm-hairline);
}

.insert-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.insert-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.insert-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
}

/* ── 容器查询：≤640px（浮窗 410px / 平板全屏） ─────────────── */
@container admin-panel (max-width: 640px) {
    .tab-btn__desc {
        display: none;
    }

    .form-grid-4 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .setting-row {
        grid-template-columns: 1fr;
        gap: 8px;
    }

    .setting-control {
        flex-direction: row;
    }

    .setting-control .form-input {
        flex: 1 1 auto;
        min-width: 0;
    }

    .setting-control .btn {
        flex: none;
    }

    .db-toolbar {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
            'table actions'
            'search search'
            'pager pager';
    }

    .search-field {
        max-width: none;
    }

    .toolbar-stats .chip {
        display: none;
    }

    .toolbar-action {
        width: 40px;
        min-height: 40px;
        padding: 0;
        gap: 0;
    }

    .toolbar-action-text {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }

    .pager-step {
        width: 36px;
        min-height: 36px;
    }

    .pager-size-label {
        display: none;
    }

    .select-wrapper :deep(.themed-select-trigger),
    .toolbar-pager :deep(.themed-select-trigger),
    .basemap-select :deep(.themed-select-trigger) {
        min-height: 40px;
    }

    .rows-container {
        max-height: min(420px, 45vh);
    }

    .data-table th,
    .data-table td {
        padding: 6px 8px;
    }

    .cell-value {
        max-width: 160px;
    }
}

/* ── 容器查询：≥860px 双列；≤520px KPI 2×2；≤440px 紧凑 ─────── */
@container admin-panel (min-width: 860px) {
    .grid-layout-2col {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@container admin-panel (max-width: 520px) {
    .kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@container admin-panel (max-width: 440px) {
    .tab-btn {
        gap: 5px;
        min-height: 38px;
        padding: 6px 4px;
    }

    .tab-btn__label {
        font-size: 12px;
    }

    .card {
        gap: 10px;
        padding: 12px;
    }

    .kpi-cell {
        padding: 10px 12px;
    }

    .data-table th,
    .data-table td {
        padding: 6px 6px;
    }

    .cell-value {
        max-width: 130px;
    }

    .rows-container {
        max-height: min(340px, 40vh);
    }
}

@container admin-panel (max-width: 368px) {
    .tab-btn__icon {
        display: none;
    }
}

/* ── 触屏能力档：命中区 ≥40px（不用宽度断点判据） ───────────── */
@media (pointer: coarse) {
    .btn,
    .toolbar-action,
    .pager-step,
    .btn-text,
    .btn-icon {
        min-width: 40px;
        min-height: 40px;
    }

    .btn-icon {
        width: 40px;
    }

    .tab-btn {
        min-height: 44px;
    }

    .form-input,
    .toolbar-search {
        min-height: 40px;
    }

    .cell-edit-input {
        height: 36px;
    }
}

/* ── 动效降级：过渡关闭；旋转指示降速保留「进行中」语义 ─────── */
@media (prefers-reduced-motion: reduce) {
    .tab-btn,
    .btn,
    .btn-text,
    .btn-icon,
    .form-input,
    .form-textarea,
    .toolbar-search,
    .switch-row input,
    .switch-row input::after {
        transition: none;
    }

    .spinner,
    .spinning {
        animation-duration: 1.6s;
    }
}
</style>
