<template>
    <Teleport to="body">
        <transition name="loading-fade">
            <div
                v-if="loading"
                ref="maskRef"
                class="global-loading-mask"
                :class="{ 'has-imports': importActivity.activeImportTasks.value.length > 0 }"
                role="status"
                aria-live="polite"
                :aria-busy="pendingPromptCount > 0 ? 'false' : 'true'"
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
                            <article v-for="entry in activeTaskEntries" :key="entry.task.taskId" class="import-loading-task">
                                <div class="import-loading-heading">
                                    <strong :title="entry.task.displayName">{{ entry.task.displayName }}</strong>
                                    <button type="button" class="import-cancel" :aria-label="`${t('common.cancel')} ${entry.task.displayName}`" @click="importActivity.cancelImportTask(entry.task.taskId)">
                                        <X :size="14" aria-hidden="true" />{{ t('common.cancel') }}
                                    </button>
                                </div>
                                <template v-if="entry.largeFilePrompt">
                                    <div
                                        class="import-crs-card"
                                        :class="{ 'is-critical': entry.largeFilePrompt.fileInfo.severity === 'critical' }"
                                        role="group"
                                        aria-live="assertive"
                                        :aria-label="entry.largeFilePrompt.fileInfo.title || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeTitleCritical') : t('common.importLargeTitleWarning'))"
                                    >
                                        <div class="import-crs-head" :class="{ 'is-critical': entry.largeFilePrompt.fileInfo.severity === 'critical' }">
                                            <AlertTriangle :size="15" aria-hidden="true" />
                                            <span>{{ entry.largeFilePrompt.fileInfo.title || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeTitleCritical') : t('common.importLargeTitleWarning')) }}</span>
                                        </div>
                                        <div class="import-crs-title">
                                            <strong>{{ entry.largeFilePrompt.fileInfo.datasetName }}</strong>
                                            <span class="hud-tag">{{ formatLargeSize(entry.largeFilePrompt.fileInfo.totalBytes) }}</span>
                                        </div>
                                        <div class="import-crs-meta">
                                            <span>{{ t('common.importLargeTotal', { size: formatLargeSize(entry.largeFilePrompt.fileInfo.totalBytes) }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.fileCount > 1">{{ t('common.importLargeCount', { count: entry.largeFilePrompt.fileInfo.fileCount }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.fileCount > 1 && entry.largeFilePrompt.fileInfo.largestFileName">{{ t('common.importLargeLargest', { name: entry.largeFilePrompt.fileInfo.largestFileName, size: formatLargeSize(entry.largeFilePrompt.fileInfo.maxFileBytes) }) }}</span>
                                            <span v-if="entry.largeFilePrompt.fileInfo.detail">{{ entry.largeFilePrompt.fileInfo.detail }}</span>
                                        </div>
                                        <p class="import-crs-hint">
                                            {{ entry.largeFilePrompt.fileInfo.hint || (entry.largeFilePrompt.fileInfo.severity === 'critical' ? t('common.importLargeHintCritical', { limit: entry.largeFilePrompt.fileInfo.thresholdMB }) : t('common.importLargeHintWarning')) }}
                                        </p>
                                        <div class="import-crs-actions">
                                            <button
                                                type="button"
                                                class="import-crs-btn primary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.largeFilePrompt, 'confirm')"
                                            >
                                                <Check :size="14" aria-hidden="true" />
                                                {{ t('common.importLargeContinue') }}
                                            </button>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.largeFilePrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importLargeCancel') }}
                                            </button>
                                        </div>
                                    </div>
                                </template>
                                <template v-else-if="entry.crsPrompt">
                                    <div class="import-crs-card" role="group" aria-live="assertive" :aria-label="t('common.importCrsConfirmTitle')">
                                        <div class="import-crs-head">
                                            <Globe :size="15" aria-hidden="true" />
                                            <span>{{ t('common.importCrsConfirmTitle') }}</span>
                                        </div>
                                        <div class="import-crs-title">
                                            <strong>{{ entry.crsPrompt.crsInfo.label }}</strong>
                                            <span class="hud-tag">{{ entry.crsPrompt.crsInfo.code }}</span>
                                        </div>
                                        <div class="import-crs-meta">
                                            <span>{{ t('common.importCrsType', { value: entry.crsPrompt.crsInfo.family }) }}</span>
                                            <span>{{ t('common.importCrsSource', { value: entry.crsPrompt.crsInfo.sourceLabel }) }}</span>
                                            <span v-if="entry.crsPrompt.crsInfo.detail">{{ entry.crsPrompt.crsInfo.detail }}</span>
                                            <span v-if="formatCrsScale(entry.crsPrompt.crsInfo)">{{ t('common.importCrsSize', { value: formatCrsScale(entry.crsPrompt.crsInfo) }) }}</span>
                                        </div>
                                        <p v-if="entry.crsPrompt.crsInfo.datumWarning" class="import-crs-warning">
                                            <AlertTriangle :size="13" aria-hidden="true" />
                                            <span>{{ entry.crsPrompt.crsInfo.datumWarning }}</span>
                                        </p>
                                        <p class="import-crs-hint">
                                            {{ entry.crsPrompt.crsInfo.reprojectChoice ? t(rasterHintKey(entry.crsPrompt.crsInfo.reprojectChoice.reason)) : t('common.importCrsConfirmHint') }}
                                        </p>
                                        <div v-if="entry.crsPrompt.crsInfo.reprojectChoice" class="import-crs-actions is-dual-mode">
                                            <template v-if="entry.crsPrompt.crsInfo.reprojectChoice.recommended === 'backend'">
                                                <button
                                                    type="button"
                                                    class="import-crs-btn primary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'backend')"
                                                >
                                                    <Server :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeBackend') }}</span>
                                                    <span class="crs-rec-badge">{{ t('common.importCrsRecommended') }}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn secondary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'frontend')"
                                                >
                                                    <Monitor :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeFrontend') }}</span>
                                                </button>
                                            </template>
                                            <template v-else>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn primary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'frontend')"
                                                >
                                                    <Monitor :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeFrontend') }}</span>
                                                    <span class="crs-rec-badge">{{ t('common.importCrsRecommended') }}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    class="import-crs-btn secondary"
                                                    @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm', 'backend')"
                                                >
                                                    <Server :size="14" aria-hidden="true" />
                                                    <span>{{ t('common.importCrsModeBackend') }}</span>
                                                </button>
                                            </template>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary is-cancel-full"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmCancel') }}
                                            </button>
                                        </div>
                                        <div v-else class="import-crs-actions">
                                            <button
                                                type="button"
                                                class="import-crs-btn primary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'confirm')"
                                            >
                                                <Check :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmContinue') }}
                                            </button>
                                            <button
                                                type="button"
                                                class="import-crs-btn secondary"
                                                @click="resolveCrsPrompt(entry.task.taskId, entry.crsPrompt, 'cancel')"
                                            >
                                                <X :size="14" aria-hidden="true" />
                                                {{ t('common.importCrsConfirmCancel') }}
                                            </button>
                                        </div>
                                    </div>
                                </template>
                                <template v-else>
                                    <div class="import-loading-meta">
                                        <span class="hud-tag">{{ t(`common.importStage_${entry.task.stage}`) }}</span>
                                        <span class="import-progress-counter">{{ importActivity.formatImportProgress(entry.task.progress) || (importActivity.importProgressPercent(entry.task.progress) !== undefined ? `${importActivity.importProgressPercent(entry.task.progress)}%` : '') }}</span>
                                    </div>
                                    <div
                                        class="import-progress-bar"
                                        :class="{ 'is-indeterminate': importActivity.importProgressPercent(entry.task.progress) === undefined }"
                                        role="progressbar"
                                        aria-valuemin="0"
                                        aria-valuemax="100"
                                        :aria-valuenow="importActivity.importProgressPercent(entry.task.progress)"
                                        :aria-label="`${entry.task.displayName} · ${t(`common.importStage_${entry.task.stage}`)}`"
                                    >
                                        <span
                                            class="import-progress-fill"
                                            :style="importActivity.importProgressPercent(entry.task.progress) !== undefined ? { width: `${importActivity.importProgressPercent(entry.task.progress)}%` } : undefined"
                                        ></span>
                                    </div>
                                    <p v-if="entry.task.progress?.message" class="import-progress-message">{{ entry.task.progress.message }}</p>
                                </template>
                            </article>
                        </div>
                        <!-- 通用长任务进度模式：实时进度条 + 已加载/总量 + 百分比（体积云/资源下载/导出等） -->
                        <div
                            v-if="!importActivity.activeImportTasks.value.length && (loadingProgress !== null || loadingProgressDetail)"
                            class="generic-progress"
                        >
                            <div class="generic-progress-meta">
                                <span v-if="loadingProgressDetail?.label" class="hud-tag">{{ loadingProgressDetail.label }}</span>
                                <span v-if="progressDetailText" class="import-progress-counter">{{ progressDetailText }}</span>
                                <span v-else-if="loadingProgress !== null" class="import-progress-counter">{{ progressPercent }}%</span>
                            </div>
                            <p v-if="loadingProgressDetail?.message" class="import-progress-message">{{ loadingProgressDetail.message }}</p>
                            <progress
                                v-if="loadingProgress !== null"
                                :value="progressPercent"
                                max="100"
                                :aria-label="resolvedLoadingText"
                            ></progress>
                        </div>
                        <!-- 统一取消操作栏：母组件集中封装，所有可取消的通用加载/下载/导出遮罩共用 -->
                        <div
                            v-if="canCancelGenericLoading"
                            class="loading-cancel-bar"
                        >
                            <button
                                type="button"
                                class="loading-cancel-btn"
                                :aria-label="t('common.cancel')"
                                @click="cancelLoading"
                            >
                                <X :size="14" aria-hidden="true" />
                                <span>{{ t('common.cancel') }}</span>
                            </button>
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
.import-progress-bar {
    position: relative;
    width: 100%;
    height: 6px;
    margin-top: 10px;
    overflow: hidden;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), .16);
}
.import-progress-fill {
    position: relative;
    display: block;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--brand-accent), var(--brand-accent-light));
    box-shadow: 0 0 8px rgba(var(--brand-accent-light-rgb), .55);
    transition: width .22s ease-out;
    overflow: hidden;
}
.import-progress-fill::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .45), transparent);
    animation: import-sheen 1.4s ease-in-out infinite;
}
.import-progress-bar.is-indeterminate .import-progress-fill {
    position: absolute;
    top: 0;
    left: 0;
    width: 38%;
    transition: none;
    animation: import-indeterminate 1.25s cubic-bezier(.4, 0, .2, 1) infinite;
}
.import-progress-bar.is-indeterminate .import-progress-fill::after {
    animation: none;
}
@keyframes import-indeterminate {
    0% { transform: translateX(-115%); }
    100% { transform: translateX(285%); }
}
@keyframes import-sheen {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(100%); }
}
@media (prefers-reduced-motion: reduce) {
    .import-progress-fill { transition: none; }
    .import-progress-fill::after,
    .import-progress-bar.is-indeterminate .import-progress-fill { animation: none; }
    .import-progress-bar.is-indeterminate .import-progress-fill { width: 100%; opacity: .55; }
}
/* 非原生坐标系遮罩确认卡片 */
.import-crs-card {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: 6px;
    background: rgba(var(--brand-accent-light-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.32);
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12px;
}
.import-crs-card.is-critical {
    background: rgba(var(--danger-rgb), 0.14);
    box-shadow: inset 0 0 0 1px rgba(var(--danger-rgb), 0.45);
}
.import-crs-head {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--warning);
    font-weight: 600;
}
.import-crs-head.is-critical {
    color: var(--danger);
}
.import-crs-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
}
.import-crs-title strong {
    font-size: 13px;
    color: var(--text-on-brand);
}
.import-crs-meta {
    display: flex;
    flex-direction: column;
    gap: 3px;
    color: var(--brand-accent-light);
    font-size: 11.5px;
    line-height: 1.45;
    overflow-wrap: anywhere;
}
.import-crs-warning {
    margin: 0;
    padding: 6px 8px;
    border-radius: 4px;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    background: rgba(var(--warning-rgb), 0.16);
    color: var(--text-on-brand);
    font-size: 11px;
    line-height: 1.45;
}
.import-crs-warning svg {
    flex: none;
    margin-top: 1px;
}
.import-crs-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: rgba(var(--brand-accent-light-rgb), 0.85);
}
.import-crs-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
}
.import-crs-actions.is-dual-mode {
    flex-wrap: wrap;
}
.import-crs-btn.is-cancel-full {
    flex: 1 1 100%;
}
.crs-rec-badge {
    font-size: 10px;
    line-height: 1;
    padding: 2px 5px;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.18);
    color: currentColor;
    white-space: nowrap;
}
.import-crs-btn {
    flex: 1 1 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 32px;
    padding: 5px 10px;
    border: 0;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, filter 0.15s ease;
    white-space: nowrap;
}
.import-crs-btn.primary {
    background: var(--brand-accent-light);
    color: var(--brand-primary-dark);
}
.import-crs-btn.primary:hover {
    filter: brightness(1.08);
}
.import-crs-btn.secondary {
    background: rgba(var(--brand-accent-light-rgb), 0.12);
    color: var(--text-on-brand);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.35);
}
.import-crs-btn.secondary:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.22);
}
.import-crs-btn:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}
/* 通用长任务进度块（体积云资源加载/导出/下载等）：需自行接收点击，遮罩本身是 pointer-events: none */
.generic-progress { width: min(340px, calc(100vw - 92px)); min-width: 0; margin-top: 10px; pointer-events: auto; }
.generic-progress-meta { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--brand-accent-light); }
.generic-progress progress { display: block; width: 100%; height: 5px; margin-top: 8px; border: 0; border-radius: 2px; accent-color: var(--brand-accent-light); background: rgba(var(--brand-accent-light-rgb), .12); }
.generic-progress progress::-webkit-progress-bar { background: rgba(var(--brand-accent-light-rgb), .12); border-radius: 2px; }
.generic-progress progress::-webkit-progress-value { background: var(--brand-accent-light); border-radius: 2px; }
.generic-progress progress::-moz-progress-bar { background: var(--brand-accent-light); border-radius: 2px; }
/* 统一取消操作栏：所有可取消遮罩共享同一外观与热区 */
.loading-cancel-bar {
    display: flex;
    justify-content: center;
    margin-top: 12px;
    pointer-events: auto;
}
.loading-cancel-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 88px;
    min-height: 30px;
    padding: 5px 14px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-accent-light-rgb), 0.14);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.42);
    color: var(--text-on-brand);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.5px;
    cursor: pointer;
    transition: background-color .15s ease, box-shadow .15s ease;
}
.loading-cancel-btn:hover {
    background: rgba(var(--brand-accent-light-rgb), 0.24);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-accent-light-rgb), 0.65);
}
.loading-cancel-btn:active {
    background: rgba(var(--brand-accent-light-rgb), 0.32);
}
.loading-cancel-btn:focus-visible {
    outline: 2px solid var(--brand-accent-light);
    outline-offset: 2px;
}
@media (pointer: coarse) {
    .import-cancel { min-width: 40px; min-height: 40px; }
    .import-cancel svg { width: 16px; height: 16px; }
    .loading-cancel-btn { min-width: 104px; min-height: 40px; padding: 8px 18px; font-size: 13px; }
    .import-crs-btn { min-height: 40px; font-size: 13px; white-space: normal; }
    .loading-shell, .hud-text-container, .import-loading-tasks { min-width: 0; }
}
@media (prefers-reduced-motion: reduce) {
    .ring-outer, .ring-middle, .ring-inner, .radar-sweep, .core-glow, .hud-text-container::before { animation: none; }
    .loading-fade-enter-active, .loading-fade-leave-active, .import-cancel, .loading-cancel-btn { transition: none; }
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
    color: var(--text-on-brand);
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
    color: var(--brand-primary-lighter);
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
