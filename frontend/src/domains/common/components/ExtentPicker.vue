<!--
/**
 * ExtentPicker - 地图范围框选组件
 *
 * 完全自包含的框选组件，内置 DragBox 交互、红色预览、蓝色覆盖层。
 * 通过 provide('olMap') 自动获取地图实例，无需传入 props。
 *
 * @example 默认场景（保留蓝色覆盖层）
 * <ExtentPicker @extent-change="fillBbox" @extent-clear="clearBbox" />
 *
 * @example 不保留覆盖层场景
 * <ExtentPicker :show-overlay="false" @extent-change="fillBbox" />
 *
 * @prop {boolean} showOverlay - 框选完成后是否保留蓝色覆盖层（默认 true）
 * @prop {boolean} disabled - 按钮禁用状态（默认 false）
 *
 * @event extent-change - 框选完成或获取视图范围后触发
 *   payload: { extent: [minLon, minLat, maxLon, maxLat], crs: 'EPSG:4326' }
 * @event extent-clear - 清除选区时触发
 */
-->
<template>
    <CesiumExtentPicker
        v-if="useCesiumPicker"
        ref="cesiumPickerRef"
        :get-viewer="getCesiumViewer"
        :get-cesium="getCesiumNamespace"
        :show-overlay="showOverlayEnabled"
        :active="activeEnabled"
        :disabled="disabledEnabled"
        :aspect-ratio="aspectRatioProp"
        :current-view-aspect-ratio="currentViewAspectRatioProp"
        :allow-file="allowFileEnabled"
        :allow-toc="allowTocEnabled"
        :toc-extent-sources="tocExtentSourcesProp"
        @extent-change="forwardExtentChange"
        @extent-clear="forwardExtentClear"
        @extent-source="forwardExtentSource"
        @update:overlay-visible="forwardOverlayVisible"
    />
    <div v-else class="extent-picker">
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

        <!-- 上传/拖拽：同一块区域既是按钮也是放置目标，避免用户猜「拖到哪」 -->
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

        <!-- 从图层树取范围：点击展开，选项在展开时实时读取，选完即应用并收起 -->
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
        <!-- 展开时的透明遮罩：点击空白处收起，避免用全局事件监听 -->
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
                <span class="hint-muted">{{ t('extent.hintIdle') }}</span>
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

<script lang="ts" src="./ExtentPicker.ts"></script>

<style scoped>
.extent-picker {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

/* 拖拽悬停：整块区域给虚线高亮，明确「可以往这里丢文件」 */
.extent-picker.is-dragging {
    outline: 1px dashed var(--brand-accent);
    outline-offset: 2px;
    border-radius: 4px;
}

/* 上传/拖拽合一入口：常驻可见，既是按钮也是放置目标 */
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

.extent-file-input {
    display: none;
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

.view-btn {
    border-color: var(--state-info-border);
    background: var(--state-info-bg);
    color: var(--info-dark);
}

.view-btn:hover:not(:disabled) {
    border-color: var(--info);
    background: var(--state-info-bg);
    color: var(--info-dark);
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

    /* 新增的上传/TOC 入口在触屏上需要 ≥40px 命中区 */
    .extent-btn {
        min-height: 40px;
        padding: 8px 10px;
    }

    .extent-toc-item {
        min-height: 44px;
        font-size: 13px;
    }

    /* 上传/拖拽区在触屏上同样要够大，避免「点了没反应」 */
    .extent-dropzone {
        min-height: 44px;
        justify-content: center;
    }
}

/* 锁定宽高比时隐藏 OL 原生自由 DOM 拖拽框，由矢量预览层绘制受约束矩形 */
:global(.extent-picker-dragbox-hidden) {
    display: none !important;
}

/* 自由框选拖拽框：与矢量取景框同款的亮白外衬 + 高对比虚线边框 */
:global(.extent-picker-dragbox) {
    border: 2px dashed rgba(var(--danger-rgb), 0.95);
    background: rgba(var(--danger-rgb), 0.065);
    box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.88), inset 0 0 0 1px rgba(255, 255, 255, 0.72);
    border-radius: 1px;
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
