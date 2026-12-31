<template>
    <section
        v-if="showCard"
        class="panel-surface pp-card"
        :class="{ 'is-running': pipeline.running.value, 'is-done': isCompleted, 'is-error': isStopped }"
        aria-live="polite"
    >
        <div class="pp-head">
            <div class="pp-head-main">
                <span class="pp-status-badge" :class="{ 'is-running': pipeline.running.value, 'is-done': isCompleted, 'is-error': isStopped }">
                    <Loader2 v-if="pipeline.running.value" class="spin" :size="13" aria-hidden="true" />
                    <CheckCircle2 v-else-if="isCompleted" :size="13" aria-hidden="true" />
                    <XCircle v-else :size="13" aria-hidden="true" />
                </span>
                <div class="pp-head-copy">
                    <span class="pp-title">
                        {{
                            pipeline.running.value
                                ? t('georef.pipelineProgressTitle')
                                : isCompleted
                                    ? t('georef.pipelineResultTitle')
                                    : t('georef.pipelineStoppedTitle')
                        }}
                    </span>
                    <span v-if="pipeline.running.value && activeStagePosition" class="pp-subtitle">
                        {{ t('georef.pipelineStageCounter', { pos: activeStagePosition }) }}
                    </span>
                </div>
            </div>
            <span
                v-if="pipeline.running.value || pipeline.snapshot.value?.elapsed_ms"
                class="pp-time-chip code-font"
            >
                {{
                    pipeline.running.value
                        ? `${pipeline.elapsedSec.value} s`
                        : formatMs(pipeline.snapshot.value?.elapsed_ms || 0)
                }}
            </span>
        </div>

        <!-- 分段进度条：一眼看出当前位于 4 阶段中的哪一段 -->
        <div v-if="visibleStages.length" class="pp-seg-bar" role="presentation">
            <span
                v-for="stage in visibleStages"
                :key="`seg-${stage.id}`"
                class="pp-seg"
                :class="`is-${stage.status}`"
            ></span>
        </div>

        <!-- 完成态：收敛为单行紧凑耗时条，把视口留给对比图与主动作 -->
        <div v-if="isCompleted && visibleStages.length" class="pp-compact-stages">
            <span
                v-for="stage in visibleStages"
                :key="`done-${stage.id}`"
                class="pp-compact-chip"
                :class="`is-${stage.status}`"
            >
                <Check v-if="stage.status === 'done'" :size="10" aria-hidden="true" />
                <span>{{ stageShortLabel(stage.id) }}</span>
                <span v-if="stage.elapsed_ms > 0" class="code-font">{{ formatMs(stage.elapsed_ms) }}</span>
            </span>
        </div>

        <!-- 运行态 / 异常态：展示带序号的清晰阶段列表 -->
        <ol v-else-if="visibleStages.length" class="pp-timeline">
            <li
                v-for="(stage, idx) in visibleStages"
                :key="stage.id"
                class="pp-stage-item"
                :class="`is-${stage.status}`"
            >
                <span class="pp-stage-num" aria-hidden="true">
                    <Loader2 v-if="stage.status === 'running'" class="spin" :size="12" />
                    <Check v-else-if="stage.status === 'done'" :size="12" />
                    <XCircle v-else-if="stage.status === 'error' || stage.status === 'cancelled'" :size="12" />
                    <template v-else>{{ idx + 1 }}</template>
                </span>
                <div class="pp-stage-body">
                    <div class="pp-stage-head">
                        <span class="pp-stage-name">{{ stageLabel(stage.id) }}</span>
                        <span v-if="stage.elapsed_ms > 0" class="pp-stage-time code-font">
                            {{ formatMs(stage.elapsed_ms) }}
                        </span>
                    </div>
                    <span v-if="stage.detail" class="pp-stage-detail">{{ stage.detail }}</span>
                </div>
            </li>
        </ol>

        <!-- 分幅并行子图状态矩阵 -->
        <div v-if="tileGrid" class="pp-tile-grid-wrap">
            <div class="pp-tile-grid-head">
                <span>{{ t('georef.pipelineTileGridTitle', { cols: tileGrid.cols, rows: tileGrid.rows }) }}</span>
                <span class="code-font">{{ tileGrid.completed }}/{{ tileGrid.total }}</span>
            </div>
            <div class="pp-tile-grid" :style="tileGridStyle">
                <div
                    v-for="tile in tileGrid.tiles"
                    :key="tile.id"
                    class="pp-tile-cell"
                    :class="`is-${tile.status}`"
                    :title="tile.error || tile.id.toUpperCase()"
                >
                    <Loader2 v-if="tile.status === 'running'" class="spin" :size="10" aria-hidden="true" />
                    <Check v-else-if="tile.status === 'done'" :size="10" aria-hidden="true" />
                    <XCircle v-else-if="tile.status === 'error'" :size="10" aria-hidden="true" />
                    <span class="code-font">R{{ tile.row }}C{{ tile.col }}</span>
                </div>
            </div>
        </div>

        <!-- 渐进式前后对比预览 -->
        <div v-if="showPreviewGrid" class="pp-compare-grid">
            <figure class="pp-compare-slot">
                <img
                    v-if="pipeline.snapshot.value?.ref_preview_data_url"
                    :src="pipeline.snapshot.value.ref_preview_data_url"
                    :alt="t('georef.aiCompareBefore')"
                />
                <div v-else class="pp-compare-placeholder">
                    <Loader2 class="spin" :size="15" aria-hidden="true" />
                </div>
                <figcaption>{{ t('georef.aiCompareBefore') }}</figcaption>
            </figure>
            <figure class="pp-compare-slot">
                <img
                    v-if="pipeline.snapshot.value?.ai_preview_data_url"
                    :src="pipeline.snapshot.value.ai_preview_data_url"
                    :alt="t('georef.aiCompareAfter')"
                />
                <div v-else class="pp-compare-placeholder">
                    <Sparkles :size="15" aria-hidden="true" />
                </div>
                <figcaption>{{ t('georef.aiCompareAfter') }}</figcaption>
            </figure>
        </div>

        <p v-if="pipeline.snapshot.value?.warning" class="pp-warn-strip">
            <TriangleAlert :size="13" aria-hidden="true" />
            <span>{{ pipeline.snapshot.value.warning }}</span>
        </p>

        <div v-if="pipeline.errorMessage.value" class="panel-error">
            <TriangleAlert :size="13" aria-hidden="true" />
            <span>{{ pipeline.errorMessage.value }}</span>
        </div>

        <!-- 断点续跑操作区（失败/取消且检查点在有效窗口内） -->
        <div v-if="isStopped && pipeline.canResume.value" class="pp-resume-box">
            <div class="pp-resume-actions">
                <button
                    type="button"
                    class="panel-btn panel-btn-primary pp-flex-btn"
                    @click="pipeline.resumePipeline()"
                >
                    <Play :size="13" aria-hidden="true" />
                    <span>{{ t('georef.pipelineResumeBtn', { stage: pipeline.resumeFromStageLabel.value }) }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn panel-btn-ghost pp-flex-btn"
                    :disabled="!pipeline.canStart.value"
                    @click="pipeline.startPipeline()"
                >
                    <RotateCcw :size="13" aria-hidden="true" />
                    <span>{{ t('georef.pipelineRestartBtn') }}</span>
                </button>
            </div>
            <span v-if="pipeline.resumeExpiresMinutes.value > 0" class="pp-resume-hint">
                {{ t('georef.pipelineResumeWindowHint', { min: pipeline.resumeExpiresMinutes.value }) }}
            </span>
        </div>

        <!-- 完成交付区：突出「地图显示」，弱化「按需下载」 -->
        <div v-if="isCompleted && pipeline.snapshot.value?.result" class="pp-delivery">
            <div v-if="pipeline.snapshot.value.result.vector" class="pp-delivery-summary">
                <HardDrive :size="14" aria-hidden="true" />
                <span>
                    {{
                        t('georef.vectorizeSummary', {
                            features: pipeline.snapshot.value.result.vector.feature_count,
                            area: pipeline.formatAreaMetric(pipeline.snapshot.value.result.vector.total_area_m2),
                        })
                    }}
                </span>
            </div>
            <div v-else class="pp-delivery-summary">
                <HardDrive :size="14" aria-hidden="true" />
                <span class="code-font">
                    {{ pipeline.snapshot.value.result.staged.width }}×{{ pipeline.snapshot.value.result.staged.height }} ·
                    {{ pipeline.formatFileSize(pipeline.snapshot.value.result.staged.size_bytes) }}
                </span>
            </div>

            <div
                v-if="pipeline.snapshot.value.result.vector?.classes?.length"
                class="pp-class-chips"
            >
                <span
                    v-for="cls in pipeline.snapshot.value.result.vector.classes.slice(0, 8)"
                    :key="cls.class"
                    class="pp-class-chip"
                >
                    <i class="pp-class-swatch" :style="{ backgroundColor: cls.color }"></i>
                    <span>{{ cls.class_cn }} ({{ cls.count }})</span>
                </span>
            </div>

            <div class="pp-map-actions">
                <button
                    v-if="pipeline.snapshot.value.result.vector"
                    type="button"
                    class="panel-btn panel-btn-primary pp-flex-btn"
                    :disabled="pipeline.loadingMapTarget.value !== null"
                    @click="pipeline.loadVectorToMap(false)"
                >
                    <Loader2 v-if="pipeline.loadingMapTarget.value === 'vector'" class="spin" :size="13" aria-hidden="true" />
                    <Shapes v-else :size="13" aria-hidden="true" />
                    <span>{{ t('georef.pipelineShowVectorBtn') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-btn pp-flex-btn"
                    :class="pipeline.snapshot.value.result.vector ? 'panel-btn-ghost' : 'panel-btn-primary'"
                    :disabled="pipeline.loadingMapTarget.value !== null"
                    @click="pipeline.loadRasterToMap(false)"
                >
                    <Loader2 v-if="pipeline.loadingMapTarget.value === 'raster'" class="spin" :size="13" aria-hidden="true" />
                    <Layers v-else :size="13" aria-hidden="true" />
                    <span>
                        {{
                            pipeline.snapshot.value.result.vector
                                ? t('georef.pipelineOverlayRasterBtn')
                                : t('georef.loadStagedBtn')
                        }}
                    </span>
                </button>
            </div>

            <div class="pp-dl-bar">
                <span class="pp-dl-label">{{ t('georef.pipelineDownloadLabel') }}</span>
                <div class="pp-dl-chips">
                    <button
                        v-if="pipeline.snapshot.value.result.vector"
                        type="button"
                        class="pp-dl-chip"
                        :disabled="pipeline.downloadingTarget.value !== null"
                        @click="pipeline.downloadVector()"
                    >
                        <Loader2 v-if="pipeline.downloadingTarget.value === 'vector'" class="spin" :size="11" aria-hidden="true" />
                        <Download v-else :size="11" aria-hidden="true" />
                        <span>GeoJSON</span>
                    </button>
                    <button
                        type="button"
                        class="pp-dl-chip"
                        :disabled="pipeline.downloadingTarget.value !== null"
                        @click="pipeline.downloadRaster()"
                    >
                        <Loader2 v-if="pipeline.downloadingTarget.value === 'raster'" class="spin" :size="11" aria-hidden="true" />
                        <Download v-else :size="11" aria-hidden="true" />
                        <span>GeoTIFF</span>
                    </button>
                    <button
                        type="button"
                        class="pp-dl-chip"
                        :disabled="pipeline.downloadingTarget.value !== null"
                        @click="pipeline.downloadRawAiImage()"
                    >
                        <Loader2 v-if="pipeline.downloadingTarget.value === 'raw'" class="spin" :size="11" aria-hidden="true" />
                        <Download v-else :size="11" aria-hidden="true" />
                        <span>{{ t('georef.pipelineRawPngShort') }}</span>
                    </button>
                </div>
            </div>

            <div class="pp-foot-links">
                <button type="button" class="pp-link-btn" @click="onToggleSetup">
                    <ChevronUp v-if="paramsExpanded" :size="12" aria-hidden="true" />
                    <ChevronDown v-else :size="12" aria-hidden="true" />
                    <span>
                        {{ paramsExpanded ? t('georef.pipelineHideParamsBtn') : t('georef.pipelineEditParamsBtn') }}
                    </span>
                </button>
                <button type="button" class="pp-link-btn is-brand" @click="onFineTuneStep4">
                    <SlidersHorizontal :size="12" aria-hidden="true" />
                    <span>{{ t('georef.pipelineFineTuneShort') }}</span>
                    <ArrowRight :size="12" aria-hidden="true" />
                </button>
            </div>
        </div>
    </section>
</template>

<script lang="ts" src="./GeorefPipelineProgress.ts"></script>

<style scoped>
.pp-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    margin-bottom: 10px;
    min-width: 0;
}

.pp-card.is-running {
    box-shadow:
        0 0 0 1.5px rgba(var(--brand-primary-rgb), 0.35),
        var(--shadow-float);
}

.pp-card.is-done {
    box-shadow:
        0 0 0 1.5px rgba(var(--brand-primary-rgb), 0.28),
        var(--shadow-float);
}

.pp-card.is-error {
    box-shadow:
        0 0 0 1.5px rgba(var(--danger-rgb), 0.32),
        var(--shadow-float);
}

.pp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.pp-head-main {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.pp-status-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.pp-status-badge.is-running {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.pp-status-badge.is-error {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.pp-head-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.pp-title {
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 700;
    line-height: 1.25;
}

.pp-subtitle {
    color: var(--brand-primary-dark);
    font-size: 10.5px;
    font-weight: 600;
}

.pp-time-chip {
    flex: none;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

/* ── Segmented progress bar ── */
.pp-seg-bar {
    display: flex;
    gap: 4px;
}

.pp-seg {
    flex: 1;
    height: 4px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    transition: background-color 0.2s ease, opacity 0.2s ease;
}

.pp-seg.is-done {
    background: var(--brand-primary);
}

.pp-seg.is-running {
    background: var(--brand-primary);
    animation: pp-pulse 1.2s ease-in-out infinite;
}

.pp-seg.is-error,
.pp-seg.is-cancelled {
    background: var(--danger);
}

/* ── Compact completed timing row ── */
.pp-compact-stages {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}

.pp-compact-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-size: 10px;
    font-weight: 600;
}

/* ── Active timeline ── */
.pp-timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.pp-stage-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 6px 9px;
    border-radius: 9px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
    color: var(--text-secondary);
}

.pp-stage-item.is-running {
    background: rgba(var(--brand-primary-rgb), 0.11);
    color: var(--brand-primary-dark);
}

.pp-stage-item.is-done {
    background: rgba(var(--brand-primary-rgb), 0.055);
    color: var(--text-primary);
}

.pp-stage-item.is-error,
.pp-stage-item.is-cancelled {
    background: rgba(var(--danger-rgb), 0.08);
    color: var(--danger-dark);
}

.pp-stage-num {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.pp-stage-item.is-running .pp-stage-num {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.pp-stage-item.is-done .pp-stage-num {
    background: rgba(var(--brand-primary-rgb), 0.16);
    color: var(--brand-primary-dark);
}

.pp-stage-item.is-error .pp-stage-num,
.pp-stage-item.is-cancelled .pp-stage-num {
    background: rgba(var(--danger-rgb), 0.15);
    color: var(--danger-dark);
}

.pp-stage-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.pp-stage-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.pp-stage-name {
    font-size: 11.5px;
    font-weight: 700;
}

.pp-stage-time {
    font-size: 10px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.pp-stage-detail {
    font-size: 10.5px;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
}

.pp-tile-grid-wrap { display: flex; flex-direction: column; gap: 5px; }
.pp-tile-grid-head { display: flex; justify-content: space-between; font-size: 10.5px; font-weight: 600; color: var(--text-secondary); }
.pp-tile-grid { display: grid; gap: 4px; }
.pp-tile-cell {
    display: inline-flex; align-items: center; justify-content: center; gap: 3px;
    padding: 5px 2px; border-radius: 6px; font-size: 10px; font-weight: 700;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05); color: var(--text-secondary);
}
.pp-tile-cell.is-running { background: rgba(var(--brand-primary-rgb), 0.14); color: var(--brand-primary-dark); }
.pp-tile-cell.is-done { background: rgba(var(--brand-primary-rgb), 0.22); color: var(--brand-primary-dark); }
.pp-tile-cell.is-error { background: rgba(var(--danger-rgb), 0.14); color: var(--danger-dark); }

/* ── Before / After comparison ── */
.pp-compare-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
}

.pp-compare-slot {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.pp-compare-slot img,
.pp-compare-placeholder {
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 9px;
    object-fit: cover;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.pp-compare-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    animation: pp-pulse 1.5s ease-in-out infinite;
}

.pp-compare-slot figcaption {
    font-size: 10px;
    font-weight: 600;
    color: var(--text-secondary);
    text-align: center;
}

.pp-warn-strip {
    margin: 0;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 7px 9px;
    border-radius: 8px;
    background: var(--warning-bg);
    color: var(--warning-dark);
    font-size: 11px;
    line-height: 1.45;
}

/* ── Delivery card ── */
.pp-delivery {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 10px 11px;
    border-radius: 11px;
    background: rgba(var(--brand-primary-rgb), 0.07);
}

.pp-delivery-summary {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
}

.pp-class-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}

.pp-class-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 10px;
    font-weight: 600;
}

.pp-class-swatch {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
}

.pp-map-actions {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 6px;
}

.pp-flex-btn {
    width: 100%;
    min-height: 34px;
    font-weight: 600;
}

.pp-dl-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
}

.pp-dl-label {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--text-secondary);
}

.pp-dl-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}

.pp-dl-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 26px;
    padding: 2px 9px;
    border: 0;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    transition: background-color 0.16s ease, color 0.16s ease;
}

.pp-dl-chip:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.pp-dl-chip:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.pp-resume-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
}

.pp-resume-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
}

.pp-resume-hint {
    font-size: 11px;
    color: var(--text-secondary);
}

.pp-foot-links {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    padding-top: 6px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.pp-link-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 3px 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.pp-link-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-primary);
}

.pp-link-btn.is-brand {
    color: var(--brand-primary-dark);
}

.pp-link-btn.is-brand:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
}

.code-font {
    font-family: var(--font-mono);
}

.spin {
    animation: pp-spin 1s linear infinite;
}

@keyframes pp-spin {
    to { transform: rotate(360deg); }
}

@keyframes pp-pulse {
    0%, 100% { opacity: 0.5; }
    50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .spin,
    .pp-seg.is-running,
    .pp-compare-placeholder {
        animation: none;
    }
}

@media (pointer: coarse) {
    .pp-flex-btn,
    .pp-dl-chip,
    .pp-link-btn {
        min-height: 40px;
    }
}
</style>
