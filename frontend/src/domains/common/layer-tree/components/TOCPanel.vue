<template>
    <div class="toolbox-panel">
        <div class="header">
            <div>
                <div class="title">{{ t('layer.toolbox') }}</div>
            </div>
            <button
                type="button"
                class="toc-icon-btn"
                :title="t('layer.close')"
                :aria-label="t('layer.close')"
                @click="emit('close')"
            >
                <X :size="16" />
            </button>
        </div>

        <div
            class="tabs"
            :style="{ '--active-index': tabIndex }"
        >
            <button
                v-for="item in tabItems"
                :key="item.value"
                type="button"
                class="tab"
                :class="{ active: activeTab === item.value }"
                @click="activeTab = item.value"
            >
                <component
                    :is="item.icon"
                    :size="15"
                    stroke-width="2"
                />
                <span>{{ t(item.label) }}</span>
            </button>
        </div>

        <!-- 上传表单与共享资源结果跟随面板存活，切页签时保留源坐标系。 -->
        <div
            v-show="activeTab === 'layers'"
            class="panel-scroll"
        >
            <LayerPanel
                v-if="activeTab === 'layers'"
                :selected-layer-ids="multiSelectedLayerIds"
                @action="handleLayerTreeAction"
            />

            <AmapAoiInjectDialog
                v-if="activeTab === 'layers'"
                :visible="manualAoiDialogVisible"
                :poi-id="manualAoiPoiId"
                :json-text="manualAoiJsonText"
                :detail-url="manualAoiDetailUrl"
                :source-layer-name="manualAoiSourceLayerName"
                :error-message="manualAoiError"
                @update:poi-id="manualAoiPoiId = $event"
                @update:json-text="manualAoiJsonText = $event"
                @open-detail="openManualAoiDetailLink"
                @submit="drawAmapAoiFromManualJson"
                @close="closeManualAoiDialog"
            />

            <TOCUploadAndSharedSection
                :upload-progress="uploadProgress"
                @upload-data="emit('upload-data', $event)"
            />
        </div>

        <div
            v-if="activeTab === 'draw'"
            class="eco-panel-scroll"
        >
            <!-- 1. 核心绘图工具区 -->
            <div class="eco-section">
                <div class="section-header">
                    <span class="section-icon">
                        <PenTool :size="12" />
                    </span>
                    <span class="section-title">{{ t('layer.basicDraw') }}</span>
                    <span class="header-actions">
                        <button
                            type="button"
                            class="mini-icon-btn"
                            :title="t('layer.zoomAll')"
                            :aria-label="t('layer.zoomAll')"
                            @click="emit('interaction', 'ZoomToGraphics')"
                        >
                            <Maximize
                                :size="16"
                                :stroke-width="2"
                            />
                        </button>
                        <button
                            type="button"
                            class="mini-icon-btn danger"
                            :title="t('layer.clearCanvas')"
                            :aria-label="t('layer.clearCanvas')"
                            @click="emit('interaction', 'Clear')"
                        >
                            <Eraser
                                :size="16"
                                :stroke-width="2"
                            />
                        </button>
                    </span>
                </div>
                <div class="eco-draw-grid">
                    <button
                        v-for="tool in drawTools"
                        :key="tool.value"
                        type="button"
                        class="eco-tool-tile"
                        :class="{ active: selectedDrawTool === tool.value }"
                        @click="activateDrawTool(tool.value)"
                    >
                        <component
                            :is="tool.icon"
                            :size="16"
                            :stroke-width="1.8"
                        />
                        <span>{{ tool.label }}</span>
                    </button>
                </div>
            </div>

            <!-- 2. 精确坐标定位区（默认折叠，头部显示当前坐标系） -->
            <AccordionCard
                :title="t('layer.coordLocate')"
                :default-open="false"
                variant="card"
            >
                <template #icon>
                    <Crosshair
                        :size="14"
                        :stroke-width="2"
                    />
                </template>
                <template #badge>
                    <span class="eco-head-pill">{{ coordInputCRS === 'gcj02' ? 'GCJ-02' : 'WGS-84' }}</span>
                </template>

                <!-- 经纬度：一体化输入条（支持直接粘贴含经纬度的任意文本自动拆分） -->
                <div class="join-bar">
                    <input
                        v-model.trim="coordInputLon"
                        class="join-field"
                        :placeholder="t('layer.lonPlaceholder')"
                        @paste="handleCoordinatePaste"
                    />
                    <span class="join-sep"></span>
                    <input
                        v-model.trim="coordInputLat"
                        class="join-field"
                        :placeholder="t('layer.latPlaceholder')"
                        @paste="handleCoordinatePaste"
                    />
                    <ThemedSelect
                        v-model="coordInputCRS"
                        class="join-select"
                        :options="[{ value: 'wgs84', label: 'WGS-84' }, { value: 'gcj02', label: 'GCJ-02' }]"
                    />
                    <button
                        type="button"
                        class="join-go"
                        @click="drawPointByCoordinates"
                    >
                        {{ t('layer.draw') }}
                    </button>
                </div>

                <!-- P 参数码：同款输入条 -->
                <div class="join-bar">
                    <input
                        v-model.trim="coordInputP"
                        class="join-field"
                        :placeholder="t('layer.pParamPlaceholder')"
                    />
                    <button
                        type="button"
                        class="join-go"
                        :disabled="isDecodePBusy"
                        @click="drawPointByPositionCode"
                    >
                        {{ isDecodePBusy ? '...' : t('layer.parse') }}
                    </button>
                </div>

                <div
                    v-if="coordInputError || coordInputPError"
                    class="eco-error-msg"
                >
                    {{ coordInputError || coordInputPError }}
                </div>
            </AccordionCard>

            <!-- 3. 地理编码工具（默认折叠） -->
            <AccordionCard
                :title="t('layer.geocode')"
                :default-open="false"
                variant="card"
            >
                <template #icon>
                    <Navigation
                        :size="14"
                        :stroke-width="2"
                    />
                </template>

                <div class="join-bar">
                    <span class="join-lead">
                        <SearchIcon
                            :size="13"
                            :stroke-width="2"
                        />
                    </span>
                    <input
                        v-model.trim="geocodeAddressInput"
                        class="join-field grow-2"
                        :placeholder="t('layer.addressPlaceholder')"
                    />
                    <span class="join-sep"></span>
                    <input
                        v-model.trim="geocodeCityInput"
                        class="join-field"
                        :placeholder="t('layer.cityOptionalPlaceholder')"
                    />
                    <button
                        type="button"
                        class="join-go"
                        :disabled="isGeocodeBusy"
                        @click="drawPointByGeocodeAddress"
                    >
                        {{ t('layer.encode') }}
                    </button>
                </div>

                <button
                    type="button"
                    class="eco-btn-reverse"
                    @click="startReverseGeocodePick"
                >
                    <LocateFixed
                        :size="14"
                        :stroke-width="2"
                    />
                    {{ t('layer.reverseGeocode') }}
                </button>
            </AccordionCard>

            <!-- 4. 底部操作提示 (改用气泡感设计) -->
            <div class="eco-hint-box">
                <div class="hint-item">
                    <span>{{ t('layer.hintLeftClickKey') }}</span> {{ t('layer.hintLeftClick') }}
                </div>
                <div class="hint-item">
                    <span>{{ t('layer.hintRightClickKey') }}</span> {{ t('layer.hintRightClick') }}
                </div>
                <div class="hint-item">
                    <span>{{ t('layer.hintMapRightClickKey') }}</span>
                    {{ t('layer.hintMapRightClick') }}
                </div>
            </div>
        </div>

        <div
            v-else-if="activeTab === 'download'"
            class="panel-scroll"
        >
            <MapDownloader
                :visible="isPanelActive"
                @close="activeTab = 'layers'"
            />
        </div>

        <!-- 样式表单随面板存活，避免切回后用默认值覆盖已编辑颜色与透明度。 -->
        <div
            v-show="activeTab === 'style'"
            class="panel-scroll style-scroll"
        >
            <TOCStyleTab
                :selected-layer-ids="multiSelectedLayerIds"
                @apply-style-template="emit('apply-style-template', $event)"
                @update-draw-style="emit('update-draw-style', $event)"
                @update-layer-style="emit('update-layer-style', $event)"
                @update-cesium-layer-style="emit('update-cesium-layer-style', $event)"
            />
        </div>

        <LayerPropertiesDialog
            :visible="propertiesDialogVisible"
            :layer="propertiesDialogLayer"
            @close="propertiesDialogVisible = false"
            @reproject="handleReprojectLayer"
        />
    </div>
</template>


<script lang="ts" src="./TOCPanel.ts"></script>

<style scoped>
/* iOS Safari：图标 SVG 作为 flex 子项时默认 flex-shrink: 1，窄屏/长名称挤压下
   会被压成 0 宽，表现为目录树图标「塌陷」。图标一律不参与收缩。 */
svg {
    flex: none;
}

/* ===== 绘制面板布局 ===== */
.eco-panel-scroll {
    padding: 6px 4px;
    display: flex;
    flex-direction: column;
    gap: 18px;
}

/* 分组：去卡片化，仅靠标题与留白分区 */
.eco-section {
    display: flex;
    flex-direction: column;
}

.eco-head-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--toc-text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
}

/* 分组标题：渐变小徽章 + 标题 */
.section-header {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 10px;
}

.section-icon {
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /* iOS Safari：行盒基线会把图标顶偏，归零后才是几何居中 */
    line-height: 0;
    border-radius: 6px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow:
        0 2px 6px rgba(var(--brand-primary-dark-rgb), 0.26),
        inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.section-title {
    font-size: var(--toc-font-md);
    font-weight: 700;
    color: var(--toc-card-title-dark);
    letter-spacing: 0.3px;
}

/* 标题栏右侧动作区 */
.header-actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 3px;
}

.mini-icon-btn {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
    transition:
        color var(--toc-transition-fast),
        background var(--toc-transition-fast),
        transform var(--toc-transition-fast);
}

.mini-icon-btn:hover {
    color: var(--toc-primary);
    background: var(--toc-primary-bg-hover);
}

.mini-icon-btn.danger:hover {
    color: var(--toc-danger);
    background: rgba(184, 61, 61, 0.1);
}

.mini-icon-btn:active {
    transform: scale(0.96);
}

/* 绘图工具磁贴：图标在上、文字在下 */
.eco-draw-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
}

.eco-tool-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    padding: 11px 2px 9px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.18);
    background: rgba(255, 255, 255, 0.72);
    border-radius: 12px;
    font-size: 11px;
    color: var(--toc-text-secondary);
    cursor: pointer;
    white-space: nowrap;
    transition:
        color 0.16s ease,
        border-color 0.16s ease,
        background 0.16s ease,
        transform 0.16s ease,
        box-shadow 0.16s ease;
}

.eco-tool-tile svg {
    transition: transform 0.16s ease;
}

.eco-tool-tile:hover:not(.active) {
    color: var(--toc-primary);
    border-color: rgba(var(--brand-primary-dark-rgb), 0.42);
    background: var(--bg-primary);
    transform: translateY(-2px);
    box-shadow: 0 6px 14px rgba(var(--brand-primary-rgb), 0.15);
}

.eco-tool-tile:hover:not(.active) svg {
    transform: translateY(-1px) scale(1.06);
}

.eco-tool-tile:active:not(.active) {
    transform: scale(0.96);
}

.eco-tool-tile.active {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    border-color: transparent;
    font-weight: 600;
    box-shadow:
        0 5px 14px rgba(var(--brand-primary-dark-rgb), 0.34),
        inset 0 1px 0 rgba(255, 255, 255, 0.25);
}

/* ===== 一体式输入条（joined bar）===== */
.join-bar {
    display: flex;
    align-items: stretch;
    min-height: 34px;
    background: rgba(255, 255, 255, 0.82);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.22);
    border-radius: 11px;
    overflow: hidden;
    transition:
        border-color var(--toc-transition-slow),
        box-shadow var(--toc-transition-slow),
        background var(--toc-transition-slow);
}

.join-bar:focus-within {
    border-color: var(--toc-primary-light);
    background: rgba(255, 255, 255, 0.95);
    box-shadow: 0 0 0 3px var(--toc-primary-bg-hover);
}

.join-field {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    padding: 8px 10px;
    font-size: var(--toc-font-sm);
    color: var(--toc-text-primary);
    outline: none;
}

.grow-2 {
    flex: 2;
}

.join-field::placeholder {
    color: var(--toc-text-light);
}

.join-sep {
    flex-shrink: 0;
    width: 1px;
    margin: 7px 0;
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.join-lead {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    padding-left: 11px;
    color: var(--toc-text-light);

    transition: color var(--toc-transition-normal);
}

.join-bar:focus-within .join-lead {
    color: var(--toc-primary);
}

.join-select {
    flex: 0 0 auto;
    width: auto;
    min-width: 78px;
}

.join-select :deep(.themed-select-trigger) {
    height: 100%;
    min-height: 28px;
    border: 0;
    border-radius: 0;
    background: transparent;
    padding: 0 4px 0 8px;
    gap: 4px;
    font-size: 11px;
    color: var(--toc-text-secondary);
}

/* 条内渐变主操作段 */
.join-go {
    flex-shrink: 0;
    border: none;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    font-size: var(--toc-font-sm);
    font-weight: 600;
    padding: 0 13px;
    cursor: pointer;
    white-space: nowrap;
    transition:
        filter var(--toc-transition-fast),
        opacity var(--toc-transition-fast);
}

.join-go:hover:not(:disabled) {
    filter: brightness(1.06);
}

.join-go:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

/* 逆地理编码按钮：软着色实底 */
.eco-btn-reverse {
    width: 100%;
    padding: 9px;
    background: var(--toc-primary-bg);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.35);
    border-radius: 11px;
    color: var(--toc-primary);
    font-size: var(--toc-font-md);
    font-weight: 600;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    transition:
        background var(--toc-transition-normal),
        box-shadow var(--toc-transition-normal),
        transform var(--toc-transition-normal);
}

.eco-btn-reverse:hover {
    background: var(--toc-primary-bg-hover);
    box-shadow: 0 4px 12px rgba(var(--brand-primary-rgb), 0.18);
    transform: translateY(-1px);
}

.eco-btn-reverse:active {
    transform: scale(0.96);
}

/* 错误提示条 */
.eco-error-msg {
    margin-top: 8px;
    font-size: 11px;
    line-height: 16px;
    color: var(--toc-danger);
    background: rgba(184, 61, 61, 0.07);
    border: 1px solid rgba(184, 61, 61, 0.22);
    border-radius: 9px;
    padding: 6px 10px;
}

/* 提示框：无框化，仅一层极浅底色聚拢 */
.eco-hint-box {
    background: rgba(var(--brand-primary-rgb), 0.05);
    border-radius: 10px;
    padding: 9px 12px;
}

.hint-item {
    font-size: 11px;
    color: var(--toc-hint-text);
    line-height: 22px;
    display: flex;
    align-items: center;
    gap: 6px;
}

.hint-item span {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    background: var(--bg-primary);
    color: var(--toc-text-secondary);
    border: 1px solid rgba(var(--brand-primary-rgb), 0.28);
    border-bottom-width: 2px;
    padding: 0 6px;
    border-radius: 6px;
    font-weight: 600;
    font-size: 10px;
    line-height: 16px;
    box-shadow: 0 1px 0 rgba(var(--brand-primary-rgb), 0.08);
}

.mt-8 {
    margin-top: 8px;
}

.mt-12 {
    margin-top: 12px;
}

.toolbox-panel {
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px;
    background: var(--toc-toolbox-bg);
    color: var(--toc-toolbox-text);
}

.header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--toc-header-border);
    /* padding-bottom: 8px; */
}

.title {
    font-size: 20px;
    font-weight: 700;
    color: var(--toc-title);
    letter-spacing: 0.2px;
}

.subtitle {
    font-size: 12px;
    color: var(--toc-subtitle);
}

.tabs {
    --tab-pad: 3px;
    --tab-gap: 2px;
    position: relative;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--tab-gap);
    padding: var(--tab-pad);
    border-radius: 999px;
    border: 1px solid rgba(121, 174, 141, 0.28);
    background: rgba(235, 246, 240, 0.58);
    backdrop-filter: blur(10px);
}

/* 滑动指示胶囊：随激活 tab 平滑移动 */
.tabs::before {
    content: '';
    position: absolute;
    top: var(--tab-pad);
    bottom: var(--tab-pad);
    width: calc((100% - var(--tab-pad) * 2 - var(--tab-gap) * 3) / 4);
    left: calc(var(--tab-pad) + var(--active-index, 0) * ((100% - var(--tab-pad) * 2 - var(--tab-gap) * 3) / 4 + var(--tab-gap)));
    border-radius: 999px;
    background: var(--toc-tab-active-bg);
    box-shadow:
        0 4px 12px rgba(36, 125, 72, 0.32),
        inset 0 1px 0 rgba(255, 255, 255, 0.28);

    transition: left 0.32s cubic-bezier(0.34, 1.2, 0.44, 1);
}

.tab {
    position: relative;
    z-index: var(--z-local-content);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    border: none;
    background: transparent;
    border-radius: 999px;
    padding: 7px 2px;
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    color: var(--toc-tab-text);

    transition: color 0.22s ease, transform 0.15s ease;
}

.tab span {
    overflow: hidden;
    text-overflow: ellipsis;
}

.tab svg {
    flex-shrink: 0;
    opacity: 0.72;
    transition:
        opacity 0.22s ease,
        transform 0.22s ease;
}

.tab:hover:not(.active) {
    color: var(--toc-tab-active-border);
}

.tab:hover:not(.active) svg {
    opacity: 1;
    transform: translateY(-1px);
}

.tab:active:not(.active) {
    transform: scale(0.95);
}

.tab.active {
    color: var(--text-on-brand);
    font-weight: 600;
}

.tab.active svg {
    opacity: 1;
    transform: scale(1.08);
}

.panel-scroll {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-right: 3px;
}

/* 触屏档：可点击目标 ≥40px（Force_command §3 移动端基线，判据为 pointer 能力而非宽度） */
@media (pointer: coarse) {
    .join-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 13px;
    }
}

.row-label {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
}

.layer-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.layer-item {
    border-bottom: 1px solid var(--toc-border-light);
    padding: 8px 4px;
    background: transparent;
    cursor: pointer;

    transition: background-color 0.15s ease;
}

.layer-item:hover {
    background: var(--toc-primary-bg);
}

.layer-main {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 8px;
}

.layer-title-wrap {
    min-width: 0;
    flex: 1;
}

.name {
    display: inline-block;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.feature-badge {
    flex-shrink: 0;
    font-size: 10px;
    color: var(--toc-text-secondary);
    border: 1px solid var(--toc-badge-border);
    background: var(--toc-badge-bg-hover);
    border-radius: 999px;
    padding: 1px 7px;
    line-height: 1.5;
}

.layer-actions {
    margin-left: auto;
}

.icon-row {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.action-icon-btn {
    position: relative;
    border: 1px solid var(--toc-border-medium);
    background: var(--toc-bg-white);
    color: var(--toc-text-dark);
    border-radius: 7px;
    width: 28px;
    height: 28px;
    padding: 0;
    font-size: 13px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
}

.action-icon-btn:hover {
    background: var(--toc-primary-bg);
    border-color: var(--toc-border-active);
    color: var(--toc-primary);
}

.action-icon-btn.danger {
    border-color: var(--toc-upload-error-border);
    background: var(--toc-upload-error-bg);
    color: var(--toc-danger);
}

.action-icon-btn.danger:hover {
    border-color: var(--toc-danger);
    background: var(--toc-danger-bg);
    color: var(--toc-danger-hover);
}

.action-icon-btn[data-tip]:hover::after {
    content: attr(data-tip);
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    font-size: 10px;
    color: #fff;
    background: rgba(35, 49, 42, 0.92);
    padding: 3px 6px;
    border-radius: 6px;
    white-space: nowrap;
    pointer-events: none;
    z-index: var(--z-local-sticky);
}

.draw-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
}

.actions-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 20px;
}

.coord-input-panel {
    margin-top: 12px;
    border: 1px solid var(--toc-border-light);
    border-radius: 8px;
    padding: 10px;
    background: var(--toc-bg-card);
}

.coord-input-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
}

.coord-input-field {
    width: 100%;
    border: 1px solid var(--toc-border-active);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12px;
    color: var(--toc-text-dark);
    background: var(--toc-bg-input);
    box-sizing: border-box;
}

.coord-input-field:focus {
    outline: none;
    border-color: var(--toc-primary-light);
    box-shadow: 0 0 0 2px var(--toc-primary-bg-hover);
}

.coord-divider {
    height: 1px;
    margin: 10px 0;
    background: var(--toc-border-light);
}

.coord-crs-row {
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
}

.coord-crs-label {
    font-size: 12px;
    color: var(--toc-text-secondary);
    white-space: nowrap;
}

.coord-crs-select {
    flex: 1;
    border: 1px solid var(--toc-border-active);
    border-radius: 8px;
    padding: 6px 8px;
    background: var(--toc-bg-input);
    color: var(--toc-text-dark);
}

.coord-input-actions {
    margin-top: 10px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
}

.coord-input-actions.single-action {
    grid-template-columns: 1fr;
}

.geocode-tool-panel {
    margin-top: 10px;
}

.geocode-subtitle {
    font-size: 12px;
    font-weight: 600;
    color: var(--toc-text-dark);
    margin-bottom: 6px;
}

.geocode-tip {
    margin-top: 8px;
    font-size: 11px;
    line-height: 1.45;
    color: var(--toc-text-secondary);
}

.coord-input-error {
    margin-top: 8px;
    color: var(--toc-danger);
    font-size: 12px;
    line-height: 1.4;
    word-break: break-word;
}

.template-row,
.field-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
}

.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
}

.field select,
.field input[type='range'],
.field input[type='color'] {
    width: 100%;
}

.upload-btns {
    display: inline-flex;
    gap: 6px;
}

.toc-icon-btn {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;

    transition: background 0.15s, border-radius 0.15s, color 0.15s, height 0.15s, width 0.15s;
}

.toc-icon-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.toc-icon-btn:active {
    transform: scale(0.96);
}

.ghost-btn,
.small-btn,
.template {
    border: 1px solid var(--toc-border-medium);
    background: var(--toc-bg-white);
    color: var(--toc-text-dark);
    border-radius: 8px;
    padding: 6px 8px;
    font-size: 12px;
    cursor: pointer;
}

.draw-tool-btn {
    min-height: 34px;
    border: 1px solid var(--toc-border-active);
    background: var(--toc-bg-white);
    color: var(--toc-text-dark);
    border-radius: 8px;
    padding: 6px 8px;
    font-size: 12px;
    cursor: pointer;

    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, font-weight 0.15s ease;
}

.draw-tool-btn:hover {
    background: var(--toc-primary-bg);
}

.draw-tool-btn.active {
    border-color: var(--toc-primary-light);
    background: var(--toc-primary-light);
    color: var(--text-on-brand);
    font-weight: 600;
}

.draw-op-btn {
    border: 1px solid transparent;
    border-radius: 8px;
    min-height: 34px;
    background: var(--toc-bg-white);
    padding: 6px 8px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
}

.draw-op-primary {
    border-color: var(--toc-border-active);
    background: var(--toc-primary-bg);
    color: var(--toc-primary);
}

.btn-accent {
    border-color: var(--toc-border-active);
    background: var(--toc-primary-bg);
    color: var(--toc-primary-dark);
}

.draw-op-warning {
    border-color: var(--toc-btn-warning);
    background: var(--toc-upload-drag-bg);
    color: var(--toc-btn-warning-hover);
}

.btn-danger {
    border-color: var(--toc-upload-error-border);
    background: var(--toc-upload-error-bg);
    color: var(--toc-danger);
}

.ghost-btn:hover,
.small-btn:hover,
.template:hover {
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

.style-scroll {
    padding-top: 2px;
}

.hint {
    font-size: 12px;
    color: var(--toc-text-secondary);
    line-height: 1.9;
    padding: 2px 2px 0;
}

.draw-hint {
    border: none;
    background: transparent;
}

.empty {
    color: var(--toc-text-muted);
    font-size: 12px;
}

@media (max-width: 768px) {
    .toolbox-panel {
        padding: 10px;
    }

    .draw-grid {
        grid-template-columns: 1fr 1fr;
    }

    .actions-row,
    .coord-input-actions {
        grid-template-columns: 1fr;
    }

    .name {
        max-width: 120px;
    }

    .feature-badge {
        padding: 1px 6px;
    }

    .action-icon-btn {
        width: 28px;
        height: 28px;
        font-size: 13px;
    }

    .mini-icon-btn,
    .toc-icon-btn {
        width: 30px;
        height: 30px;
    }
}

@media (pointer: coarse) {

    .join-bar,
    .eco-btn-reverse {
        min-height: 40px;
    }

    .mini-icon-btn,
    .toc-icon-btn {
        width: 40px;
        height: 40px;
    }
}
</style>
