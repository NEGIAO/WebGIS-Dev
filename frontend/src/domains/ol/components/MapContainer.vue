<template>
    <div
        id="map-container"
        ref="mapContainerRef"
        class="map-container"
        :class="{
            'compass-placement-mode':
                compassStore.enabled &&
                compassStore.mode === 'vector' &&
                compassStore.placementMode,
            'reverse-geocode-pick-mode': isReverseGeocodePickMode,
            'gis-upload-dragging': isMapUploadDragging,
        }"
        @dragenter.prevent="handleMapUploadDragEnter"
        @dragover.prevent="handleMapUploadDragOver"
        @dragleave.prevent="handleMapUploadDragLeave"
        @drop.prevent="handleMapUploadDrop"
    >
        <div
            id="map"
            ref="mapRef"
        ></div>
        <!-- 2D map GIS drag-and-drop import overlay -->
        <div
            v-if="isMapUploadDragging"
            class="gis-upload-overlay"
            aria-hidden="true"
        >
            <div class="gis-upload-shell">
                <!-- 科幻 HUD 交互圈/图标区 -->
                <div class="hud-loader">
                    <svg
                        class="sci-fi-ring"
                        viewBox="0 0 100 100"
                    >
                        <circle
                            class="ring-outer"
                            cx="50"
                            cy="50"
                            r="45"
                        ></circle>
                        <circle
                            class="ring-middle"
                            cx="50"
                            cy="50"
                            r="36"
                        ></circle>
                    </svg>

                    <!-- 雷达扫光与核心发光 -->
                    <div class="radar-sweep"></div>
                    <div class="core-glow"></div>

                    <!-- 上传箭头 Icon -->
                    <svg
                        class="gis-upload-overlay-icon"
                        viewBox="0 0 24 24"
                        width="30"
                        height="30"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    >
                        <path d="M12 16V4"></path>
                        <path d="m7 9 5-5 5 5"></path>
                        <path d="M20 16.5a3.5 3.5 0 0 1-3.5 3.5h-9A3.5 3.5 0 0 1 4 16.5"></path>
                    </svg>
                </div>

                <!-- HUD 切角文字卡片容器 -->
                <div class="hud-text-container">
                    <div class="loading-title">
                        <span class="glitch">{{ t('layer.dropToMap') }}</span>
                    </div>
                    <div class="loading-subtitle">
                        <span class="hud-tag">FORMATS</span>
                        <span>{{ t('layer.dataFormats') }}</span>
                    </div>
                </div>
            </div>
        </div>
        <!-- Map Swipe Controller -->
        <MapSwipeController
            v-if="layerStore.swipeConfig.enabled"
            :swipe-position="layerStore.swipeConfig.position"
            :swipe-mode="layerStore.swipeConfig.mode"
            :is-active="layerStore.swipeConfig.enabled"
            :container-rect="mapContainerRect"
            @update:swipe-position="handleSwipePositionUpdate"
            @update:swipe-mode="handleSwipeModeUpdate"
            @close="handleSwipeClose"
        />

        <LayerControlPanel
            :map-instance="mapInstance"
            :layer-list="layerList"
            :selected-layer="selectedLayer"
            :custom-map-url="customMapUrl"
            :custom-map-style-url="customMapStyleUrl"
            :active-graticule="showDynamicSplitLines"
            :active-tile-grid="showTileGridOverlay"
            :basemap-circuit-open="basemapCircuitOpen"
            :tianditu-tk="tiandituTk"
            :is-domestic="isDomestic"
            @change-layer="handleLayerChange"
            @update-order="handleLayerOrderUpdate"
            @toggle-graticule="handleToggleGraticule"
            @toggle-tile-grid="handleToggleTileGrid"
            @search-jump="handleSearchJump"
            @reset-basemap-chain="handleResetBasemapChain"
            @layer-context-action="handleLayerContextAction"
        />

        <div
            v-if="compassStore.hudVisible"
            class="compass-hud-wrapper"
            :style="{
                opacity: compassStore.opacity,
                ...compassBgVars(compassStore.bgColor),
            }"
        >
            <FengShuiCompassSvg
                :key="compassStore.renderCacheToken"
                :config="compassStore.hudRenderConfig"
            />
        </div>

        <!-- 风水宫位解释面板 -->
        <PalaceExplanationPanel
            v-if="selectedPalace"
            :selected-palace="selectedPalace"
            :theme-config="compassStore.config"
            @close="handleCloseExplanation"
        />

        <!-- 底部控制栏 -->
        <MapControlsBar
            :coordinate="currentCoordinate"
            :current-zoom="currentZoom"
            @reset-view="resetView"
            @locate-me="zoomToUser"
            @jump-to="handleJumpToCoordinates"
        />
    </div>
</template>

<script lang="ts" src="./MapContainer.ts"></script>

<style scoped>
.map-container {
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
    background: #f0f2f5;
}

#map {
    width: 100%;
    height: 100%;
}

/* ==========================================================================
   GIS Map Drag-and-Drop Overlay - HUD Sci-Fi Theme
   ========================================================================== */

.gis-upload-overlay {
    position: absolute;
    inset: 0;
    z-index: var(--z-modal, 1000);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;

    /* 匹配 Loading 组件的径向渐变背景 */
    background: radial-gradient(circle at center,
            rgba(10, 20, 15, 0.75) 0%,
            rgba(10, 20, 15, 0.5) 40%,
            transparent 85%);

    /* 科技感觉的虚线边框 */
    border: 1.5px dashed rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.5);
    box-shadow: inset 0 0 60px rgba(var(--brand-accent-light-rgb, 16, 185, 129), 0.12);

    /* 引入渐显与放大的过渡效果 */
    animation: overlay-fade-in 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
}

.gis-upload-shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 15px 35px rgba(0, 0, 0, 0.6));
}

/* --- HUD Loader / Icon 容器 --- */
.hud-loader {
    position: relative;
    width: 96px;
    height: 96px;
    margin-bottom: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 0 15px rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.4));
}

/* SVG 科技圆环 */
.sci-fi-ring {
    width: 100%;
    height: 100%;
    position: absolute;
    top: 0;
    left: 0;
    overflow: visible;
}

.ring-outer {
    fill: none;
    stroke: rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.4);
    stroke-width: 1.5;
    stroke-dasharray: 4 4 12 4;
    transform-origin: center;
    animation: rotate-clockwise 15s linear infinite;
}

.ring-middle {
    fill: none;
    stroke: var(--brand-accent-light, #34d399);
    stroke-width: 2;
    stroke-dasharray: 40 20 60 20;
    transform-origin: center;
    animation: rotate-counter-clockwise 4s cubic-bezier(0.68, -0.15, 0.265, 1.15) infinite;
    filter: drop-shadow(0 0 8px var(--brand-accent-light, #34d399));
}

/* 雷达扫光与核心光晕 */
.radar-sweep {
    position: absolute;
    width: 76px;
    height: 76px;
    border-radius: 50%;
    background: conic-gradient(from 0deg, transparent 70%, rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.5) 100%);
    animation: rotate-clockwise 1.8s linear infinite;
    mask-image: radial-gradient(circle, transparent 40%, black 100%);
    -webkit-mask-image: radial-gradient(circle, transparent 40%, black 100%);
}

.core-glow {
    position: absolute;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--brand-accent-light, #34d399);
    filter: blur(10px);
    animation: core-pulse 2s ease-in-out infinite;
}

/* 居中的 Icon */
.gis-upload-overlay-icon {
    position: relative;
    z-index: var(--z-local-raised);
    color: var(--brand-accent-light, #34d399);
    filter: drop-shadow(0 0 6px var(--brand-accent-light, #34d399));
    animation: icon-float 2s ease-in-out infinite alternate;
}

/* --- HUD 切角卡片容器 --- */
.hud-text-container {
    display: flex;
    flex-direction: column;
    align-items: center;
    background: rgba(14, 28, 20, 0.75);
    padding: 16px 32px;
    border-radius: 4px;
    border-left: 2px solid var(--brand-accent-light, #34d399);
    border-right: 2px solid rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.3);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    box-shadow:
        0 8px 32px rgba(0, 0, 0, 0.5),
        inset 0 0 15px rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.15);
    position: relative;
    overflow: hidden;
    clip-path: polygon(10px 0,
            100% 0,
            100% calc(100% - 10px),
            calc(100% - 10px) 100%,
            0 100%,
            0 10px);
}

/* 顶部扫光线动画 */
.hud-text-container::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 1px;
    background: linear-gradient(90deg, transparent, var(--brand-accent-light, #34d399), transparent);
    animation: scan-line 2s linear infinite;
}

.loading-title {
    color: #ffffff;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 2px;
    text-transform: uppercase;
    text-shadow: 0 0 10px rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.8);
    position: relative;
}

.loading-subtitle {
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    color: #a0ddb6;
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    letter-spacing: 1px;
    opacity: 0.9;
}

.hud-tag {
    font-size: 10px;
    padding: 1px 4px;
    background: rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.2);
    border: 1px solid rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.4);
    color: var(--brand-accent-light, #34d399);
    border-radius: 2px;
}

/* --- 底图互动变暗 --- */
.map-container.gis-upload-dragging #map {
    filter: brightness(0.6) saturate(0.8);

    transition: filter 0.3s ease;
}

/* --- Keyframes 关键帧 --- */

@keyframes rotate-clockwise {
    0% {
        transform: rotate(0deg);
    }

    100% {
        transform: rotate(360deg);
    }
}

@keyframes rotate-counter-clockwise {
    0% {
        transform: rotate(360deg);
    }

    100% {
        transform: rotate(0deg);
    }
}

@keyframes core-pulse {

    0%,
    100% {
        opacity: 0.4;
        transform: scale(0.8);
    }

    50% {
        opacity: 0.8;
        transform: scale(1.4);
    }
}

@keyframes scan-line {
    0% {
        transform: translateX(-100%);
    }

    100% {
        transform: translateX(100%);
    }
}

@keyframes icon-float {
    from {
        transform: translateY(0);
    }

    to {
        transform: translateY(-4px);
    }
}

@keyframes overlay-fade-in {
    from {
        opacity: 0;
        transform: scale(0.95);
    }

    to {
        opacity: 1;
        transform: scale(1);
    }
}

.compass-hud-wrapper {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    z-index: calc(var(--z-popover) + 10);
    pointer-events: none;
    display: grid;
    place-items: center;
    width: max-content;
    height: max-content;
    padding: clamp(6px, 1.2vw, 12px);
    border-radius: 999px;
    /* 渐变背景由 --compass-bg 变量驱动，fallback 为黑色 */
    background:
        radial-gradient(circle at 50% 50%,
            var(--compass-bg-g1, rgba(0, 0, 0, 0.45)),
            var(--compass-bg-g2, rgba(0, 0, 0, 0.25)) 30%,
            var(--compass-bg-g3, rgba(0, 0, 0, 0.10)) 60%,
            transparent 100%);
    filter: drop-shadow(0 14px 30px rgba(0, 0, 0, 0.26));
    overflow: visible;
    will-change: transform;
}

.compass-hud-wrapper :deep(.feng-shui-compass-svg),
.compass-hud-wrapper :deep(.feng-shui-compass-svg svg) {
    display: block;
    flex: 0 0 auto;
    overflow: visible;
}

.map-container.compass-placement-mode :deep(#map),
.map-container.compass-placement-mode #map {
    cursor: crosshair;
}

.map-container.reverse-geocode-pick-mode :deep(#map),
.map-container.reverse-geocode-pick-mode #map {
    cursor: crosshair;
}

/* OpenLayers Tooltips Override */
:deep(.ol-tooltip) {
    position: relative;
    background: rgba(0, 0, 0, 0.6);
    border-radius: 4px;
    color: white;
    padding: 4px 8px;
    font-size: 12px;
    white-space: nowrap;
    pointer-events: none;
}

:deep(.ol-tooltip-measure) {
    opacity: 1;
    font-weight: bold;
}

:deep(.ol-tooltip-static) {
    background-color: #ffcc33;
    color: black;
    border: 1px solid white;
}

/* 鹰眼视图样式 —— 浅色玻璃，与比例尺 / MapControlsBar 主题一致 */
:deep(.ol-custom-overviewmap) {
    position: absolute;
    left: 8px;
    top: 8px;
    right: auto;
    bottom: auto;
}

:deep(.ol-custom-overviewmap:not(.ol-collapsed)) {
    border: 1px solid rgba(var(--brand-primary-rgb, 76, 175, 80), 0.28);
    border-radius: 6px;
    /* 与比例尺同款：浅白绿玻璃 */
    background:
        linear-gradient(
            145deg,
            rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.16) 0%,
            rgba(var(--brand-primary-rgb, 76, 175, 80), 0.05) 30%,
            rgba(255, 255, 255, 0.9) 100%
        );
    backdrop-filter: blur(12px) saturate(160%);
    -webkit-backdrop-filter: blur(12px) saturate(160%);
    box-shadow:
        0 8px 24px rgba(0, 0, 0, 0.12),
        inset 0 1px 0 rgba(255, 255, 255, 0.55);
    padding: 1.5px;
    overflow: hidden;
    clip-path: polygon(
        8px 0,
        100% 0,
        100% calc(100% - 8px),
        calc(100% - 8px) 100%,
        0 100%,
        0 8px
    );
}

:deep(.ol-custom-overviewmap.ol-collapsed) {
    border: 1px solid rgba(var(--brand-primary-rgb, 76, 175, 80), 0.22);
    border-radius: 6px;
    background:
        linear-gradient(
            165deg,
            rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.16) 0%,
            rgba(var(--brand-primary-rgb, 76, 175, 80), 0.05) 30%,
            rgba(255, 255, 255, 0.9) 100%
        );
    backdrop-filter: blur(12px) saturate(160%);
    -webkit-backdrop-filter: blur(12px) saturate(160%);
    box-shadow:
        0 4px 12px rgba(0, 0, 0, 0.1),
        inset 0 1px 0 rgba(255, 255, 255, 0.55);
}

:deep(.ol-custom-overviewmap .ol-overviewmap-map) {
    border: none;
    border-radius: 4px;
    width: 200px;
    height: 200px;
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.06);
}

:deep(.ol-custom-overviewmap .ol-overviewmap-box) {
    border: 2px solid var(--brand-accent, #57b861);
    border-radius: 2px;
    background: rgba(var(--brand-accent-rgb, 87, 184, 97), 0.18);
}

/* 折叠/展开按钮 « / » —— 内容居中；浅白绿底，与比例尺/主题一致 */
:deep(.ol-custom-overviewmap button) {
    display: flex;
    align-items: center;
    justify-content: center;
    background:
        linear-gradient(
            rgba(255, 255, 255, 0.9) 100%
        );
    color: var(--brand-accent-dark, #0a6815);
    font-family: var(--font-mono, 'SF Mono', 'JetBrains Mono', Consolas, monospace);
    font-size: 14px;
    font-weight: 700;
    line-height: 1;
    text-align: center;
    border: 1px solid rgba(var(--brand-primary-rgb, 76, 175, 80), 0.32);
    border-radius: 4px;
    cursor: pointer;
    padding: 4px 8px;
    box-shadow:
        0 2px 8px rgba(0, 0, 0, 0.08),
        inset 0 1px 0 rgba(255, 255, 255, 0.55);
    transition:
        background 0.2s cubic-bezier(0.16, 1, 0.3, 1),
        border-color 0.2s cubic-bezier(0.16, 1, 0.3, 1),
        color 0.2s cubic-bezier(0.16, 1, 0.3, 1),
        box-shadow 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

:deep(.ol-custom-overviewmap button > span) {
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    margin: 0;
    padding: 0;
}

:deep(.ol-custom-overviewmap button:hover) {
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.34) 0%,
            rgba(var(--brand-primary-rgb, 76, 175, 80), 0.1) 55%,
            rgba(255, 255, 255, 0.94) 100%
        );
    border-color: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.55);
    color: var(--brand-accent-dark, #0a6815);
    box-shadow:
        0 4px 12px rgba(0, 0, 0, 0.12),
        inset 0 1px 0 rgba(255, 255, 255, 0.6);
}

:deep(.ol-custom-overviewmap button:active) {
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb, 76, 175, 80), 0.22) 0%,
            rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.08) 50%,
            rgba(255, 255, 255, 0.9) 100%
        );
}
/* ==========================================================================
   高端 WebGIS HUD 赛博科技风格比例尺
   运行时 DOM：bar:true → .ol-scale-bar / .ol-scale-bar-inner
               bar:false → .ol-scale-line / .ol-scale-line-inner
   色彩一律走 --brand-accent-light(-rgb)，适配绿/蓝主题
   ========================================================================== */

:deep(.ol-scale-bar),
:deep(.ol-scale-line) {
    /* 左右边距一致；线段在面板内左对齐，右端标注靠 OL 的 left:barWidth 动态跟随 */
    bottom: 8px;
    left: 8px;
    position: absolute;
    z-index: var(--z-float, 100);
    box-sizing: border-box;
    /* 上：比例文字行 + 刻度行；右侧加宽，避免右端标注被 clip-path/面板边裁掉 */
    padding: 24px 28px 10px 14px;
    pointer-events: none;
    overflow: visible;
    margin: 0;

    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.12) 0%,
            rgba(var(--brand-primary-rgb, 76, 175, 80), 0.04) 48%,
            transparent 100%
        ),
        rgba(255, 255, 255, 0.88);
    backdrop-filter: blur(12px) saturate(160%);
    -webkit-backdrop-filter: blur(12px) saturate(160%);
    border: 1px solid rgba(var(--brand-primary-rgb, 76, 175, 80), 0.28);
    border-radius: 6px;
    box-shadow:
        0 8px 24px rgba(0, 0, 0, 0.12),
        inset 0 1px 0 rgba(255, 255, 255, 0.65),
        inset 0 0 12px rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.06);
    /* 与上传 HUD 同语言的切角 */
    clip-path: polygon(
        10px 0,
        100% 0,
        100% calc(100% - 10px),
        calc(100% - 10px) 100%,
        0 100%,
        0 10px
    );
    transition:
        border-color 0.2s cubic-bezier(0.16, 1, 0.3, 1),
        box-shadow 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

/* 顶部品牌高光线 */
:deep(.ol-scale-bar)::before,
:deep(.ol-scale-line)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 12%;
    right: 12%;
    height: 1px;
    pointer-events: none;
    background: linear-gradient(
        90deg,
        transparent,
        var(--brand-accent, #57b861),
        transparent
    );
    opacity: 0.75;
    box-shadow: 0 0 6px rgba(var(--brand-accent-rgb, 87, 184, 97), 0.35);
}

/* 左上 HUD 角标 */
:deep(.ol-scale-bar)::after,
:deep(.ol-scale-line)::after {
    content: '';
    position: absolute;
    top: 8px;
    left: 8px;
    width: 6px;
    height: 6px;
    border-left: 1px solid rgba(var(--brand-accent-rgb, 87, 184, 97), 0.7);
    border-top: 1px solid rgba(var(--brand-accent-rgb, 87, 184, 97), 0.7);
    pointer-events: none;
}

:deep(.ol-scale-bar:hover),
:deep(.ol-scale-line:hover) {
    border-color: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.55);
    box-shadow:
        0 10px 28px rgba(0, 0, 0, 0.16),
        0 0 0 1px rgba(var(--brand-accent-light-rgb, 91, 207, 137), 0.2),
        inset 0 1px 0 rgba(255, 255, 255, 0.7);
}

/* bar 模式：inner 作定位上下文；不要 justify-content:center，
   否则线段偏离 left:0，OL 的 left:barWidth 会算错右端标注位置 */
:deep(.ol-scale-bar-inner) {
    display: flex !important;
    position: relative;
    align-items: flex-end;
    justify-content: flex-start;
    margin: 0;
    padding: 20px 0 0;
    border: none !important;
    background: transparent !important;
}

/* line 模式兜底（bar:false） */
:deep(.ol-scale-line-inner) {
    margin: 0;
    border: none !important;
    color: var(--text-brand-dark, #2c4638) !important;
    font-family: var(--font-mono, 'SF Mono', 'JetBrains Mono', Consolas, monospace) !important;
    font-size: 13px !important;
    font-weight: 600;
    letter-spacing: 0.4px;
    text-align: center;
    text-shadow: none;
}

/* 比例文字 1 : N —— 单独一行，高于线段刻度标注
   垂直位置：改 top（越大越往下；负值更高）。不要与 .ol-scale-step-text 共用 top */
:deep(.ol-scale-bar .ol-scale-text),
:deep(.ol-scale-line .ol-scale-text),
:deep(.ol-scale-text) {
    position: absolute !important;
    top: -17px !important;
    left: 50% !important;
    right: auto !important;
    bottom: auto !important;
    width: auto !important;
    max-width: calc(100% - 16px) !important;
    margin: 0 !important;
    transform: translateX(-50%) !important;
    color: var(--brand-accent-dark, #0a6815) !important;
    font-family: var(--font-mono, 'SF Mono', 'JetBrains Mono', Consolas, monospace) !important;
    font-size: 12px !important;
    font-weight: 600 !important;
    letter-spacing: 0.8px;
    text-align: center !important;
    text-shadow: none;
    white-space: nowrap;
    z-index: var(--z-local-header);
}

/* 刻度数字：step 外包内相对线段上移；与末尾标注保持同一水平带
   水平位置完全由 OL 动态计算（margin-left / left），此处只管视觉样式 */
:deep(.ol-scale-step-text) {
    position: absolute !important;
    bottom: auto !important;
    top: -18px !important;
    color: var(--text-brand-dark, #2c4638) !important;
    font-family: var(--font-mono, 'SF Mono', 'JetBrains Mono', Consolas, monospace) !important;
    font-size: 12px !important;
    font-weight: 600 !important;
    letter-spacing: 0.5px;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-shadow: 0 0 4px rgba(255, 255, 255, 0.85);
    white-space: nowrap;
}

/* 向上细刻度针（覆盖 OL 内联 top）— 视觉样式；不在 step 内的针才强制 absolute */
:deep(.ol-scale-step-marker) {
    background-color: var(--brand-accent, #57b861) !important;
    width: 1px !important;
    min-width: 1px !important;
    height: 7px !important;
    top: -7px !important;
    float: none !important;
    z-index: var(--z-local-raised);
    box-shadow: 0 0 3px rgba(var(--brand-accent-rgb, 87, 184, 97), 0.4);
}

/* 只给「包着色段的 step 外包 div」定位上下文，不要误伤 scale-text / 末尾刻度 */
:deep(.ol-scale-bar-inner > div:has(> .ol-scale-singlebar)) {
    position: relative;
    display: flex;
    align-items: flex-end;
    line-height: 0;
    flex: 0 0 auto;
}

/* inner 直属的比例文字 / 刻度 / 首针：脱离文档流，避免把色段挤偏 */
:deep(.ol-scale-bar-inner > .ol-scale-text),
:deep(.ol-scale-bar-inner > .ol-scale-step-text),
:deep(.ol-scale-bar-inner > .ol-scale-step-marker) {
    position: absolute !important;
    flex: 0 0 auto !important;
    width: auto !important;
}

/* step 外包内的针保持 relative（OL 语义），只微调向上 */
:deep(.ol-scale-bar-inner > div:has(> .ol-scale-singlebar) > .ol-scale-step-marker) {
    position: relative !important;
    top: -7px !important;
}

/* OL 末尾刻度：inner 直属子节点，内联 left:${barWidth}px + margin-left:-stepWidth，
   随缩放动态贴在线段右端。禁止覆盖 left/margin/text-align。
   垂直对齐：step 内 top:-18px + inner padding-top(20) → 等效 top=2px */
:deep(.ol-scale-bar-inner > .ol-scale-step-text) {
    position: absolute !important;
    right: auto !important;
    top: 2px !important;
    bottom: auto !important;
    z-index: var(--z-local-sticky);
}

:deep(.ol-scale-singlebar) {
    height: 7px !important;
    border: none !important;
    border-radius: 2px;
    box-sizing: border-box !important;
    z-index: var(--z-local-content);
}

/* OL 使用 .ol-scale-singlebar-even / -odd（不是 nth-child） */
:deep(.ol-scale-singlebar-even) {
    background: var(--brand-accent, #57b861) !important;
    box-shadow:
        0 0 4px rgba(var(--brand-accent-rgb, 87, 184, 97), 0.35),
        inset 0 0 0 1px rgba(var(--brand-accent-rgb, 87, 184, 97), 0.2);
}

:deep(.ol-scale-singlebar-odd) {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.22) !important;
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb, 76, 175, 80), 0.15);
}

/* 移动端：压缩面板并抬高，避免与底部控制条争抢
   注意：选择器必须与桌面端同级或更具体，否则 !important 下桌面值会继续生效 */
@media (max-width: 768px) {
    :deep(.ol-scale-bar),
    :deep(.ol-scale-line) {
        bottom: 30px;
        left: 4px;
        padding: 16px 28px 16px 10px;
        min-width: 180px;
    }

    :deep(.ol-scale-bar-inner) {
        padding-top: 16px;
    }

    :deep(.ol-scale-bar .ol-scale-text),
    :deep(.ol-scale-line .ol-scale-text),
    :deep(.ol-scale-text) {
        font-size: 11px !important;
        top: -11px !important;
    }

    :deep(.ol-scale-step-text) {
        font-size: 11px !important;
        top: -14px !important;
    }

    /* 右端标注：与刻度同一水平线（inner padding 16 + step top -14 = 2） */
    :deep(.ol-scale-bar-inner > .ol-scale-step-text) {
        top: 2px !important;
    }

    :deep(.ol-scale-singlebar) {
        height: 6px !important;
    }

    :deep(.ol-scale-step-marker) {
        height: 6px !important;
        top: -6px !important;
    }

    :deep(.ol-scale-bar-inner > div:has(> .ol-scale-singlebar) > .ol-scale-step-marker) {
        top: -6px !important;
    }
}

@media (prefers-reduced-motion: reduce) {

    :deep(.ol-scale-bar),
    :deep(.ol-scale-line),
    :deep(.ol-scale-bar:hover),
    :deep(.ol-scale-line:hover) {
        transition: none;
    }
}
/* 移动端适配鹰眼视图 */
@media (max-width: 768px) {
    .compass-hud-wrapper {
        padding: 6px;
    }

    :deep(.ol-custom-overviewmap .ol-overviewmap-map) {
        width: 120px;
        height: 120px;
    }

    :deep(.ol-custom-overviewmap) {
        left: 5px;
        top: 5px;
    }
}
</style>
