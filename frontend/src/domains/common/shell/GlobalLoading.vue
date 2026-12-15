<template>
    <Teleport to="body">
        <transition name="loading-fade">
            <div
                v-if="loading"
                class="global-loading-mask"
                :class="{ 'has-imports': importActivity.activeImportTasks.value.length > 0 }"
                role="status"
                aria-live="polite"
                aria-busy="true"
            >
                <div class="loading-shell">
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
                            <polygon
                                v-if="!importActivity.activeImportTasks.value.length"
                                class="ring-inner"
                                points="50,20 76,65 24,65"
                            ></polygon>
                        </svg>
                        <div class="radar-sweep"></div>
                        <div class="core-glow"></div>
                        <Upload v-if="importActivity.activeImportTasks.value.length" class="import-upload-icon" :size="30" :stroke-width="1.8" aria-hidden="true" />
                    </div>
                    <div class="hud-text-container">
                        <div class="loading-title">
                            <span
                                class="glitch"
                                :data-text="resolvedLoadingText"
                                >{{ resolvedLoadingText }}</span
                            >
                        </div>
                        <div v-if="!importActivity.activeImportTasks.value.length" class="loading-subtitle">
                            <span>{{ loadingHint.replace(/\.+$/, '') }}</span>
                            <span class="dots">{{ '.'.repeat(dotFrame % 4) }}</span>
                        </div>
                        <div v-else class="import-loading-tasks">
                            <article v-for="task in importActivity.activeImportTasks.value" :key="task.taskId" class="import-loading-task">
                                <div class="import-loading-heading">
                                    <strong :title="task.displayName">{{ task.displayName }}</strong>
                                    <button type="button" class="import-cancel" :aria-label="`${t('common.cancel')} ${task.displayName}`" @click="importActivity.cancelImportTask(task.taskId)">
                                        <X :size="14" aria-hidden="true" />{{ t('common.cancel') }}
                                    </button>
                                </div>
                                <div class="import-loading-meta">
                                    <span class="hud-tag">{{ t(`common.importStage_${task.stage}`) }}</span>
                                    <span class="import-progress-counter">{{ importActivity.formatImportProgress(task.progress) }}</span>
                                </div>
                                <progress :value="importActivity.importProgressPercent(task.progress)" max="100" :aria-label="`${task.displayName} · ${t(`common.importStage_${task.stage}`)}`"></progress>
                                <p v-if="task.progress?.message" class="import-progress-message">{{ task.progress.message }}</p>
                            </article>
                        </div>
                        <!-- 通用长任务进度模式：实时进度条 + 已加载/总量 + 百分比 + 取消（体积云/资源下载等） -->
                        <div
                            v-if="!importActivity.activeImportTasks.value.length && (loadingProgress !== null || loadingCancelable || loadingProgressDetail)"
                            class="generic-progress"
                        >
                            <div class="generic-progress-meta">
                                <span v-if="loadingProgressDetail?.label" class="hud-tag">{{ loadingProgressDetail.label }}</span>
                                <span v-if="progressDetailText" class="import-progress-counter">{{ progressDetailText }}</span>
                                <span v-else-if="loadingProgress !== null" class="import-progress-counter">{{ progressPercent }}%</span>
                                <button
                                    v-if="loadingCancelable"
                                    type="button"
                                    class="import-cancel"
                                    :aria-label="t('common.cancel')"
                                    @click="cancelLoading"
                                >
                                    <X :size="14" aria-hidden="true" />{{ t('common.cancel') }}
                                </button>
                            </div>
                            <p v-if="loadingProgressDetail?.message" class="import-progress-message">{{ loadingProgressDetail.message }}</p>
                            <progress
                                v-if="loadingProgress !== null"
                                :value="progressPercent"
                                max="100"
                                :aria-label="resolvedLoadingText"
                            ></progress>
                        </div>
                    </div>
                </div>
            </div>
        </transition>
    </Teleport>
</template>

<script lang="ts" src="./GlobalLoading.ts"></script>

<style scoped>
.global-loading-mask {
    position: fixed;
    inset: 0;
    z-index: var(--z-toast);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none; /* 允许点击穿透 */
    /* 添加一个平缓的径向暗色阴影，增加发光元件在浅色/卫星底图上的对比度，同时保持四周透明 */
    background: radial-gradient(
        circle at center,
        rgba(10, 20, 15, 0.6) 0%,
        rgba(10, 20, 15, 0.4) 25%,
        transparent 70%
    );
}

.loading-shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    max-width: calc(100vw - 32px);
    min-width: 0;
    /* 增加悬浮壳子本身的背部阴影以进一步提升与底图的抽离感 */
    filter: drop-shadow(0 15px 35px rgba(0, 0, 0, 0.6));
}

/* HUD Loader Container */
.hud-loader {
    position: relative;
    width: 90px;
    height: 90px;
    margin-bottom: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 0 15px rgba(var(--brand-accent-light-rgb), 0.4));
}

/* Sci-fi SVG Ring */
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
    stroke: rgba(var(--brand-accent-light-rgb), 0.4);
    stroke-width: 1.5;
    stroke-dasharray: 4 4 12 4;
    transform-origin: center;
    animation: rotate-clockwise 15s linear infinite;
}

.ring-middle {
    fill: none;
    stroke: var(--brand-accent-light);
    stroke-width: 2.5;
    stroke-dasharray: 40 20 60 20;
    transform-origin: center;
    animation: rotate-counter-clockwise 3s cubic-bezier(0.68, -0.15, 0.265, 1.15) infinite;
    filter: drop-shadow(0 0 8px var(--brand-accent-light));
}

.ring-inner {
    fill: rgba(var(--brand-accent-rgb), 0.15);
    stroke: var(--brand-accent);
    stroke-width: 1.5;
    transform-origin: center;
    animation: pulse-triangle 2.5s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

/* Radar Sweep Effect */
.radar-sweep {
    position: absolute;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: conic-gradient(from 0deg, transparent 70%, rgba(var(--brand-accent-light-rgb), 0.5) 100%);
    animation: rotate-clockwise 1.5s linear infinite;
    mask-image: radial-gradient(circle, transparent 40%, black 100%);
    -webkit-mask-image: radial-gradient(circle, transparent 40%, black 100%);
}

.core-glow {
    position: absolute;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--brand-accent-light);
    filter: blur(10px);
    animation: core-pulse 2s ease-in-out infinite;
}

/* Text Container */
.hud-text-container {
    display: flex;
    flex-direction: column;
    align-items: center;
    background: rgba(14, 28, 20, 0.6);
    padding: 12px 28px;
    border-radius: 6px;
    border-left: 2px solid var(--brand-accent-light);
    border-right: 2px solid rgba(var(--brand-accent-light-rgb), 0.3);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    box-shadow:
        0 8px 32px rgba(0, 0, 0, 0.4),
        inset 0 0 15px rgba(var(--brand-accent-light-rgb), 0.15);
    position: relative;
    overflow: hidden;
    max-width: 100%;
    box-sizing: border-box;
    clip-path: polygon(
        10px 0,
        100% 0,
        100% calc(100% - 10px),
        calc(100% - 10px) 100%,
        0 100%,
        0 10px
    );
}

.has-imports .hud-loader { width: 96px; height: 96px; margin-bottom: 20px; }
.has-imports .hud-text-container {
    padding: 16px 28px 8px;
    color: var(--text-on-brand);
}
.import-upload-icon { position: relative; z-index: var(--z-local-raised); color: var(--brand-accent-light); filter: drop-shadow(0 0 6px var(--brand-accent-light)); }
.import-loading-tasks { width: min(340px, calc(100vw - 92px)); max-height: min(45dvh, 320px); min-width: 0; overflow-y: auto; overscroll-behavior: contain; pointer-events: auto; }
.import-loading-task { padding: 12px 0; }
.import-loading-task + .import-loading-task { box-shadow: 0 -1px rgba(var(--brand-accent-light-rgb), .18); }
.import-loading-heading { display: flex; align-items: center; gap: 12px; }
.import-loading-heading strong { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 13px; font-weight: 600; }
.import-loading-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; margin-top: 7px; font-size: 12px; color: var(--brand-accent-light); }
.hud-tag { font-size: 11px; padding: 2px 5px; background: rgba(var(--brand-accent-light-rgb), .15); box-shadow: 0 0 0 1px rgba(var(--brand-accent-light-rgb), .35); color: var(--brand-accent-light); border-radius: 2px; }
.import-progress-counter { font-variant-numeric: tabular-nums; }
.import-progress-message { margin: 8px 0 0; color: var(--brand-accent-light); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.import-cancel {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 30px;
    padding: 4px 7px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--brand-accent-light);
    cursor: pointer;
    transition: background-color .15s ease;
}
.import-cancel:hover { background: rgba(var(--brand-accent-light-rgb), .15); color: var(--text-on-brand); }
.import-cancel:active { background: rgba(var(--brand-accent-light-rgb), .25); }
.import-cancel:focus-visible { outline: 2px solid var(--brand-accent-light); outline-offset: 2px; }
.import-cancel:disabled { cursor: default; opacity: .5; }
.import-loading-task progress { display: block; width: 100%; height: 5px; margin-top: 10px; border: 0; border-radius: 2px; accent-color: var(--brand-accent-light); background: rgba(var(--brand-accent-light-rgb), .12); }
.import-loading-task progress::-webkit-progress-bar { background: rgba(var(--brand-accent-light-rgb), .12); border-radius: 2px; }
.import-loading-task progress::-webkit-progress-value { background: var(--brand-accent-light); border-radius: 2px; }
.import-loading-task progress::-moz-progress-bar { background: var(--brand-accent-light); border-radius: 2px; }
/* 通用长任务进度块（体积云资源加载等）：需自行接收点击，遮罩本身是 pointer-events: none */
.generic-progress { width: min(340px, calc(100vw - 92px)); min-width: 0; margin-top: 10px; pointer-events: auto; }
.generic-progress-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--brand-accent-light); }
.generic-progress progress { display: block; width: 100%; height: 5px; margin-top: 8px; border: 0; border-radius: 2px; accent-color: var(--brand-accent-light); background: rgba(var(--brand-accent-light-rgb), .12); }
.generic-progress progress::-webkit-progress-bar { background: rgba(var(--brand-accent-light-rgb), .12); border-radius: 2px; }
.generic-progress progress::-webkit-progress-value { background: var(--brand-accent-light); border-radius: 2px; }
.generic-progress progress::-moz-progress-bar { background: var(--brand-accent-light); border-radius: 2px; }
@media (pointer: coarse) {
    .import-cancel { min-width: 40px; min-height: 40px; }
    .import-cancel svg { width: 16px; height: 16px; }
    .loading-shell, .hud-text-container, .import-loading-tasks { min-width: 0; }
}
@media (prefers-reduced-motion: reduce) {
    .ring-outer, .ring-middle, .ring-inner, .radar-sweep, .core-glow, .hud-text-container::before { animation: none; }
    .loading-fade-enter-active, .loading-fade-leave-active, .import-cancel { transition: none; }
}

.hud-text-container::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 1px;
    background: linear-gradient(90deg, transparent, var(--brand-accent-light), transparent);
    animation: scan-line 2s linear infinite;
}

.loading-title {
    color: #ffffff;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 2px;
    text-transform: uppercase;
    text-shadow: 0 0 10px rgba(var(--brand-accent-light-rgb), 0.8);
    position: relative;
}

.loading-subtitle {
    margin-top: 6px;
    display: flex;
    color: #a0ddb6;
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    letter-spacing: 1px;
    opacity: 0.9;
}

.dots {
    display: inline-block;
    min-width: 24px;
    text-align: left;
}

/* Animations */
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

@keyframes pulse-triangle {
    0%,
    100% {
        transform: scale(0.85);
        opacity: 0.6;
        filter: drop-shadow(0 0 4px rgba(var(--brand-accent-rgb), 0.5));
    }
    50% {
        transform: scale(1.05) rotate(180deg);
        opacity: 1;
        filter: drop-shadow(0 0 12px rgba(var(--brand-accent-rgb), 0.9));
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
        transform: scale(1.5);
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

.loading-fade-enter-active,
.loading-fade-leave-active {
    transition:
        opacity 0.4s ease,
        transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}

.loading-fade-enter-from,
.loading-fade-leave-to {
    opacity: 0;
    transform: translateY(20px) scale(0.9);
}
</style>
