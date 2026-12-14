<template>
    <div class="toc-upload-shared">
        <input
            ref="fileInputRef"
            type="file"
            multiple
            class="hidden-input"
            accept=".geojson,.json,.kml,.kmz,.zip,.shp,.dbf,.shx,.prj,.cpg,.tif,.tiff,.csv,.txt,.wkt"
            @change="handleFileUpload"
        />
        <input
            ref="folderInputRef"
            type="file"
            multiple
            webkitdirectory
            directory
            class="hidden-input"
            @change="handleDirectoryUpload"
        />

        <div class="upload-zone-wrap">
            <div
                class="upload-entry"
                :class="{ dragging: isUploadDragging }"
                @dragenter.prevent="handleUploadDragEnter"
                @dragover.prevent="handleUploadDragOver"
                @dragleave.prevent="handleUploadDragLeave"
                @drop.prevent="handleUploadDrop"
            >
                <div class="card-top">
                    <div class="card-title upload-title">
                        <span
                            class="upload-icon"
                            aria-hidden="true"
                        >
                            <Upload :size="16" :stroke-width="1.8" />
                        </span>
                        {{ t('layer.uploadLayer') }}
                    </div>
                    <div class="upload-btns">
                        <button
                            class="small-btn"
                            @click="triggerFileUpload"
                        >
                            {{ t('layer.uploadFile') }}
                        </button>
                        <button
                            class="small-btn ghost"
                            @click="triggerFolderUpload"
                        >
                            {{ t('layer.uploadFolder') }}
                        </button>
                    </div>
                </div>
                <div class="upload-crs">
                    <label
                        class="upload-crs-label"
                        :title="t('layer.crsHint')"
                    >{{ t('layer.crsLabel') }}</label>
                    <ThemedSelect
                        v-model="importCrsPreset"
                        class="upload-crs-select"
                        :disabled="!!importCrsCustom.trim()"
                        :options="[{ value: '', label: t('layer.crsAuto') }, ...basicCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.label} · ${preset.hint}`, group: t('layer.crsGroupBasic') })), ...cgcs2000CrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000') })), ...utmCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupUtm') }))]"
                        searchable
                    />
                    <input
                        v-model="importCrsCustom"
                        class="upload-crs-input"
                        type="text"
                        spellcheck="false"
                        :title="t('layer.crsHint')"
                        :placeholder="t('layer.crsCustomPlaceholder')"
                    />
                </div>
                <div class="upload-tip">{{ t('layer.uploadTip') }}</div>
                <div class="upload-crs-tip">
                    <span>
                        <AlertTriangle
                            :size="12"
                            aria-hidden="true"
                        />{{ t('layer.fileSizeLimit', { size: MAX_FILE_SIZE_MB }) }}
                    </span>
                    <span>
                        <Info
                            :size="12"
                            aria-hidden="true"
                        />{{ t('layer.dataFormats') }}
                    </span>
                </div>
                <div
                    v-if="shouldShowUploadProgress"
                    class="upload-progress"
                    :class="`phase-${uploadProgressView.phase}`"
                >
                    <div class="upload-progress-head">
                        <span>{{
                            t('layer.importStatus', {
                                current: uploadProgressView.current,
                                total: uploadProgressView.total,
                            })
                        }}</span>
                        <span>{{ uploadProgressLabel }}</span>
                    </div>
                    <progress class="upload-progress-bar" :value="uploadProgressPercent" max="100" :aria-label="uploadProgressLabel"></progress>
                    <div class="upload-progress-meta">
                        <span>{{ t('layer.success', { count: uploadProgressView.success }) }}</span>
                        <span>{{ t('layer.failed', { count: uploadProgressView.failed }) }}</span>
                        <span v-if="uploadProgressView.warnings">{{
                            t('layer.warnings', { count: uploadProgressView.warnings })
                        }}</span>
                        <span v-if="uploadProgressView.errors">{{
                            t('layer.errors', { count: uploadProgressView.errors })
                        }}</span>
                    </div>
                    <div
                        v-if="uploadProgressView.message"
                        class="upload-progress-message"
                    >
                        {{ uploadProgressView.message }}
                    </div>
                </div>
            </div>
        </div>

        <details v-if="importActivity.importTasks.value.length" class="import-activity" :open="importActivity.importTasks.value.some(task => task.status === 'running')">
            <summary>{{ t('layer.importActivity') }}</summary>
            <article v-for="task in importActivity.importTasks.value" :key="task.taskId" class="import-task">
                <div class="import-task-heading">
                    <strong>{{ task.displayName }}</strong>
                    <span>{{ t(`layer.importTask_${task.status}`) }}</span>
                    <button v-if="task.status === 'running'" class="small-btn" @click="importActivity.cancelImportTask(task.taskId)">{{ t('layer.importCancel') }}</button>
                </div>
                <template v-if="task.status === 'running'">
                    <p>{{ t(`common.importStage_${task.stage}`) }}</p>
                    <p v-if="task.progress?.message">{{ task.progress.message }}</p>
                    <progress :value="importActivity.importProgressPercent(task.progress)" max="100" :aria-label="t(`common.importStage_${task.stage}`)"></progress>
                    <p v-if="importActivity.formatImportProgress(task.progress)">{{ importActivity.formatImportProgress(task.progress) }}</p>
                </template>
                <p v-else>{{ t('layer.importTaskCounts', task.counts) }}</p>
                <p v-for="(diagnostic, index) in task.diagnostics" :key="index">{{ diagnostic.message }}</p>
            </article>
        </details>
        <div v-if="importActivity.importHealthWarnings.value.length" class="import-activity" role="status">
            <p v-for="entry in importActivity.importHealthWarnings.value" :key="`${entry.sceneId}:${entry.ownerId}`">
                {{ entry.displayName }}：{{ entry.lastEvent?.message }}
            </p>
        </div>

        <!-- 共享资源菜单 -->
        <div class="shared-resource-wrap">
            <div class="card shared-resource-card">
                <div class="card-title shared-resource-title">
                    <span
                        class="share-icon"
                        aria-hidden="true"
                    >
                        <Share2 :size="16" :stroke-width="1.8" />
                    </span>
                    {{ t('layer.sharedResources') }}
                </div>
                <div class="shared-resource-menu">
                    <button
                        class="shared-resource-btn"
                        :class="{ loading: sharedLoader.isScanning.value }"
                        @click="scanSharedResources"
                    >
                        <span v-if="!sharedLoader.isScanning.value"><FolderOpen :size="14" /> {{ t('layer.loadResources') }}</span>
                        <span v-else><Loader2 class="spin" :size="14" aria-hidden="true" /> {{ t('layer.scanning') }}</span>
                    </button>
                    <div
                        v-if="sharedLoader.isScanning.value"
                        class="resource-tree-skeleton"
                        role="status"
                        aria-busy="true"
                        :aria-label="t('layer.scanning')"
                    >
                        <div
                            v-for="i in 3"
                            :key="`res-sk-${i}`"
                            class="resource-sk-row"
                            aria-hidden="true"
                        >
                            <span class="sk resource-sk-icon"></span>
                            <span
                                class="sk sk-line"
                                :style="{ width: `${72 - i * 8}%` }"
                            ></span>
                        </div>
                    </div>
                    <div
                        v-if="sharedLoader.hasResources.value"
                        class="resource-tree-root"
                    >
                        <SharedResourceTreeItem
                            v-for="node in sharedLoader.resourceTree.value"
                            :key="node.id"
                            :node="node"
                            :level="0"
                            @load-resource="loadSharedResource"
                        />
                    </div>
                    <div
                        v-else-if="!sharedLoader.isScanning.value && lastScanAttempted"
                        class="resource-empty"
                    >
                        {{ t('layer.noResources') }}
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./TOCUploadAndSharedSection.ts"></script>

<style scoped>
svg {
    flex: none;
}

.toc-upload-shared {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.hidden-input {
    display: none;
}

.import-activity {
    min-width: 0;
    padding: 10px;
    border-radius: 10px;
    background: var(--toc-bg-input);
    color: var(--toc-text-secondary);
    font-size: 12px;
    overflow-wrap: anywhere;
}
.import-activity summary { cursor: pointer; padding: 4px 0; }
.import-task { padding: 8px 0; }
.import-task-heading { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.import-task-heading strong { flex: 1; }
.import-task p { margin: 4px 0 0; }
.import-task progress { display: block; width: 100%; height: 7px; margin-top: 8px; accent-color: var(--brand-primary); }
@media (pointer: coarse) {
    .import-activity summary, .import-activity button { min-height: 40px; }
}

.card {
    border: 1px solid rgba(153, 195, 170, 0.38);
    border-radius: 10px;
    padding: 11px;
    background: rgba(255, 255, 255, 0.72);
    backdrop-filter: blur(8px);
    box-shadow: 0 8px 20px rgba(58, 91, 67, 0.08);
}

.card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
}

.upload-zone-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.card-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--toc-card-title-dark);
    margin-bottom: 6px;
}

.upload-btns {
    display: inline-flex;
    gap: 6px;
}

.small-btn {
    border: 1px solid var(--toc-border-medium);
    background: var(--toc-bg-white);
    color: var(--toc-text-dark);
    border-radius: 8px;
    padding: 6px 8px;
    font-size: 12px;
    cursor: pointer;
}

.small-btn:hover {
    background: var(--toc-primary-bg);
    border-color: var(--toc-border-active);
    color: var(--toc-primary-dark);
}

.small-btn:disabled {
    opacity: 0.62;
    cursor: not-allowed;
}

.small-btn.ghost {
    background: var(--toc-bg-input);
    border-color: var(--toc-border-medium);
    color: var(--toc-text-secondary);
}

.upload-crs {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 0 6px;
    padding: 0 2px;
}

.upload-crs-label {
    flex: 0 0 auto;
    font-size: 11px;
    color: var(--toc-text-secondary);
    white-space: nowrap;
}

.upload-crs-select {
    flex: 1 1 auto;
    min-width: 0;
}

.upload-crs-select :deep(.themed-select-trigger) {
    height: 24px;
    min-height: 24px;
    padding: 0 6px;
    border: 1px solid var(--toc-border-active);
    border-radius: 4px;
    background: var(--toc-primary-bg);
    color: var(--toc-text-dark);
    font-size: 11px;
}

.upload-crs-input {
    flex: 0 0 84px;
    width: 84px;
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--toc-border-active);
    border-radius: 4px;
    background: var(--toc-primary-bg);
    color: var(--toc-text-dark);
    font-size: 11px;
}

.upload-crs-input::placeholder {
    color: var(--toc-text-secondary);
}

@media (pointer: coarse) {
    .upload-crs-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 13px;
    }

    .upload-crs-input {
        height: 40px;
        font-size: 13px;
    }

    .upload-crs-tip svg {
        width: 14px;
        height: 14px;
    }
}

.upload-tip {
    margin-bottom: 8px;
    font-size: 11px;
    color: var(--toc-text-secondary);
    padding: 0 2px;
}

.upload-crs-tip {
    margin-bottom: 6px;
    font-size: 11px;
    color: var(--info);
    padding: 6px 8px;
    background: var(--state-info-bg);
    border-radius: 4px;
    border-left: 3px solid var(--info);
}

.upload-crs-tip span {
    display: flex;
    align-items: center;
    gap: 4px;
    line-height: 1.4;
}

.upload-entry {
    border: 1.5px dashed var(--toc-upload-border);
    border-radius: 8px;
    background: var(--toc-upload-bg);
    padding: 10px;
    transition:
        border-color 0.15s ease,
        background-color 0.15s ease,
        box-shadow 0.15s ease;
}

.upload-entry.dragging {
    border-color: var(--toc-upload-drag-border);
    background: var(--toc-upload-drag-bg);
    box-shadow: 0 0 0 3px rgba(90, 169, 122, 0.15);
}

.upload-title {
    display: flex;
    align-items: center;
    gap: 6px;
}

.upload-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    color: var(--toc-upload-icon);
    background: var(--toc-upload-drag-bg);
}

.upload-progress {
    border: 1px solid var(--toc-upload-progress-border);
    background: var(--toc-upload-progress-bg);
    border-radius: 8px;
    padding: 7px;
}

.upload-progress.phase-error {
    border-color: var(--toc-upload-error-border);
    background: var(--toc-upload-error-bg);
}

.upload-progress.phase-done {
    border-color: var(--toc-upload-done-border);
    background: var(--toc-upload-done-bg);
}

.upload-progress-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    color: var(--text-brand-dark);
    margin-bottom: 5px;
}

.upload-progress-bar {
    display: block;
    width: 100%;
    height: 8px;
    accent-color: var(--toc-primary);
}

.upload-progress.phase-error .upload-progress-bar {
    accent-color: var(--danger);
}

.upload-progress-meta {
    margin-top: 5px;
    font-size: 10px;
    color: var(--toc-text-muted);
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
}

.upload-progress-message {
    margin-top: 3px;
    font-size: 10px;
    color: var(--toc-text-secondary);
    word-break: break-word;
}

.shared-resource-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.shared-resource-card {
    border: 1px solid rgba(153, 195, 170, 0.38);
    border-radius: 10px;
    padding: 11px;
    background: rgba(255, 255, 255, 0.72);
    backdrop-filter: blur(8px);
    box-shadow: 0 8px 20px rgba(58, 91, 67, 0.08);
}

.shared-resource-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 700;
    color: var(--toc-card-title-dark);
    margin-bottom: 8px;
}

.share-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 0;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    color: var(--toc-primary-light);
    background: var(--toc-primary-bg);
}

.shared-resource-menu {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.shared-resource-btn {
    border: 1px solid var(--toc-border-active);
    background: var(--toc-primary-bg);
    color: var(--toc-primary-dark);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 34px;
}

.shared-resource-btn svg {
    color: var(--toc-primary-dark);
}

.shared-resource-btn .spin {
    animation: toc-spin 0.9s linear infinite;
}

@keyframes toc-spin {
    to { transform: rotate(360deg); }
}

.shared-resource-btn:hover {
    border-color: var(--toc-primary-light);
    background: var(--toc-primary-bg-hover);
    color: var(--toc-primary-dark);
    transform: translateY(-1px);
}

.shared-resource-btn.loading {
    opacity: 0.7;
    cursor: not-allowed;
}

.resource-tree-root {
    max-height: 320px;
    overflow-y: auto;
    padding: 6px;
    border: 1px solid var(--toc-primary-bg-hover);
    border-radius: 8px;
    background: var(--toc-primary-bg);
}

.resource-tree-skeleton {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px;
    border-radius: 8px;
    background: var(--toc-primary-bg);
}

.resource-sk-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 0 4px;
}

.resource-sk-icon {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    flex: none;
}

.resource-empty {
    text-align: center;
    padding: 12px 8px;
    font-size: 11px;
    color: var(--toc-text-muted);
    font-style: italic;
}
</style>
