<template>
    <div class="sidebar-shell">
        <div class="sidebar-container">
            <div
                v-for="item in menuItems"
                :key="item.id"
                class="sidebar-item"
                :class="{
                    active: activeId === item.id || (item.id === 'log' && logMonitorVisible) || (item.id === 'mark' && isMarkModeActive),
                }"
                @click="handleSelect(item.id)"
            >
                <div class="icon-wrapper">
                    <component
                        :is="item.icon"
                        :size="20"
                    />
                </div>

                <span class="label">{{ item.label }}</span>
            </div>
        </div>

        <AdministrativeDivisionPanel
            v-if="districtPanelVisible"
            :visible="districtPanelVisible"
            @close="districtPanelVisible = false"
            @select="handleDistrictSelect"
        />

        <!-- 绘制子面板：3D 走 Cesium 引擎感知面板（支持类型子集不同），2D 走 OL DrawPanel -->
        <CesiumDrawMeasurePanel
            v-if="drawPanelVisible && isCesium"
            variant="draw"
            @activate="handleCesiumActivate"
            @action="handleCesiumDrawAction"
            @close="closeDrawPanel"
        />
        <DrawPanel
            v-else-if="drawPanelVisible"
            @draw-type="handleDrawType"
            @edit-action="handleDrawEditAction"
            @style-change="handleDrawStyleChange"
            @clear="handleClearDraw"
            @close="closeDrawPanel"
        />

        <!-- 测量子面板：3D 走 Cesium 引擎感知面板（测距/测面/测高距/方位角），2D 走 OL MeasurePanel -->
        <CesiumDrawMeasurePanel
            v-if="measurePanelVisible && isCesium"
            variant="measure"
            @activate="handleCesiumActivate"
            @action="handleCesiumDrawAction"
            @close="closeMeasurePanel"
        />
        <MeasurePanel
            v-else-if="measurePanelVisible"
            @measure-type="handleMeasureType"
            @clear="handleClearMeasure"
            @close="closeMeasurePanel"
        />

        <!-- 空间分析子面板 -->
        <SpatialAnalysisPanel
            v-if="spatialPanelVisible"
            :available-layers="userLayers"
            @analysis="handleSpatialAnalysis"
            @close="spatialPanelVisible = false"
        />
    </div>
</template>

<script lang="ts" src="./ControlsPanel.ts"></script>

<style scoped>
.sidebar-shell {
    position: relative;
    /* 确保 shell 占满了父级高度，或者直接给个视口高度 */
    height: 100vh;
}

/* 子面板定位：悬浮在侧边栏右侧 */
.sidebar-shell :deep(.draw-panel),
.sidebar-shell :deep(.measure-panel),
.sidebar-shell :deep(.cesium-dm-panel),
.sidebar-shell :deep(.spatial-panel) {
    position: absolute;
    left: 68px;
    top: 80px;
    z-index: calc(var(--z-panel) + 1);
}

.sidebar-container {
    /* 1. 核心尺寸：假设的顶部绿色导航栏高度是 60px，这里减去它 */
    /* 如果导航栏高度不同，请相应调整这个 60px */
    height: calc(100vh - 60px);
    position: relative;
    box-sizing: border-box;

    /* 2. 布局与滚动 */
    display: flex;
    flex-direction: column;
    align-items: center;
    flex-wrap: nowrap;
    overflow-y: auto;
    overflow-x: hidden;
    /* 防止出现横向滚动条 */

    /* 3. 间距：底部 padding 给大一点，确保最后一个按钮滚动后离边缘有距离 */
    padding-top: 15px;
    padding-bottom: 30px;
    gap: 12px;

    /* 4. 隐藏滚动条 */
    scrollbar-width: none;
    -ms-overflow-style: none;

    /* 5. 视觉样式保持 */
    background: rgba(255, 255, 255, 0.85);
    backdrop-filter: blur(10px);
    border: 1px solid rgba(229, 236, 230, 0.5);
    border-radius: 0 16px 16px 0;
    box-shadow: var(--panel-shadow);
    z-index: var(--z-panel);
}

/* Chrome/Safari 隐藏滚动条 */
.sidebar-container::-webkit-scrollbar {
    display: none;
}

.sidebar-item {
    flex-shrink: 0;
    /* 强制不被压缩 */
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 56px;
    min-height: 60px;
    /* 使用 min-height 确保高度 */
    cursor: pointer;

    transition: background 0.3s ease, box-shadow 0.3s ease, color 0.3s ease;
    border-radius: var(--panel-radius);
    color: var(--brand-accent-muted);
}

.icon-wrapper {
    margin-bottom: 4px;
}

.label {
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 1px;
}

/* 悬停效果 */
.sidebar-item:hover {
    background: rgba(var(--brand-primary-rgb), 0.15);
    color: var(--danger);
}

/* 激活状态 - 亮绿色渐变 */
.sidebar-item.active {
    background: linear-gradient(200deg, #6a9e98 0%, var(--brand-accent) 100%);
    color: var(--text-on-brand);
    box-shadow: 0 4px 15px rgba(0, 191, 165, 0.4);
}

/* 激活状态下的图标微调 */
.sidebar-item.active .icon-wrapper {
    transform: scale(1.1);
}
</style>
