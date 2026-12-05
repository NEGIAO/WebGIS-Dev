<template>
    <div class="admin-layout" :data-active-tab="activeTab">
        <!-- 顶部 Tab 导航 -->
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
                @click="scrollTabIntoView(tab.id); selectTab(tab.id)"
            >
                <component :is="tab.icon" class="tab-btn__icon" :size="18" aria-hidden="true" />
                <span class="tab-btn__body">
                    <span class="tab-btn__label">{{ tab.label }}</span>
                    <span class="tab-btn__desc">{{ tab.desc }}</span>
                </span>
            </button>
        </div>

        <!-- 主内容区域 -->
        <main class="admin-body">
            <!-- TAB 1: OVERVIEW & SECRETS STATUS -->
            <div
                v-show="activeTab === 'overview'"
                id="admin-panel-overview"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-overview"
            >
                <!-- <div class="panel-header-banner">
            
                </div> -->

                <!-- KPI Grid with Visual Dominance -->
                <div class="kpi-grid">
                    <div class="kpi-card">
                        <div class="kpi-icon">
                            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 21V9" /></svg>
                        </div>
                        <div class="kpi-body">
                            <span class="kpi-label">{{ t('admin.dataTable') }}</span>
                            <span class="kpi-value">{{ overview.table_count }}</span>
                        </div>
                    </div>

                    <div class="kpi-card">
                        <div class="kpi-icon">
                            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg>
                        </div>
                        <div class="kpi-body">
                            <span class="kpi-label">{{ t('admin.users') }}</span>
                            <span class="kpi-value">{{ overview.total_users }}</span>
                        </div>
                    </div>

                    <div class="kpi-card">
                        <div class="kpi-icon">
                            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                        </div>
                        <div class="kpi-body">
                            <span class="kpi-label">{{ t('admin.onlineSessions') }}</span>
                            <span class="kpi-value">{{ overview.total_sessions }}</span>
                        </div>
                    </div>

                    <div class="kpi-card">
                        <div class="kpi-icon">
                            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" /></svg>
                        </div>
                        <div class="kpi-body">
                            <span class="kpi-label">{{ t('admin.messages') }}</span>
                            <span class="kpi-value">{{ overview.total_messages }}</span>
                        </div>
                    </div>
                </div>

                <!-- L3 Environment Status Card -->
                <div class="card accent-left-emerald">
                    <div class="card-header">
                        <div>
                            <h3 class="card-title"><ShieldCheck :size="16" /> {{ t('admin.envStatusTitle') }}</h3>
                            <p class="card-subtitle">
                                {{ t('admin.envStatusDesc') }}
                                {{ t('admin.envStatusNote') }}
                                <code>.env.example</code>
                                {{ t('admin.envStatusDocsHint') }}
                            </p>
                        </div>
                    </div>

                    <div class="env-grid">
                        <div
                            v-for="(configured, label) in overview.l3_env_status"
                            :key="label"
                            class="env-item"
                        >
                            <span class="env-name">{{ label }}</span>
                            <span :class="['status-badge', configured ? 'is-configured' : 'is-unset']">
                                <span class="dot"></span>
                                {{
                                    configured
                                        ? t('admin.configured')
                                        : t('admin.notConfigured')
                                }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- TAB 2: SYSTEM CONFIGURATION -->
            <div
                v-show="activeTab === 'system'"
                id="admin-panel-system"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-system"
            >

                <div class="grid-layout-2col">
                    <!-- 模块 1: 运营广播 -->
                    <div class="card accent-top-blue">
                        <div class="card-header">
                            <div>
                                <h3 class="card-title"><Megaphone :size="16" /> 运营公告与联系人</h3>
                                <p class="card-subtitle">实时更新全局系统顶部广播信息与联系通道</p>
                            </div>
                        </div>

                        <div class="form-stack">
                            <div class="form-group">
                                <label class="field-label">{{ t('admin.adminContact') }}</label>
                                <div class="field-action-group">
                                    <input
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
                                <label class="field-label">{{ t('admin.topAnnouncement') }}</label>
                                <textarea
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
                    </div>

                    <!-- 模块 2: 限额策略 -->
                    <div class="card accent-top-blue">
                        <div class="card-header">
                            <div>
                                <h3 class="card-title"><Timer :size="16" /> 资源与缓存限额设置</h3>
                                <p class="card-subtitle">控制后台任务过期销毁与 AI Agent Token 单位计算</p>
                            </div>
                        </div>

                        <div class="form-stack">
                            <div class="form-group">
                                <label class="field-label">{{ t('admin.downloadTtlLabel') }}</label>
                                <input
                                    v-model.number="downloadTtlMinutes"
                                    class="form-input"
                                    type="number"
                                    min="1"
                                    max="1440"
                                    :placeholder="t('admin.downloadTtlPlaceholder')"
                                />
                                <p class="field-hint">{{ t('admin.downloadTtlHint') }}</p>
                                <div class="form-actions-right">
                                    <button
                                        class="btn btn-secondary"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveDownloadTtl"
                                    >
                                        {{ t('admin.saveDownloadTtl') }}
                                    </button>
                                </div>
                            </div>

                            <hr class="divider" />

                            <div class="form-group">
                                <label class="field-label">{{ t('admin.agentTokensPerUnitLabel') }}</label>
                                <input
                                    v-model.number="agentTokensPerUnit"
                                    class="form-input"
                                    type="number"
                                    min="100"
                                    max="100000"
                                    :placeholder="t('admin.agentTokensPerUnitPlaceholder')"
                                />
                                <p class="field-hint">{{ t('admin.agentTokensPerUnitHint') }}</p>
                                <div class="form-actions-right">
                                    <button
                                        class="btn btn-secondary"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveAgentTokensPerUnit"
                                    >
                                        {{ t('admin.saveAgentTokensPerUnit') }}
                                    </button>
                                </div>
                            </div>

                            <hr class="divider" />

                            <div class="form-group">
                                <label class="field-label">{{ t('admin.proxyRateLimitLabel') }}</label>
                                <input
                                    v-model.number="proxyRateLimit"
                                    class="form-input"
                                    type="number"
                                    min="0"
                                    max="100000"
                                    :placeholder="t('admin.proxyRateLimitPlaceholder')"
                                />
                                <p class="field-hint">{{ t('admin.proxyRateLimitHint') }}</p>
                                <div class="form-actions-right">
                                    <button
                                        class="btn btn-secondary"
                                        type="button"
                                        :disabled="submittingConfig"
                                        @click="handleSaveProxyRateLimit"
                                    >
                                        {{ t('admin.saveProxyRateLimit') }}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- TAB 3: MODEL & MAP CONFIG -->
            <div
                v-show="activeTab === 'agent'"
                id="admin-panel-agent"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-agent"
            >

                <!-- LLM Config Card -->
                <div class="card accent-left-purple">
                    <div class="card-header">
                        <div>
                            <h3 class="card-title"><MonitorDot :size="16" /> {{ t('admin.llmConfigTitle') }}</h3>
                            <p class="card-subtitle">{{ t('admin.llmConfigDesc') }}</p>
                        </div>
                        <div v-if="loadingAgentConfig" class="status-indicator">
                            <span class="spinner"></span> {{ t('admin.loadingAgentConfig') }}
                        </div>
                    </div>

                    <div v-if="!loadingAgentConfig" class="form-stack">
                        <!-- 核心基础配置组 -->
                        <div class="section-box">
                            <span class="section-box-tag">接口节点与模型选型</span>
                            <div class="form-grid-2 mt-2">
                                <div class="form-group">
                                    <label class="field-label">Base URL</label>
                                    <input
                                        v-model="agentConfigDraft.base_url"
                                        class="form-input"
                                        type="text"
                                        placeholder="https://api.example.com/v1"
                                    />
                                </div>
                                <div class="form-group">
                                    <label class="field-label">Model (主模型)</label>
                                    <input
                                        v-model="agentConfigDraft.model"
                                        class="form-input"
                                        type="text"
                                        :placeholder="t('admin.modelRandomPlaceholder')"
                                    />
                                </div>
                            </div>

                            <div class="form-group mt-2">
                                <label class="field-label">{{ t('admin.availableModels') }}</label>
                                <textarea
                                    v-model="agentConfigDraft.available_models_text"
                                    class="form-textarea monospace"
                                    rows="2"
                                    placeholder="qwen-plus&#10;deepseek-chat&#10;gpt-4o-mini"
                                ></textarea>
                            </div>
                        </div>

                        <!-- 超参数控制组 -->
                        <div class="section-box">
                            <span class="section-box-tag">生成超参数控制 (Hyperparameters)</span>
                            <div class="form-grid-4 mt-2">
                                <div class="form-group">
                                    <label class="field-label">Timeout (s)</label>
                                    <input
                                        v-model.number="agentConfigDraft.timeout_seconds"
                                        class="form-input"
                                        type="number"
                                        min="5"
                                        max="180"
                                    />
                                </div>
                                <div class="form-group">
                                    <label class="field-label">Max Tokens</label>
                                    <input
                                        v-model.number="agentConfigDraft.max_tokens"
                                        class="form-input"
                                        type="number"
                                        min="1"
                                        max="131072"
                                    />
                                </div>
                                <div class="form-group">
                                    <label class="field-label">Temperature</label>
                                    <input
                                        v-model.number="agentConfigDraft.temperature"
                                        class="form-input"
                                        type="number"
                                        min="0"
                                        max="2"
                                        step="0.1"
                                    />
                                </div>
                                <div class="form-group">
                                    <label class="field-label">Top P</label>
                                    <input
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

                        <!-- 扩展提示词与 Extra Body -->
                        <div class="form-grid-2">
                            <div class="form-group">
                                <label class="field-label">System Prompt (系统级提示词)</label>
                                <textarea
                                    v-model="agentConfigDraft.system_prompt"
                                    class="form-textarea"
                                    rows="3"
                                    :placeholder="t('admin.systemPromptPlaceholder')"
                                ></textarea>
                            </div>
                            <div class="form-group">
                                <label class="field-label">Extra Body (扩展 JSON 参数)</label>
                                <textarea
                                    v-model="agentConfigDraft.extra_body"
                                    class="form-textarea monospace"
                                    rows="3"
                                    placeholder="{}"
                                ></textarea>
                            </div>
                        </div>

                        <div class="form-inline-checkbox">
                            <label class="checkbox-container">
                                <input
                                    v-model="agentConfigDraft.stream"
                                    type="checkbox"
                                />
                                <span class="checkbox-label">开启 Stream 流式增量响应</span>
                            </label>
                        </div>

                        <div class="form-actions-right border-top-pt">
                            <button
                                class="btn btn-secondary"
                                type="button"
                                :disabled="submittingAgentConfig"
                                @click="loadAgentConfig"
                            >
                                {{ t('admin.reload') }}
                            </button>
                            <button
                                class="btn btn-primary"
                                type="button"
                                :disabled="submittingAgentConfig"
                                @click="saveAgentConfig"
                            >
                                {{ submittingAgentConfig ? t('common.saving') : t('admin.saveLLMParams') }}
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Basemap Config Card -->
                <div class="card accent-left-purple">
                    <div class="card-header">
                        <div>
                            <h3 class="card-title"><Globe :size="16" /> {{ t('admin.mapDefaultConfig') }}</h3>
                            <p class="card-subtitle">{{ t('admin.mapDefaultDesc') }}</p>
                        </div>
                        <div v-if="loadingBasemap" class="status-indicator">
                            <span class="spinner"></span> {{ t('admin.loadingBasemap') }}
                        </div>
                    </div>

                    <div v-if="!loadingBasemap" class="form-inline-action">
                        <div class="form-group flex-1">
                            <label class="field-label">{{ t('admin.defaultBasemapPreset') }}</label>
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
                                class="btn btn-ghost"
                                type="button"
                                :disabled="submittingBasemap"
                                @click="resetDefaultBasemapIndex"
                            >
                                <RotateCcw :size="14" aria-hidden="true" />
                                {{ t('admin.resetDefault') }}
                            </button>
                            <button
                                class="btn btn-primary"
                                type="button"
                                :disabled="submittingBasemap"
                                @click="saveDefaultBasemapIndex"
                            >
                                <Save :size="14" aria-hidden="true" />
                                {{ submittingBasemap ? t('common.saving') : t('admin.save') }}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- TAB 4: DATABASE MANAGEMENT -->
            <div
                v-show="activeTab === 'database'"
                id="admin-panel-database"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="admin-tab-database"
            >

                <div class="card accent-top-amber">
                    <div class="card-header">
                        <div>
                            <h3 class="card-title"><Database :size="16" /> {{ t('admin.dbManagement') }}</h3>
                            <p class="card-subtitle">实时查看、动态插入与快速维护数据表记录</p>
                        </div>
                        <div class="header-actions">
                            <button
                                class="btn btn-ghost"
                                type="button"
                                :disabled="loadingTables"
                                @click="loadTables"
                            >
                                {{ t('admin.refreshTables') }}
                            </button>
                        </div>
                    </div>

                    <!-- Database Controls Toolbar：窄容器下按「表选择 + 操作 / 搜索 / 翻页」三行排布 -->
                    <div class="db-toolbar">
                        <div class="select-wrapper">
                            <Database class="select-leading-icon" :size="16" aria-hidden="true" />
                            <label class="toolbar-label">切换当前操作表：</label>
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
                                <SearchIcon class="search-field-icon" :size="14" aria-hidden="true" />
                                <input
                                    v-model="dbSearch"
                                    class="toolbar-search"
                                    type="text"
                                    :placeholder="t('admin.searchRows')"
                                    :aria-label="t('admin.searchRows')"
                                />
                            </div>
                            <span class="badge info">{{ filteredRowCount }}</span>
                            <span v-if="selectedTableMeta" class="badge secondary">
                                {{ t('admin.columnCount', { count: selectedTableMeta.columns?.length || 0 }) }}
                            </span>
                        </div>

                        <div class="toolbar-actions">
                            <button
                                class="btn btn-ghost toolbar-action"
                                type="button"
                                :title="t('admin.refreshRows')"
                                :aria-label="t('admin.refreshRows')"
                                :disabled="loadingRows"
                                @click="loadRows"
                            >
                                <RefreshCw :size="16" aria-hidden="true" />
                                <span class="toolbar-action-text">{{ t('admin.refreshRows') }}</span>
                            </button>
                            <button
                                class="btn btn-ghost toolbar-action"
                                type="button"
                                :title="t('admin.exportCsv')"
                                :aria-label="t('admin.exportCsv')"
                                :disabled="exportingCsv || loadingRows"
                                @click="exportCsv"
                            >
                                <span v-if="exportingCsv" class="spinner" aria-hidden="true"></span>
                                <Download v-else :size="16" aria-hidden="true" />
                                <span class="toolbar-action-text">
                                    {{ exportingCsv ? t('admin.exportingCsv') : t('admin.exportCsv') }}
                                </span>
                            </button>
                        </div>

                        <div class="toolbar-pager">
                            <!-- 翻页三段合为一个分段控件：3 个边框降为 1 个，窄屏更安静 -->
                            <div class="pager-group">
                                <button
                                    class="btn btn-ghost toolbar-action pager-step"
                                    type="button"
                                    :title="t('admin.prevPage')"
                                    :aria-label="t('admin.prevPage')"
                                    :disabled="loadingRows || !tablePageSize || tablePage <= 1"
                                    @click="goToPage(tablePage - 1)"
                                >
                                    <ChevronLeft :size="16" aria-hidden="true" />
                                    <span class="toolbar-action-text">{{ t('admin.prevPage') }}</span>
                                </button>
                                <span v-if="!loadingRows" class="pager-info">
                                    {{ t('admin.pageInfo', { current: tablePage, total: totalPages }) }}
                                </span>
                                <span v-else class="spinner"></span>
                                <button
                                    class="btn btn-ghost toolbar-action pager-step"
                                    type="button"
                                    :title="t('admin.nextPage')"
                                    :aria-label="t('admin.nextPage')"
                                    :disabled="loadingRows || !tablePageSize || tablePage >= totalPages"
                                    @click="goToPage(tablePage + 1)"
                                >
                                    <ChevronRight :size="16" aria-hidden="true" />
                                    <span class="toolbar-action-text">{{ t('admin.nextPage') }}</span>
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

                    <!-- Rows View Container -->
                    <div class="rows-container">
                        <div v-if="!loadingRows && rowRange && tableTotal > 0" class="rows-info-bar">
                            <span class="badge info">
                                {{ t('admin.rowRange', { ...rowRange, total: tableTotal }) }}
                            </span>
                        </div>
                        <div v-if="loadingRows" class="empty-state">
                            <span class="spinner"></span> 正在读取数据表行记录...
                        </div>
                        <div v-else-if="sortedTableRows.length > 0" class="data-table-wrapper">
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
                                            <span class="sort-icon" aria-hidden="true">
                                                {{ dbSortKey === col.name ? (dbSortDir === 'asc' ? '▲' : '▼') : '⇅' }}
                                            </span>
                                        </span>
                                    </th>
                                    <th scope="col" class="actions-th">操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                <template v-for="(row, index) in sortedTableRows" :key="getRowKey(row)">
                                    <!-- 正常浏览行 -->
                                    <tr v-if="editingRowKey !== getRowKey(row)" class="data-row" :class="{ 'row-hit': isRowHit(row) }">
                                        <td class="row-index-td">{{ rowStartIndex + index }}</td>
                                        <td
                                            v-for="col in selectedTableMeta?.columns"
                                            :key="col.name"
                                            :class="{ 'cell-editing': editingCell === `${getRowKey(row)}:${col.name}` }"
                                            @click="startEditCell(row, col.name)"
                                        >
                                            <div v-if="editingCell === `${getRowKey(row)}:${col.name}`" class="cell-edit-wrapper" @click.stop>
                                                <input
                                                    :ref="setCellInputRef"
                                                    v-model="editingCellValue"
                                                    class="cell-edit-input"
                                                    type="text"
                                                    @keyup.enter="saveEditCell(row, col.name)"
                                                    @keyup.esc="cancelEditCell"
                                                />
                                                <button class="btn-icon" title="保存" @click="saveEditCell(row, col.name)"><Check :size="14" /></button>
                                                <button class="btn-icon" title="取消" @click="cancelEditCell"><X :size="14" /></button>
                                            </div>
                                            <!-- 内容先经 escapeHtmlText 转义、再拼自产 <mark> 高亮标签，无外部 HTML 注入面 -->
                                            <!-- eslint-disable-next-line vue/no-v-html -->
                                            <span v-else class="cell-value" v-html="highlightCell(row, col.name)"></span>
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
                                    <tr v-else class="data-row editing-row">
                                        <td class="row-index-td">{{ rowStartIndex + index }}</td>
                                        <td :colspan="(selectedTableMeta?.columns?.length || 0) + 1">
                                            <div class="edit-row-container">
                                                <div class="edit-row-header">
                                                    <span class="editing-tag"><NotebookPen :size="14" /> 编辑 JSON 记录</span>
                                                </div>
                                                <textarea
                                                    v-model="editingJsonText"
                                                    class="form-textarea monospace edit-json-textarea"
                                                    rows="6"
                                                    placeholder="请输入有效 JSON..."
                                                ></textarea>
                                                <div class="row-card-actions">
                                                    <button
                                                        class="btn btn-secondary btn-sm"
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
                        <div v-else class="empty-state">
                            {{ dbSearch.trim() ? t('admin.searchNoMatch') : t('admin.rowsEmpty') }}
                        </div>
                    </div>

                    <!-- Insert Record Section -->
                    <div class="insert-section">
                        <div class="insert-section-header">
                            <h4 class="section-subtitle"><Plus :size="16" /> {{ t('admin.addRowTitle') }}</h4>
                            <button
                                class="btn-text"
                                type="button"
                                @click="showInsertRow = !showInsertRow"
                            >
                                {{ showInsertRow ? '收起' : '展开' }}
                            </button>
                        </div>
                        <div v-show="showInsertRow" class="data-table-wrapper">
                            <table class="data-table insert-table">
                            <thead>
                                <tr>
                                    <th
                                        v-for="col in selectedTableMeta?.columns"
                                        :key="col.name"
                                        scope="col"
                                    >
                                        {{ col.name }}
                                    </th>
                                    <th scope="col" class="actions-th">操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr class="data-row insert-row">
                                    <td
                                        v-for="col in selectedTableMeta?.columns"
                                        :key="col.name"
                                    >
                                        <input
                                            v-model="insertRowData[col.name]"
                                            class="insert-input"
                                            type="text"
                                            :placeholder="col.type || col.name"
                                        />
                                    </td>
                                    <td class="actions-cell">
                                        <button
                                            class="btn-text"
                                            type="button"
                                            @click="resetInsertRow"
                                        >
                                            清空
                                        </button>
                                        <button
                                            class="btn btn-primary btn-sm"
                                            type="button"
                                            :disabled="submittingTable"
                                            @click="handleInsertRow"
                                        >
                                            {{ t('admin.insertToTable') }}
                                        </button>
                                    </td>
                                </tr>
                            </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        </main>

        <!-- 系统主题删除确认弹窗：替代浏览器原生 confirm -->
        <div v-if="deleteConfirmVisible" class="system-modal-mask" @click.self="resolveDeleteConfirm(false)">
            <div class="system-modal" role="dialog" aria-modal="true">
                <div class="system-modal-icon"><Database :size="20" /></div>
                <h3 class="system-modal-title">{{ t('admin.delete') }}</h3>
                <p class="system-modal-message">{{ deleteConfirmMessage }}</p>
                <div class="system-modal-actions">
                    <button class="btn btn-secondary btn-sm" type="button" @click="resolveDeleteConfirm(false)">
                        {{ t('admin.cancel') }}
                    </button>
                    <button class="btn btn-danger btn-sm" type="button" @click="resolveDeleteConfirm(true)">
                        {{ t('admin.delete') }}
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./AdminControlPanel.ts"></script>

<style scoped>
/* ==========================================================================
   Design Tokens & Modern Color Hierarchy
   ========================================================================== */
.admin-layout {
    display: flex;
    flex-direction: column;
    width: 100%;
    /* 高度交给内容撑开，滚动统一交给宿主 .panel-body；
       原 height:100% + overflow:hidden 会迫使 .admin-body 自建第二滚动区并叠加内边距 */
    height: auto;
    min-height: 100%;
    box-sizing: border-box;
    background-color: transparent;
    color: var(--text-primary);
    font-family: var(--font-base);
    overflow: visible;
    /* 容器查询基准（V3.6.38）：
       本组件恒挂在 FloatingAccountPanel 内，宽度被宿主锁死为 min(430px, 96vw)，
       与视口宽度无关。原适配规则用 @media (max-width: 768px)，在 1920px 桌面视口下
       永不触发，导致 .db-toolbar 按桌面宽度排版后被 .card 的 overflow:hidden 裁掉。
       改为以自身宽度为断点：悬浮态内容宽 ≈394px，全屏态 = 视口宽。 */
    container-type: inline-size;
    container-name: admin-panel;
}

/* ==========================================================================
   Tabs Navigation
   ========================================================================== */
/* 分段控件式页签：单行、无渐变无阴影，选中态用白底 + 品牌色文字 */
.tabs-nav {
    display: flex;
    flex-wrap: nowrap;
    gap: 4px;
    padding: 4px;
    border: 0;
    border-radius: var(--radius-lg);
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
    /* 与宿主 .panel-body 的 10px 内边距对齐，不再自建一层缩进 */
    margin: 0 0 10px;
    flex-shrink: 0;
    /* 页签随面板内容一起滚动、滑出视野：用户偏好「滑动隐藏」而非常驻置顶。
       早期曾加 position:sticky 置顶保证长表格可达性，但与用户中心整体滚动体验冲突，
       故移除；此处的 overflow-x:auto 仅用于窄面板下页签横向滚动，不影响纵向随滚。 */
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    scroll-behavior: smooth;
}

.tabs-nav::-webkit-scrollbar { height: 0; }

.tab-btn {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    flex: 1 1 0;
    min-width: 0;
    min-height: 42px;
    padding: 8px 10px;
    border: 0;
    border-radius: calc(var(--radius-lg) - 4px);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    text-align: left;

    transition: background 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
}

.tab-btn:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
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
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tab-btn__desc {
    overflow: hidden;
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ==========================================================================
   Main Body — 不再自建滚动/内边距，统一复用 .panel-body
   ========================================================================== */
.admin-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 0;
    background: transparent;
    overflow: visible;
}

.tab-panel {
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: 100%;
}

/* ==========================================================================
   Card Hierarchy
   ========================================================================== */
.card {
    background: var(--bg-primary);
    /* 常驻描边改为分层投影：接触层定边界，大扩散负责浮起（dev-conventions 第七节） */
    border: 0;
    border-radius: 16px;
    padding: 16px;
    box-shadow: var(--shadow-float);
    display: flex;
    flex-direction: column;
    gap: 14px;
    position: relative;
    overflow: hidden;
    transition: box-shadow 0.18s ease, transform 0.18s ease;
}

.card:hover {
    box-shadow: var(--shadow-float-hover);
    transform: translateY(-2px);
}

/* 卡片标识由标题图标（Lucide + 品牌色）承担；accent 变体不再携带描边语义。 */
.card[class*="accent-"] { box-shadow: var(--shadow-float); }

.card-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
}

.card-title {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
}

.card-title svg {
    color: var(--brand-primary);
    flex-shrink: 0;
}

.card-subtitle {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.4;
}

.card-subtitle code {
    background: var(--bg-secondary);
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    font-size: 11px;
    color: var(--brand-primary);
}

/* ==========================================================================
   KPI Cards Grid
   ========================================================================== */
.kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
}

.kpi-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px;
    border-radius: 16px;
    background: var(--bg-primary);
    border: 0;
    box-shadow: var(--shadow-float);
    transition: box-shadow 0.18s ease, transform 0.18s ease;
}

.kpi-card:hover {
    box-shadow: var(--shadow-float-hover);
    transform: translateY(-2px);
}

/* 触屏无悬停：避免 :hover 粘滞导致卡片一直处于抬升态 */
@media (pointer: coarse) {
    .card:hover,
    .kpi-card:hover {
        box-shadow: var(--shadow-float);
        transform: none;
    }
}

.kpi-card .kpi-icon {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.kpi-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
}

.kpi-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.kpi-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.kpi-value {
    font-family: var(--font-num);
    font-size: 24px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: var(--text-primary);
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
}

/* ==========================================================================
   Environment Status Badges Grid
   ========================================================================== */
/* 环境密钥：改为分隔线列表，去掉每行独立描边（原 4 个盒子叠在卡片里） */
.env-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 0 20px;
}

.env-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 0;
    background: transparent;
    border: 0;
    border-bottom: 1px solid var(--border-light);
}

.env-item:last-child { border-bottom: 0; }

.env-name { font-size: 12px; font-weight: 600; color: var(--text-primary); }

.status-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 999px;
}

.status-badge .dot { width: 6px; height: 6px; border-radius: 50%; }

.status-badge.is-configured {
    background: rgba(var(--success-rgb), 0.12);
    color: var(--brand-primary-dark);
}
.status-badge.is-configured .dot { background: var(--success); }

.status-badge.is-unset {
    background: var(--bg-secondary);
    color: var(--text-secondary);
}
.status-badge.is-unset .dot { background: var(--text-muted); }

/* ==========================================================================
   Section Boxes & Form Layout
   ========================================================================== */
.grid-layout-2col {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
    gap: 16px;
}

/* 分组不再套盒子：小标题 + 一条发丝线即可，减少一层嵌套描边 */
.section-box {
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 0;
}

.section-box-tag {
    display: block;
    margin-bottom: 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-light);
    font-size: 11px;
    font-weight: 700;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.form-stack { display: flex; flex-direction: column; gap: 14px; }

.form-grid-2 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 12px;
}

.form-grid-4 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 10px;
}

.form-group { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12px; font-weight: 600; color: var(--text-primary); }
.field-hint { margin: 2px 0 0; font-size: 11px; color: var(--text-secondary); }

.form-input,
.form-textarea,
.form-select {
    width: 100%;
    min-height: 40px;
    padding: 9px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-light);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 13px;
    box-sizing: border-box;

    transition: border-color 0.15s ease, box-shadow 0.15s ease;
    outline: none;
}

.form-input:focus,
.form-textarea:focus,
.form-select:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.form-textarea { resize: vertical; min-height: 68px; }
.form-textarea.monospace {
    font-family: var(--font-mono);
    font-size: 12px;
}

.field-action-group { display: flex; gap: 8px; }

.form-inline-action {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    flex-wrap: wrap;
}

.inline-buttons { display: flex; gap: 8px; }

.form-actions-right {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
}

.border-top-pt {
    border-top: 1px solid var(--border-light);
    padding-top: 12px;
}

.form-inline-checkbox { display: flex; align-items: center; }

.checkbox-container {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 13px;
    user-select: none;
    font-weight: 600;
}

.divider {
    border: none;
    border-top: 1px solid var(--border-light);
    margin: 4px 0;
}

/* ==========================================================================
   Buttons
   ========================================================================== */
.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 16px;
    border-radius: var(--radius-md);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;

    transition: border-radius 0.15s ease, font-size 0.15s ease, font-weight 0.15s ease, gap 0.15s ease, padding 0.15s ease;
    border: 1px solid transparent;
    white-space: nowrap;
}

.btn-primary { background: var(--brand-primary); color: var(--text-on-brand); }
.btn-primary:hover:not(:disabled) { background: var(--brand-primary-dark); }

.btn-secondary {
    background: var(--bg-secondary);
    border-color: var(--border-light);
    color: var(--text-primary);
}
.btn-secondary:hover:not(:disabled) { background: var(--bg-hover); }

/* 轻量按钮：无边框、无底色，仅 hover 时给一层品牌色浅底。
   用于工具栏图标与次级操作，避免「每个动作都是一个描边框」的视觉噪音。 */
.btn-ghost {
    padding: 6px 8px;
    border-color: transparent;
    background: transparent;
    color: var(--text-secondary);
}
.btn-ghost:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--brand-primary);
}

.btn-sm { padding: 4px 10px; font-size: 12px; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }

.btn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--border-light);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 12px;
    cursor: pointer;

    transition: background 0.15s ease, border-radius 0.15s ease, color 0.15s ease, font-size 0.15s ease, height 0.15s ease, padding 0.15s ease, width 0.15s ease;
}
.btn-icon:hover { background: var(--bg-hover); }

.btn-text {
    background: transparent;
    border: none;
    color: var(--brand-primary);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
}

.btn-text.danger { color: var(--danger); }

.mt-2 { margin-top: 8px; }
.flex-1 { flex: 1; }

/* ==========================================================================
   Database Toolbar
   ========================================================================== */
.db-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
    border: 1px solid var(--border-light);
    flex-wrap: wrap;
}

.select-wrapper { display: flex; align-items: center; gap: 8px; min-width: 0; }
/* 窄容器下替代文字标签的位置提示（宽容器仍用文字标签） */
.select-leading-icon { display: none; }
.toolbar-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
}
.inline-select { width: auto; min-width: 180px; }

.toolbar-stats { display: flex; align-items: center; gap: 8px; }

.search-field {
    position: relative;
    display: flex;
    align-items: center;
    width: 180px;
}
.search-field-icon {
    position: absolute;
    left: 10px;
    color: var(--text-muted);
    pointer-events: none;
}

.toolbar-actions { display: flex; align-items: center; gap: 8px; }

.toolbar-pager { display: flex; align-items: center; gap: 8px; }
/* 上一页 / 页码 / 下一页：不加外框，靠紧凑间距与 hover 底色成组 */
.pager-group {
    display: flex;
    align-items: center;
    gap: 2px;
}
.pager-group .pager-info {
    display: flex;
    align-items: center;
    padding: 0 6px;
}
.pager-size-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
}
.page-size-select { min-width: 88px; }
.pager-info { font-size: 12px; font-weight: 600; color: var(--text-secondary); white-space: nowrap; }

.toolbar-search {
    padding: 5px 10px 5px 30px;
    border: 1px solid var(--border-light);
    border-radius: var(--radius-md);
    font-size: 12px;
    background: var(--bg-primary);
    color: var(--text-primary);
    width: 100%;
    min-width: 0;
}
.toolbar-search:focus {
    border-color: var(--brand-primary);
    outline: none;
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.15);
}

.badge { padding: 3px 8px; border-radius: var(--radius-md); font-size: 11px; font-weight: 600; }
.badge.info { background: rgba(var(--warning-rgb), 0.15); color: var(--warning); }
.badge.secondary { background: var(--bg-secondary); color: var(--text-secondary); border: 1px solid var(--border-light); }

/* ==========================================================================
   Rows Container & Data Table
   ========================================================================== */
.rows-container {
    border: 1px solid var(--border-light);
    border-radius: var(--radius-md);
    max-height: 480px;
    overflow: auto;
    background: var(--bg-secondary);
}

.rows-info-bar {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border-light);
}

/* 行号列 */
.row-index-th {
    width: 46px;
    text-align: center;
    color: var(--text-muted);
}
.row-index-td {
    text-align: center;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    user-select: none;
}

.data-table-wrapper { overflow-x: auto; }

.data-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
}

.data-table thead { position: sticky; top: 0; z-index: 1; }

.data-table th {
    background: var(--bg-primary);
    border-bottom: 2px solid var(--border-light);
    padding: 8px 10px;
    text-align: left;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
}

.data-table td {
    padding: 6px 10px;
    border-bottom: 1px solid var(--border-light);
    vertical-align: middle;
}

.data-row:hover { background: var(--bg-hover); }

/* 搜索命中整行弱高亮 */
.data-row.row-hit,
.data-row.row-hit:hover { background: rgba(var(--warning-rgb), 0.07); }

/* 搜索命中单元格片段高亮（v-html 注入内容需 :deep 穿透 scoped） */
.cell-value :deep(mark.search-hit) {
    background: rgba(var(--warning-rgb), 0.38);
    color: inherit;
    border-radius: 2px;
    padding: 0 1px;
}

/* 排序表头 */
.sortable-th { cursor: pointer; user-select: none; }
.sortable-th:hover { color: var(--text-primary); background: var(--bg-hover); }
.sortable-th.active { color: var(--brand-primary); }

.th-content { display: inline-flex; align-items: center; gap: 4px; }
.sort-icon { font-size: 10px; opacity: 0.5; }
.sortable-th.active .sort-icon { opacity: 1; }

/* 单元格行内编辑 */
.cell-value {
    cursor: pointer;
    display: block;
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 4px;
    border-radius: var(--radius-sm);
}
.cell-value:hover { background: var(--bg-hover); }

.cell-editing { padding: 0 !important; }

.cell-edit-wrapper { display: flex; align-items: center; gap: 4px; }

.cell-edit-input {
    flex: 1;
    min-width: 60px;
    padding: 4px 6px;
    border: 1px solid var(--brand-primary);
    border-radius: var(--radius-sm);
    font-size: 12px;
    background: var(--bg-primary);
    color: var(--text-primary);
}

.actions-cell { white-space: nowrap; text-align: right; }
.actions-th { width: 1%; white-space: nowrap; }

/* 行展开编辑模式 */
.editing-row td {
    padding: 12px;
    background: rgba(var(--brand-primary-rgb), 0.04);
}

.edit-row-container { display: flex; flex-direction: column; gap: 8px; }
.edit-row-header { display: flex; align-items: center; justify-content: space-between; }

.editing-tag {
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.15);
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.editing-tag svg {
    color: var(--brand-primary);
}

.edit-json-textarea { width: 100%; border-color: var(--brand-primary); }

.row-card-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}

/* ===== Insert Section ===== */
.insert-section {
    margin-top: 8px;
    border-top: 1px solid var(--border-light);
    padding-top: 14px;
}

.insert-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.insert-table { margin-top: 12px; }

.insert-row td {
    padding: 4px 6px;
    background: rgba(var(--brand-primary-rgb), 0.03);
}

.insert-input {
    width: 100%;
    padding: 5px 8px;
    border: 1px solid var(--border-light);
    border-radius: var(--radius-md);
    font-size: 12px;
    background: var(--bg-primary);
    color: var(--text-primary);
    box-sizing: border-box;
}
.insert-input:focus {
    border-color: var(--brand-primary);
    outline: none;
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.15);
}

.section-subtitle {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
}

.section-subtitle svg {
    color: var(--brand-primary);
}

.empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 32px;
    color: var(--text-secondary);
    font-size: 13px;
}

/* ==========================================================================
   Loading Spinner
   ========================================================================== */
.status-indicator {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-secondary);
}

.spinner {
    width: 14px;
    height: 14px;
    border: 2px solid rgba(0, 0, 0, 0.1);
    border-top-color: var(--brand-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
}

.spinning { animation: spin 0.8s linear infinite; }

@keyframes spin { to { transform: rotate(360deg); } }

/* ==========================================================================
   Responsive Adaptations — 容器查询（V3.6.38）
   ==========================================================================
   为什么不是 @media：面板宽度恒为 min(430px, 96vw)，桌面端 1920px 视口下面板
   内容宽仍只有 ~394px。用视口断点会出现「视口很宽、容器很窄」的错配——正是数据
   管理页工具栏被裁切的成因。以下断点一律以 .admin-layout 自身宽度为准：
     ≤640px：卡片头部竖排 / 双列网格降单列 / 工具栏三组竖排（覆盖悬浮态与平板全屏）
     ≤440px：页签 2×2 / 内边距压缩 / 数据表加密度（仅悬浮态与手机全屏）
   ========================================================================== */
@container admin-panel (max-width: 640px) {
    /* 卡片头部：标题块在上、操作按钮右对齐在下，避免按钮被标题挤成窄条 */
    .card-header {
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
    }
    .header-actions {
        display: flex;
        justify-content: flex-end;
    }

    /* 双列网格降单列：minmax(340px, 1fr) 的 340px 下限 > 卡片内容宽 332px，
       必然横向溢出并被 .card 的 overflow:hidden 裁掉右侧 */
    .grid-layout-2col {
        grid-template-columns: 1fr;
    }

    /* 页签：窄容器只保留图标 + 标签，描述行让位给内容 */
    .tab-btn__desc {
        display: none;
    }

    /* 数据管理卡片：标题块与「刷新表」同排，避免按钮独占一行白耗 40px 高度 */
    #admin-panel-database .card-header {
        flex-direction: row;
        align-items: flex-start;
        gap: 10px;
    }
    #admin-panel-database .card-header > div:first-child {
        flex: 1 1 auto;
        min-width: 0;
    }
    #admin-panel-database .header-actions {
        flex: 0 0 auto;
    }

    /* 三行控制带：① 表选择 + 操作图标 ② 搜索 ③ 翻页
       不再套一层带底色的盒子——控件直接落在卡片上，边框只留给表单控件 */
    .db-toolbar {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
            'table actions'
            'search search'
            'pager pager';
        align-items: center;
        gap: 8px;
        padding: 0;
        background: transparent;
        border: 0;
        border-radius: 0;
    }
    .select-wrapper {
        grid-area: table;
        gap: 6px;
        min-width: 0;
    }
    .select-leading-icon {
        display: block;
        flex: 0 0 auto;
        color: var(--text-muted);
    }
    /* 标签降为视觉隐藏：窄屏把 96px 让给表名，可访问名由 ThemedSelect 的 aria-label 承担 */
    .toolbar-label {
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
    /* 下拉框吃掉图标之外的剩余宽度，不再依赖 min-width:180px 撑开 */
    .select-wrapper .table-select {
        flex: 1 1 auto;
        width: auto;
        min-width: 0;
    }

    .toolbar-stats {
        grid-area: search;
        min-width: 0;
    }
    /* 行数/字段数徽标在窄屏下线：行数由表格顶部信息条承担，字段数由表头列呈现 */
    .toolbar-stats .badge {
        display: none;
    }
    .search-field {
        width: 100%;
    }
    .toolbar-search {
        min-height: 40px;
        font-size: 13px;
    }

    .toolbar-actions {
        grid-area: actions;
        justify-self: end;
        gap: 6px;
    }
    /* 图标按钮：文字降为视觉隐藏（aria-label 保留可访问名），点击区 40px 见方 */
    .toolbar-action {
        position: relative;
        width: 40px;
        height: 40px;
        padding: 0;
        gap: 0;
    }
    /* 下拉与图标按钮统一 40px 高，同一行内不再高低错位（触屏档原本也是 40px） */
    .select-wrapper :deep(.themed-select-trigger),
    .toolbar-pager :deep(.themed-select-trigger) {
        min-height: 40px;
    }
    .toolbar-action-text {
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

    .toolbar-pager {
        grid-area: pager;
        gap: 6px;
        flex-wrap: wrap;
    }
    /* 每页条数靠右成组；英文标签过长时整组换行右对齐，不挤压翻页按钮 */
    .pager-size-label {
        margin-left: auto;
    }

    /* 行区高度封顶：避免内层滚动区吃掉整块可视高度，把工具栏挤出视野 */
    .rows-container {
        max-height: min(420px, 45vh);
    }
}

@container admin-panel (max-width: 440px) {
    /* 页签维持单行均分：图标 + 短标签已能容纳 4 项，不再降为 2×2 卡片 */
    .tab-btn {
        min-height: 40px;
        padding: 6px 4px;
        gap: 4px;
    }
    .tab-btn__icon {
        width: 15px;
        height: 15px;
    }
    .tab-btn__label {
        font-size: 11px;
    }

    /* 内边距与滚动统一由宿主 .panel-body 提供，这里只保留页签与内容的间距 */
    .admin-body {
        padding: 0;
    }
    .tabs-nav {
        margin: 0 0 8px;
    }
    .card {
        padding: 14px;
        gap: 12px;
    }
    .card-subtitle {
        font-size: 11px;
    }

    /* KPI 改 2×2：4 张全宽卡片竖排会吃掉近 380px 高度 */
    .kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
    }
    .kpi-card {
        padding: 12px;
        gap: 10px;
    }
    .kpi-icon {
        width: 34px;
        height: 34px;
        border-radius: 9px;
    }
    .kpi-value {
        font-size: 20px;
    }

    /* 数据表加密度：行号列 46→30px，单元格左右留白 10→6px */
    .row-index-th,
    .row-index-td {
        width: 30px;
    }
    .data-table th,
    .data-table td {
        padding-left: 6px;
        padding-right: 6px;
    }
    .cell-value {
        max-width: 130px;
    }

    .rows-container {
        max-height: min(340px, 40vh);
    }
}

/* ── 系统自绘下拉（替代浏览器原生 select） ── */
/* ── 主题下拉尺寸（组件外观由 ThemedSelect 自带，此处只覆盖宽度） ── */
.basemap-select {
    min-width: 220px;
    width: 100%;
}
.table-select {
    min-width: 180px;
}

/* ── 系统主题确认弹窗（替代 window.confirm） ── */
.system-modal-mask {
    position: fixed;
    inset: 0;
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(0, 0, 0, 0.48);
}
.system-modal {
    width: min(360px, 92vw);
    padding: 22px;
    border: 1px solid var(--border-light);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
    color: var(--text-primary);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.32);
}
.system-modal-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    margin-bottom: 10px;
    border-radius: var(--radius-md);
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary);
}
.system-modal-title {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
}
.system-modal-message {
    margin: 0 0 20px;
    font-size: 13px;
    line-height: 1.6;
    color: var(--text-secondary);
}
.system-modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
}
.btn-danger {
    border: 1px solid rgba(220, 53, 69, 0.5);
    background: rgba(220, 53, 69, 0.16);
    color: #ff8b95;
}
.btn-danger:hover {
    background: rgba(220, 53, 69, 0.26);
}

/* 极窄屏（≤368px）：4 等分后每格不足 82px（图标 15 + 间隙 4 + 五字标签 55 + 内边距 8），
   「模型与地图」会被挤成省略号，此时去掉图标只留标签 */
@container admin-panel (max-width: 368px) {
    .tab-btn__icon {
        display: none;
    }
}

</style>
