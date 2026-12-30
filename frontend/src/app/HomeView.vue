<template>
    <div class="home-container">
        <!-- 特效光标遮罩 -->
        <MagicCursor
            v-if="isMagicMode"
            :active="isMagicMode"
            :effect-name="magicEffectData"
            @toggle-active="handleToggleMagicActive"
        />

        <!-- 顶部栏菜单栏 -->
        <div class="top-section">
            <TopBar
                :is3-d-mode="is3DMode"
                :is-weather-board-mode="isWeatherBoardMode"
                @activate-magic="handleActivateMagic"
                @toggle-3d="toggle3D"
                @open-chat="openChat"
                @open-toolbox="openToolbox"
                @open-compass="openCompassPanel"
                @open-route="openRoutePlanner"
                @open-buildings="openBuildingsPanel"
                @open-georef="openGeorefPanel"
                @toggle-weather-board="toggleWeatherBoardMode"
                @activate-feature="handleActivateFeature"
                @jump-view="handleTopBarJumpView"
                @toggle-account-center="handleToggleAccountPanel"
            />
        </div>

        <!-- 系统公告栏 -->
        <PersistentAnnouncementBar :ready="mapCoreReady" />

        <div class="content-section">
            <!-- 侧边控制栏（左）-->
            <div class="Control-panel">
                <ControlsPanel
                    :user-layers="userLayers"
                    :custom-basemap-url="sharedCustomBasemapUrl"
                    :engine="is3DMode ? 'cesium' : 'ol'"
                    :swipe-enabled="isSwipeEnabled"
                    :swipe-preferences="swipePreferences"
                    @open-tab="handleControlsOpenTab"
                    @toggle-tab="handleControlsToggleTab"
                    @open-toolbox-tab="handleControlsToggleToolboxTab"
                    @map-interaction="handleControlsMapInteraction"
                    @draw-style-change="handleControlsDrawStyleChange"
                    @draw-edit-action="handleControlsDrawEditAction"
                    @cesium-draw-action="handleCesiumDrawAction"
                    @show-analysis="handleControlsShowAnalysis"
                    @district-select="handleControlsDistrictSelect"
                    @enable-basemap-swipe="handleEnableBasemapSwipe"
                    @disable-basemap-swipe="handleDisableBasemapSwipe"
                    @spatial-analysis="handleSpatialAnalysis"
                />
            </div>

            <!-- 地图2D、3D、天气面板容器 -->
            <div
                class="map-wrapper"
                :class="{
                    'weather-mode': isWeatherBoardMode,
                    'account-fullscreen': isAccountPanelFullscreen,
                }"
            >
                <!--
                    将用户中心面板移动到 MapContainer 内部/同级，并通过 CSS 设置其位于顶部，避免被底部控件遮挡
                -->
                <FloatingAccountPanel
                    v-if="hasOpenedAccountPanel || isAccountPanelOpen"
                    v-model:open="isAccountPanelOpen"
                    class="home-account-panel"
                    :show-fab="false"
                    @fullscreen-change="handleAccountPanelFullscreenChange"
                />
                <!-- 疑似僵尸标签页真人验证模态（仅挑战激活时按需挂载，Teleport 至 body） -->
                <PresenceVerificationModal v-if="hasPresenceChallenge" />
                <!--
                  优化点：
                  1. MapContainer 使用 v-show。2D地图是核心，需优先加载且切换3D时不销毁(保持状态)。
                  2. CesiumContainer 首次按需挂载，之后隐藏保留会话。
                -->
                <Suspense>
                    <template #default>
                        <MapContainer
                            v-show="!is3DMode && !isAccountPanelFullscreen"
                            ref="mapContainerRef"
                            :url-sync-enabled="!is3DMode && !isEngineSwitching"
                            @map-core-ready="handleMapCoreReady"
                            @map-core-failed="handleMapCoreFailed"
                            @location-change="handleLocationChange"
                            @search-poi-selected="handleSearchPoiSelected"
                            @query-result="handleQueryResult"
                            @user-layers-change="handleUserLayersChange"
                            @graphics-overview="handleGraphicsOverview"
                            @upload-progress-change="handleUploadProgressChange"
                            @upload-data="handleUploadData"
                            @drop-cesium-layer="handleImportCesiumLayerTo2D"
                            @base-layers-change="handleBaseLayersChange"
                            @view-sync="handleViewSync"
                        />
                    </template>
                </Suspense>

                <transition name="query-panel-fade">
                    <div
                        v-if="
                            showQueryPanel &&
                            !is3DMode &&
                            !isAccountPanelFullscreen
                        "
                        class="eco-query-panel"
                    >
                        <!-- 头部：使用顶栏主题色 -->
                        <div class="eco-header">
                            <div class="header-content">
                                <i class="icon-leaf"><Leaf :size="16" /></i>
                                <span class="eco-title">{{ t('home.attrInfo') }}</span>
                            </div>
                            <button
                                class="eco-close"
                                @click="closeQueryPanel"
                            >
                                ×
                            </button>
                        </div>

                        <div class="eco-body">
                            <!-- 统计小标签：模仿用户面板的浅绿色调；来源标签 = 在线服务点查时展示 -->
                            <div class="eco-stats">
                                <span
                                    v-if="featureQueryMeta?.title"
                                    class="eco-tag eco-tag-source"
                                    :title="featureQueryMeta.title"
                                >{{ featureQueryMeta.title }}</span>
                                <span
                                    v-if="queryEnvelope?.sourceName"
                                    class="eco-tag"
                                    :title="queryEnvelope.sourceId"
                                >{{ queryEnvelope.sourceName }}</span>
                                <span class="eco-tag">{{ t('home.drawTag', { n: toolboxOverview.drawCount }) }}</span>
                                <span class="eco-tag">{{ t('home.uploadTag', { n: toolboxOverview.uploadCount }) }}</span>
                            </div>

                            <div class="eco-list-container">
                                <!-- V3.7.28：统一查询信封（注册源 → 分组字段） -->
                                <template v-if="queryEnvelope">
                                    <div
                                        v-for="(field, idx) in queryEnvelope.fields"
                                        :key="`${field.key}_${idx}`"
                                        class="eco-item"
                                    >
                                        <div class="eco-key">{{ field.label }}</div>
                                        <div class="eco-val">
                                            <a
                                                v-if="field.kind === 'url' && typeof field.value === 'string'"
                                                class="eco-link"
                                                :href="field.value"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                            >{{ field.value }}</a>
                                            <template v-else>{{ field.value }}</template>
                                        </div>
                                    </div>
                                </template>

                                <!-- 空状态：统一信封路径不会出现无字段面板 -->
                                <div
                                    v-if="!queryEnvelope || !queryEnvelope.fields.length"
                                    class="eco-empty"
                                >
                                    {{ t('home.noAttrData') }}
                                </div>
                            </div>
                        </div>
                    </div>
                </transition>

                <!-- 首次按需加载；切回 OL 只暂停三维视图，保留图层、TOC 与场景状态。 -->
                <div
                    v-if="isCesiumLoaded"
                    v-show="is3DMode && !isAccountPanelFullscreen"
                    class="cesium-wrapper"
                    style="position: absolute; width: 100%; height: 100%; inset: 0; z-index: var(--z-local-toolbar)"
                >
                    <component
                        :is="CesiumContainer"
                        ref="cesiumContainerRef"
                        :active="is3DMode && !isAccountPanelFullscreen"
                        :url-sync-enabled="!isEngineSwitching"
                        @ready="handleCesiumReady"
                        @load-failed="handleCesiumLoadFailed"
                        @view-sync="handleViewSync"
                        @drop-ol-layer="handleImportOlLayerTo3D"
                    />
                </div>

                <!-- 属性表：引擎无关，唯一实例（数据来自 attrStore，2D/3D 共用同一套渲染）。
                     必须留在 .map-wrapper 内：该容器是 position:relative 的定位基准，
                     面板以它为坐标系铺「地图左半屏」。若上提到 content-section，
                     x/y 会以「侧栏 + 地图」整体为基准，表现为面板压住左侧图层栏、
                     宽度取到整体的一半而与地图不对齐。 -->
                <!-- readonly 跟随引擎：3D 的 entity.properties 无回写通道，禁改值/删要素，
                     避免表格乐观改值却写不回地图的假成功 -->
                <AttributeTable
                    v-if="shouldMountAttributeTable"
                    class="home-attribute-table-host"
                    :readonly="is3DMode"
                    @focus-feature="handleAttributeTableFocusFeature"
                    @highlight-feature="handleAttributeTableHighlightFeature"
                    @cell-edit="handleAttributeTableCellEdit"
                    @delete-feature="handleAttributeTableDeleteFeature"
                />
            </div>

            <!-- 日志监控面板 -->
            <LogMonitor
                v-if="shouldMountLogMonitor"
                v-show="logMonitorVisible"
            />

            <!-- 可拖拽分割条：仅在侧边面板展开时显示 -->
            <ResizeHandle
                v-if="!isSidePanelCollapsed"
                direction="horizontal"
                :min-size="MIN_SIDE_PANEL_RATIO"
                :max-size="MAX_SIDE_PANEL_RATIO"
                :initial-ratio="DEFAULT_SIDE_PANEL_RATIO"
                class="panel-resize-handle"
                @resize="handlePanelResize"
                @resize-end="handlePanelResizeEnd"
            />

            <!-- 侧边容器栏（右）-->
            <!-- 拖拽 -->
            <div
                class="side-panel-wrapper"
                :class="{
                    collapsed: isSidePanelCollapsed,
                    'weather-mode': isWeatherBoardMode,
                    'is-dragging': isPanelDragging
                }"
                :style="!isSidePanelCollapsed ? { width: sidePanelRatio + '%' } : {}"
            >
                <!-- 使用v-if延迟加载SidePanel，避免初始化时加载大量图片资源 -->
                <SidePanel
                    v-if="shouldLoadSidePanel"
                    :location-info="locationInfo"
                    :selected-image="selectedImage"
                    :is-collapsed="isSidePanelCollapsed"
                    :revealing="isPanelRevealing"
                    :active-tab="activeSidePanelTab"
                    :route-initial-mode="routeInitialMode"
                    :toolbox-tab="toolboxTab"
                    :active-engine="is3DMode ? 'cesium' : 'ol'"
                    :active-feature="activeFeature"
                    :user-layers="userLayers"
                    :custom-basemap-url="sharedCustomBasemapUrl"
                    :base-layers="baseLayers"
                    :toolbox-overview="toolboxOverview"
                    :upload-progress="uploadProgress"
                    :latest-search-poi="latestSearchPoi"
                    :should-load-weather="shouldLoadWeatherChartPanel"
                    :get-user-location="getMapUserLocation"
                    :get-cesium-viewer="getCesiumViewerForPicker"
                    :get-cesium-namespace="getCesiumNamespaceForPicker"
                    :start-bus-point-pick="startBusPointPick"
                    :start-weather-point-pick="startWeatherPointPick"
                    :cancel-weather-point-pick="cancelWeatherPointPick"
                    :clear-weather-pick-marker="clearWeatherPickMarker"
                    :draw-route-plan="drawRoutePlan"
                    :zoom-to-route-step="zoomToRouteStep"
                    :preview-route-step="previewRouteStep"
                    :clear-route-step-preview="clearRouteStepPreview"
                    :sync-route-overlays="syncRouteOverlays"
                    @upload-data="handleUploadData"
                    @interaction="handleInteraction"
                    @toggle-layer-visibility="handleToggleLayerVisibility"
                    @change-layer-opacity="handleChangeLayerOpacity"
                    @set-layer-nodata="handleSetLayerNodata"
                    @set-layer-color-ramp="handleSetLayerColorRamp"
                    @toggle-raster-extent="handleToggleLayerExtent"
                    @export-extent-layer="handleExportLayerExtent"
                    @rename-layer="handleRenameLayer"
                    @toggle-layer-label-visibility="handleToggleLayerLabelVisibility"
                    @calc-layer-geometry="handleCalcLayerGeometry"
                    @zoom-layer="handleZoomLayer"
                    @view-layer="handleViewLayer"
                    @remove-layer="handleRemoveLayer"
                    @edit-layer="handleEditLayer"
                    @reorder-user-layers="handleReorderUserLayers"
                    @solo-layer="handleSoloLayer"
                    @apply-style-template="handleApplyStyleTemplate"
                    @update-draw-style="handleUpdateDrawStyle"
                    @update-layer-style="handleUpdateLayerStyle"
                    @update-cesium-layer-style="handleUpdateCesiumLayerStyle"
                    @highlight-attribute-feature="handleHighlightAttributeFeature"
                    @zoom-attribute-feature="handleZoomAttributeFeature"
                    @layer-selected="handleLayerSelected"
                    @draw-point-by-coordinates="handleDrawPointByCoordinates"
                    @draw-amap-aoi-from-json="handleDrawAmapAoiFromJson"
                    @toggle-layer-crs="handleToggleLayerCRS"
                    @reproject-layer="handleReprojectLayer"
                    @export-layer-data="handleExportLayerData"
                    @import-to-3d="handleImportOlLayerTo3D"
                    @import-to-2d="handleImportCesiumLayerTo2D"
                    @switch-tab="handleSwitchSidePanelTab"
                    @toolbox-tab-change="handleSwitchToolboxTab"
                    @georef-restored="handleGeorefRestored"
                    @toggle-panel="toggleSidePanel"
                    @close-chat="handleCloseChat"
                />
                <!-- 未挂载时显示轻量可点击展开手柄（点击即挂载 SidePanel，折叠态不拉取新闻与 TOCPanel） -->
                <button
                    v-else
                    type="button"
                    class="side-panel-expand-handle"
                    :title="t('shell.expandPanel')"
                    :aria-label="t('shell.expandPanel')"
                    @click="toggleSidePanel"
                >
                    <ChevronLeft :size="24" class="side-panel-expand-icon" aria-hidden="true" />
                </button>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./HomeView.ts"></script>

<style>
/* 仅 /home 路由使用的面板、TOC 与工具面板共享主题（保持与原 App.vue 一致的层叠顺序） */
@import '../assets/ui-panel-theme.css';
@import '../assets/toc-theme.css';
/* 工具面板共享骨架：依赖 theme.css / toc-theme.css 令牌，必须排在其后 */
@import '../assets/tool-panel-theme.css';
</style>

<style scoped>
/* 
   CSS 样式 
*/
.home-container {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    box-sizing: border-box;
    background: rgba(var(--brand-primary-rgb), 0.62);
    background: color-mix(in srgb, var(--brand-primary) 62%, transparent);
    overflow: hidden;
}

.top-section {
    height: 60px;
    /* Fixed height for top bar */
    flex-shrink: 0;
    width: 100%;
    background: var(--bg-secondary);
    z-index: var(--z-map-overlay);
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.content-section {
    display: flex;
    flex: 1;
    width: 100%;
    min-height: 0;
    gap: 2px;
    padding: 0px 0;
    box-sizing: border-box;
    overflow: hidden;
}

.Control-panel {
    width: 60px;
    /* Fixed width for left control panel */
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0px 0;
    background: #ffffff00;
    border-radius: 10px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}

.map-wrapper {
    flex: 1;
    background: var(--state-info-bg);
    border-radius: 10px;
    position: relative;
    isolation: isolate;
    overflow: hidden;
    display: flex;
    min-width: 0;
    /* 展示使用0边距 */
    margin: 0px;
    /* margin-right: 0px; */
    z-index: var(--z-local-content);
    /* Important for flex items to shrink */
}

/* 用户中心面板 (由 HomeView 配置覆盖位置) */
:deep(.home-account-panel) {
    position: absolute !important;
    top: 5px !important;
    left: 215px !important;
    /* 位于鹰眼(左侧, 宽200px)的右侧 */
    bottom: auto !important;
    z-index: var(--z-modal-high) !important;
    /* 高于地图和其他组件 */
    display: flex !important;
    /* 激活下行 flex-direction，并让内部 .account-panel 参与弹性收缩（V3.4.53） */
    flex-direction: column !important;
    /* 调整流向为向下展开 */
    max-height: calc(100% - 10px) !important;
    /* 以 .map-wrapper 为基准封顶（top:5px + 底部留 5px），替代组件内的 vh 计算：
       面板总高不再超出 overflow:hidden 的容器，小窗口下页脚退出按钮始终可见（V3.4.53） */
}

/* 设置向下展开的动画源点及过渡方向 */
:deep(.home-account-panel .account-panel) {
    transform-origin: top left !important;
}

:deep(.home-account-panel .account-panel-transition-enter-from),
:deep(.home-account-panel .account-panel-transition-leave-to) {
    transform: translateY(-20px) scale(0.96) !important;
}

:deep(.home-account-panel.is-fullscreen) {
    position: absolute !important;
    inset: 0 !important;
    width: 100% !important;
    height: 100% !important;
    max-height: none !important;
    /* 豁免非全屏态的 calc(100% - 10px) 上界，否则全屏会矮 10px（V3.4.53） */
    z-index: var(--z-fullscreen-panel) !important;
    /* 在 map-wrapper 内封顶 */
    gap: 0 !important;
}

:deep(.home-account-panel.is-fullscreen .account-panel) {
    position: absolute !important;
    inset: 0 !important;
    width: 100% !important;
    height: 100% !important;
    z-index: calc(var(--z-fullscreen-panel) + 1) !important;
    /* 与面板自身 20px 大容器圆角档对齐（原 12px 是第三档，与 16/20 混排） */
    border-radius: 20px !important;
    clip-path: none !important;
}

:deep(.home-account-panel.async-skeleton),
:deep(.home-account-panel.async-placeholder) {
    width: min(430px, calc(100% - 230px)) !important;
    height: auto !important;
    background: var(--panel-bg);
    border-radius: 16px !important;
    box-shadow: var(--shadow-float);
}

:deep(.home-attribute-table-host.async-skeleton),
:deep(.home-attribute-table-host.async-placeholder) {
    position: absolute;
    left: 16px;
    bottom: 16px;
    width: min(940px, calc(100% - 32px)) !important;
    height: 360px !important;
    z-index: var(--z-modal);
    background: var(--panel-bg);
    border-radius: 12px !important;
    box-shadow: var(--shadow-float);
}

@media (max-width: 768px) {
    :deep(.home-account-panel) {
        top: 8px !important;
        left: 8px !important;
        right: 8px !important;
        width: auto !important;
        max-width: none !important;
        max-height: calc(100% - 16px) !important;
        /* 移动端 top:8px，上下各留 8px 对称（V3.4.53） */
        /* Mobile follows the map area width and sits just under the top bar */
    }

    :deep(.home-account-panel.async-skeleton),
    :deep(.home-account-panel.async-placeholder) {
        width: auto !important;
    }

    /* 隐藏控制面板 */
    .Control-panel {
        display: none;
    }
}

/* 如果覆盖地图默认放大缩小控件，将其推开 */
:deep(.ol-zoom) {
    top: 100px !important;
    left: 20px !important;
}

/* 面板主体：DrawPanel 标准风格 */
.eco-query-panel {
    position: absolute;
    left: 20px;
    bottom: 20px;
    width: 300px;
    background: rgba(255, 255, 255, 0.95);
    backdrop-filter: blur(12px);
    border-radius: 12px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.15);
    overflow: hidden;
    border: 1px solid rgba(229, 236, 230, 0.6);
    z-index: var(--z-modal);
    display: flex;
    flex-direction: column;
    max-height: 400px;
}

/* 头部：DrawPanel 标准渐变顶栏 */
.eco-header {
    background: var(--brand-gradient-header);
    padding: 10px 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: white;
    flex-shrink: 0;
}

.eco-title {
    font-weight: 600;
    font-size: 13px;
    letter-spacing: 0.5px;
}

.header-content {
    display: flex;
    align-items: center;
    gap: 8px;
}

.eco-close {
    background: rgba(255, 255, 255, 0.2);
    border: none;
    color: white;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;

    transition: background 0.2s;
}

.eco-close:hover {
    background: rgba(255, 255, 255, 0.4);
}

/* 内容区：可滚动 */
.eco-body {
    padding: 12px;
    overflow-x: hidden;
    overflow-y: auto;
    flex: 1;
    min-width: 0;
}

.eco-body::-webkit-scrollbar {
    width: 4px;
}

.eco-body::-webkit-scrollbar-thumb {
    background: var(--border-brand-light);
    border-radius: 4px;
}

/* 统计标签：DrawPanel 白卡片风格 */
.eco-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 8px;
    margin-bottom: 10px;
    min-width: 0;
}

.eco-tag {
    background: white;
    color: var(--brand-accent-muted);
    padding: 4px 12px;
    border-radius: 20px;
    font-size: 11px;
    font-weight: 600;
    border: 2px solid var(--bg-brand-light);
    max-width: 100%;
    min-width: 0;
    box-sizing: border-box;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 来源标签（在线服务点查）：长标题截断 */
.eco-tag-source {
    flex: 0 1 auto;
}

/* 属性列表 */
.eco-list-container {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

/* 属性单项：DrawPanel 白卡片风格 */
.eco-item {
    padding: 8px 10px;
    border: 2px solid var(--bg-brand-light);
    border-radius: 8px;
    background: white;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;

    transition: border-color 0.2s;
}

.eco-item:hover {
    border-color: var(--brand-accent);
    background: var(--bg-hover);
}

.eco-key {
    font-size: 11px;
    color: var(--text-muted);
    text-transform: uppercase;
    font-weight: 600;
    overflow-wrap: anywhere;
}

.eco-val {
    font-size: 13px;
    color: var(--brand-accent-muted);
    font-weight: 500;
    overflow-wrap: anywhere;
    word-break: break-word;
}

.eco-link {
    color: var(--brand-accent);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
}

.eco-link:hover {
    color: var(--brand-primary);
}

/* 空状态 */
.eco-empty {
    text-align: center;
    color: var(--text-muted);
    font-size: 12px;
    padding: 20px 0;
}

/* 动画 */
.query-panel-fade-enter-active,
.query-panel-fade-leave-active {
    transition: opacity 0.3s cubic-bezier(0.4, 0, 0.2, 1), transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.query-panel-fade-enter-from,
.query-panel-fade-leave-to {
    opacity: 0;
    transform: translateY(20px) scale(0.95);
}

.side-panel-wrapper {
    width: 30%;
    flex-shrink: 0;
    background: var(--bg-secondary);
    border-radius: 10px;
    overflow: visible !important;
    position: relative;
    display: flex;
    flex-direction: column;
    transition:
        width 0.3s ease,
        height 0.3s ease,
        box-shadow 0.3s ease;
    box-shadow: var(--shadow-float);
    z-index: var(--z-local-raised);
    min-width: 200px;
}

.side-panel-wrapper:not(.is-dragging):hover {
    box-shadow: var(--shadow-float-hover);
}

.side-panel-wrapper.collapsed {
    width: 0px;
    min-width: 0;

    transition: width 0.3s ease, min-width 0.3s ease;
}

/* 拖拽过程中禁用过渡动画，避免延迟 */
.side-panel-wrapper.is-dragging {
    transition: none;
}

/* 可拖拽分割条样式 */
.panel-resize-handle {
    height: 100%;
    flex-shrink: 0;
}

/* 侧边栏未挂载时的轻量展开手柄（与 SidePanel.vue 的 .toggle-handle 几何一致，全令牌色） */
.side-panel-expand-handle {
    position: absolute;
    left: -30px;
    top: 50%;
    transform: translateY(-50%);
    width: 30px;
    height: 60px;
    padding: 0;
    border: 0;
    background: var(--bg-primary);
    color: var(--brand-accent);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    border-radius: 12px 0 0 12px;
    box-shadow:
        -1px 0 2px rgba(var(--shadow-rgb), 0.05),
        -6px 0 16px -12px rgba(var(--shadow-rgb), 0.45);
    transition: background-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease;
    z-index: var(--z-float);
}

.side-panel-expand-handle:hover {
    background: var(--brand-accent-dark);
    color: var(--text-on-brand);
    box-shadow:
        -1px 0 2px rgba(var(--shadow-rgb), 0.08),
        -8px 0 20px -12px rgba(var(--shadow-rgb), 0.55);
}

.side-panel-expand-handle:focus-visible {
    outline: 2px solid var(--brand-accent);
    outline-offset: 2px;
}

.side-panel-expand-icon {
    width: 20px;
    height: 20px;
    transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1), color 0.2s ease;
}

@media (pointer: coarse) {
    .side-panel-expand-handle {
        min-width: 40px;
        min-height: 44px;
        left: -40px;
    }
}

@keyframes sidepanel-spin {
    from {
        transform: rotate(0deg);
    }

    to {
        transform: rotate(360deg);
    }
}

/* Mobile Responsiveness */
@media (max-width: 768px) {
    .content-section {
        flex-direction: column;
        padding: 0px;
        gap: 0px;
    }

    .map-wrapper {
        flex: 1;
        /* Map takes available space */
        min-height: 50vh;
        /* Ensure map has height */
        margin: 2px;
    }

    .map-wrapper.weather-mode {
        min-height: 58vh;
    }

    .query-panel {
        width: calc(100% - 20px);
        left: 10px;
        bottom: 10px;
        max-height: 36vh;
    }

    .query-row {
        grid-template-columns: 90px 1fr;
    }

    .side-panel-wrapper {
        width: 100%;
        height: 40vh;
        /* Fixed height for bottom panel on mobile */
        flex: none;
    }

    .side-panel-wrapper.weather-mode {
        height: 32vh;
    }

    .side-panel-wrapper.collapsed {
        height: 0px;
        width: 100%;
    }

    /* 移动端未挂载时的底部展开手柄 */
    .side-panel-expand-handle {
        position: fixed;
        bottom: 0;
        left: 50%;
        top: auto;
        transform: translateX(-50%);
        width: 80px;
        height: 30px;
        min-width: 80px;
        min-height: 40px;
        border-radius: 15px 15px 0 0;
    }

    .side-panel-expand-icon {
        transform: rotate(90deg);
    }
}
</style>
