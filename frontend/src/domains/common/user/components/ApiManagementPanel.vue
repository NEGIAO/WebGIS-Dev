<template>
    <div class="api-management-container">
        <!-- 标签页导航（原 display:none 的 management-header 死标记已删，V3.4.62 D10） -->
        <div
            class="tabs-nav"
            role="tablist"
            :aria-label="t('apiManagement.tablistAriaLabel')"
        >
            <button
                v-for="tab in tabs"
                :id="`api-tab-${tab.id}`"
                :key="tab.id"
                type="button"
                role="tab"
                class="tab-btn"
                :class="{ active: activeTab === tab.id }"
                :aria-selected="activeTab === tab.id"
                :aria-controls="`api-panel-${tab.id}`"
                :title="tab.desc ? `${tab.label} · ${tab.desc}` : tab.label"
                @click="selectTabAndReveal(tab.id, $event)"
            >
                <component
                    :is="tab.icon"
                    class="tab-btn__icon"
                    :size="18"
                    aria-hidden="true"
                />
                <span class="tab-btn__body">
                    <span class="tab-btn__label">{{ tab.label }}</span>
                    <span class="tab-btn__desc">{{ tab.desc }}</span>
                </span>
            </button>
        </div>

        <!-- 标签页内容 -->
        <div class="tabs-content">
            <!-- 1. 用户配额消耗统计 -->
            <div
                v-show="activeTab === 'by-user'"
                id="api-panel-by-user"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="api-tab-by-user"
            >
                <div class="panel-header">
                    <h2>{{ t('apiManagement.userStatsTitle') }}</h2>
                    <div class="filter-controls">
                        <div class="search-field">
                            <SearchIcon
                                class="search-field-icon"
                                :size="14"
                                aria-hidden="true"
                            />
                            <input
                                v-model="userStatsSearch"
                                type="text"
                                :placeholder="t('apiManagement.searchByUsername')"
                                :aria-label="t('apiManagement.searchByUsername')"
                            />
                        </div>
                        <span class="filter-label">{{ t('apiManagement.statsDaysLabel') }}</span>
                        <ThemedSelect
                            v-model="userStatsFilter.days"
                            :options="dayFilterOptions"
                            compact
                            @change="loadUserStats"
                        />
                    </div>
                </div>

                <!-- 表格骨架（V3.7.25）：表头 + 6 行数据，行高对齐 .data-table 的真实行 -->
                <div
                    v-if="loadingUserStats"
                    class="sk-table"
                    role="status"
                    aria-busy="true"
                    :aria-label="t('apiManagement.loadingUserStats')"
                >
                    <div
                        class="sk-table-head"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in userStatsColumns.length"
                            :key="`sk-h-${c}`"
                            class="sk sk-line-sm"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                    <div
                        v-for="r in skRowCount"
                        :key="`sk-r-${r}`"
                        class="sk-table-row"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in userStatsColumns.length"
                            :key="`sk-c-${r}-${c}`"
                            class="sk sk-line"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                </div>

                <div
                    v-else-if="userStats.length > 0"
                    class="data-table-wrapper"
                >
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th
                                    v-for="col in userStatsColumns"
                                    :key="col.key"
                                    scope="col"
                                    class="sortable-th"
                                    :class="{ active: sortKey === col.key }"
                                    @click="toggleSort(col.key)"
                                >
                                    <span class="th-content">
                                        {{ col.label }}
                                        <span
                                            class="sort-icon"
                                            aria-hidden="true"
                                        >
                                            {{ sortKey === col.key ? (sortDir === 'asc' ? '▲' : '▼') : '⇅' }}
                                        </span>
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="(stat, idx) in sortedUserStats"
                                :key="stat.username || idx"
                                class="data-row"
                            >
                                <td class="username">{{ stat.username }}</td>
                                <td>
                                    <span
                                        class="role-badge"
                                        :class="String(stat.role || '').toLowerCase()"
                                    >
                                        {{ stat.role }}
                                    </span>
                                </td>
                                <td class="highlight">{{ stat.total_cost }}</td>
                                <td>{{ stat.today_cost }}</td>
                                <td>{{ stat.active_days }}</td>
                                <td class="timestamp">{{ formatTime(stat.last_used_at) }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div
                    v-else
                    class="empty-state"
                >
                    {{ t('apiManagement.noData') }}
                </div>
            </div>

            <!-- 2. API 端点使用统计 -->
            <div
                v-show="activeTab === 'by-endpoint'"
                id="api-panel-by-endpoint"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="api-tab-by-endpoint"
            >
                <div class="panel-header">
                    <h2>{{ t('apiManagement.endpointStatsTitle') }}</h2>
                    <div class="filter-controls">
                        <span class="filter-label">{{ t('apiManagement.statsDaysLabel') }}</span>
                        <ThemedSelect
                            v-model="endpointStatsFilter.days"
                            :options="dayFilterOptions"
                            compact
                            @change="loadEndpointStats"
                        />
                    </div>
                </div>

                <!-- 表格骨架（V3.7.25）：表头 + 6 行数据，行高对齐 .data-table 的真实行 -->
                <div
                    v-if="loadingEndpointStats"
                    class="sk-table"
                    role="status"
                    aria-busy="true"
                    :aria-label="t('apiManagement.loadingEndpointStats')"
                >
                    <div
                        class="sk-table-head"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in endpointStatsColumns.length"
                            :key="`sk-h-${c}`"
                            class="sk sk-line-sm"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                    <div
                        v-for="r in skRowCount"
                        :key="`sk-r-${r}`"
                        class="sk-table-row"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in endpointStatsColumns.length"
                            :key="`sk-c-${r}-${c}`"
                            class="sk sk-line"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                </div>

                <div
                    v-else-if="endpointStats.length > 0"
                    class="data-table-wrapper"
                >
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th
                                    v-for="col in endpointStatsColumns"
                                    :key="col.key"
                                    scope="col"
                                    class="sortable-th"
                                    :class="{ active: endpointSortKey === col.key }"
                                    @click="toggleEndpointSort(col.key)"
                                >
                                    <span class="th-content">
                                        {{ col.label }}
                                        <span
                                            class="sort-icon"
                                            aria-hidden="true"
                                        >
                                            {{ endpointSortKey === col.key ? (endpointSortDir === 'asc' ? '▲' : '▼') :
                                            '⇅' }}
                                        </span>
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="(stat, idx) in sortedEndpointStats"
                                :key="`${stat.base_url}-${stat.model}-${idx}`"
                                class="data-row"
                            >
                                <td class="base-url">{{ stat.base_url }}</td>
                                <td class="model-name">{{ stat.model }}</td>
                                <td class="highlight">{{ stat.call_count }}</td>
                                <td class="success">{{ stat.success_count }}</td>
                                <td class="error">{{ stat.error_count }}</td>
                                <td class="percentage">
                                    {{ calcSuccessRate(stat.success_count, stat.call_count) }}%
                                </td>
                                <td>{{ stat.avg_response_time_ms?.toFixed(2) || 'N/A' }} ms</td>
                                <td class="response-range">
                                    {{ stat.max_response_time_ms?.toFixed(0) || 'N/A' }} /
                                    {{ stat.min_response_time_ms?.toFixed(0) || 'N/A' }} ms
                                </td>
                                <td class="timestamp">{{ formatTime(stat.last_used_at) }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div
                    v-else
                    class="empty-state"
                >
                    {{ t('apiManagement.noData') }}
                </div>
            </div>

            <!-- 3. API 调用日志 -->
            <div
                v-show="activeTab === 'logs'"
                id="api-panel-logs"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="api-tab-logs"
            >
                <div class="panel-header">
                    <h2>{{ t('apiManagement.logsTitle') }}</h2>
                    <div class="filter-controls">
                        <div class="search-field">
                            <SearchIcon
                                class="search-field-icon"
                                :size="14"
                                aria-hidden="true"
                            />
                            <input
                                v-model="logsFilter.username"
                                type="text"
                                :placeholder="t('apiManagement.filterByUsername')"
                                :aria-label="t('apiManagement.filterByUsername')"
                                @change="loadLogs"
                            />
                        </div>
                        <div class="search-field">
                            <SearchIcon
                                class="search-field-icon"
                                :size="14"
                                aria-hidden="true"
                            />
                            <input
                                v-model="logsFilter.endpoint"
                                type="text"
                                :placeholder="t('apiManagement.filterByEndpoint')"
                                :aria-label="t('apiManagement.filterByEndpoint')"
                                @change="loadLogs"
                            />
                        </div>
                        <ThemedSelect
                            v-model="logsFilter.days"
                            :options="dayFilterOptions"
                            compact
                            @change="loadLogs"
                        />
                        <button
                            type="button"
                            class="btn-refresh"
                            @click="loadLogs"
                        >
                            {{ t('apiManagement.refresh') }}
                        </button>
                    </div>
                </div>

                <!-- 表格骨架（V3.7.25）：表头 + 6 行数据，行高对齐 .data-table 的真实行 -->
                <div
                    v-if="loadingLogs"
                    class="sk-table"
                    role="status"
                    aria-busy="true"
                    :aria-label="t('apiManagement.loadingLogs')"
                >
                    <div
                        class="sk-table-head"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in logsColumns.length"
                            :key="`sk-h-${c}`"
                            class="sk sk-line-sm"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                    <div
                        v-for="r in skRowCount"
                        :key="`sk-r-${r}`"
                        class="sk-table-row"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in logsColumns.length"
                            :key="`sk-c-${r}-${c}`"
                            class="sk sk-line"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                </div>

                <div
                    v-else-if="apiLogs.length > 0"
                    class="data-table-wrapper"
                >
                    <table class="data-table logs-table">
                        <thead>
                            <tr>
                                <th
                                    v-for="col in logsColumns"
                                    :key="col.key"
                                    scope="col"
                                    class="sortable-th"
                                    :class="{ active: logsSortKey === col.key }"
                                    @click="toggleLogsSort(col.key)"
                                >
                                    <span class="th-content">
                                        {{ col.label }}
                                        <span
                                            class="sort-icon"
                                            aria-hidden="true"
                                        >
                                            {{ logsSortKey === col.key ? (logsSortDir === 'asc' ? '▲' : '▼') : '⇅' }}
                                        </span>
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="(log, idx) in sortedLogs"
                                :key="idx"
                                class="data-row"
                            >
                                <td class="timestamp">{{ formatTime(log.timestamp) }}</td>
                                <td>{{ log.username }}</td>
                                <td>
                                    <span
                                        class="role-badge"
                                        :class="String(log.role || '').toLowerCase()"
                                    >
                                        {{ log.role }}
                                    </span>
                                </td>
                                <td class="endpoint-name">{{ formatEndpoint(log.api_endpoint) }}</td>
                                <td>
                                    <span
                                        class="status-code"
                                        :class="getStatusClass(log.status_code)"
                                    >
                                        {{ log.status_code }}
                                    </span>
                                </td>
                                <td>{{ log.response_time_ms?.toFixed(2) || 'N/A' }} ms</td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <!-- 分页控制 -->
                <div
                    v-if="apiLogs.length > 0"
                    class="pagination"
                >
                    <button
                        type="button"
                        class="btn-paging"
                        :disabled="logsFilter.offset === 0"
                        @click="prevLogsPage"
                    >
                        {{ t('apiManagement.prevPage') }}
                    </button>
                    <span class="page-info">
                        {{ t('apiManagement.pageInfo', {
                            page: logsFilter.offset / logsFilter.limit + 1, count:
                        apiLogs.length }) }}
                    </span>
                    <button
                        type="button"
                        class="btn-paging"
                        :disabled="apiLogs.length < logsFilter.limit"
                        @click="nextLogsPage"
                    >
                        {{ t('apiManagement.nextPage') }}
                    </button>
                </div>

                <div
                    v-else
                    class="empty-state"
                >
                    {{ t('apiManagement.noData') }}
                </div>
            </div>

            <!-- 4. API 额度设置 -->
            <div
                v-show="activeTab === 'quota'"
                id="api-panel-quota"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="api-tab-quota"
            >
                <div class="panel-header">
                    <h2>{{ t('panelUx.apiQuotaTitle') }}</h2>
                    <div class="section-actions">
                        <button
                            v-if="!editingQuota"
                            type="button"
                            class="btn btn-edit"
                            @click="startEditQuota"
                        >
                            {{ t('apiManagement.editQuota') }}
                        </button>
                    </div>
                </div>

                <!-- 表格骨架（V3.7.25）：表头 + 6 行数据，行高对齐 .data-table 的真实行 -->
                <div
                    v-if="loadingQuota"
                    class="sk-table"
                    role="status"
                    aria-busy="true"
                    :aria-label="t('apiManagement.loadingQuota')"
                >
                    <div
                        class="sk-table-head"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in 4"
                            :key="`sk-h-${c}`"
                            class="sk sk-line-sm"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                    <div
                        v-for="r in skRowCount"
                        :key="`sk-r-${r}`"
                        class="sk-table-row"
                        aria-hidden="true"
                    >
                        <span
                            v-for="c in 4"
                            :key="`sk-c-${r}-${c}`"
                            class="sk sk-line"
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
                        ></span>
                    </div>
                </div>

                <div
                    v-else-if="editingQuota"
                    class="edit-form"
                >
                    <div class="config-grid">
                        <label class="config-item">
                            <span>{{ t('apiManagement.guestDailyLimit') }}</span>
                            <input
                                v-model.number="quotaDraft.guest_limit"
                                type="number"
                                min="1"
                                max="100000"
                                class="key-input"
                            />
                        </label>
                        <label class="config-item">
                            <span>{{ t('apiManagement.registeredDailyLimit') }}</span>
                            <input
                                v-model.number="quotaDraft.registered_limit"
                                type="number"
                                min="1"
                                max="100000"
                                class="key-input"
                            />
                        </label>
                        <label class="config-item">
                            <span>{{ t('apiManagement.adminDailyLimit') }}</span>
                            <input
                                v-model.number="quotaDraft.admin_limit"
                                type="number"
                                min="1"
                                max="100000"
                                class="key-input"
                            />
                        </label>
                    </div>
                    <div class="button-group">
                        <button
                            type="button"
                            class="btn btn-save"
                            :disabled="savingQuota"
                            @click="saveQuotaConfig"
                        >
                            {{ savingQuota ? t('apiManagement.saving') : t('apiManagement.save') }}
                        </button>
                        <button
                            type="button"
                            class="btn btn-cancel"
                            @click="cancelEditQuota"
                        >
                            {{ t('apiManagement.cancel') }}
                        </button>
                    </div>
                </div>

                <div
                    v-else
                    class="quota-grid"
                >
                    <div class="quota-card">
                        <div class="quota-header">
                            <h3>{{ t('apiManagement.roles.guest') }}</h3>
                            <span class="role-badge guest">Guest</span>
                        </div>
                        <div class="quota-body">
                            <div class="quota-item">
                                <label>{{ t('apiManagement.dailyLimit') }}</label>
                                <span class="quota-value">{{ t('apiManagement.limitCount', { count: apiQuota.guest })
                                    }}</span>
                            </div>
                        </div>
                    </div>
                    <div class="quota-card">
                        <div class="quota-header">
                            <h3>{{ t('apiManagement.roles.registered') }}</h3>
                            <span class="role-badge registered">Registered</span>
                        </div>
                        <div class="quota-body">
                            <div class="quota-item">
                                <label>{{ t('apiManagement.dailyLimit') }}</label>
                                <span class="quota-value">{{ t('apiManagement.limitCount', {
                                    count: apiQuota.registered
                                    }) }}</span>
                            </div>
                        </div>
                    </div>
                    <div class="quota-card">
                        <div class="quota-header">
                            <h3>{{ t('apiManagement.roles.admin') }}</h3>
                            <span class="role-badge admin">Admin</span>
                        </div>
                        <div class="quota-body">
                            <div class="quota-item">
                                <label>{{ t('apiManagement.dailyLimit') }}</label>
                                <span class="quota-value">{{ t('apiManagement.limitCount', { count: apiQuota.admin })
                                    }}</span>
                            </div>
                        </div>
                    </div>
                </div>

                <p class="quota-note">
                    <Info :size="14" /> {{ t('apiManagement.quotaSharedNote') }}
                </p>
            </div>

            <!-- 5. API 密钥管理 -->
            <div
                v-show="activeTab === 'api-keys'"
                id="api-panel-api-keys"
                class="tab-panel"
                role="tabpanel"
                aria-labelledby="api-tab-api-keys"
            >
                <ApiKeysManagementPanel />
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./ApiManagementPanel.ts"></script>
<style scoped>
.api-management-container {
    padding: 0;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    color: var(--acc-text-strong);
    /* 用户中心是弹窗面板：视口宽 ≠ 面板宽，尺寸档必须用容器查询而非 @media，
       否则「宽视口 + 窄面板」时窄屏规则不触发，5 段页签被等分压成「配…」 */
    container-type: inline-size;
    container-name: api-panel;
}

.management-header {
    display: none;
}

/* Tabs Navigation —— 与用户中心管理面板同款分段控件：
   白底浮层 + 品牌色浅底胶囊选中态，去渐变 / 去阴影 / 去下划线指示条 */
.tabs-nav {
    display: flex;
    gap: 4px;
    margin-bottom: 16px;
    padding: 4px;
    border: 0;
    border-radius: var(--radius-lg);
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
    /* 5 个页签在窄面板放不下：按内容宽度排布并横向滚动，
       不做等分压缩（会把「模型调用统计」挤成省略号或孤字折行） */
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    scroll-behavior: smooth;
}

.tabs-nav::-webkit-scrollbar {
    height: 0;
}

.tab-btn {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    /* 一条规则兼顾两种宽度：
       · 轨道有余量 → 按 grow 铺满（否则 5 段挤在左侧、右边空一大片）
       · 轨道放不下 → min-width: max-content 兜底，标签永不截断，改由轨道横向滚动 */
    flex: 1 1 auto;
    min-width: max-content;
    min-height: 44px;
    padding: 8px 12px;
    border: 0;
    border-radius: calc(var(--radius-lg) - 4px);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    white-space: nowrap;
    text-align: left;
    transition: background 0.18s ease, color 0.18s ease;
}

.tab-btn:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
}

.tab-btn.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.tab-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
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
    color: inherit;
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
    font-weight: 500;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
}


/* Tab Content */
.tabs-content {
    width: 100%;
    min-width: 0;
}

.tab-panel {
    background: rgba(255, 255, 255, 0.6);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.15);
    border-radius: 12px;
    padding: 20px;
    box-shadow: 0 4px 16px rgba(49, 111, 69, 0.05);
    min-width: 0;
    box-sizing: border-box;
}

/* 面板头部：标题 + 右侧筛选条，统一 40px 控件高度与发丝线描边 */
.panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 14px;
    min-width: 0;
    flex-wrap: wrap;
}

.panel-header h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.2px;
    color: var(--text-primary);
    min-width: 0;
}

.filter-controls {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    min-width: 0;
}

.filter-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
}

/* 带图标的搜索框：图标绝对定位，输入框左侧留 30px */
.search-field {
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 1 200px;
    min-width: 0;
}

.search-field-icon {
    position: absolute;
    left: 10px;
    color: var(--text-muted);
    pointer-events: none;
}

.filter-controls select,
.filter-controls input {
    width: 100%;
    min-height: 40px;
    min-width: 0;
    padding: 8px 12px;
    border: 1px solid var(--border-light);
    border-radius: 8px;
    font-size: 13px;
    background: var(--bg-primary);
    color: var(--text-primary);
    outline: none;
    box-sizing: border-box;

    transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.filter-controls .search-field input {
    padding-left: 30px;
}

/* 下拉与输入框、按钮同高（触屏档 ThemedSelect 自带 40px，此处补齐桌面档） */
.filter-controls :deep(.themed-select-trigger) {
    min-height: 40px;
}

.filter-controls select:focus,
.filter-controls input:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.btn-refresh {
    min-height: 40px;
    padding: 8px 16px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    border: none;
    border-radius: 8px;
    cursor: pointer;
    font-weight: 600;
    font-size: 13px;

    transition: background 0.18s ease;
}

.btn-refresh:hover {
    background: var(--brand-primary-dark);
}

/* Data Table */
.data-table-wrapper {
    overflow-x: auto;
    max-width: 100%;
    border-radius: 8px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.15);
    -webkit-overflow-scrolling: touch;
}

.data-table {
    width: 100%;
    min-width: 720px;
    border-collapse: collapse;
    font-size: 13px;
    background: rgba(255, 255, 255, 0.4);
}

.logs-table {
    min-width: 760px;
}

.data-table thead {
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-bottom: 2px solid rgba(var(--brand-primary-rgb), 0.2);
}

.data-table th {
    padding: 12px;
    text-align: left;
    font-weight: 600;
    color: var(--acc-text-strong);
    white-space: nowrap;
}

.sortable-th {
    cursor: pointer;
    user-select: none;

    transition: background 0.15s;
}

.sortable-th:hover {
    background: rgba(var(--brand-primary-rgb), 0.15);
}

.sortable-th.active {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--brand-primary-dark);
}

.th-content {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.sort-icon {
    font-size: 11px;
    opacity: 0.5;

    transition: opacity 0.15s;
}

.sortable-th.active .sort-icon {
    opacity: 1;
}

.data-table td {
    padding: 12px;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.1);
    color: #444;
    vertical-align: middle;
}

.data-row:hover {
    background: rgba(255, 255, 255, 0.8);
}

.username {
    font-weight: 600;
    color: var(--acc-text-main);
}

.endpoint-name {
    font-family:
        '' Courier New '',
        monospace;
    color: #444;
    word-break: break-all;
    background: rgba(var(--brand-primary-rgb), 0.08);
    padding: 2px 6px;
    border-radius: 4px;
}

.base-url {
    font-family: 'Courier New', monospace;
    color: #555;
    word-break: break-all;
    font-size: 12px;
    max-width: 280px;
}

.model-name {
    font-weight: 600;
    color: var(--acc-text-main);
    white-space: nowrap;
}

.role-badge {
    display: inline-block;
    padding: 4px 8px;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
}

.role-badge.guest {
    background: rgba(33, 150, 243, 0.15);
    color: var(--info-dark);
}

.role-badge.registered {
    background: rgba(var(--brand-primary-rgb), 0.15);
    color: var(--brand-primary-dark);
}

.role-badge.admin {
    background: rgba(255, 152, 0, 0.15);
    color: var(--warning-dark);
}

.highlight {
    color: var(--brand-primary-dark);
    font-weight: 700;
}

.timestamp {
    color: var(--acc-text-soft);
    font-size: 12px;
    white-space: nowrap;
}

.success {
    color: var(--brand-primary-dark);
    font-weight: 600;
}

.error {
    color: var(--danger-dark);
    font-weight: 600;
}

.percentage {
    font-weight: 600;
    color: #555;
}

.response-range {
    font-size: 12px;
    color: var(--acc-text-soft);
}

.status-code {
    display: inline-block;
    padding: 4px 8px;
    border-radius: 4px;
    font-weight: 600;
    font-size: 12px;
}

.status-code.success {
    background: rgba(var(--brand-primary-rgb), 0.15);
    color: var(--brand-primary-dark);
}

.status-code.client-error {
    background: rgba(255, 87, 34, 0.15);
    color: var(--warning-dark);
}

.status-code.server-error {
    background: rgba(244, 67, 54, 0.15);
    color: var(--danger-dark);
}

.status-code.info {
    background: rgba(33, 150, 243, 0.15);
    color: var(--info-dark);
}

/* V3.7.25：原 .loading-state / .spinner / @keyframes spin 已随四处表格 loading 一并移除
   —— 转圈被 .sk-table 骨架取代，本文件内不再有引用点。 */

.empty-state {
    text-align: center;
    padding: 40px 20px;
    color: var(--acc-text-soft);
    font-size: 13px;
}

.pagination {
    display: flex;
    justify-content: center;
    align-items: center;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 20px;
    padding-top: 16px;
}

.btn-paging {
    padding: 6px 16px;
    background: white;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.3);
    border-radius: 6px;
    cursor: pointer;
    font-weight: 500;
    color: var(--acc-text-strong);

    transition: background 0.2s ease, border-radius 0.2s ease, color 0.2s ease, font-weight 0.2s ease, padding 0.2s ease;
}

.btn-paging:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-color: var(--brand-primary);
}

.btn-paging:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    background: transparent;
}

.page-info {
    color: var(--acc-text-main);
    font-size: 13px;
    font-weight: 500;
}

.quota-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
    gap: 16px;
    margin-bottom: 20px;
}

.quota-card {
    background: rgba(255, 255, 255, 0.8);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    border-radius: 12px;
    padding: 20px;

    transition: background 0.3s ease, border-radius 0.3s ease, box-shadow 0.3s ease, padding 0.3s ease;
    box-shadow: 0 4px 12px rgba(49, 111, 69, 0.05);
    min-width: 0;
    box-sizing: border-box;
}

.quota-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 24px rgba(49, 111, 69, 0.1);
}

.quota-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 16px;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.1);
    padding-bottom: 10px;
}

.quota-header h3 {
    margin: 0;
    font-size: 15px;
    color: var(--acc-text-strong);
}

.quota-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.quota-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
}

.quota-item label {
    color: var(--acc-text-soft);
    font-size: 13px;
}

.quota-value {
    font-size: 16px;
    font-weight: 700;
    color: var(--brand-primary);
}

.quota-note {
    background: rgba(255, 243, 224, 0.6);
    border-left: 4px solid var(--warning);
    padding: 12px 16px;
    border-radius: 8px;
    color: var(--warning-dark);
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    display: flex;
    align-items: flex-start;
    gap: 6px;
}

.quota-note svg {
    color: var(--info);
    flex-shrink: 0;
    margin-top: 2px;
}

.quota-note code {
    background: rgba(255, 255, 255, 0.8);
    padding: 2px 6px;
    border-radius: 4px;
    font-family:
        '' Courier New '',
        monospace;
    font-weight: 600;
}

/* 配额编辑表单 */
.section-actions {
    display: flex;
    gap: 8px;
}

.config-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 16px;
    margin-bottom: 20px;
}

.config-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 14px;
    font-weight: 500;
    color: var(--acc-text-main, var(--text-brand));
}

/* 配额输入框：本组件为 scoped，`ApiKeysManagementPanel` 里的 .key-input 不会作用到这里，
   此前只写了 max-width，三个配额输入框实际是无样式原生控件。这里补齐与用户中心一致的
   输入框外观（10px 内边距 / 8px 圆角 / 40px 触达高度 / 品牌色聚焦环）。 */
.config-item .key-input {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    min-height: 40px;
    padding: 10px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.3);
    border-radius: 8px;
    box-sizing: border-box;
    background: rgba(255, 255, 255, 0.9);
    color: var(--acc-text-strong, var(--text-primary));
    font-size: 14px;
    font-family: inherit;
}

.config-item .key-input:focus {
    outline: none;
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.2);
}

.button-group {
    display: flex;
    gap: 10px;
    margin-top: 12px;
}

@container api-panel (max-width: 768px) {
    .tabs-nav {
        margin-bottom: 12px;
    }

    .tab-btn {
        min-height: 40px;
        gap: 5px;
        padding: 7px 10px;
    }

    /* 描述行在窄屏隐藏；图标 + 标签保持单行，靠横向滚动容纳 5 项 */
    .tab-btn__desc {
        display: none;
    }

    .tab-btn__label {
        font-size: 12px;
    }

    .tab-panel {
        padding: 14px;
        border-radius: 10px;
    }

    .panel-header {
        flex-direction: column;
        align-items: flex-start;
        gap: 12px;
    }

    .filter-controls {
        width: 100%;
        gap: 8px;
    }

    /* 搜索框在窄屏吃掉剩余宽度，与「统计天数 + 下拉」同排 */
    .search-field {
        flex: 1 1 140px;
    }

    .filter-controls select,
    .filter-controls input,
    .btn-refresh {
        width: 100%;
        min-height: 38px;
    }

    .data-table {
        min-width: 640px;
        font-size: 12px;
    }

    .logs-table {
        min-width: 700px;
    }

    .data-table th,
    .data-table td {
        padding: 10px;
    }

    .pagination {
        justify-content: stretch;
        gap: 10px;
    }

    .btn-paging {
        flex: 1 1 120px;
        min-height: 38px;
    }

    .page-info {
        order: -1;
        width: 100%;
        text-align: center;
    }

    .quota-grid {
        grid-template-columns: 1fr;
        gap: 12px;
    }

    .quota-card {
        padding: 14px;
    }
}

@container api-panel (max-width: 360px) {
    .tab-btn {
        padding: 7px 8px;
    }

    .tab-btn__label {
        font-size: 11px;
    }
}

@container api-panel (max-width: 480px) {
    .tab-panel {
        padding: 12px;
    }

    .data-table {
        min-width: 580px;
    }

    .logs-table {
        min-width: 620px;
    }

    .quota-header,
    .quota-item {
        align-items: flex-start;
        flex-direction: column;
    }

    .quota-value {
        font-size: 15px;
    }
}

/* 配额编辑按钮 */
.btn-edit {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary);
    border: 1px solid var(--brand-primary);
    padding: 6px 16px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;

    transition: background 0.2s, border-radius 0.2s, color 0.2s, font-size 0.2s, padding 0.2s;
}

.btn-edit:hover {
    background: var(--brand-primary);
    color: white;
}

.btn-save {
    background: var(--brand-primary);
    color: white;
    border: none;
    padding: 8px 20px;
    border-radius: 6px;
    font-size: 14px;
    cursor: pointer;

    transition: background 0.2s;
}

.btn-save:hover {
    background: var(--brand-primary-dark);
}

.btn-save:disabled {
    opacity: 0.6;
    cursor: not-allowed;
}

.btn-cancel {
    background: var(--border-light);
    color: var(--text-primary, #333);
    border: none;
    padding: 8px 20px;
    border-radius: 6px;
    font-size: 14px;
    cursor: pointer;

    transition: background 0.2s;
}

.btn-cancel:hover {
    background: var(--text-disabled);
}
</style>
