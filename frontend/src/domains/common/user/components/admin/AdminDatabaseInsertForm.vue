<template>
    <div class="insert-section">
        <div class="insert-head">
            <h4 class="section-title">
                {{ t('admin.addRowTitle') }}
            </h4>
            <button
                class="btn-text"
                type="button"
                @click="emit('toggle')"
            >
                {{ showInsertRow ? t('panelUx.collapse') : t('panelUx.expand') }}
            </button>
        </div>
        <div
            v-show="showInsertRow"
            class="insert-body"
        >
            <div class="insert-grid">
                <label
                    v-for="col in columns"
                    :key="col.name"
                    class="form-group"
                >
                    <span class="field-label">
                        {{ col.name }}
                        <em
                            v-if="col.type"
                            class="field-type"
                        >{{ col.type }}</em>
                    </span>
                    <input
                        :value="insertRowData[col.name]"
                        class="form-input"
                        type="text"
                        :placeholder="col.type || col.name"
                        @input="onFieldInput(col.name, $event)"
                    />
                </label>
            </div>
            <div class="form-actions-right">
                <button
                    class="btn btn-ghost"
                    type="button"
                    @click="emit('reset')"
                >
                    {{ t('panelUx.clear') }}
                </button>
                <button
                    class="btn btn-primary"
                    type="button"
                    :disabled="submittingTable"
                    @click="emit('insert')"
                >
                    {{ t('admin.insertToTable') }}
                </button>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
defineProps<{
    columns: Array<{ name: string; type?: string }>;
    showInsertRow: boolean;
    insertRowData: Record<string, any>;
    submittingTable: boolean;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'toggle'): void;
    (e: 'update-field', colName: string, value: string): void;
    (e: 'reset'): void;
    (e: 'insert'): void;
}>();

function onFieldInput(colName: string, event: Event) {
    emit('update-field', colName, (event.target as HTMLInputElement).value);
}
</script>
