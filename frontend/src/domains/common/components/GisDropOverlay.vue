<!--
/**
 * GisDropOverlay - 双引擎统一拖拽投放覆盖层（HUD Sci-Fi 风格）
 *
 * 用于二维地图 / 三维场景接收文件拖拽与 TOC 图层跨引擎拖拽时的全屏提示。
 * 由调用方控制 v-if 显隐，并通过 title/tag/hint 传入当前拖拽语义文案。
 */
-->
<template>
    <div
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
                <Upload
                    class="gis-upload-overlay-icon"
                    :size="30"
                    :stroke-width="1.8"
                    aria-hidden="true"
                />
            </div>

            <!-- HUD 切角文字卡片容器 -->
            <div class="hud-text-container">
                <div class="loading-title">
                    <span class="glitch">{{ title }}</span>
                </div>
                <div class="loading-subtitle">
                    <span class="hud-tag">{{ tag }}</span>
                    <span>{{ hint }}</span>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./GisDropOverlay.ts"></script>

<style scoped>
.gis-upload-overlay {
    position: absolute;
    inset: 0;
    z-index: var(--z-modal, 1000);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;

    /* 匹配 Loading 组件的径向渐变背景 */
    background: radial-gradient(
        circle at center,
        rgba(10, 20, 15, 0.75) 0%,
        rgba(10, 20, 15, 0.5) 40%,
        transparent 85%
    );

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
    background: conic-gradient(
        from 0deg,
        transparent 70%,
        rgba(var(--brand-accent-light-rgb, 52, 211, 153), 0.5) 100%
    );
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
    clip-path: polygon(
        10px 0,
        100% 0,
        100% calc(100% - 10px),
        calc(100% - 10px) 100%,
        0 100%,
        0 10px
    );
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

@media (prefers-reduced-motion: reduce) {
    .ring-outer,
    .ring-middle,
    .radar-sweep,
    .core-glow,
    .gis-upload-overlay-icon,
    .hud-text-container::before {
        animation: none;
    }
}
</style>
