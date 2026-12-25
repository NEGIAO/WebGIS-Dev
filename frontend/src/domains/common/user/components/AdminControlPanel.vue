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
            :aria-label="t('panelUx.adminTabsAria')"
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

        <main class="admin-body">
            <AdminOverviewTab
                v-show="activeTab === 'overview'"
                :overview="overview"
                :env-summary="envSummary"
                :t="t"
            />

            <AdminSystemTab
                v-show="activeTab === 'system'"
                v-model:admin-contact-text="adminContactText"
                v-model:announcement-text="announcementText"
                v-model:download-ttl-minutes="downloadTtlMinutes"
                v-model:agent-tokens-per-unit="agentTokensPerUnit"
                v-model:proxy-rate-limit="proxyRateLimit"
                :submitting-config="submittingConfig"
                :t="t"
                @save-contact="handleSaveContact"
                @publish-announcement="handlePublishAnnouncement"
                @save-download-ttl="handleSaveDownloadTtl"
                @save-agent-tokens-per-unit="handleSaveAgentTokensPerUnit"
                @save-proxy-rate-limit="handleSaveProxyRateLimit"
            />

            <AdminAgentTab
                v-show="activeTab === 'agent'"
                :agent-config-draft="agentConfigDraft"
                :loading-agent-config="loadingAgentConfig"
                :submitting-agent-config="submittingAgentConfig"
                :loading-basemap="loadingBasemap"
                :submitting-basemap="submittingBasemap"
                :default-basemap-index="defaultBasemapIndex"
                :basemap-select-options="basemapSelectOptions"
                :t="t"
                @update-draft="updateAgentDraftField"
                @load-agent-config="loadAgentConfig"
                @save-agent-config="saveAgentConfig"
                @select-basemap="selectBasemap"
                @reset-default-basemap="resetDefaultBasemapIndex"
                @save-default-basemap="saveDefaultBasemapIndex"
            />

            <AdminDatabaseTab
                v-show="activeTab === 'database'"
                v-model:db-search="dbSearch"
                v-model:editing-cell-value="editingCellValue"
                v-model:editing-json-text="editingJsonText"
                :loading-tables="loadingTables"
                :selected-table="selectedTable"
                :table-select-options="tableSelectOptions"
                :filtered-row-count="filteredRowCount"
                :selected-table-meta="selectedTableMeta"
                :loading-rows="loadingRows"
                :exporting-csv="exportingCsv"
                :row-range="rowRange"
                :table-total="tableTotal"
                :table-page-size="tablePageSize"
                :table-page="tablePage"
                :total-pages="totalPages"
                :page-size-options="pageSizeOptions"
                :skeleton-column-count="skeletonColumnCount"
                :sk-col-widths="skColWidths"
                :sorted-table-rows="sortedTableRows"
                :db-sort-key="dbSortKey"
                :row-start-index="rowStartIndex"
                :editing-row-key="editingRowKey"
                :editing-cell="editingCell"
                :submitting-table="submittingTable"
                :show-insert-row="showInsertRow"
                :insert-row-data="insertRowData"
                :get-row-key="getRowKey"
                :sort-icon="sortIcon"
                :is-row-hit="isRowHit"
                :highlight-cell="highlightCell"
                :set-cell-input-ref="setCellInputRef"
                :t="t"
                @load-tables="loadTables"
                @select-table="selectTable"
                @load-rows="loadRows"
                @export-csv="exportCsv"
                @go-to-page="goToPage"
                @select-page-size="selectPageSize"
                @toggle-sort="toggleDbSort"
                @start-edit-cell="startEditCell"
                @save-edit-cell="saveEditCell"
                @cancel-edit-cell="cancelEditCell"
                @start-edit-row="startEditRow"
                @delete-row="handleDeleteRow"
                @cancel-edit-row="cancelEditRow"
                @save-edit-row="saveEditRow"
                @toggle-insert-row="toggleInsertRow"
                @update-insert-field="updateInsertField"
                @reset-insert-row="resetInsertRow"
                @insert-row="handleInsertRow"
            />
        </main>
    </div>
</template>

<script lang="ts" src="./AdminControlPanel.ts"></script>

<style scoped>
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

.tab-btn:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

@container admin-panel (max-width: 640px) {
    .tab-btn__desc {
        display: none;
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
}

@container admin-panel (max-width: 368px) {
    .tab-btn__icon {
        display: none;
    }
}

@media (pointer: coarse) {
    .tab-btn {
        min-height: 44px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .tab-btn {
        transition: none;
    }
}
</style>
