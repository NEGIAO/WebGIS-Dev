<template>
    <div
        class="panel-shell route-planner-panel"
        :class="`is-${mode}`"
    >
        <!-- 头栏：共享渐变横幅（tool-panel-theme.css 共享骨架） -->
        <div class="panel-header-bar">
            <span class="panel-header-icon">
                <Bus
                    v-if="mode === 'bus'"
                    :size="16"
                    :stroke-width="1.9"
                />
                <Car
                    v-else
                    :size="16"
                    :stroke-width="1.9"
                />
            </span>
            <div class="panel-header-text">
                <div class="panel-header-title">{{ mode === 'bus' ? t('routing.busTitle') : t('routing.driveTitle') }}</div>
                <div class="panel-header-subtitle">
                    {{ mode === 'bus' ? t('routing.busSubtitle') : t('routing.driveSubtitle') }}
                </div>
            </div>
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

        <!-- 起终点：一个表面内两行（起点 / 终点），窄侧栏不再双列挤压 -->
        <section class="panel-surface rp-endpoints">
            <MapPointPickerCard
                :pick-mode="pickMode"
                :start-point="startPoint"
                :end-point="endPoint"
                :start-address="startAddress"
                :end-address="endAddress"
                :tianditu-tk="token"
                :theme="mode"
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
        </section>

        <!-- 策略分段 + 主操作 -->
        <section class="rp-plan-bar">
            <div
                class="panel-tabs rp-strategy"
                role="group"
                :aria-label="mode === 'bus' ? t('routing.busStrategy') : t('routing.driveStrategy')"
            >
                <button
                    v-for="opt in strategyOptions"
                    :key="opt.value"
                    type="button"
                    class="panel-tab"
                    :class="{ active: strategy === opt.value }"
                    :aria-pressed="strategy === opt.value"
                    @click="strategy = opt.value"
                >
                    {{ opt.label }}
                </button>
            </div>
            <button
                type="button"
                class="panel-btn panel-btn-primary rp-go"
                :class="{ 'is-busy': planning }"
                :disabled="planning"
                @click="mode === 'bus' ? startTransitPlan() : startDriveSearch()"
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

        <!-- 状态：错误（取点提示由起终点行内联承载，不再与错误共用一行） -->
        <div
            v-if="errorMsg"
            class="panel-error rp-error"
            role="alert"
        >
            <TriangleAlert
                :size="13"
                :stroke-width="2"
            />
            <span>{{ errorMsg }}</span>
        </div>

        <!-- 结果区：公交 = 候选路线 + 分段步骤；驾车 = 概览 + 导航步骤 -->
        <template v-if="mode === 'bus'">
            <div
                v-if="!routes.length && !errorMsg"
                class="rp-empty"
            >
                <Route :size="18" />
                <span>{{ t('routing.busEmpty') }}</span>
            </div>

            <div
                v-else-if="routes.length"
                class="rp-results is-bus"
            >
                <section class="panel-surface rp-plans">
                    <div class="panel-surface-title rp-title">
                        <span class="rp-dot"></span>
                        <span>{{ t('routing.candidateRoutes') }}</span>
                        <span class="rp-count">{{ routes.length }}</span>
                    </div>

                    <div class="rp-plan-list">
                        <button
                            v-for="(route, idx) in routes"
                            :key="route.id"
                            type="button"
                            class="rp-plan"
                            :class="{ active: selectedRouteIndex === idx }"
                            :aria-pressed="selectedRouteIndex === idx"
                            @click="handleSelectRoute(route, idx)"
                        >
                            <span class="rp-plan-index">{{ idx + 1 }}</span>
                            <span class="rp-plan-body">
                                <span class="rp-plan-name">{{ route.lineName }}</span>
                                <span class="rp-plan-meta">{{ t('routing.mileage', { text: route.distanceText }) }}</span>
                            </span>
                            <span class="rp-plan-time">{{ t('routing.durationMinutes', { n: route.time }) }}</span>
                        </button>
                    </div>
                </section>

                <section class="panel-surface rp-steps">
                    <div class="panel-surface-title rp-title">
                        <span class="rp-dot"></span>
                        <span>{{ t('routing.navSteps') }}</span>
                        <span
                            v-if="selectedRoute?.steps?.length"
                            class="rp-count"
                            >{{ selectedRoute.steps.length }}</span
                        >
                    </div>

                    <p
                        v-if="!selectedRoute"
                        class="rp-hint"
                    >
                        {{ t('routing.busSelectPlanHint') }}
                    </p>
                    <ol
                        v-else-if="selectedRoute.steps?.length"
                        class="rp-timeline"
                    >
                        <li
                            v-for="(step, stepIndex) in selectedRoute.steps"
                            :key="`${selectedRoute.id}_${stepIndex}`"
                        >
                            <button
                                type="button"
                                class="rp-step"
                                :class="{
                                    active: selectedBusStepIndex === stepIndex,
                                    'is-walk': step.segmentType === 1,
                                }"
                                @mouseenter="handlePreviewStep(stepIndex)"
                                @mouseleave="clearStepPreview"
                                @click="handleSelectStep(stepIndex)"
                            >
                                <span class="rp-node">{{ stepIndex + 1 }}</span>
                                <span class="rp-step-body">
                                    <span class="rp-step-title">
                                        <span class="rp-step-mode">{{ step.modeText }}</span>
                                        <span
                                            v-if="step.segmentName !== step.modeText"
                                            class="rp-step-name"
                                            >{{ step.segmentName }}</span
                                        >
                                    </span>
                                    <span class="rp-step-sub">{{ step.startName }} → {{ step.endName }}</span>
                                </span>
                                <span class="rp-step-metrics">
                                    <span class="rp-step-time">{{ t('routing.durationMinutes', { n: step.time }) }}</span>
                                    <span class="rp-step-dist">{{ step.distanceText }}</span>
                                </span>
                            </button>
                        </li>
                    </ol>
                    <p
                        v-else
                        class="rp-hint"
                    >
                        {{ t('routing.busNoSegmentSteps') }}
                    </p>
                </section>
            </div>
        </template>

        <template v-else>
            <div
                v-if="!routeResult && !errorMsg"
                class="rp-empty"
            >
                <Route :size="18" />
                <span>{{ t('routing.driveEmptyHint') }}</span>
            </div>

            <div
                v-else-if="routeResult"
                class="rp-results is-drive"
            >
                <section class="panel-surface rp-summary">
                    <div class="rp-metric">
                        <span class="rp-metric-label">{{ t('routing.totalDuration') }}</span>
                        <span class="rp-metric-value is-strong">{{ routeResult.durationText }}</span>
                    </div>
                    <div class="rp-metric">
                        <span class="rp-metric-label">{{ t('routing.totalDistance') }}</span>
                        <span class="rp-metric-value">{{ routeResult.distanceText }}</span>
                    </div>
                </section>

                <section class="panel-surface rp-steps">
                    <div class="panel-surface-title rp-title">
                        <span class="rp-dot"></span>
                        <span>{{ t('routing.navSteps') }}</span>
                        <span
                            v-if="routeResult.steps.length"
                            class="rp-count"
                            >{{ routeResult.steps.length }}</span
                        >
                    </div>

                    <ol
                        v-if="routeResult.steps.length"
                        class="rp-timeline"
                    >
                        <li
                            v-for="(step, index) in routeResult.steps"
                            :key="`${index}_${step.text.slice(0, 20)}`"
                        >
                            <button
                                type="button"
                                class="rp-step is-colored"
                                :class="{ active: selectedDriveStepIndex === index }"
                                :style="{ '--step-color': getStepColor(index) }"
                                @mouseenter="handlePreviewDriveStep(index)"
                                @mouseleave="clearDriveStepPreview"
                                @click="handleSelectDriveStep(index)"
                            >
                                <span class="rp-node">{{ index + 1 }}</span>
                                <span class="rp-step-body">
                                    <span class="rp-step-text">{{ step.text }}</span>
                                </span>
                            </button>
                        </li>
                    </ol>
                    <p
                        v-else
                        class="rp-hint"
                    >
                        {{ t('routing.driveEmpty') }}
                    </p>
                </section>
            </div>
        </template>

        <!-- 调试信息：收进折叠区并置于末尾，不占主流程（默认收起） -->
        <details class="panel-disclosure rp-debug">
            <summary>{{ t('routing.debugInfo') }}</summary>
            <template v-if="mode === 'bus'">
                <div class="rp-debug-row">
                    <span>{{ t('routing.requestStatus') }}</span><span>{{ debug.status }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.resultCode') }}</span><span>{{ debug.resultCode || '-' }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.groupCount') }}</span><span>{{ debug.groupCount }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.lineCount') }}</span><span>{{ debug.lineCount }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.requestUrl') }}</span
                    ><span class="rp-debug-text">{{ debug.requestUrl || t('routing.noRequestYet') }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.responseShape') }}</span
                    ><span class="rp-debug-text">{{ debug.responseShape || '-' }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.candidateCount') }}</span><span>{{ debug.candidateCount }}</span>
                </div>
            </template>
            <template v-else>
                <div class="rp-debug-row">
                    <span>{{ t('routing.requestStatus') }}</span><span>{{ debug.status }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.requestUrl') }}</span><span class="rp-debug-text">{{ debug.requestUrl || '-' }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>distance</span><span>{{ debug.rawDistance || '-' }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>duration</span><span>{{ debug.rawDuration || '-' }}</span>
                </div>
                <div class="rp-debug-row">
                    <span>{{ t('routing.stepCount') }}</span><span>{{ debug.stepCount }}</span>
                </div>
            </template>
            <div class="rp-debug-row">
                <span>{{ t('routing.hint') }}</span><span class="rp-debug-text">{{ debug.message || '-' }}</span>
            </div>
        </details>
    </div>
</template>

<script lang="ts" src="./RoutePlannerPanel.ts"></script>

<style scoped>
/* 路线规划面板（公交 / 驾车）
   窄侧栏优先：侧栏宽度由 sidePanelRatio 决定（默认 30% → 约 430–580px），
   宽度自适应一律走容器查询，不按视口断点拍脑袋。
   层次手法与天气看板一致：表面去描边（.panel-surface）+ 分层投影，
   调试信息收进 .panel-disclosure，面板底只留一层极淡品牌晕染。 */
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

/* 小节标题：共享 .panel-surface-title + 品牌圆点 + 数量胶囊 */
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

/* ===== 策略 + 主操作 ===== */
.rp-plan-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}

.rp-strategy .panel-tab {
    padding: 6px 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.rp-go {
    width: 100%;
    min-height: 36px;
}

/* 忙碌态：图标旋转挂在有实体内容的 SVG 上（iOS 合成约束第 2 条） */
.rp-go.is-busy svg {
    animation: rp-spin 0.9s linear infinite;
}

@keyframes rp-spin {
    to {
        transform: rotate(360deg);
    }
}

/* ===== 状态 ===== */
/* 共享 .panel-error 的 --danger 在 11px 浅红底上仅约 3.5:1，正文换深一档 */
.rp-error {
    color: var(--danger-dark);
    line-height: 1.5;
}

.rp-error svg {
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

.rp-hint {
    margin: 0;
    padding: 6px 2px;
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-secondary);
}

/* ===== 结果区 ===== */
.rp-results {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    min-width: 0;
}

/* 候选路线 */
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

/* 选中态：描边承载状态（规范第四节「语义态」例外），用内嵌环状阴影而非 border */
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
    grid-template-columns: auto minmax(0, 1fr) auto;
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

/* 键盘焦点：仅 :focus-visible 出现，不占鼠标点击态（语义态描边，规范第四节例外） */
.rp-plan:focus-visible,
.rp-step:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 1px;
}

/* 轴线：结构性线条（规范第四节例外），起止于首末节点圆心（行内边距 8 + 节点半径 10） */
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
    box-shadow: 0 0 0 4px rgba(var(--brand-primary-rgb), 0.16);
}

/* 驾车：节点环色跟随地图分段配色（--step-color 由内联样式注入），
   序号保持深色文字——配色板里的琥珀 / 天蓝对白字不足 3:1 */
.rp-step.is-colored .rp-node {
    color: var(--text-primary);
    box-shadow: inset 0 0 0 1.5px var(--step-color);
}

.rp-step.is-colored.active .rp-node {
    color: var(--text-primary);
    background: var(--bg-primary);
    box-shadow:
        inset 0 0 0 1.5px var(--step-color),
        0 0 0 4px color-mix(in srgb, var(--step-color) 22%, transparent);
}

.rp-step-body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.rp-step-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

/* 方式胶囊：文字本身即方式，不靠颜色单独承载语义 */
.rp-step-mode {
    flex-shrink: 0;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.rp-step.is-walk .rp-step-mode {
    color: var(--text-secondary);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.rp-step-name {
    font-size: 13px;
    font-weight: 700;
    line-height: 1.35;
    color: var(--text-primary);
}

.rp-step-sub {
    font-size: 12px;
    line-height: 1.4;
    color: var(--text-secondary);
    word-break: break-word;
}

.rp-step-text {
    font-size: 13px;
    line-height: 1.45;
    color: var(--text-primary);
}

.rp-step-metrics {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    font-variant-numeric: tabular-nums;
}

.rp-step-time {
    font-size: 12px;
    font-weight: 700;
    color: var(--text-primary);
    white-space: nowrap;
}

.rp-step-dist {
    font-size: 11px;
    color: var(--text-secondary);
    white-space: nowrap;
}

/* 驾车概览：两项指标块，靠浅底色块区分，不描边 */
.rp-summary {
    flex-direction: row;
    gap: 8px;
}

.rp-metric {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.055);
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
    word-break: break-word;
}

.rp-metric-value.is-strong {
    font-size: 16px;
    color: var(--brand-primary-dark);
}

/* ===== 调试折叠区 ===== */
.rp-debug {
    font-size: 11px;
    color: var(--text-secondary);
}

.rp-debug-row {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 8px;
    padding: 3px 0;
}

.rp-debug-row + .rp-debug-row {
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.rp-debug-row > span:last-child {
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
}

.rp-debug-text {
    word-break: break-all;
}

/* 宽面板（侧栏拖到 ≥640px）：候选路线与分段步骤左右分栏 */
@container route-planner (min-width: 640px) {
    .rp-results.is-bus {
        grid-template-columns: minmax(240px, 0.8fr) minmax(0, 1.2fr);
        align-items: start;
    }
}

/* 极窄面板（侧栏拖到 20%）：策略分段改 2×2，避免四段文字换行 */
@container route-planner (max-width: 320px) {
    .rp-endpoints,
    .rp-plans,
    .rp-steps,
    .rp-summary {
        padding: 12px;
    }

    .rp-strategy {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .rp-summary {
        flex-direction: column;
    }
}

/* 触屏基线：可点击目标 ≥40px（判据用触屏能力，不用宽度断点） */
@media (pointer: coarse) {
    .rp-go {
        min-height: 40px;
    }

    .rp-plan,
    .rp-step {
        min-height: 44px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .rp-go.is-busy svg {
        animation: none;
    }
}
</style>
