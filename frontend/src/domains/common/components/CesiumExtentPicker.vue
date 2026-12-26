<!--
/**
 * CesiumExtentPicker - 三维地图范围框选组件（ExtentPicker 的 Cesium 镜像）。
 *
 * OL 侧用 DragBox，Cesium 侧用 ScreenSpaceEventHandler 左键拖拽 + pickEllipsoid；
 * 对外事件与 ExtentPicker 同形，可互换使用。
 *
 * @prop {Function} getViewer - 返回 Cesium Viewer（HomeView 经 SidePanel 注入）
 * @prop {Function} getCesium - 返回 Cesium 命名空间
 * @prop {boolean} showOverlay - 框选完成后是否保留蓝色覆盖层（默认 true）
 * @prop {boolean} disabled - 按钮禁用状态（默认 false）
 *
 * @event extent-change - 框选完成时触发
 *   payload: { extent: [minLon, minLat, maxLon, maxLat], crs: 'EPSG:4326' }
 * @event extent-clear - 清除选区时触发
 */
-->
<template>
    <div class="extent-picker">
        <div class="extent-actions">
            <button
                class="extent-btn pick-btn"
                type="button"
                :disabled="disabled || picking"
                @click="startPick"
            >
                <Crosshair :size="12" />
                {{ picking ? t('extent.picking') : hasExtent ? t('extent.pickAgain') : t('extent.pickStart') }}
            </button>
            <button
                class="extent-btn view-btn"
                type="button"
                :disabled="disabled"
                @click="getMapViewExtent"
            >
                <Eye :size="12" />
                {{ t('extent.currentView') }}
            </button>
            <button
                v-if="hasExtent && showOverlayEnabled"
                class="extent-btn overlay-toggle-btn"
                :class="{ 'is-hidden': !overlayVisible }"
                type="button"
                :disabled="disabled"
                :aria-pressed="overlayVisible ? 'true' : 'false'"
                @click="toggleOverlayVisible"
            >
                <EyeOff v-if="overlayVisible" :size="12" />
                <Eye v-else :size="12" />
                {{ overlayVisible ? t('extent.hideOverlay') : t('extent.showOverlay') }}
            </button>
            <button
                v-if="hasExtent"
                class="extent-btn clear-btn"
                type="button"
                :disabled="disabled"
                @click="clearExtent"
            >
                <Eraser :size="12" />
                {{ t('extent.clear') }}
            </button>
        </div>

        <!-- 上传/拖拽：同一块区域既是按钮也是放置目标 -->
        <div
            v-if="allowFile"
            class="extent-dropzone"
            :class="{ 'is-dragging': dragging, 'is-busy': fileBusy }"
            role="button"
            tabindex="0"
            :aria-label="t('extent.upload')"
            :title="t('extent.uploadHint')"
            @click="openFilePicker"
            @keydown.enter.prevent="openFilePicker"
            @keydown.space.prevent="openFilePicker"
            @dragenter="onDragEnter"
            @dragover="onDragOver"
            @dragleave="onDragLeave"
            @drop="onDrop"
        >
            <Loader2 v-if="fileBusy" class="spin" :size="14" aria-hidden="true" />
            <Upload v-else :size="14" aria-hidden="true" />
            <span class="extent-dropzone-text">
                {{ dragging ? t('extent.dropHere') : t('extent.dropzone') }}
            </span>
            <span class="extent-dropzone-sub">{{ t('extent.dropzoneFormats') }}</span>
        </div>

        <!-- 从图层树取范围：点击展开，选项实时读取 -->
        <div v-if="allowToc" class="extent-toc">
            <button
                class="extent-btn toc-btn"
                type="button"
                :disabled="disabled"
                :aria-expanded="tocOpen ? 'true' : 'false'"
                @click.stop="toggleTocMenu"
            >
                <FolderTree :size="12" />
                {{ t('extent.fromToc') }}
                <span v-if="tocSourceItems.length" class="extent-toc-count">{{ tocSourceItems.length }}</span>
            </button>
            <div v-if="tocOpen" class="extent-toc-menu" role="menu">
                <p v-if="tocLoading" class="extent-toc-empty">
                    {{ t('extent.fromTocLoading') }}
                </p>
                <template v-else>
                    <button
                        v-for="item in tocSourceItems"
                        :key="item.id"
                        class="extent-toc-item"
                        type="button"
                        role="menuitem"
                        @click.stop="pickTocSource(item.id)"
                    >
                        <span class="extent-toc-name">{{ item.label }}</span>
                        <span class="extent-toc-bbox">{{ formatTocBbox(item.bbox) }}</span>
                    </button>
                    <p v-if="!tocSourceItems.length" class="extent-toc-empty">
                        {{ tocWired ? t('extent.fromTocEmpty') : t('extent.fromTocUnwired') }}
                        <span class="extent-toc-diag">
                            {{ t('extent.fromTocDiag', { map: tocDiag.hasMap ? '1' : '0', layers: tocDiag.mapLayers, managed: tocDiag.managed, noExtent: tocDiag.noExtent, noBbox: tocDiag.noBbox }) }}
                        </span>
                    </p>
                </template>
            </div>
        </div>
        <div v-if="tocOpen" class="extent-toc-backdrop" @click="tocOpen = false" />

        <input
            ref="fileInputRef"
            class="extent-file-input"
            type="file"
            multiple
            :accept="fileAccept"
            @change="onFileInputChange"
        />

        <div class="extent-hint">
            <template v-if="picking">
                <span class="hint-picking">
                    <BoxSelect
                        :size="12"
                        aria-hidden="true"
                    />{{ t('extent.hintPicking') }}
                </span>
            </template>
            <template v-else-if="hasExtent">
                <span class="hint-success"><CircleCheck :size="12" aria-hidden="true" />{{ extentLabel }}</span>
            </template>
            <template v-else>
                <span class="hint-muted">{{ t('extent.hintIdleCesium') }}</span>
            </template>
        </div>

        <!-- 范围度量：跨度 / 近似尺寸 / 比例缩略框（与下载面板同款预览） -->
        <div v-if="hasExtent && spanText" class="extent-metrics">
            <span class="extent-metrics-preview" aria-hidden="true">
                <span class="extent-metrics-rect" :style="previewStyle"></span>
            </span>
            <span class="extent-metrics-text">
                <span class="extent-metrics-main">{{ spanText }}</span>
                <span v-if="sizeText" class="extent-metrics-sub">{{ sizeText }}</span>
            </span>
        </div>
    </div>
</template>

<script lang="ts" src="./CesiumExtentPicker.ts"></script>

<style scoped>
.extent-picker {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.extent-actions {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
}

.extent-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;

    transition: background 0.2s, border-radius 0.2s, color 0.2s, font-size 0.2s, font-weight 0.2s, gap 0.2s, padding 0.2s;
    border: 1px solid var(--brand-accent);
    background: var(--bg-hover);
    color: var(--brand-accent-muted);
}

.extent-btn:hover:not(:disabled) {
    background: var(--bg-active);
    border-color: var(--brand-accent-dark);
    color: var(--brand-accent-dark);
}

.extent-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

.clear-btn {
    border-color: var(--danger-light);
    background: var(--state-danger-bg);
    color: var(--danger-dark);
}

.clear-btn:hover:not(:disabled) {
    border-color: var(--danger);
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger-dark);
}

.extent-hint {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    line-height: 1.4;
}

.hint-muted {
    color: var(--text-muted, var(--text-muted));
}

.hint-picking {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--danger-dark);
    font-weight: 600;
    animation: blink 1s infinite;
}

.hint-success {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--brand-accent);
    font-weight: 500;
    font-size: 10px;
    word-break: break-all;
}

@keyframes blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
}

/* 触屏档：新增提示图标 glyph 同步放大（判据 pointer: coarse） */
@media (pointer: coarse) {
    .hint-picking svg {
        width: 14px;
        height: 14px;
    }
}

/* ── 与二维 ExtentPicker 对齐的新增来源样式（view / 上传 / 图层树） ── */
.view-btn {
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
    background: var(--bg-primary);
    color: var(--text-secondary);
}

.view-btn:hover:not(:disabled) {
    border-color: var(--brand-primary);
    color: var(--brand-primary-dark);
}

.overlay-toggle-btn {
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
    background: var(--bg-primary);
    color: var(--text-secondary);
}

.overlay-toggle-btn:hover:not(:disabled) {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
}

.overlay-toggle-btn.is-hidden {
    border-style: dashed;
    color: var(--text-muted);
}

.extent-file-input {
    display: none;
}

.extent-dropzone {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 8px 10px;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.45);
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb), 0.04);
    color: var(--brand-primary-dark);
    font-size: 11px;
    line-height: 1.4;
    text-align: center;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease;
}

.extent-dropzone:hover,
.extent-dropzone:focus-visible {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.extent-dropzone:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.extent-dropzone.is-dragging {
    border-color: var(--brand-accent);
    border-style: solid;
    background: rgba(var(--brand-primary-rgb), 0.16);
    font-weight: 600;
}

.extent-dropzone.is-busy {
    opacity: 0.7;
    cursor: progress;
}

.extent-dropzone-text {
    font-weight: 600;
}

.extent-dropzone-sub {
    color: var(--text-muted);
    font-size: 10px;
}

.extent-toc {
    position: relative;
}

.toc-btn {
    width: 100%;
    justify-content: center;
}

.extent-toc-count {
    margin-left: 2px;
    padding: 0 4px;
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-size: 10px;
    font-weight: 700;
}

.extent-toc-menu {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + 4px);
    z-index: var(--z-popover);
    max-height: 220px;
    overflow-y: auto;
    padding: 4px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    border-radius: 6px;
    /* 必须用实色背景：--bg-elevated 并不存在，会让整个菜单透出底图 */
    background: var(--bg-primary);
    box-shadow: 0 8px 20px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.extent-toc-item {
    display: flex;
    flex-direction: column;
    gap: 1px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-primary);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
}

.extent-toc-item:hover,
.extent-toc-item:focus-visible {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.extent-toc-name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.extent-toc-bbox {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}

.extent-toc-empty {
    margin: 0;
    padding: 8px;
    color: var(--text-muted);
    font-size: 11px;
    text-align: center;
}

.extent-toc-backdrop {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-popover) - 1);
}

.spin {
    animation: extent-spin 1s linear infinite;
}

@keyframes extent-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
}

@media (pointer: coarse) {
    .extent-btn {
        min-height: 40px;
        padding: 8px 10px;
    }

    .extent-dropzone {
        min-height: 44px;
        justify-content: center;
    }

    .extent-toc-item {
        min-height: 44px;
        font-size: 13px;
    }
}

/* 范围度量：缩略框按真实比例，文字两行（跨度 / 近似尺寸） */
.extent-metrics {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 4px;
    background: rgba(var(--brand-primary-rgb), 0.06);
}

.extent-metrics-preview {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 32px;
    flex: 0 0 auto;
}

.extent-metrics-rect {
    border: 1.5px solid var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.85);
    border-radius: 1px;
}

.extent-metrics-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.extent-metrics-main {
    color: var(--text-primary);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.extent-metrics-sub {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}

.extent-toc-diag {
    display: block;
    margin-top: 2px;
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}
</style>
