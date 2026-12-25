<template>
    <div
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
                    <p class="card-subtitle">{{ t('admin.dbSubtitle') }}</p>
                </div>
                <div class="card-head-aside">
                    <button
                        class="btn btn-soft btn-sm"
                        type="button"
                        :disabled="loadingTables"
                        @click="emit('load-tables')"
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

            <!-- 工具栏 -->
            <div class="db-toolbar">
                <div class="select-wrapper">
                    <Database
                        class="select-leading-icon"
                        :size="16"
                        aria-hidden="true"
                    />
                    <span class="sr-only">{{ t('admin.dbSelectTableLabel') }}</span>
                    <ThemedSelect
                        class="table-select"
                        :model-value="selectedTable"
                        :options="tableSelectOptions"
                        :placeholder="t('admin.selectTable')"
                        :aria-label="t('admin.selectTable')"
                        @change="emit('select-table', String($event))"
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
                            :value="dbSearch"
                            class="toolbar-search"
                            type="text"
                            :placeholder="t('admin.searchRows')"
                            :aria-label="t('admin.searchRows')"
                            @input="emit('update:dbSearch', ($event.target as HTMLInputElement).value)"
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
                        @click="emit('load-rows')"
                    >
                        <RefreshCw
                            :size="16"
                            :class="{ spinning: loadingRows }"
                            aria-hidden="true"
                        />
                        <span class="toolbar-action-text">{{ t('admin.refreshRows') }}</span>
                    </button>
                    <button
                        class="btn btn-ghost toolbar-action"
                        type="button"
                        :disabled="exportingCsv || loadingRows"
                        :title="t('admin.exportCsv')"
                        :aria-label="t('admin.exportCsv')"
                        @click="emit('export-csv')"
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
                            @click="emit('go-to-page', tablePage - 1)"
                        >
                            <ChevronLeft
                                :size="16"
                                aria-hidden="true"
                            />
                            <span class="toolbar-action-text">{{ t('admin.prevPage') }}</span>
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
                            @click="emit('go-to-page', tablePage + 1)"
                        >
                            <span class="toolbar-action-text">{{ t('admin.nextPage') }}</span>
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
                        @change="emit('select-page-size', Number($event))"
                    />
                </div>
            </div>

            <!-- 行记录表 -->
            <div class="rows-container">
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
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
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
                            :style="{ width: skColWidths[(c - 1) % skColWidths.length] }"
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
                                <th
                                    scope="col"
                                    class="row-index-th"
                                >#</th>
                                <th
                                    v-for="col in selectedTableMeta?.columns"
                                    :key="col.name"
                                    scope="col"
                                    class="sortable-th"
                                    :class="{ active: dbSortKey === col.name }"
                                    @click="emit('toggle-sort', col.name)"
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
                                <th
                                    scope="col"
                                    class="actions-th"
                                >{{ t('admin.dbActionsCol') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <template
                                v-for="(row, rowIndex) in sortedTableRows"
                                :key="getRowKey(row)"
                            >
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
                                            'cell-editing': editingCell === `${getRowKey(row)}:${col.name}`,
                                        }"
                                        @click="emit('start-edit-cell', row, col.name)"
                                    >
                                        <div
                                            v-if="editingCell === `${getRowKey(row)}:${col.name}`"
                                            class="cell-edit-wrapper"
                                            @click.stop
                                        >
                                            <input
                                                :ref="setCellInputRef"
                                                :value="editingCellValue"
                                                class="cell-edit-input"
                                                type="text"
                                                @input="emit('update:editingCellValue', ($event.target as HTMLInputElement).value)"
                                                @keyup.enter="emit('save-edit-cell', row, col.name)"
                                                @keyup.esc="emit('cancel-edit-cell')"
                                            />
                                            <button
                                                class="btn-icon"
                                                type="button"
                                                :title="t('admin.dbSave')"
                                                :aria-label="t('admin.dbSave')"
                                                @click="emit('save-edit-cell', row, col.name)"
                                            >
                                                <Check
                                                    :size="14"
                                                    aria-hidden="true"
                                                />
                                            </button>
                                            <button
                                                class="btn-icon"
                                                type="button"
                                                :title="t('admin.dbCancel')"
                                                :aria-label="t('admin.dbCancel')"
                                                @click="emit('cancel-edit-cell')"
                                            >
                                                <X
                                                    :size="14"
                                                    aria-hidden="true"
                                                />
                                            </button>
                                        </div>
                                        <!-- 内容先经 escapeHtmlText 转义、再拼自产 <mark> 高亮标签，无外部 HTML 注入面 -->
                                        <!-- eslint-disable vue/no-v-html -->
                                        <span
                                            v-else
                                            class="cell-value"
                                            v-html="highlightCell(row, col.name)"
                                        ></span>
                                        <!-- eslint-enable vue/no-v-html -->
                                    </td>
                                    <td class="actions-cell">
                                        <button
                                            class="btn-text"
                                            type="button"
                                            :disabled="submittingTable"
                                            @click="emit('start-edit-row', row)"
                                        >
                                            {{ t('admin.edit') }}
                                        </button>
                                        <button
                                            class="btn-text danger"
                                            type="button"
                                            :disabled="submittingTable"
                                            @click="emit('delete-row', row)"
                                        >
                                            {{ t('admin.delete') }}
                                        </button>
                                    </td>
                                </tr>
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
                                                    {{ t('admin.dbEditJsonTitle') }}
                                                </span>
                                            </div>
                                            <textarea
                                                :value="editingJsonText"
                                                class="form-textarea monospace"
                                                rows="6"
                                                :placeholder="t('admin.dbJsonPlaceholder')"
                                                @input="emit('update:editingJsonText', ($event.target as HTMLTextAreaElement).value)"
                                            ></textarea>
                                            <div class="form-actions-right">
                                                <button
                                                    class="btn btn-ghost btn-sm"
                                                    type="button"
                                                    :disabled="submittingTable"
                                                    @click="emit('cancel-edit-row')"
                                                >
                                                    {{ t('admin.dbCancel') }}
                                                </button>
                                                <button
                                                    class="btn btn-primary btn-sm"
                                                    type="button"
                                                    :disabled="submittingTable"
                                                    @click="emit('save-edit-row', row)"
                                                >
                                                    {{ t('admin.dbSaveUpdate') }}
                                                </button>
                                            </div>
                                        </div>
                                    </td>
                                </tr>
                            </template>
                        </tbody>
                    </table>
                </div>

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

            <AdminDatabaseInsertForm
                :columns="selectedTableMeta?.columns || []"
                :show-insert-row="showInsertRow"
                :insert-row-data="insertRowData"
                :submitting-table="submittingTable"
                :t="t"
                @toggle="emit('toggle-insert-row')"
                @update-field="(col, val) => emit('update-insert-field', col, val)"
                @reset="emit('reset-insert-row')"
                @insert="emit('insert-row')"
            />
        </section>
    </div>
</template>

<script setup lang="ts">
import type { Component, ComponentPublicInstance } from 'vue';
import {
    Check,
    ChevronLeft,
    ChevronRight,
    Database,
    Download,
    Inbox,
    NotebookPen,
    RefreshCw,
    Search as SearchIcon,
    X,
} from '@lucide/vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import AdminDatabaseInsertForm from './AdminDatabaseInsertForm.vue';

defineProps<{
    loadingTables: boolean;
    selectedTable: string;
    tableSelectOptions: Array<{ value: string; label: string }>;
    dbSearch: string;
    filteredRowCount: string | number;
    selectedTableMeta: any;
    loadingRows: boolean;
    exportingCsv: boolean;
    rowRange: { start: number; end: number } | null;
    tableTotal: number;
    tablePageSize: number;
    tablePage: number;
    totalPages: number;
    pageSizeOptions: Array<{ value: number; label: string }>;
    skeletonColumnCount: number;
    skColWidths: string[];
    sortedTableRows: any[];
    dbSortKey: string;
    rowStartIndex: number;
    editingRowKey: string;
    editingCell: string;
    editingCellValue: string;
    editingJsonText: string;
    submittingTable: boolean;
    showInsertRow: boolean;
    insertRowData: Record<string, any>;
    getRowKey: (row: any) => string;
    sortIcon: (colName: string) => Component;
    isRowHit: (row: any) => boolean;
    highlightCell: (row: any, colName: string) => string;
    setCellInputRef: (el: Element | ComponentPublicInstance | null) => void;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'load-tables'): void;
    (e: 'select-table', table: string): void;
    (e: 'update:dbSearch', value: string): void;
    (e: 'load-rows'): void;
    (e: 'export-csv'): void;
    (e: 'go-to-page', page: number): void;
    (e: 'select-page-size', size: number): void;
    (e: 'toggle-sort', colName: string): void;
    (e: 'start-edit-cell', row: any, colName: string): void;
    (e: 'update:editingCellValue', value: string): void;
    (e: 'save-edit-cell', row: any, colName: string): void;
    (e: 'cancel-edit-cell'): void;
    (e: 'start-edit-row', row: any): void;
    (e: 'delete-row', row: any): void;
    (e: 'update:editingJsonText', value: string): void;
    (e: 'cancel-edit-row'): void;
    (e: 'save-edit-row', row: any): void;
    (e: 'toggle-insert-row'): void;
    (e: 'update-insert-field', colName: string, value: string): void;
    (e: 'reset-insert-row'): void;
    (e: 'insert-row'): void;
}>();
</script>
