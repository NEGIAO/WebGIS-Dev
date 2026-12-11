<template>
    <div v-if="visible" class="map-downloader">
        <!-- 头部：标题 + 状态 + 返回；二级分段页签 -->
        <header class="dl-head">
            <div class="head-row">
                <h2 class="head-title">{{ t('mapDownload.title') }}</h2>
                <span v-if="!showTaskDock || activeTab !== 'config'" class="status-badge" :class="statusClass">
                    <span class="status-dot"></span>
                    {{ statusText }}
                </span>
                <button
                    class="back-btn"
                    type="button"
                    :title="t('mapDownload.backToLayers')"
                    @click="emit('close')"
                >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
                    {{ t('mapDownload.back') }}
                </button>
            </div>
            <p class="head-subtitle">{{ t('mapDownload.subtitle') }}</p>

            <div class="subtabs" role="tablist" :aria-label="t('mapDownload.title')">
                <button
                    class="subtab"
                    :class="{ active: activeTab === 'config' }"
                    type="button"
                    role="tab"
                    :aria-selected="activeTab === 'config'"
                    @click="activeTab = 'config'"
                >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                    {{ t('mapDownload.tabConfig') }}
                </button>
                <button
                    class="subtab"
                    :class="{ active: activeTab === 'history' }"
                    type="button"
                    role="tab"
                    :aria-selected="activeTab === 'history'"
                    @click="activeTab = 'history'"
                >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    {{ t('mapDownload.tabHistory') }}
                    <span v-if="store.myTasks.length" class="subtab-count">{{ store.myTasks.length }}</span>
                </button>
            </div>
        </header>

        <div class="dl-body">
            <!-- TAB 1: 任务配置 -->
            <div v-show="activeTab === 'config'" class="dl-col">
                <!-- 任务进度坞：有任务时常驻吸顶，滚动配置时也能看到进度 -->
                <section v-if="showTaskDock" class="task-dock" :class="dockTone">
                    <template v-if="store.taskId || store.isSubmitting">
                        <div class="dock-head">
                            <span class="status-badge" :class="statusClass">
                                <span class="status-dot"></span>
                                {{ statusText }}
                            </span>
                            <span v-if="store.basemapName" class="chip" :title="store.basemapName">
                                <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
                                <span class="chip-text">{{ store.basemapName }}</span>
                            </span>
                            <button
                                v-if="store.taskId"
                                class="chip chip-action"
                                type="button"
                                :title="t('mapDownload.copyTaskId')"
                                @click="copyTaskId(store.taskId)"
                            >
                                <span class="chip-text">{{ t('mapDownload.taskIdShort', { id: shortTaskId }) }}</span>
                                <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                            </button>
                            <span class="dock-percent">{{ progressLabel }}</span>
                        </div>
                        <div
                            class="bar-track"
                            role="progressbar"
                            :aria-label="t('mapDownload.backendProgress')"
                            :aria-valuenow="Math.round(store.progress)"
                            aria-valuemin="0"
                            aria-valuemax="100"
                        >
                            <div
                                class="bar-fill"
                                :class="{ indeterminate: store.isSubmitting && !store.taskId }"
                                :style="{ width: progressWidth }"
                            ></div>
                        </div>
                        <div class="dock-meta">
                            <span v-if="store.tileCount > 0" class="dock-tiles">
                                {{ t('mapDownload.tilesProgress', { done: store.tilesDownloaded, total: store.tileCount }) }}
                            </span>
                            <span class="dock-msg">{{ displayStoreMessage || expiresHint }}</span>
                            <span v-if="hasBackendActions" class="dock-actions">
                                <button v-if="store.isPolling" class="btn btn-ghost btn-sm" type="button" @click="store.stopPolling">
                                    {{ t('mapDownload.stopPolling') }}
                                </button>
                                <button v-if="canDownloadNow" class="btn btn-primary btn-sm" type="button" @click="handleRedownload">
                                    {{ t('mapDownload.downloadNow') }}
                                </button>
                            </span>
                        </div>
                    </template>

                    <p v-if="displayLastError" class="dock-error">
                        <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
                        <span>{{ displayLastError }}</span>
                    </p>

                    <!-- 阶段 2：前端可视化模式下传回本地 -->
                    <div v-if="showTransferStage" class="dock-stage">
                        <div class="dock-head">
                            <span class="dock-stage-title">{{ t('mapDownload.transferProgress', { time: countdownText }) }}</span>
                            <span class="dock-percent">{{ transferState.progress }}%</span>
                        </div>
                        <div
                            class="bar-track"
                            role="progressbar"
                            :aria-label="t('mapDownload.transferProgress', { time: countdownText })"
                            :aria-valuenow="transferState.progress"
                            aria-valuemin="0"
                            aria-valuemax="100"
                        >
                            <div class="bar-fill transfer" :style="{ width: transferState.progress + '%' }"></div>
                        </div>
                        <div class="dock-meta">
                            <span>{{ transferBytesText }}</span>
                            <span v-if="transferState.error" class="dock-error-text">{{ transferState.error }}</span>
                            <span v-if="hasTransferActions" class="dock-actions">
                                <button v-if="transferState.active" class="btn btn-danger btn-sm" type="button" @click="cancelTransfer">
                                    {{ t('mapDownload.cancelDownload') }}
                                </button>
                                <button v-else-if="canRedownload" class="btn btn-primary btn-sm" type="button" @click="handleRedownload">
                                    {{ t('mapDownload.redownload') }}
                                </button>
                            </span>
                        </div>
                    </div>
                </section>

                <!-- 1 底图与数据源 -->
                <section class="step">
                    <div class="step-head">
                        <span class="step-badge">1</span>
                        <h3 class="step-title">{{ t('mapDownload.sectionSource') }}</h3>
                    </div>
                    <div class="surface">
                        <div class="field">
                            <label class="field-label" for="md-preset">{{ t('mapDownload.basemapSource') }}</label>
                            <select id="md-preset" v-model="selectedPreset" class="form-select">
                                <option
                                    v-for="preset in tilePresets"
                                    :key="preset.id"
                                    :value="preset.id"
                                    :disabled="!preset.downloadable"
                                >
                                    {{ preset.label }}
                                </option>
                            </select>
                            <p v-if="activePresetHint" class="field-hint warning">{{ activePresetHint }}</p>
                        </div>

                        <div v-if="isCustomPreset" class="field">
                            <label class="field-label" for="md-template">{{ t('mapDownload.tileUrlTemplate') }}</label>
                            <input
                                id="md-template"
                                v-model="store.tileUrlTemplate"
                                class="form-input code-font"
                                type="text"
                                placeholder="https://.../{z}/{x}/{y}.png"
                            />
                        </div>

                        <div class="field">
                            <div class="field-label-row">
                                <label class="field-label" for="md-name">{{ t('mapDownload.outputName') }}</label>
                                <label class="inline-check">
                                    <input
                                        type="checkbox"
                                        :checked="useCustomBasemapName"
                                        @change="onBasemapNameToggle"
                                    />
                                    {{ t('mapDownload.customBasemapName') }}
                                </label>
                            </div>
                            <input
                                id="md-name"
                                v-model="store.basemapName"
                                class="form-input"
                                type="text"
                                :disabled="!useCustomBasemapName"
                                :placeholder="t('mapDownload.basemapNamePlaceholder')"
                            />
                        </div>
                    </div>
                </section>

                <!-- 2 下载范围 -->
                <section class="step">
                    <div class="step-head">
                        <span class="step-badge">2</span>
                        <h3 class="step-title">{{ t('mapDownload.sectionExtent') }}</h3>
                        <select v-model="store.bboxCrs" class="crs-select" :aria-label="t('mapDownload.bboxCrs')">
                            <option value="EPSG:4326">EPSG:4326 (WGS 84)</option>
                        </select>
                    </div>
                    <div class="surface">
                        <ExtentPicker
                            :show-overlay="true"
                            @extent-change="applyExtentFromPicker"
                            @extent-clear="handleClearExtent"
                        />

                        <div class="bbox-grid">
                            <label class="coord-field">
                                <span class="coord-tag">{{ t('mapDownload.bboxMinLon') }}</span>
                                <input v-model.number="store.bbox.minLon" class="form-input coord-input" type="number" step="0.000001" inputmode="decimal" />
                            </label>
                            <label class="coord-field">
                                <span class="coord-tag">{{ t('mapDownload.bboxMaxLon') }}</span>
                                <input v-model.number="store.bbox.maxLon" class="form-input coord-input" type="number" step="0.000001" inputmode="decimal" />
                            </label>
                            <label class="coord-field">
                                <span class="coord-tag">{{ t('mapDownload.bboxMinLat') }}</span>
                                <input v-model.number="store.bbox.minLat" class="form-input coord-input" type="number" step="0.000001" inputmode="decimal" />
                            </label>
                            <label class="coord-field">
                                <span class="coord-tag">{{ t('mapDownload.bboxMaxLat') }}</span>
                                <input v-model.number="store.bbox.maxLat" class="form-input coord-input" type="number" step="0.000001" inputmode="decimal" />
                            </label>
                        </div>

                        <div class="extent-summary" :class="{ invalid: bboxError }">
                            <span class="extent-preview" aria-hidden="true">
                                <span class="extent-preview-rect" :style="bboxPreviewStyle"></span>
                            </span>
                            <span class="extent-summary-text">
                                <span class="summary-main">{{ spanText }}</span>
                                <span v-if="sizeText" class="summary-sub">{{ sizeText }}</span>
                            </span>
                        </div>
                        <p v-if="bboxError" class="field-hint error">{{ bboxError }}</p>

                        <label class="switch-row">
                            <input v-model="store.clipToExtent" type="checkbox" class="switch-input" />
                            <span class="switch-meta">
                                <span class="switch-title">{{ t('mapDownload.clipToExtent') }}</span>
                                <span class="switch-desc">{{ t('mapDownload.clipToExtentHint') }}</span>
                            </span>
                            <span class="switch-track" aria-hidden="true"></span>
                        </label>
                    </div>
                </section>

                <!-- 3 瓦片精度 -->
                <section class="step">
                    <div class="step-head">
                        <span class="step-badge">3</span>
                        <h3 class="step-title">{{ t('mapDownload.sectionPrecision') }}</h3>
                    </div>
                    <div class="surface">
                        <div class="segmented" role="radiogroup" :aria-label="t('mapDownload.tileMode')">
                            <button
                                type="button"
                                class="segmented-btn"
                                :class="{ active: store.tileMode === 'resolution' }"
                                role="radio"
                                :aria-checked="store.tileMode === 'resolution'"
                                @click="store.tileMode = 'resolution'"
                            >{{ t('mapDownload.modeResolution') }}</button>
                            <button
                                type="button"
                                class="segmented-btn"
                                :class="{ active: store.tileMode === 'zoom' }"
                                role="radio"
                                :aria-checked="store.tileMode === 'zoom'"
                                @click="store.tileMode = 'zoom'"
                            >{{ t('mapDownload.modeZoom') }}</button>
                        </div>

                        <div class="field">
                            <label class="field-label" for="md-precision">
                                {{ store.tileMode === 'resolution' ? t('mapDownload.resolutionM') : t('mapDownload.zoomLevel') }}
                            </label>
                            <input
                                v-if="store.tileMode === 'resolution'"
                                id="md-precision"
                                v-model.number="store.resolutionM"
                                class="form-input"
                                type="number"
                                min="0.5"
                                max="1000"
                                step="0.1"
                            />
                            <input
                                v-else
                                id="md-precision"
                                v-model.number="store.zoomLevel"
                                class="form-input"
                                type="number"
                                min="0"
                                max="22"
                                step="1"
                            />
                            <p class="field-hint">
                                {{ store.tileMode === 'resolution' ? t('mapDownload.resolutionHint') : t('mapDownload.zoomHint') }}
                            </p>
                        </div>

                        <label v-if="store.tileMode === 'resolution'" class="switch-row">
                            <input v-model="store.resampleToTarget" type="checkbox" class="switch-input" />
                            <span class="switch-meta">
                                <span class="switch-title">{{ t('mapDownload.resampleToTarget') }}</span>
                                <span class="switch-desc">{{ t('mapDownload.resampleToTargetHint') }}</span>
                            </span>
                            <span class="switch-track" aria-hidden="true"></span>
                        </label>
                    </div>
                </section>

                <!-- 4 下载方式 -->
                <section class="step">
                    <div class="step-head">
                        <span class="step-badge">4</span>
                        <h3 class="step-title">{{ t('mapDownload.downloadMode') }}</h3>
                    </div>
                    <div class="option-list" role="radiogroup" :aria-label="t('mapDownload.downloadMode')">
                        <label class="option-row" :class="{ active: store.downloadMode === 'native' }">
                            <input v-model="store.downloadMode" class="option-radio" type="radio" name="download-mode" value="native" />
                            <span class="option-meta">
                                <span class="option-title">{{ t('mapDownload.modeNative') }}</span>
                                <span class="option-desc">{{ t('mapDownload.modeNativeHint') }}</span>
                            </span>
                        </label>
                        <label class="option-row" :class="{ active: store.downloadMode === 'progressive' }">
                            <input v-model="store.downloadMode" class="option-radio" type="radio" name="download-mode" value="progressive" />
                            <span class="option-meta">
                                <span class="option-title">{{ t('mapDownload.modeProgressive') }}</span>
                                <span class="option-desc">{{ t('mapDownload.modeProgressiveHint') }}</span>
                            </span>
                        </label>
                    </div>
                </section>
            </div>

            <!-- TAB 2: 我的任务 -->
            <div v-show="activeTab === 'history'" class="dl-col">
                <section class="step">
                    <div class="step-head">
                        <span class="step-badge is-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                        </span>
                        <h3 class="step-title">{{ t('mapDownload.taskLookup') }}</h3>
                    </div>
                    <div class="join-bar">
                        <span class="join-lead" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                        </span>
                        <input
                            v-model.trim="lookupTaskId"
                            class="join-field"
                            type="text"
                            :placeholder="t('mapDownload.taskIdPlaceholder')"
                            :aria-label="t('mapDownload.taskLookup')"
                            @keydown.enter="handleLookup"
                        />
                        <button class="join-go" type="button" @click="handleLookup">
                            {{ t('mapDownload.query') }}
                        </button>
                    </div>
                </section>

                <MyDownloadTasks
                    @download="handleDownloadFromList"
                    @view="handleViewFromList"
                    @cancel="handleCancelFromList"
                />
            </div>
        </div>

        <!-- 底部操作坞：估算摘要 + 主操作（仅配置页） -->
        <footer v-show="activeTab === 'config'" class="dl-foot">
            <div class="foot-stats">
                <span v-if="store.estimatingTiles" class="stat-chip is-loading">{{ t('mapDownload.estimating') }}</span>
                <span v-else-if="store.estimatedTileCount > 0" class="stat-chip">
                    {{ t('mapDownload.estimatedTiles', { count: store.estimatedTileCount }) }}
                </span>
                <span
                    v-if="currentQuotaCost !== null && currentQuotaCost > 0"
                    class="stat-chip"
                    :class="{ 'is-warn': quotaInsufficient }"
                >
                    {{ t('mapDownload.quotaCostShort', { cost: currentQuotaCost }) }}
                </span>
                <span v-if="quotaRemaining !== null" class="stat-chip" :class="{ 'is-warn': quotaInsufficient }">
                    {{ t('mapDownload.quotaRemaining', { remaining: quotaRemaining }) }}
                </span>
            </div>
            <div class="foot-actions">
                <button class="btn btn-ghost" type="button" @click="handleReset">
                    {{ t('mapDownload.reset') }}
                </button>
                <button
                    class="btn btn-primary"
                    type="button"
                    :disabled="store.isSubmitting"
                    @click="handleSubmit"
                >
                    <span v-if="store.isSubmitting" class="spinner"></span>
                    <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
                    {{ store.isSubmitting ? t('mapDownload.submitting') : t('mapDownload.startDownload') }}
                </button>
            </div>
            <span v-if="quotaInsufficient" class="foot-warn">{{ t('mapDownload.quotaInsufficient') }}</span>
        </footer>
    </div>
</template>



<script lang="ts" src="./MapDownloader.ts"></script>

<style scoped>
/* =====================================================================
   MapDownloader — 底图导出面板
   结构：固定头部（标题 + 分段页签）→ 滚动主体（编号步骤）→ 底部操作坞
   视觉：沿用 TOCPanel 的 eco 语言（渐变徽章 / 品牌色派生描边 / 去重投影）
   ===================================================================== */

.map-downloader {
    --dl-border: rgba(var(--brand-primary-rgb), 0.2);
    --dl-border-strong: rgba(var(--brand-primary-rgb), 0.42);
    --dl-surface: rgba(255, 255, 255, 0.82);
    --dl-surface-soft: rgba(var(--brand-primary-rgb), 0.07);
    --dl-text: var(--toc-text-primary, var(--text-brand-dark));
    --dl-text-2: var(--toc-text-secondary, var(--text-secondary));
    --dl-text-3: var(--toc-text-light, var(--text-muted));
    --dl-danger: var(--toc-danger, var(--danger-dark));
    --dl-radius: 12px;
    --dl-chevron: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23666' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");

    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    height: 100%;
    min-height: 0;
    color: var(--dl-text);
    container-type: inline-size;
    container-name: map-downloader;
}

.map-downloader svg {
    flex: none;
}

/* ---------- 头部 ---------- */
.dl-head {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 2px 10px;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.14);
}

.head-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 28px;
}

.head-title {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.2px;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--toc-card-title-dark, var(--text-brand-dark));
}

.head-subtitle {
    margin: -2px 0 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--dl-text-2);
}

.back-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 26px;
    padding: 0 8px 0 4px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    font-size: 12px;
    font-weight: 600;
    color: var(--dl-text-2);
    cursor: pointer;
    transition:
        color 0.15s ease,
        background 0.15s ease;
}

.back-btn:hover {
    color: var(--toc-primary, var(--brand-primary-dark));
    background: var(--toc-primary-bg-hover, rgba(var(--brand-primary-rgb), 0.1));
}

/* ---------- 二级分段页签 ---------- */
.subtabs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    border-radius: 11px;
    background: rgba(var(--brand-primary-rgb), 0.09);
}

.subtab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    height: 30px;
    padding: 0 8px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    color: var(--dl-text-2);
    cursor: pointer;
    transition:
        background 0.18s ease,
        color 0.18s ease,
        box-shadow 0.18s ease;
}

.subtab:hover {
    color: var(--toc-primary, var(--brand-primary-dark));
}

.subtab.active {
    background: var(--bg-primary);
    color: var(--toc-primary, var(--brand-primary-dark));
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.2);
}

.subtab-count {
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    color: var(--toc-primary, var(--brand-primary-dark));
}

.subtab.active .subtab-count {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

/* ---------- 滚动主体 ---------- */
.dl-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    padding: 12px 2px 14px 0;
    overscroll-behavior: contain;
}

.dl-body::-webkit-scrollbar {
    width: 4px;
}

.dl-body::-webkit-scrollbar-thumb {
    border-radius: 4px;
    background: var(--border-brand-light);
}

.dl-col {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

/* ---------- 步骤：编号徽章 + 标题 ---------- */
.step {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.step-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 22px;
}

.step-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: var(--brand-gradient);
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    color: var(--text-on-brand);
    box-shadow:
        0 2px 6px rgba(var(--brand-primary-dark-rgb), 0.26),
        inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.step-title {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.3px;
    color: var(--toc-card-title-dark, var(--text-brand-dark));
}

.crs-select {
    flex: none;
    max-width: 150px;
    height: 24px;
    margin-left: auto;
    padding: 0 22px 0 8px;
    border: 1px solid var(--dl-border);
    border-radius: 7px;
    appearance: none;
    background-color: var(--text-on-brand);
    background-image: var(--dl-chevron);
    background-repeat: no-repeat;
    background-position: right 6px center;
    background-size: 10px;
    font-size: 11px;
    font-weight: 600;
    color: var(--dl-text-2);
    cursor: pointer;
    transition:
        border-color 0.15s ease,
        box-shadow 0.15s ease;
}

.crs-select:hover {
    border-color: var(--dl-border-strong);
}

/* ---------- 容器：每步一块浅色面板 ---------- */
.surface {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    border: 1px solid var(--dl-border);
    border-radius: var(--dl-radius);
    background: var(--dl-surface);
}

/* ---------- 表单控件 ---------- */
.field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
}

.field-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.field-label {
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--dl-text-2);
}

.inline-check {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--dl-text-2);
    cursor: pointer;
}

.inline-check input {
    margin: 0;
    accent-color: var(--brand-primary);
}

.form-select,
.form-input {
    width: 100%;
    height: 34px;
    padding: 0 10px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.26);
    border-radius: 9px;
    background-color: var(--text-on-brand);
    font-size: 12.5px;
    color: var(--text-primary);
    outline: none;
    transition:
        border-color 0.15s ease,
        box-shadow 0.15s ease,
        background-color 0.15s ease;
}

.form-select {
    padding-right: 30px;
    appearance: none;
    background-image: var(--dl-chevron);
    background-repeat: no-repeat;
    background-position: right 10px center;
    background-size: 12px;
    cursor: pointer;
}

.form-select:hover,
.form-input:hover:not(:disabled) {
    border-color: var(--dl-border-strong);
}

.form-select:focus-visible,
.form-input:focus-visible {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.16);
}

.form-input:disabled {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    color: var(--dl-text-2);
    cursor: not-allowed;
}

.code-font {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 11.5px;
}

.field-hint {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--dl-text-2);
}

.field-hint.warning {
    color: var(--brand-gold-dark, var(--warning));
}

.field-hint.error {
    font-weight: 600;
    color: var(--dl-danger);
}

/* ---------- 范围：框选工具条 + 坐标 + 摘要 ---------- */
.bbox-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 10px;
}

.coord-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.coord-tag {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--dl-text-2);
}

.coord-input {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
}

.extent-summary {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--dl-surface-soft);
}

.extent-preview {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 56px;
    height: 40px;
    overflow: hidden;
    border: 1px dashed rgba(var(--brand-primary-rgb), 0.36);
    border-radius: 7px;
    background-color: var(--text-on-brand);
    background-image:
        linear-gradient(rgba(var(--brand-primary-rgb), 0.1) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.1) 1px, transparent 1px);
    background-size: 50% 50%;
}

.extent-preview-rect {
    display: block;
    box-sizing: border-box;
    border: 1.5px solid var(--brand-primary);
    border-radius: 3px;
    background: rgba(var(--brand-primary-rgb), 0.24);
    transition:
        width 0.2s ease,
        height 0.2s ease;
}

.extent-summary.invalid .extent-preview-rect {
    border-color: var(--dl-danger);
    background: rgba(184, 61, 61, 0.2);
}

.extent-summary-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-size: 11.5px;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
}

.summary-main {
    font-weight: 600;
    color: var(--dl-text);
}

.summary-sub {
    color: var(--dl-text-2);
}

/* ---------- 开关行（面板内用虚线分隔，不再套一层卡片） ---------- */
.switch-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    border-top: 1px dashed var(--dl-border);
    cursor: pointer;
}

.switch-meta {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.switch-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
}

.switch-desc {
    font-size: 11px;
    line-height: 1.45;
    color: var(--dl-text-2);
}

.switch-input {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    opacity: 0;
}

.switch-track {
    flex: none;
    position: relative;
    width: 34px;
    height: 20px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.2);
    transition: background 0.18s ease;
}

.switch-track::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    transition: transform 0.18s ease;
}

.switch-input:checked + .switch-meta + .switch-track {
    background: var(--brand-primary);
}

.switch-input:checked + .switch-meta + .switch-track::after {
    transform: translateX(14px);
}

.switch-input:focus-visible + .switch-meta + .switch-track {
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.28);
}

/* ---------- 分段切换（瓦片模式） ---------- */
.segmented {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.09);
}

.segmented-btn {
    min-width: 0;
    min-height: 30px;
    padding: 4px 8px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    font-size: 12px;
    font-weight: 600;
    color: var(--dl-text-2);
    cursor: pointer;
    transition:
        background 0.18s ease,
        color 0.18s ease,
        box-shadow 0.18s ease;
}

.segmented-btn:hover {
    color: var(--toc-primary, var(--brand-primary-dark));
}

.segmented-btn.active {
    background: var(--bg-primary);
    color: var(--toc-primary, var(--brand-primary-dark));
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.2);
}

/* ---------- 单选卡片（下载方式） ---------- */
.option-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.option-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1.5px solid var(--dl-border);
    border-radius: var(--dl-radius);
    background: var(--dl-surface);
    cursor: pointer;
    transition:
        border-color 0.15s ease,
        background 0.15s ease,
        box-shadow 0.15s ease;
}

.option-row:hover {
    border-color: var(--dl-border-strong);
}

.option-row.active {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.07);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.1);
}

.option-radio {
    flex: none;
    display: grid;
    place-content: center;
    width: 16px;
    height: 16px;
    margin: 1px 0 0;
    border: 1.5px solid rgba(var(--brand-primary-rgb), 0.5);
    border-radius: 50%;
    appearance: none;
    background: var(--bg-primary);
    cursor: pointer;
    transition:
        border-color 0.15s ease,
        box-shadow 0.15s ease;
}

.option-radio::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--brand-primary);
    transform: scale(0);
    transition: transform 0.15s ease;
}

.option-radio:checked {
    border-color: var(--brand-primary);
}

.option-radio:checked::before {
    transform: scale(1);
}

.option-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.option-title {
    font-size: 12.5px;
    font-weight: 700;
    color: var(--text-primary);
}

.option-desc {
    font-size: 11px;
    line-height: 1.45;
    color: var(--dl-text-2);
}

/* ---------- 任务进度坞（吸顶） ---------- */
.task-dock {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: -12px -2px 0 0;
    padding: 12px 12px 11px;
    border-bottom: 1px solid var(--dl-border-strong);
    background: var(--bg-primary);
    box-shadow: 0 10px 18px -14px rgba(var(--brand-primary-dark-rgb), 0.5);
}

.task-dock.tone-success {
    background: var(--state-success-bg);
}

.task-dock.tone-error {
    border-bottom-color: rgba(184, 61, 61, 0.4);
    background: var(--state-danger-bg);
}

.dock-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.dock-stage-title {
    min-width: 0;
    font-size: 12px;
    font-weight: 700;
    color: var(--dl-text);
}

.dock-percent {
    flex: none;
    margin-left: auto;
    font-size: 14px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--toc-primary, var(--brand-primary-dark));
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 150px;
    height: 20px;
    padding: 0 8px;
    border: 0;
    border-radius: 999px;
    background: var(--dl-surface-soft);
    font-size: 10.5px;
    font-weight: 600;
    color: var(--dl-text-2);
}

.chip-text {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.chip-action {
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    cursor: pointer;
    transition:
        background 0.15s ease,
        color 0.15s ease;
}

.chip-action:hover {
    background: var(--toc-primary-bg-hover, rgba(var(--brand-primary-rgb), 0.12));
    color: var(--toc-primary, var(--brand-primary-dark));
}

.bar-track {
    height: 6px;
    overflow: hidden;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.bar-fill {
    height: 100%;
    border-radius: inherit;
    background: var(--brand-gradient);
    transition: width 0.35s ease;
}

.bar-fill.transfer {
    background: var(--state-success-gradient);
}

.bar-fill.indeterminate {
    width: 38% !important;
    transition: none;
}

.dock-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 10px;
    font-size: 11px;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
    color: var(--dl-text-2);
}

.dock-tiles {
    font-weight: 600;
    color: var(--toc-primary, var(--brand-primary-dark));
}

.dock-msg {
    flex: 1 1 120px;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.dock-error {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    padding: 7px 9px;
    border-radius: 8px;
    background: rgba(184, 61, 61, 0.08);
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.45;
    color: var(--dl-danger);
}

.dock-error svg {
    margin-top: 1px;
}

.dock-error-text {
    font-weight: 600;
    color: var(--dl-danger);
}

.dock-stage {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px dashed var(--dl-border);
}

.dock-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
}

/* ---------- 按钮 ---------- */
.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    border: 1px solid transparent;
    border-radius: 9px;
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition:
        transform 0.15s ease,
        box-shadow 0.15s ease,
        background 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease,
        opacity 0.15s ease;
}

.btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.btn:not(:disabled):active {
    transform: scale(0.97);
}

.btn-sm {
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    font-size: 11.5px;
}

.btn-primary {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: 0 4px 12px rgba(var(--brand-primary-rgb), 0.3);
}

.btn-primary:not(:disabled):hover {
    transform: translateY(-1px);
    box-shadow: 0 6px 16px rgba(var(--brand-primary-rgb), 0.4);
}

.btn-ghost {
    border-color: var(--dl-border-strong);
    background: var(--bg-primary);
    color: var(--dl-text-2);
}

.btn-ghost:hover {
    border-color: var(--brand-primary);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.btn-danger {
    border-color: rgba(184, 61, 61, 0.45);
    background: var(--bg-primary);
    color: var(--dl-danger);
}

.btn-danger:hover {
    border-color: var(--dl-danger);
    background: rgba(184, 61, 61, 0.06);
}

.btn:focus-visible,
.back-btn:focus-visible,
.subtab:focus-visible,
.segmented-btn:focus-visible,
.option-radio:focus-visible,
.join-go:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.spinner {
    width: 12px;
    height: 12px;
    border: 2px solid rgba(255, 255, 255, 0.35);
    border-top-color: var(--text-on-brand);
    border-radius: 50%;
}

/* ---------- 底部操作坞 ---------- */
.dl-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 10px 2px 0;
    border-top: 1px solid rgba(var(--brand-primary-rgb), 0.14);
}

.foot-stats {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

.stat-chip {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    background: var(--dl-surface-soft);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    color: var(--dl-text-2);
}

.stat-chip.is-loading {
    color: var(--dl-text-3);
}

.stat-chip.is-warn {
    background: rgba(184, 61, 61, 0.1);
    color: var(--dl-danger);
}

.foot-warn {
    flex: 1 0 100%;
    order: 3;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--dl-danger);
}

.foot-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
}

/* ---------- 状态徽章 ---------- */
.status-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 9px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    color: var(--dl-text-2);
}

.status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
}

.status-badge.status-running,
.status-badge.status-processing,
.status-badge.status-transferring,
.status-badge.status-pending,
.status-badge.status-downloading,
.status-badge.status-stitching,
.status-badge.status-success {
    background: rgba(var(--brand-primary-rgb), 0.13);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.status-badge.status-error,
.status-badge.status-failed {
    background: rgba(184, 61, 61, 0.12);
    color: var(--dl-danger);
}

/* ---------- 历史页：任务 ID 查询条 ---------- */
.join-bar {
    display: flex;
    align-items: stretch;
    height: 36px;
    overflow: hidden;
    border: 1px solid var(--dl-border);
    border-radius: 11px;
    background: var(--bg-primary);
    transition:
        border-color 0.2s ease,
        box-shadow 0.2s ease;
}

.join-bar:focus-within {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.16);
}

.join-lead {
    flex: none;
    display: inline-flex;
    align-items: center;
    padding-left: 11px;
    color: var(--dl-text-3);
    transition: color 0.2s ease;
}

.join-bar:focus-within .join-lead {
    color: var(--brand-primary);
}

.join-field {
    flex: 1;
    min-width: 0;
    padding: 0 10px;
    border: 0;
    background: transparent;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    font-size: 12px;
    color: var(--text-primary);
    outline: none;
}

.join-field::placeholder {
    font-family: var(--font-base, inherit);
    color: var(--dl-text-3);
}

.join-go {
    flex: none;
    padding: 0 14px;
    border: 0;
    background: var(--brand-gradient);
    font-size: 12px;
    font-weight: 600;
    color: var(--text-on-brand);
    cursor: pointer;
    transition:
        filter 0.15s ease,
        opacity 0.15s ease;
}

.join-go:hover {
    filter: brightness(1.06);
}

.join-go:active {
    transform: scale(0.97);
}

/* ---------- 子组件对齐：框选工具条 / 任务列表 ---------- */
.map-downloader :deep(.extent-picker) {
    gap: 6px;
}

.map-downloader :deep(.extent-actions) {
    gap: 6px;
}

.map-downloader :deep(.extent-btn) {
    justify-content: center;
    min-height: 30px;
    padding: 0 10px;
    border-color: var(--dl-border-strong);
    border-radius: 8px;
    background: var(--bg-primary);
    font-size: 12px;
    font-weight: 600;
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.extent-btn:hover:not(:disabled)) {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.extent-btn.pick-btn) {
    border-color: transparent;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.map-downloader :deep(.extent-btn.pick-btn:hover:not(:disabled)) {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    filter: brightness(1.06);
}

.map-downloader :deep(.extent-btn.clear-btn) {
    border-color: rgba(184, 61, 61, 0.45);
    background: var(--bg-primary);
    color: var(--dl-danger);
}

.map-downloader :deep(.extent-btn.clear-btn:hover:not(:disabled)) {
    border-color: var(--dl-danger);
    background: rgba(184, 61, 61, 0.06);
    color: var(--dl-danger);
}

.map-downloader :deep(.extent-btn:disabled) {
    opacity: 0.5;
}

.map-downloader :deep(.extent-hint) {
    padding: 0 2px;
    font-size: 11px;
    color: var(--dl-text-2);
}

.map-downloader :deep(.hint-muted) {
    color: var(--dl-text-2);
}

.map-downloader :deep(.hint-success) {
    font-size: 11px;
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.my-tasks-section) {
    height: auto;
    gap: 10px;
}

.map-downloader :deep(.my-tasks-list) {
    flex: none;
    overflow: visible;
    padding-right: 0;
}

.map-downloader :deep(.header-title) {
    font-size: 13px;
    font-weight: 700;
    color: var(--toc-card-title-dark, var(--text-brand-dark));
}

.map-downloader :deep(.task-count-badge) {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.btn-icon-text) {
    border-radius: 7px;
    color: var(--dl-text-2);
}

.map-downloader :deep(.btn-icon-text:hover:not(:disabled)) {
    background: var(--toc-primary-bg-hover, rgba(var(--brand-primary-rgb), 0.1));
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.task-card) {
    border-color: var(--dl-border);
    border-radius: var(--dl-radius);
    background: var(--dl-surface);
}

.map-downloader :deep(.task-card:hover) {
    border-color: var(--dl-border-strong);
    box-shadow: 0 4px 12px rgba(var(--brand-primary-dark-rgb), 0.1);
}

.map-downloader :deep(.task-card.status-downloading),
.map-downloader :deep(.task-card.status-stitching),
.map-downloader :deep(.task-card.status-pending) {
    border-left-color: var(--brand-gold);
}

.map-downloader :deep(.task-card.status-success) {
    border-left-color: var(--brand-primary);
}

.map-downloader :deep(.task-card.status-failed) {
    border-left-color: var(--dl-danger);
}

.map-downloader :deep(.task-item-id) {
    border-color: var(--dl-border);
    background: var(--bg-primary);
    color: var(--dl-text);
}

.map-downloader :deep(.task-item-basemap) {
    border-color: var(--dl-border);
    background: var(--dl-surface-soft);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.icon-btn) {
    border-color: var(--dl-border);
    color: var(--dl-text-2);
}

.map-downloader :deep(.icon-btn:hover) {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.progress-track) {
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.map-downloader :deep(.progress-bar) {
    background: var(--brand-primary);
}

.map-downloader :deep(.status-success .progress-bar) {
    background: var(--brand-primary-dark);
}

.map-downloader :deep(.progress-meta) {
    color: var(--dl-text-2);
}

.map-downloader :deep(.empty-icon) {
    color: var(--dl-text-3);
}

.map-downloader :deep(.empty-text) {
    color: var(--dl-text-2);
}

.map-downloader :deep(.tile-count-text) {
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.task-item-actions) {
    border-top-color: var(--dl-border);
}

.map-downloader :deep(.action-btn) {
    border-color: var(--dl-border-strong);
    border-radius: 7px;
    color: var(--dl-text-2);
}

.map-downloader :deep(.action-btn:hover) {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--toc-primary, var(--brand-primary-dark));
}

.map-downloader :deep(.action-btn.primary) {
    border-color: transparent;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.map-downloader :deep(.action-btn.primary:hover) {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    filter: brightness(1.06);
}

.map-downloader :deep(.action-btn.danger) {
    border-color: rgba(184, 61, 61, 0.45);
    color: var(--dl-danger);
}

.map-downloader :deep(.action-btn.danger:hover) {
    border-color: var(--dl-danger);
    background: rgba(184, 61, 61, 0.06);
    color: var(--dl-danger);
}

/* ---------- 窄面板（容器查询：按面板自身宽度，而非视口） ---------- */
@container map-downloader (max-width: 360px) {
    .head-subtitle {
        font-size: 10.5px;
    }

    /* 窄面板下进度坞只留状态与任务 ID，底图名在「输出名称」里已可见 */
    .dock-head .chip:not(.chip-action) {
        display: none;
    }

    .foot-actions {
        width: 100%;
    }

    .foot-actions .btn {
        flex: 1;
    }
}

/* ---------- 触屏档 ---------- */
@media (pointer: coarse) {
    .segmented-btn {
        min-height: 40px;
    }

    .switch-track {
        width: 42px;
        height: 24px;
    }

    .switch-track::after {
        width: 20px;
        height: 20px;
    }

    .switch-input:checked + .switch-meta + .switch-track::after {
        transform: translateX(18px);
    }
}

/* ---------- 动效：仅在用户未要求减少动态效果时启用 ---------- */
@media (prefers-reduced-motion: no-preference) {
    .spinner {
        animation: dl-spin 0.7s linear infinite;
    }

    .bar-fill.indeterminate {
        animation: dl-slide 1.2s ease-in-out infinite;
    }

    .status-badge.status-running .status-dot,
    .status-badge.status-processing .status-dot,
    .status-badge.status-transferring .status-dot,
    .status-badge.status-pending .status-dot,
    .status-badge.status-downloading .status-dot,
    .status-badge.status-stitching .status-dot {
        animation: dl-pulse 1.2s ease infinite;
    }
}

@keyframes dl-spin {
    to {
        transform: rotate(360deg);
    }
}

@keyframes dl-slide {
    from {
        transform: translateX(-100%);
    }

    to {
        transform: translateX(280%);
    }
}

@keyframes dl-pulse {
    0%,
    100% {
        opacity: 1;
    }

    50% {
        opacity: 0.35;
    }
}
</style>
