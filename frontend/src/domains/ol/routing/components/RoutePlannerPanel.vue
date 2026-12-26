<template>
    <div class="panel-shell route-planner-panel">
        <!-- 头栏：共享渐变横幅（tool-panel-theme.css 共享骨架） -->
        <div class="panel-header-bar">
            <span class="panel-header-icon">
                <Route
                    :size="16"
                    :stroke-width="1.9"
                />
            </span>
            <div class="panel-header-text">
                <div class="panel-header-title">{{ t('routing.title') }}</div>
                <div class="panel-header-subtitle">{{ t('routing.subtitle') }}</div>
            </div>
            <span
                v-if="providerBadgeText"
                class="rp-provider"
                :class="`is-${provider}`"
                :title="t('routing.providerHint')"
            >
                {{ providerBadgeText }}
            </span>
            <button
                type="button"
                class="panel-header-close"
                :aria-label="t('routing.close')"
                :title="t('routing.close')"
                @click="$emit('close')"
            >
                <X :size="14" />
            </button>
        </div>

        <!-- 交通方式：四段控件（仅改参数，点击「开始规划」才请求） -->
        <div
            class="panel-tabs rp-modes"
            role="group"
            :aria-label="t('routing.modeLabel')"
        >
            <button
                v-for="opt in modeOptions"
                :key="opt.value"
                type="button"
                class="panel-tab rp-mode"
                :class="{ active: mode === opt.value }"
                :aria-pressed="mode === opt.value"
                @click="setMode(opt.value)"
            >
                <Car
                    v-if="opt.value === 'drive'"
                    :size="14"
                    :stroke-width="2"
                />
                <Bus
                    v-else-if="opt.value === 'transit'"
                    :size="14"
                    :stroke-width="2"
                />
                <Footprints
                    v-else-if="opt.value === 'walk'"
                    :size="14"
                    :stroke-width="2"
                />
                <Bike
                    v-else
                    :size="14"
                    :stroke-width="2"
                />
                <span class="rp-mode-label">{{ opt.label }}</span>
            </button>
        </div>

        <!-- 数据源：用户可选高德 / 天地图（默认高德），切换不自动请求 -->
        <div class="rp-provider-select">
            <span class="rp-provider-select-label">{{ t('routing.providerSelectLabel') }}</span>
            <div
                class="panel-tabs rp-providers"
                role="group"
                :aria-label="t('routing.providerSelectLabel')"
            >
                <button
                    v-for="opt in providerOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab rp-provider-btn"
                    :class="{ active: selectedProvider === opt.value }"
                    :aria-pressed="selectedProvider === opt.value"
                    @click="setProvider(opt.value)"
                >
                    {{ opt.label }}
                </button>
            </div>
        </div>

        <!-- 起终点：一个表面内两行 + 交换钮 -->
        <section class="panel-surface rp-endpoints">
            <MapPointPickerCard
                :pick-mode="pickMode"
                :start-point="startPoint"
                :end-point="endPoint"
                :start-address="startAddress"
                :end-address="endAddress"
                :tianditu-tk="token"
                theme="bus"
                :start-label="t('routing.setStartShort')"
                :end-label="t('routing.setEndShort')"
                :start-picking-text="t('routing.startHint')"
                :end-picking-text="t('routing.endHint')"
                :start-title="t('routing.start')"
                :end-title="t('routing.end')"
                :search-placeholder="t('routing.searchPlaceholder')"
                @pick-start="enablePick('start')"
                @pick-end="enablePick('end')"
                @select-start-result="onSelectStartResult"
                @select-end-result="onSelectEndResult"
            />
            <button
                type="button"
                class="rp-swap"
                :disabled="!startPoint && !endPoint"
                @click="swapPoints"
            >
                <ArrowUpDown
                    :size="13"
                    :stroke-width="2"
                />
                <span>{{ t('routing.swap') }}</span>
            </button>
        </section>

        <!-- 途经点（仅两家原生支持的驾车模式展示；支持搜索与地图点选、调序） -->
        <RouteWaypointEditor
            v-if="showWaypoints"
            :items="waypointItems"
            :token="token"
            :start-point-pick="startPointPick"
            @change="onWaypointsChange"
        />

        <!-- 偏好（仅驾车 / 公交；选项随「方式 × 数据源」变化）+ 主操作 -->
        <section class="rp-plan-bar">
            <div
                v-if="preferenceOptions.length"
                class="panel-tabs rp-strategy"
                role="group"
                :aria-label="t('routing.preferenceLabel')"
            >
                <button
                    v-for="opt in preferenceOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab"
                    :class="{ active: preference === opt.value }"
                    :title="opt.title"
                    :aria-pressed="preference === opt.value"
                    @click="setPreference(opt.value)"
                >
                    {{ opt.label }}
                </button>
            </div>
            <button
                type="button"
                class="panel-btn panel-btn-primary rp-go"
                :class="{ 'is-busy': planning }"
                :disabled="planning"
                @click="startPlan"
            >
                <LoaderCircle
                    v-if="planning"
                    :size="14"
                    :stroke-width="2.2"
                />
                <Route
                    v-else
                    :size="14"
                    :stroke-width="2"
                />
                <span>{{ planButtonText }}</span>
            </button>
        </section>

        <!-- 高德独有能力：车辆类型 / 轮渡（仅高德驾车；天地图无对应参数，隐藏） -->
        <div
            v-if="showAmapDriveExtras"
            class="rp-provider-select"
        >
            <span class="rp-provider-select-label">{{ t('routing.cartypeLabel') }}</span>
            <div
                class="panel-tabs rp-providers"
                role="group"
                :aria-label="t('routing.cartypeLabel')"
            >
                <button
                    v-for="opt in cartypeOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab rp-provider-btn"
                    :class="{ active: cartype === opt.value }"
                    :aria-pressed="cartype === opt.value"
                    @click="setCartype(opt.value)"
                >
                    {{ opt.label }}
                </button>
            </div>
        </div>
        <div
            v-if="showAmapDriveExtras"
            class="rp-provider-select"
        >
            <span class="rp-provider-select-label">{{ t('routing.ferryLabel') }}</span>
            <div
                class="panel-tabs rp-providers"
                role="group"
                :aria-label="t('routing.ferryLabel')"
            >
                <button
                    v-for="opt in ferryOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab rp-provider-btn"
                    :class="{ active: ferry === opt.value }"
                    :aria-pressed="ferry === opt.value"
                    @click="setFerry(opt.value)"
                >
                    {{ opt.label }}
                </button>
            </div>
        </div>

        <!-- 高德驾车限行号牌（province + number，成对填写后参与限行规避） -->
        <div
            v-if="showAmapDriveExtras"
            class="rp-provider-select"
        >
            <span class="rp-provider-select-label">{{ t('routing.plateLabel') }}</span>
            <div class="rp-inline-inputs">
                <input
                    v-model="province"
                    type="text"
                    class="rp-text-input rp-province-input"
                    maxlength="2"
                    :placeholder="t('routing.provincePlaceholder')"
                    :aria-label="t('routing.plateLabel')"
                    @input="markExtrasChanged"
                />
                <input
                    v-model="plateNumber"
                    type="text"
                    class="rp-text-input"
                    maxlength="12"
                    :placeholder="t('routing.plateNumberPlaceholder')"
                    :aria-label="t('routing.plateNumberPlaceholder')"
                    @input="markExtrasChanged"
                />
            </div>
        </div>

        <!-- 高德驾车避让区域（avoidpolygons：地图连续点选绘制 + 坐标文本添加） -->
        <section
            v-if="showAmapDriveExtras"
            class="panel-surface rp-avoid"
        >
            <div class="rp-avoid-head">
                <span class="rp-provider-select-label">{{ t('routing.avoidLabel') }}</span>
                <span class="rp-avoid-count">{{ avoidPolygons.length }}/32</span>
            </div>
            <div class="rp-avoid-btns">
                <button
                    type="button"
                    class="rp-avoid-btn"
                    :class="{ 'is-active': avoidDrawing }"
                    @click="toggleAvoidDraw"
                >
                    <Crosshair :size="13" />
                    <span>{{ avoidDrawing ? t('routing.avoidCancel') : t('routing.avoidDrawStart') }}</span>
                </button>
                <button
                    v-if="avoidDrawing || avoidDraft.length"
                    type="button"
                    class="rp-avoid-btn"
                    :disabled="!avoidDraft.length"
                    @click="undoAvoidVertex"
                >
                    {{ t('routing.avoidUndoPoint') }}
                </button>
                <button
                    v-if="avoidDrawing || avoidDraft.length"
                    type="button"
                    class="rp-avoid-btn is-primary"
                    :disabled="avoidDraft.length < 3"
                    @click="finishAvoidPolygon"
                >
                    {{ t('routing.avoidFinish') }}
                </button>
            </div>
            <div
                v-if="avoidDrawing || avoidDraft.length"
                class="rp-avoid-tip"
            >
                {{ avoidDrawing ? t('routing.avoidDrawingHint') : '' }}
                {{ t('routing.avoidDraftCount', { n: avoidDraft.length }) }}
            </div>
            <div class="rp-avoid-input-row">
                <input
                    v-model="avoidInputText"
                    type="text"
                    class="rp-text-input"
                    :placeholder="t('routing.avoidInputPlaceholder')"
                    @keydown.enter.prevent="addAvoidFromText"
                />
                <button
                    type="button"
                    class="rp-avoid-btn"
                    :disabled="!avoidInputText.trim()"
                    @click="addAvoidFromText"
                >
                    {{ t('routing.avoidAddInput') }}
                </button>
            </div>
            <div
                v-if="avoidHint"
                class="rp-avoid-hint"
                role="status"
            >
                {{ avoidHint }}
            </div>
            <div
                v-if="avoidCards.length"
                class="rp-avoid-chips"
            >
                <span
                    v-for="card in avoidCards"
                    :key="card.index"
                    class="rp-avoid-chip"
                >
                    <button
                        type="button"
                        class="rp-avoid-chip-label"
                        :title="t('routing.avoidFocusHint')"
                        @click="focusAvoidPolygon(card.index)"
                    >
                        {{ card.label }}
                    </button>
                    <button
                        type="button"
                        class="rp-avoid-chip-x"
                        :title="t('routing.remove')"
                        :aria-label="t('routing.remove')"
                        @click="removeAvoidPolygon(card.index)"
                    >
                        <X :size="12" />
                    </button>
                </span>
            </div>
        </section>

        <!-- 高德独有能力：夜班车 + 出发日期/时间（仅高德公交） -->
        <div
            v-if="showAmapTransitExtras"
            class="rp-provider-select"
        >
            <span class="rp-provider-select-label">{{ t('routing.nightflagLabel') }}</span>
            <div
                class="panel-tabs rp-providers"
                role="group"
                :aria-label="t('routing.nightflagLabel')"
            >
                <button
                    v-for="opt in nightflagOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab rp-provider-btn"
                    :class="{ active: nightflag === opt.value }"
                    :aria-pressed="nightflag === opt.value"
                    @click="setNightflag(opt.value)"
                >
                    {{ opt.label }}
                </button>
            </div>
        </div>
        <div
            v-if="showAmapTransitExtras"
            class="rp-provider-select"
        >
            <span class="rp-provider-select-label">{{ t('routing.transitTimeLabel') }}</span>
            <div class="rp-inline-inputs">
                <input
                    :value="transitDate"
                    type="date"
                    class="rp-text-input"
                    :aria-label="t('routing.transitDateAria')"
                    @input="onTransitDateInput"
                />
                <input
                    :value="transitTime"
                    type="time"
                    class="rp-text-input"
                    :aria-label="t('routing.transitTimeAria')"
                    @input="onTransitTimeInput"
                />
                <button
                    v-if="transitDate || transitTime"
                    type="button"
                    class="rp-avoid-btn rp-clear-btn"
                    :title="t('routing.transitScheduleClear')"
                    :aria-label="t('routing.transitScheduleClear')"
                    @click="clearTransitSchedule"
                >
                    <X :size="13" />
                </button>
            </div>
        </div>

        <!-- 参数已变更提示（有旧结果但尚未按新条件重新规划） -->
        <div
            v-if="showStaleHint"
            class="rp-stale"
            role="status"
        >
            {{ t('routing.staleHint') }}
        </div>

        <!-- 降级提示：未显式指定数据源而自动降级时显式告知 -->
        <div
            v-if="fallbackNotice"
            class="panel-error rp-notice"
            role="status"
        >
            <TriangleAlert
                :size="13"
                :stroke-width="2"
            />
            <span>{{ fallbackNotice }}</span>
        </div>

        <!-- 错误（附换源重试按钮） -->
        <div
            v-if="errorMsg"
            class="panel-error rp-error"
            role="alert"
        >
            <TriangleAlert
                :size="13"
                :stroke-width="2"
            />
            <div class="rp-error-body">
                <span>{{ errorMsg }}</span>
                <button
                    v-if="canRetryOtherProvider"
                    type="button"
                    class="rp-error-retry"
                    @click="retryWithOtherProvider"
                >
                    {{ retryOtherProviderLabel }}
                </button>
            </div>
        </div>

        <!-- 结果区：候选方案 → 摘要 → 按腿分组的步骤 -->
        <div
            v-if="planCards.length"
            class="rp-results"
        >
            <section
                v-if="planCards.length > 1"
                class="panel-surface rp-plans"
            >
                <div class="panel-surface-title">
                    <span class="rp-dot"></span>
                    <span>{{ t('routing.plansTitle') }}</span>
                    <span class="rp-count">{{ planCards.length }}</span>
                </div>
                <div class="rp-plan-list">
                    <button
                        v-for="card in planCards"
                        :key="card.id"
                        type="button"
                        class="rp-plan"
                        :class="{ active: card.index === selectedPlanIndex }"
                        @click="selectPlan(card.index)"
                    >
                        <span class="rp-plan-index">{{ card.index + 1 }}</span>
                        <span class="rp-plan-body">
                            <span
                                class="rp-plan-name"
                                :title="card.summary"
                            >{{ card.summary }}</span>
                            <span class="rp-plan-meta">
                                {{ card.distanceText }}
                                <template v-if="card.costText"> · {{ card.costText }}</template>
                            </span>
                        </span>
                        <span class="rp-plan-time">{{ card.durationText }}</span>
                    </button>
                </div>
            </section>

            <section class="panel-surface rp-summary">
                <div class="panel-surface-title">
                    <span class="rp-dot"></span>
                    <span>{{ t('routing.summaryTitle') }}</span>
                </div>
                <div class="rp-metrics">
                    <div
                        v-for="item in summaryItems"
                        :key="item.key"
                        class="rp-metric"
                    >
                        <span class="rp-metric-label">{{ item.label }}</span>
                        <span class="rp-metric-value">{{ item.value }}</span>
                    </div>
                </div>
                <div
                    v-if="trafficSummary.length"
                    class="rp-traffic"
                >
                    <span
                        v-for="item in trafficSummary"
                        :key="item.level"
                        class="rp-traffic-item"
                        :class="`is-${item.level}`"
                    >
                        <i class="rp-traffic-swatch"></i>
                        {{ item.label }} {{ item.distanceText }}
                    </span>
                </div>
            </section>

            <section
                ref="stepsSectionEl"
                class="panel-surface rp-steps"
            >
                <div class="panel-surface-title">
                    <span class="rp-dot"></span>
                    <span>{{ t('routing.stepsTitle') }}</span>
                    <span class="rp-count">{{ selectedPlan ? selectedPlan.steps.length : 0 }}</span>
                </div>
                <div
                    v-if="hasPlayableSteps"
                    class="rp-tour"
                    role="group"
                    :aria-label="t('routing.tour.controlsAria')"
                >
                    <div class="rp-tour-controls">
                        <button
                            type="button"
                            class="rp-tour-play"
                            :class="{ 'is-playing': tourIsPlaying }"
                            @click="toggleStepTour"
                        >
                            <Pause
                                v-if="tourIsPlaying"
                                :size="13"
                            />
                            <RotateCcw
                                v-else-if="tourIsCompleted"
                                :size="13"
                            />
                            <Play
                                v-else
                                :size="13"
                            />
                            <span>{{ tourPlayLabel }}</span>
                        </button>
                        <button
                            type="button"
                            class="rp-tour-btn"
                            :disabled="!tourCanPrev"
                            :title="t('routing.tour.prev')"
                            :aria-label="t('routing.tour.prev')"
                            @click="stepTourPrev"
                        >
                            <SkipBack :size="13" />
                        </button>
                        <button
                            type="button"
                            class="rp-tour-btn"
                            :disabled="!tourCanNext"
                            :title="t('routing.tour.next')"
                            :aria-label="t('routing.tour.next')"
                            @click="stepTourNext"
                        >
                            <SkipForward :size="13" />
                        </button>
                        <button
                            type="button"
                            class="rp-tour-btn"
                            :disabled="!tourIsActive && !tourIsCompleted"
                            :title="t('routing.tour.stop')"
                            :aria-label="t('routing.tour.stop')"
                            @click="stopStepTour"
                        >
                            <Square :size="12" />
                        </button>
                        <button
                            type="button"
                            class="rp-tour-speed"
                            :aria-label="t('routing.tour.speedAria', { speed: tourSpeed })"
                            :title="t('routing.tour.speedAria', { speed: tourSpeed })"
                            @click="cycleTourSpeed"
                        >
                            {{ tourSpeed }}×
                        </button>
                    </div>
                    <div
                        v-if="tourIsActive || tourIsCompleted"
                        class="rp-tour-status"
                    >
                        <div class="rp-tour-track">
                            <div
                                class="rp-tour-fill"
                                :style="{ width: `${tourProgressPercent}%` }"
                            ></div>
                        </div>
                        <div class="rp-tour-meta">
                            <span class="rp-tour-count">{{ tourProgressText }}</span>
                            <span
                                v-if="tourActiveStepText && !tourIsCompleted"
                                class="rp-tour-caption"
                                :title="tourActiveStepText"
                            >{{ tourActiveStepText }}</span>
                        </div>
                    </div>
                </div>
                <div
                    v-for="group in legGroups"
                    :key="group.legIndex"
                    class="rp-leg"
                >
                    <div
                        class="rp-leg-head"
                        :class="`is-${group.kind}`"
                    >
                        <span class="rp-leg-name">{{ group.title }}</span>
                        <span class="rp-leg-meta">
                            {{ group.durationText }}
                            <template v-if="group.distanceText"> · {{ group.distanceText }}</template>
                        </span>
                    </div>
                    <ul class="rp-timeline">
                        <li
                            v-for="step in group.steps"
                            :key="step.index"
                        >
                            <button
                                type="button"
                                class="rp-step"
                                :class="{
                                    active: activeStepIndex === step.index,
                                    'is-tour-playing': tourIsPlaying && activeStepIndex === step.index,
                                }"
                                :data-step-index="step.index"
                                @click="selectStep(step.index)"
                                @mouseenter="previewStep(step.index)"
                                @mouseleave="clearStepPreview()"
                            >
                                <span class="rp-node">{{ step.number }}</span>
                                <span class="rp-step-body">
                                    <span class="rp-step-text">{{ step.text }}</span>
                                    <span
                                        v-if="step.approximate"
                                        class="rp-step-flag"
                                    >
                                        {{ t('routing.approximateHint') }}
                                    </span>
                                    <span
                                        v-if="step.distanceText || step.durationText"
                                        class="rp-step-meta"
                                    >
                                        {{ step.distanceText }}
                                        <template v-if="step.durationText"> · {{ step.durationText }}</template>
                                    </span>
                                </span>
                            </button>
                        </li>
                    </ul>
                </div>
            </section>
        </div>

        <!-- 空态 -->
        <div
            v-else-if="!planning && !errorMsg"
            class="rp-empty"
        >
            <Route :size="18" />
            <span>{{ t('routing.emptyHint') }}</span>
        </div>
    </div>
</template>

<script lang="ts" src="./RoutePlannerPanel.ts"></script>

<style scoped>
/* 路线规划面板（驾车 / 公交 / 步行 / 骑行）

   窄侧栏优先：宽度自适应走容器查询，不按视口断点拍脑袋。
   层次手法：表面去描边（.panel-surface）+ 分层投影；颜色一律走 theme.css 令牌。 */
.route-planner-panel {
    height: 100%;
    min-width: 0;
    gap: 12px;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb), 0.07) 0%,
            rgba(var(--brand-primary-rgb), 0.025) 100%
        ),
        var(--bg-primary);
    container-type: inline-size;
    container-name: route-planner;
}

/* ===== 数据源徽标 ===== */
.rp-provider {
    flex-shrink: 0;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.5;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

/* ===== 交通方式 ===== */
.rp-modes .panel-tab {
    min-height: 32px;
    white-space: nowrap;
}

.rp-mode-label {
    overflow: hidden;
    text-overflow: ellipsis;
}

/* ===== 数据源选择 ===== */
.rp-provider-select {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 2px;
    min-width: 0;
}

.rp-provider-select-label {
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
}

.rp-providers {
    flex: 1;
    min-width: 0;
}

.rp-provider-btn {
    flex: 1;
    justify-content: center;
    min-height: 28px;
    font-size: 12px;
    white-space: nowrap;
}

/* ===== 表面 ===== */
.rp-endpoints,
.rp-plans,
.rp-steps,
.rp-summary {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    min-width: 0;
}

.rp-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.rp-count {
    margin-left: auto;
    min-width: 20px;
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-size: 11px;
    font-weight: 700;
    text-align: center;
    font-variant-numeric: tabular-nums;
}

/* ===== 起终点交换 ===== */
.rp-swap {
    align-self: flex-end;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.rp-swap:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.rp-swap:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

/* ===== 偏好 + 主操作 ===== */
.rp-plan-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}

.rp-strategy {
    flex-wrap: wrap;
}

.rp-strategy .panel-tab {
    flex: 1 1 82px;
    min-width: 0;
    padding: 6px 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* ===== 高德扩展参数：号牌 / 避让区域 / 出发时间 ===== */
.rp-inline-inputs {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
}

.rp-text-input {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    height: 30px;
    padding: 0 8px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    border-radius: 7px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 12px;
    font-family: inherit;
}

.rp-province-input {
    max-width: 96px;
    flex: 0 0 96px;
}

.rp-avoid {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    min-width: 0;
}

.rp-avoid-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.rp-avoid-count {
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    font-variant-numeric: tabular-nums;
}

.rp-avoid-btns {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.rp-avoid-input-row {
    display: flex;
    gap: 6px;
    min-width: 0;
}

.rp-avoid-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
}

.rp-avoid-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}

.rp-avoid-btn.is-active {
    background: var(--brand-primary);
    color: var(--text-on-brand);
}

.rp-avoid-btn.is-primary {
    background: rgba(var(--brand-primary-rgb), 0.2);
    font-weight: 700;
}

.rp-clear-btn {
    flex-shrink: 0;
    padding: 0 8px;
}

.rp-avoid-tip {
    font-size: 11px;
    color: var(--warning-dark);
    line-height: 1.4;
}

.rp-avoid-hint {
    font-size: 11px;
    color: var(--danger-dark);
    line-height: 1.4;
}

.rp-avoid-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.rp-avoid-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 6px 3px 9px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--text-primary);
    font-size: 11px;
}

.rp-avoid-chip-label {
    border: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
}

.rp-avoid-chip-label:hover {
    color: var(--brand-primary-dark);
    text-decoration: underline;
}

.rp-avoid-chip-x {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
}

.rp-avoid-chip-x:hover {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--danger-dark);
}

@media (pointer: coarse) {
    .rp-text-input,
    .rp-avoid-btn {
        min-height: 40px;
    }

    .rp-clear-btn {
        min-width: 40px;
        min-height: 40px;
    }

    .rp-avoid-chip-label {
        min-height: 40px;
        display: inline-flex;
        align-items: center;
    }

    .rp-avoid-chip-x {
        min-width: 40px;
        min-height: 40px;
        margin: -10px -8px -10px 0;
    }
}

.rp-go {
    width: 100%;
    min-height: 36px;
}

/* 忙碌态：图标旋转挂在有实体内容的 SVG 上 */
.rp-go.is-busy svg {
    animation: rp-spin 0.9s linear infinite;
}

@keyframes rp-spin {
    to {
        transform: rotate(360deg);
    }
}

/* ===== 状态 ===== */
.rp-error,
.rp-notice {
    color: var(--danger-dark);
    line-height: 1.5;
}

.rp-notice {
    color: var(--warning-dark);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

.rp-error {
    align-items: flex-start;
    flex-wrap: nowrap;
}

.rp-stale {
    font-size: 12px;
    line-height: 1.5;
    color: var(--warning-dark);
    padding: 0 4px;
}

.rp-error-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
}

.rp-error-retry {
    padding: 4px 10px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.rp-error-retry:hover {
    background: rgba(var(--brand-primary-rgb), 0.22);
}

.rp-error-retry:focus-visible,
.rp-provider-btn:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 1px;
}

.rp-error svg,
.rp-notice svg {
    flex-shrink: 0;
    margin-top: 2px;
}

.rp-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 22px 16px;
    text-align: center;
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-secondary);
}

.rp-empty svg {
    color: rgba(var(--brand-primary-rgb), 0.5);
}

/* ===== 结果区 ===== */
.rp-results {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    min-width: 0;
}

/* 候选方案 */
.rp-plan-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.rp-plan {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
    color: inherit;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        box-shadow 0.15s ease;
}

.rp-plan:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

/* 选中态：内嵌环状阴影承载状态 */
.rp-plan.active {
    background: rgba(var(--brand-primary-rgb), 0.08);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.38);
}

.rp-plan-index {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.rp-plan.active .rp-plan-index {
    color: var(--text-on-brand);
    background: var(--brand-primary-dark);
}

.rp-plan-body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.rp-plan-name {
    font-size: 13px;
    font-weight: 700;
    line-height: 1.35;
    color: var(--text-primary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.rp-plan-meta {
    font-size: 11px;
    color: var(--text-secondary);
}

.rp-plan-time {
    flex-shrink: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

/* 摘要指标 */
.rp-metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
    gap: 8px;
    min-width: 0;
}

.rp-metric {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
    min-width: 0;
}

.rp-metric-label {
    font-size: 11px;
    color: var(--text-secondary);
}

.rp-metric-value {
    font-size: 14px;
    font-weight: 700;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 路况图例 */
.rp-traffic {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    font-size: 11px;
    color: var(--text-secondary);
}

.rp-traffic-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.rp-traffic-swatch {
    width: 14px;
    height: 3px;
    border-radius: 2px;
    background: var(--route-traffic-unknown);
}

.rp-traffic-item.is-smooth .rp-traffic-swatch {
    background: var(--route-traffic-smooth);
}

.rp-traffic-item.is-slow .rp-traffic-swatch {
    background: var(--route-traffic-slow);
}

.rp-traffic-item.is-congested .rp-traffic-swatch {
    background: var(--route-traffic-congested);
}

.rp-traffic-item.is-severe .rp-traffic-swatch {
    background: var(--route-traffic-severe);
}

/* 分腿标题 */
.rp-leg {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.rp-leg + .rp-leg {
    padding-top: 8px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
}

.rp-leg-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 2px 2px 4px;
    min-width: 0;
}

.rp-leg-name {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.rp-leg-meta {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

/* 步骤时间轴 */
.rp-timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    min-width: 0;
}

.rp-step {
    position: relative;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.rp-step:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.rp-step.active {
    background: rgba(var(--brand-primary-rgb), 0.07);
}

.rp-plan:focus-visible,
.rp-step:focus-visible,
.rp-swap:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 1px;
}

/* 轴线：结构性线条，起止于首末节点圆心 */
.rp-step::before {
    content: '';
    position: absolute;
    left: 19px;
    top: 0;
    bottom: 0;
    width: 2px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
}

.rp-timeline > li:first-child .rp-step::before {
    top: 18px;
}

.rp-timeline > li:last-child .rp-step::before {
    bottom: calc(100% - 18px);
}

.rp-node {
    position: relative;
    flex-shrink: 0;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--brand-primary-dark);
    background: var(--bg-primary);
    box-shadow: inset 0 0 0 1.5px rgba(var(--brand-primary-rgb), 0.4);
}

.rp-step.active .rp-node {
    color: var(--text-on-brand);
    background: var(--brand-primary-dark);
    box-shadow: none;
}

.rp-step-body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.rp-step-text {
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--text-primary);
    overflow-wrap: anywhere;
}

.rp-step-flag {
    font-size: 11px;
    color: var(--warning-dark);
}

.rp-step-meta {
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

/* ===== 导航步骤逐步演示控制条 ===== */
.rp-tour {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.055);
}

.rp-tour-controls {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
}

.rp-tour-play {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 30px;
    padding: 0 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 0;
    border-radius: 8px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
}

.rp-tour-play.is-playing {
    background: var(--brand-primary-dark);
}

.rp-tour-btn,
.rp-tour-speed {
    flex-shrink: 0;
    min-width: 30px;
    min-height: 30px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
}

.rp-tour-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

.rp-tour-play:focus-visible,
.rp-tour-btn:focus-visible,
.rp-tour-speed:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 1px;
}

.rp-tour-status {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.rp-tour-track {
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    overflow: hidden;
}

.rp-tour-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--brand-primary);
    transition: width 0.25s ease;
}

.rp-tour-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: 11px;
    color: var(--text-secondary);
}

.rp-tour-count {
    flex-shrink: 0;
    font-weight: 700;
    color: var(--brand-primary-dark);
    font-variant-numeric: tabular-nums;
}

.rp-tour-caption {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.rp-step.is-tour-playing {
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.4);
}

@media (pointer: coarse) {
    .rp-tour-play,
    .rp-tour-btn,
    .rp-tour-speed {
        min-height: 40px;
        min-width: 40px;
    }
}

/* 窄侧栏：交通方式只留图标，摘要指标两列 */
@container route-planner (max-width: 340px) {
    .rp-mode-label {
        display: none;
    }
}
</style>
