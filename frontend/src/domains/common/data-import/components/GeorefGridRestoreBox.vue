<template>
    <div class="grb-root">
        <!-- 1. 分幅清单（自动来自步骤 1 导出 ZIP，也可手动上传 manifest / 原导出 ZIP） -->
        <div class="panel-field">
            <span class="grb-label">{{ t('georef.gridManifestLabel') }}</span>
            <div v-if="controller.manifestFile.value && controller.manifestData.value" class="grb-manifest-ok">
                <CheckCircle2 :size="15" aria-hidden="true" />
                <div class="grb-manifest-copy">
                    <span class="grb-manifest-title">
                        {{ controller.manifestData.value.grid_cols }}×{{ controller.manifestData.value.grid_rows }}
                        ({{ controller.manifestData.value.tiles.length }}) · {{ controller.manifestData.value.mosaic_w }}×{{ controller.manifestData.value.mosaic_h }}
                    </span>
                    <span class="grb-manifest-name code-font">{{ controller.manifestFile.value.name }}</span>
                </div>
                <button type="button" class="grb-icon-btn" :aria-label="t('georef.removeFile')" @click="controller.clearManifest()">
                    <X :size="13" />
                </button>
            </div>
            <div
                v-else
                class="grb-drop grb-drop-compact"
                :class="{ active: controller.draggingManifest.value }"
                role="button"
                tabindex="0"
                @click="openManifestPicker"
                @keydown.enter="openManifestPicker"
                @dragover.prevent="controller.draggingManifest.value = true"
                @dragleave.prevent="controller.draggingManifest.value = false"
                @drop="onManifestDrop"
            >
                <FileJson :size="15" aria-hidden="true" />
                <div class="grb-drop-copy">
                    <span class="grb-drop-main">{{ t('georef.gridManifestDrop') }}</span>
                    <span class="grb-drop-sub">{{ t('georef.gridManifestDropHint') }}</span>
                </div>
            </div>
            <input ref="manifestInputRef" class="hidden-input" type="file" accept=".json,.zip,application/json,application/zip" @change="onManifestInput" />
        </div>

        <!-- 2. 上传处理后的子图（多图或整包 ZIP） -->
        <div class="panel-field">
            <div class="grb-head-row">
                <span class="grb-label">{{ t('georef.gridImagesLabel') }}</span>
                <button v-if="controller.tileFiles.value.length" type="button" class="grb-mini-btn" @click="controller.clearTileFiles()">
                    <Trash2 :size="11" aria-hidden="true" />
                    <span>{{ t('georef.gridClearFiles') }}</span>
                </button>
            </div>
            <div
                class="grb-drop"
                :class="{ active: controller.draggingImages.value, filled: controller.tileFiles.value.length > 0 }"
                role="button"
                tabindex="0"
                @click="openImagesPicker"
                @keydown.enter="openImagesPicker"
                @dragover.prevent="controller.draggingImages.value = true"
                @dragleave.prevent="controller.draggingImages.value = false"
                @drop="onImagesDrop"
            >
                <Archive v-if="controller.hasZipImageUpload.value" :size="18" aria-hidden="true" />
                <ImagePlus v-else :size="18" aria-hidden="true" />
                <div class="grb-drop-copy">
                    <span class="grb-drop-main">
                        {{
                            controller.tileFiles.value.length
                                ? t('georef.gridFilesSelected', { count: controller.tileFiles.value.length })
                                : t('georef.gridImagesDrop')
                        }}
                    </span>
                    <span class="grb-drop-sub">{{ t('georef.gridImagesDropHint') }}</span>
                </div>
            </div>
            <input ref="imagesInputRef" class="hidden-input" type="file" multiple accept="image/png,image/jpeg,image/webp,.zip,application/zip" @change="onImagesInput" />
        </div>

        <!-- 3. 槽位匹配矩阵预览 -->
        <div v-if="controller.manifestData.value && controller.matchPreview.value.totalCount > 0 && !controller.hasZipImageUpload.value" class="grb-slot-wrap">
            <div class="grb-slot-head">
                <Layers :size="12" aria-hidden="true" />
                <span>
                    {{ t('georef.gridSlotMatchStatus', { matched: controller.matchPreview.value.matchedCount, total: controller.matchPreview.value.totalCount }) }}
                </span>
            </div>
            <div class="grb-slot-grid" :style="gridStyle">
                <div
                    v-for="slot in controller.matchPreview.value.slots"
                    :key="slot.tileId"
                    class="grb-slot"
                    :class="slot.matchedFilename ? 'is-ok' : 'is-miss'"
                    :title="slot.matchedFilename || slot.tileId"
                >
                    <span class="code-font">{{ slot.tileId.toUpperCase() }}</span>
                </div>
            </div>
        </div>

        <!-- 4. 融合方式 -->
        <div class="panel-field">
            <span class="grb-label">{{ t('georef.blendModeLabel') }}</span>
            <div class="panel-tabs gs-tabs-dense" role="radiogroup" :aria-label="t('georef.blendModeLabel')">
                <button
                    v-for="item in blendModes"
                    :key="item.value"
                    type="button"
                    role="radio"
                    class="panel-tab"
                    :class="{ active: blendMode === item.value }"
                    :aria-checked="blendMode === item.value"
                    :disabled="disabled"
                    @click="selectBlendMode(item.value)"
                >
                    {{ t(item.labelKey) }}
                </button>
            </div>
        </div>

        <p v-if="controller.mergeWarning.value" class="grb-warn">
            <TriangleAlert :size="12" aria-hidden="true" />
            <span>{{ controller.mergeWarning.value }}</span>
        </p>
        <div v-if="controller.mergeError.value" class="panel-error">
            <TriangleAlert :size="13" aria-hidden="true" />
            <span>{{ controller.mergeError.value }}</span>
        </div>
        <img v-if="controller.mergePreviewUrl.value" :src="controller.mergePreviewUrl.value" class="grb-preview" :alt="t('georef.gridMergePreviewAlt')" />
    </div>
</template>

<script lang="ts" src="./GeorefGridRestoreBox.ts"></script>

<style scoped>
.grb-root { display: flex; flex-direction: column; gap: 9px; }
.grb-head-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.grb-label { font-size: 11px; font-weight: 600; color: var(--text-secondary); }
.grb-manifest-ok {
    display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.1); color: var(--brand-primary-dark);
}
.grb-manifest-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.grb-manifest-title { font-size: 11.5px; font-weight: 700; }
.grb-manifest-name { font-size: 10px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grb-drop {
    display: flex; align-items: center; gap: 9px; padding: 11px 12px; border-radius: 10px;
    border: 1.5px dashed rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.03);
    color: var(--text-secondary); cursor: pointer;
    transition: border-color 0.16s ease, background-color 0.16s ease;
}
.grb-drop-compact { padding: 8px 10px; }
.grb-drop.active, .grb-drop:hover { border-color: var(--brand-primary); background: rgba(var(--brand-primary-rgb), 0.07); }
.grb-drop.filled { border-style: solid; border-color: rgba(var(--brand-primary-rgb), 0.35); color: var(--text-primary); }
.grb-drop-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.grb-drop-main { font-size: 11.5px; font-weight: 600; color: var(--text-primary); }
.grb-drop-sub { font-size: 10px; color: var(--text-secondary); }
.grb-slot-wrap { display: flex; flex-direction: column; gap: 5px; }
.grb-slot-head { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 600; color: var(--text-secondary); }
.grb-slot-grid { display: grid; gap: 4px; }
.grb-slot {
    padding: 4px 2px; border-radius: 6px; text-align: center; font-size: 10px; font-weight: 700;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06); color: var(--text-secondary);
}
.grb-slot.is-ok { background: rgba(var(--brand-primary-rgb), 0.15); color: var(--brand-primary-dark); }
.grb-slot.is-miss { background: var(--warning-bg); color: var(--warning-dark); }
.grb-warn {
    margin: 0; display: flex; align-items: flex-start; gap: 5px; padding: 6px 8px;
    border-radius: 8px; background: var(--warning-bg); color: var(--warning-dark); font-size: 10.5px;
}
.grb-preview { width: 100%; border-radius: 9px; object-fit: cover; max-height: 180px; }
.grb-mini-btn, .grb-icon-btn {
    display: inline-flex; align-items: center; gap: 3px; border: 0; border-radius: 6px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06); color: var(--text-secondary);
    padding: 3px 7px; font-family: inherit; font-size: 10.5px; font-weight: 600; cursor: pointer;
}
.grb-mini-btn:hover, .grb-icon-btn:hover { color: var(--text-primary); background: rgba(var(--shadow-rgb, 20, 45, 25), 0.12); }
.hidden-input { display: none; }
.code-font { font-family: var(--font-mono); }
@media (pointer: coarse) {
    .grb-drop, .grb-mini-btn, .grb-icon-btn { min-height: 40px; }
}
</style>
