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

        <div
            class="upload-zone-wrap"
            @dragenter.prevent="handleCollapsedDragEnter"
            @dragover.prevent="handleUploadDragOver"
            @dragleave.prevent="handleUploadDragLeave"
            @drop.prevent="handleUploadDrop"
        >
            <AccordionCard
                v-model="isUploadOpen"
                :title="t('layer.uploadLayer')"
                :highlight="isUploadDragging"
            >
                <template #icon>
                    <Upload :size="15" :stroke-width="2" />
                </template>
                <template #badge>
                    <span
                        v-if="shouldShowUploadProgress"
                        class="upload-live-pill"
                        :class="`phase-${uploadProgressView.phase}`"
                    >
                        {{ uploadProgressPercent }}%
                    </span>
                    <span
                        v-else
                        class="upload-limit-pill"
                        :title="t('layer.fileSizeLimit', { warn: LARGE_FILE_WARN_MB, critical: MAX_FILE_SIZE_MB })"
                    >
                        <AlertTriangle :size="11" aria-hidden="true" />
                        ≥ {{ LARGE_FILE_WARN_MB }} MB
                    </span>
                </template>

                <div
                    class="upload-dropzone"
                    :class="{ dragging: isUploadDragging }"
                >
                    <span
                        class="dropzone-badge"
                        aria-hidden="true"
                    >
                        <Upload :size="20" :stroke-width="1.8" />
                    </span>
                    <p class="upload-tip">{{ t('layer.uploadTip') }}</p>
                    <div class="upload-btns">
                        <button
                            type="button"
                            class="upload-btn primary"
                            @click="triggerFileUpload"
                        >
                            <Upload :size="13" :stroke-width="2" aria-hidden="true" />
                            <span>{{ t('layer.uploadFile') }}</span>
                        </button>
                        <button
                            type="button"
                            class="upload-btn secondary"
                            @click="triggerFolderUpload"
                        >
                            <FolderOpen :size="13" :stroke-width="1.9" aria-hidden="true" />
                            <span>{{ t('layer.uploadFolder') }}</span>
                        </button>
                    </div>
                </div>

                <div class="upload-meta-note">
                    <Info :size="12" aria-hidden="true" />
                    <span>{{ t('layer.dataFormats') }}</span>
                </div>

                <div class="upload-crs-box">
                    <div class="upload-crs-head">
                        <label
                            class="upload-crs-label"
                            :title="t('layer.crsHint')"
                        >{{ t('layer.crsLabel') }}</label>
                        <span
                            class="upload-crs-status"
                            :class="{ active: !!importCrsOverride }"
                        >{{ importCrsOverride || t('layer.crsAuto') }}</span>
                    </div>
                    <div class="upload-crs-controls">
                        <ThemedSelect
                            v-model="importCrsPreset"
                            class="upload-crs-select"
                            :disabled="!!importCrsCustom.trim()"
                            :options="[
                                { value: '', label: t('layer.crsAuto') },
                                ...basicCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.label} · ${preset.hint}`, group: t('layer.crsGroupBasic') })),
                                ...cgcs2000CrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000') })),
                                ...cgcs2000ZoneCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000Zone') })),
                                ...cgcs2000SixCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000Six') })),
                                ...xian80CrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupXian80') })),
                                ...beijing54CrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupBeijing54') })),
                                ...utmCrsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · EPSG:${preset.code.slice(5)}`, group: t('layer.crsGroupUtm') })),
                            ]"
                            searchable
                            :aria-label="t('layer.crsLabel')"
                        />
                        <input
                            v-model="importCrsCustom"
                            class="upload-crs-input"
                            type="text"
                            spellcheck="false"
                            :title="t('layer.crsHint')"
                            :placeholder="t('layer.crsCustomPlaceholder')"
                            :aria-label="t('layer.crsCustomPlaceholder')"
                        />
                    </div>
                </div>

                <div
                    v-if="shouldShowUploadProgress"
                    class="upload-progress"
                    :class="`phase-${uploadProgressView.phase}`"
                    role="status"
                    aria-live="polite"
                >
                    <div class="upload-progress-head">
                        <strong>{{
                            t('layer.importStatus', {
                                current: uploadProgressView.current,
                                total: uploadProgressView.total,
                            })
                        }}</strong>
                        <span class="upload-progress-stage">{{ uploadProgressLabel }}</span>
                    </div>
                    <progress class="upload-progress-bar" :value="uploadProgressPercent" max="100" :aria-label="uploadProgressLabel"></progress>
                    <div class="upload-progress-meta">
                        <span class="progress-chip ok">{{ t('layer.success', { count: uploadProgressView.success }) }}</span>
                        <span class="progress-chip fail">{{ t('layer.failed', { count: uploadProgressView.failed }) }}</span>
                        <span v-if="uploadProgressView.warnings" class="progress-chip warn">{{
                            t('layer.warnings', { count: uploadProgressView.warnings })
                        }}</span>
                        <span v-if="uploadProgressView.errors" class="progress-chip err">{{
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
            </AccordionCard>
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

        <!-- 共享资源菜单（默认折叠，展开即自动加载资源目录，无需二次点击） -->
        <div class="shared-resource-wrap">
            <AccordionCard
                :model-value="isSharedOpen"
                :title="t('layer.sharedResources')"
                @update:model-value="onSharedOpenChange"
            >
                <template #icon>
                    <Share2 :size="15" :stroke-width="2" />
                </template>
                <template #badge>
                    <span
                        v-if="sharedLoader.isScanning.value"
                        class="shared-status-pill scanning"
                    >
                        <Loader2 class="spin" :size="11" aria-hidden="true" />
                        {{ t('layer.scanning') }}
                    </span>
                    <span
                        v-else-if="sharedResourceCount > 0"
                        class="shared-status-pill active"
                    >
                        {{ sharedResourceCount }}
                    </span>
                </template>

                <!-- 展开即直接进入工具条 + 骨架屏 / 目录树 / 空态 -->
                <div class="shared-toolbar">
                    <span class="shared-toolbar-summary">
                        <span v-if="sharedLoader.isScanning.value">{{ t('layer.scanning') }}</span>
                        <span v-else-if="sharedLoader.hasResources.value">{{ sharedResourceCount }} {{ t('layer.sharedResources') }}</span>
                        <span v-else-if="lastScanAttempted">{{ t('layer.noResources') }}</span>
                    </span>
                    <button
                        type="button"
                        class="shared-refresh-btn"
                        :class="{ loading: sharedLoader.isScanning.value }"
                        :disabled="sharedLoader.isScanning.value"
                        :title="t('layer.loadResources')"
                        @click="scanSharedResources"
                    >
                        <RefreshCw
                            :class="{ spin: sharedLoader.isScanning.value }"
                            :size="12"
                            :stroke-width="2.1"
                            aria-hidden="true"
                        />
                        <span>{{ t('layer.loadResources') }}</span>
                    </button>
                </div>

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
                    v-else-if="sharedLoader.hasResources.value"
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
                    v-else
                    class="resource-empty"
                >
                    <FolderOpen :size="18" :stroke-width="1.6" aria-hidden="true" />
                    <span>{{ t('layer.noResources') }}</span>
                </div>
            </AccordionCard>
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

.upload-zone-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.upload-live-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-size: 10.5px;
    font-weight: 700;
    white-space: nowrap;
}

.upload-live-pill.phase-error {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.upload-limit-pill {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--toc-text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
    flex: none;
}

/* 核心拖拽投放区：整卡内唯一虚线区，意图明确且呼吸感充足 */
.upload-dropzone {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 16px 12px 14px;
    border: 1.5px dashed rgba(var(--brand-primary-rgb), 0.34);
    border-radius: 10px;
    background: linear-gradient(
        180deg,
        rgba(var(--brand-primary-rgb), 0.045) 0%,
        rgba(var(--brand-primary-rgb), 0.018) 100%
    );
    text-align: center;
    transition: border-color 0.18s ease, background-color 0.18s ease, transform 0.18s ease;
}

.upload-dropzone:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.56);
    background: linear-gradient(
        180deg,
        rgba(var(--brand-primary-rgb), 0.07) 0%,
        rgba(var(--brand-primary-rgb), 0.03) 100%
    );
}

.upload-dropzone.dragging {
    border-style: solid;
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.10);
}

.dropzone-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    color: var(--brand-primary-dark);
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.14),
        0 4px 12px -4px rgba(var(--brand-primary-rgb), 0.25);
    transition: transform 0.18s ease, box-shadow 0.18s ease;
}

.upload-dropzone.dragging .dropzone-badge {
    transform: translateY(-2px) scale(1.06);
    box-shadow:
        0 0 0 2px rgba(var(--brand-primary-rgb), 0.32),
        0 8px 18px -6px rgba(var(--brand-primary-rgb), 0.36);
}

.upload-tip {
    margin: 0;
    max-width: 240px;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--toc-text-secondary);
}

.upload-btns {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    margin-top: 2px;
}

.upload-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    flex: 1 1 0;
    min-width: 0;
    min-height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: filter 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.upload-btn.primary {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: 0 2px 8px -2px rgba(var(--brand-primary-rgb), 0.42);
}

.upload-btn.primary:hover {
    filter: brightness(1.06);
    transform: translateY(-1px);
}

.upload-btn.secondary {
    background: var(--bg-primary);
    color: var(--toc-text-dark);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.upload-btn.secondary:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.30);
}

.upload-btn:active {
    transform: translateY(0);
}

.upload-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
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

/* 格式说明：退居为安静的辅助注脚，不再使用刺眼的蓝竖条警告框 */
.upload-meta-note {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    padding: 0 2px;
    font-size: 11px;
    line-height: 1.45;
    color: var(--toc-text-muted);
}

.upload-meta-note svg {
    margin-top: 2px;
    color: var(--toc-text-muted);
    opacity: 0.85;
}

/* 源坐标系设置区：独立柔和凹面分组，与上方拖拽区解耦 */
.upload-crs-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 10px;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.036);
}

.upload-crs-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.upload-crs-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--toc-text-secondary);
    white-space: nowrap;
}

.upload-crs-status {
    max-width: 140px;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--toc-text-muted);
    font-size: 10px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.upload-crs-status.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.upload-crs-controls {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
    gap: 6px;
    min-width: 0;
}

.upload-crs-select {
    min-width: 0;
}

.upload-crs-select :deep(.themed-select-trigger) {
    height: 30px;
    min-height: 30px;
    padding: 0 8px;
    border: 1px solid var(--border-light);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 11.5px;
    transition: border-color 0.15s ease;
}

.upload-crs-select :deep(.themed-select-trigger:hover:not(:disabled)) {
    border-color: rgba(var(--brand-primary-rgb), 0.45);
}

.upload-crs-input {
    width: 100%;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--border-light);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 11px;
    font-family: 'Cascadia Mono', 'Consolas', 'Courier New', monospace;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.upload-crs-input:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.45);
}

.upload-crs-input:focus {
    outline: none;
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.14);
}

.upload-crs-input::placeholder {
    color: var(--toc-text-muted);
    font-family: inherit;
}

@media (pointer: coarse) {
    .upload-btn {
        min-height: 40px;
        font-size: 13px;
    }

    .upload-crs-controls {
        grid-template-columns: minmax(0, 1fr);
    }

    .upload-crs-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 13px;
    }

    .upload-crs-input {
        height: 40px;
        font-size: 13px;
    }
}

.upload-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 10px;
    border: 1px solid var(--toc-upload-progress-border);
    border-radius: 9px;
    background: var(--toc-upload-progress-bg);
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
    gap: 8px;
    font-size: 11px;
    color: var(--text-brand-dark);
}

.upload-progress-stage {
    color: var(--toc-text-secondary);
    font-weight: 500;
}

.upload-progress-bar {
    display: block;
    width: 100%;
    height: 6px;
    border-radius: 999px;
    overflow: hidden;
    accent-color: var(--brand-primary);
}

.upload-progress.phase-error .upload-progress-bar {
    accent-color: var(--danger);
}

.upload-progress-meta {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
}

.progress-chip {
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--toc-text-secondary);
    font-size: 10px;
    font-weight: 600;
}

.progress-chip.ok {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.progress-chip.fail,
.progress-chip.err {
    background: rgba(var(--danger-rgb), 0.10);
    color: var(--danger-dark);
}

.progress-chip.warn {
    background: rgba(var(--warning-rgb), 0.12);
    color: var(--warning-dark);
}

.upload-progress-message {
    font-size: 10.5px;
    line-height: 1.45;
    color: var(--toc-text-secondary);
    word-break: break-word;
}

.shared-resource-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.shared-resource-card {
    display: flex;
    flex-direction: column;
    padding: 11px 12px;
    border-radius: 12px;
    border: 1px solid rgba(153, 195, 170, 0.34);
    background: rgba(255, 255, 255, 0.82);
    backdrop-filter: blur(10px);
    box-shadow: 0 6px 18px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.share-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
    flex: none;
}

.shared-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
}

.shared-status-pill.scanning {
    background: rgba(var(--info-rgb), 0.12);
    color: var(--info-dark);
}

.shared-status-pill.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

/* 扫描后紧凑工具条 */
.shared-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.shared-toolbar-summary {
    font-size: 11px;
    font-weight: 500;
    color: var(--toc-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.shared-refresh-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    min-height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-primary-dark);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.shared-refresh-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.18);
}

.shared-refresh-btn:disabled,
.shared-refresh-btn.loading {
    opacity: 0.65;
    cursor: not-allowed;
}

.shared-refresh-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.spin {
    animation: toc-spin 0.9s linear infinite;
}

@keyframes toc-spin {
    to { transform: rotate(360deg); }
}

.resource-tree-root {
    max-height: 300px;
    overflow-y: auto;
    padding: 6px 8px 6px 6px;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032);
}

.resource-tree-skeleton {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032);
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
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    text-align: center;
    padding: 18px 10px;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032);
    font-size: 11.5px;
    color: var(--toc-text-muted);
}

@media (pointer: coarse) {
    .shared-refresh-btn {
        min-height: 40px;
        padding: 0 12px;
        font-size: 12px;
    }
}
</style>
