<template>
    <div class="weather-panel">
        <!-- 头栏：共享渐变横幅 + 刷新次级动作 + 关闭钮（tool-panel-theme.css 共享骨架） -->
        <div class="panel-header-bar">
            <span class="panel-header-icon">
                <CloudSun
                    :size="16"
                    :stroke-width="1.9"
                />
            </span>
            <div class="panel-header-text">
                <div class="panel-header-title">{{ t('weather.title') }}</div>
                <div class="panel-header-subtitle">{{ t('weather.subtitle') }}</div>
            </div>
            <button
                type="button"
                class="panel-header-action"
                :class="{ busy: isBusy }"
                :disabled="isBusy"
                :title="t('weather.refresh')"
                @click="refreshWeather"
            >
                <RefreshCw
                    :size="13"
                    :stroke-width="2.2"
                />
                <span>{{ isBusy ? t('weather.refreshing') : t('weather.refresh') }}</span>
            </button>
            <button
                type="button"
                class="panel-header-close"
                :aria-label="t('common.close')"
                :title="t('common.close')"
                @click="$emit('close')"
            >
                <X :size="14" />
            </button>
        </div>

        <!-- 查询区（V3.7.26）：分段切换（地图取点 / 城市名）+ 单行操作。
             adcode 手动输入已移除 —— 改为点击地图任意位置，由逆地理编码自动解析 adcode。
             侧栏默认宽度仅约 400–580px，两条独立查询条会占掉两行首屏高度；
             改为「分段 + 单行」后查询区收敛为 1 行分段 + 1 行操作。 -->
        <section class="wx-query">
            <div class="panel-tabs">
                <button
                    type="button"
                    class="panel-tab"
                    :class="{ active: queryMode === 'pick' }"
                    :disabled="isBusy"
                    @click="queryMode = 'pick'"
                >
                    <Crosshair
                        :size="12"
                        :stroke-width="2"
                    />
                    <span>{{ t('weather.queryPick') }}</span>
                </button>
                <button
                    type="button"
                    class="panel-tab"
                    :class="{ active: queryMode === 'city' }"
                    :disabled="isBusy"
                    @click="queryMode = 'city'"
                >
                    <MapPin
                        :size="12"
                        :stroke-width="2"
                    />
                    <span>{{ t('weather.queryCity') }}</span>
                </button>
            </div>

            <!-- 地图取点：等待点击时给出明确指示 + 取消出口 -->
            <div
                v-if="queryMode === 'pick'"
                class="wx-query-row"
            >
                <div
                    class="wx-pick-hint"
                    :class="{
                        active: isPicking,
                        busy: isResolvingLocation,
                        blocked: isQuotaBlocked,
                    }"
                    role="status"
                >
                    <Crosshair
                        :size="13"
                        :stroke-width="2"
                        class="wx-pick-icon"
                    />
                    <span class="wx-pick-text">
                        {{
                            isQuotaBlocked
                                ? t('weather.quotaBlockedHint')
                                : isResolvingLocation
                                  ? t('weather.pickResolving')
                                  : isPicking
                                    ? t('weather.pickWaiting')
                                    : t('weather.pickIdle')
                        }}
                    </span>
                </div>
                <button
                    v-if="isPicking"
                    type="button"
                    class="panel-btn wx-query-go"
                    @click="cancelMapPick"
                >
                    {{ t('weather.pickCancel') }}
                </button>
                <button
                    v-else
                    type="button"
                    class="panel-btn panel-btn-primary wx-query-go"
                    :disabled="isBusy || isResolvingLocation || isQuotaBlocked"
                    @click="startMapPick"
                >
                    {{ t('weather.pickStart') }}
                </button>
            </div>

            <!-- 城市名解析 -->
            <div
                v-else
                class="wx-query-row"
            >
                <input
                    v-model.trim="cityInput"
                    class="wx-input"
                    type="text"
                    :placeholder="t('weather.cityPlaceholder')"
                    @keyup.enter="resolveCityAndQuery"
                />
                <button
                    type="button"
                    class="panel-btn panel-btn-primary wx-query-go"
                    :disabled="isBusy || isQuotaBlocked"
                    @click="resolveCityAndQuery"
                >
                    {{ t('weather.resolve') }}
                </button>
            </div>

            <!-- 配额耗尽持续说明（V3.7.30）：一次性 toast 会被用户当成「自己点错位置」而忽略，
                 故在查询区给出常驻说明 —— 与「上游限流（稍后重试即可）」区分开。 -->
            <p
                v-if="isQuotaBlocked"
                class="wx-quota-note"
                role="alert"
            >
                {{ t('weather.quotaExhausted') }}
            </p>
        </section>

        <!-- 首屏骨架（V3.7.25）：实况 / 降雨 / 图表 / 预报四段结构预占。
             数据到达后整体替换为真实组件，图表区高度不塌陷；
             骨架只在「尚无实况数据」时出现，刷新（已有数据）走图表自身的 loading 遮罩。 -->
        <div
            v-if="isInitialLoading"
            class="weather-skeleton"
            role="status"
            aria-busy="true"
            :aria-label="t('weather.chartsLoading')"
        >
            <span
                class="sk sk-hero"
                aria-hidden="true"
            ></span>
            <span
                class="sk sk-rain"
                aria-hidden="true"
            ></span>
            <span
                class="sk sk-charts"
                aria-hidden="true"
            ></span>
            <span
                class="sk sk-forecast"
                aria-hidden="true"
            ></span>
        </div>

        <template v-else>
            <!-- 实况 hero 表面 + 降雨条 -->
            <WeatherLiveCards
                :weather-icon="weatherIcon"
                :live-city-label="liveCityLabel"
                :live-weather-text="liveWeatherText"
                :live-temperature-text="liveTemperatureText"
                :live-humidity-text="liveHumidityText"
                :live-wind-direction-text="liveWindDirectionText"
                :live-wind-power-text="liveWindPowerText"
                :live-report-time-text="liveReportTimeText"
                :current-adcode="weatherStore.currentAdcode"
                :rain-focus="rainFocus"
            />

            <!-- 图表区：单一表面内两张图，窄面板纵向堆叠、宽面板左右分栏 -->
            <section class="panel-surface wx-charts">
                <div class="wx-plot trend-plot">
                    <div class="panel-surface-title wx-plot-title">
                        <span class="wx-dot"></span>
                        {{ t('weather.tempTrend') }}
                    </div>
                    <div
                        ref="trendChartRef"
                        class="wx-canvas"
                    ></div>
                </div>

                <div class="wx-plot wind-plot">
                    <div class="panel-surface-title wx-plot-title">
                        <span class="wx-dot"></span>
                        {{ t('weather.windGauge') }}
                    </div>
                    <div
                        ref="windChartRef"
                        class="wx-canvas"
                    ></div>
                </div>
            </section>

            <!-- 预报行列表 + 折叠调试区 -->
            <WeatherForecastTable
                :live-weather="liveWeather"
                :forecast-weather="forecastWeather"
                :casts="casts"
                :base-api-meta="baseApiMeta"
                :forecast-api-meta="forecastApiMeta"
                :base-raw-json="baseRawJson"
                :forecast-raw-json="forecastRawJson"
            />
        </template>
    </div>
</template>

<script lang="ts" src="./WeatherChartPanel.ts"></script>

<style scoped>
/* 天气面板 - 启用容器查询
   背景纪律（V3.7.28）：原「双径向光斑 + 品牌浅绿底」在窄侧栏里会与白卡互相抢色，
   改为「自上而下的极淡品牌晕染 + 白底」——保留品牌温度，明度差全部让给卡片。 */
.weather-panel {
    height: 100%;
    width: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    box-sizing: border-box;
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb), 0.07) 0%,
            rgba(var(--brand-primary-rgb), 0.025) 100%
        ),
        var(--bg-primary);
    border-radius: 12px;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    /* 启用容器查询，让子组件根据面板宽度自适应 */
    container-type: inline-size;
    container-name: weather-panel;
}

/* ===== 查询区 ===== */
.wx-query {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}

.wx-query-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

/* 输入框描边属「表单控件」例外（视觉层次规范第四节），保留 */
.wx-input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.22);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12px;
    outline: none;
    transition:
        border-color 0.2s ease,
        box-shadow 0.2s ease;
}

.wx-input::placeholder {
    color: var(--text-muted);
}

.wx-input:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.14);
}

.wx-query-go {
    flex-shrink: 0;
    min-width: 64px;
}

/* ===== 地图取点提示条（V3.7.26）=====
   弱底承载（不占投影层级），等待点击时用品牌色描边强调，
   与视觉层次规范「描边仅用于表单控件 / 结构性分隔」的例外一致。 */
.wx-pick-hint {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    background: rgba(var(--shadow-rgb), 0.04);
    border: 1px solid transparent;
    color: var(--text-secondary);
    font-size: 12px;
    transition:
        border-color 0.2s ease,
        background-color 0.2s ease,
        color 0.2s ease;
}

.wx-pick-hint.active {
    border-color: rgba(var(--brand-primary-rgb), 0.45);
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--text-primary);
}

.wx-pick-hint.busy {
    color: var(--text-muted);
}

/* 配额耗尽（V3.7.30）：与 active 同构的「状态提示条」，但用 warning 色描边 + 弱底。
   文字仍走 --text-secondary：--warning 对白仅约 1.8:1、不达 WCAG AA，
   按项目既有做法（见 theme.css --danger-dark 注释）警示色只用于图标/描边/色块。 */
.wx-pick-hint.blocked {
    border-color: rgba(var(--warning-rgb), 0.45);
    background: rgba(var(--warning-rgb), 0.08);
    color: var(--text-secondary);
}

.wx-pick-hint.blocked .wx-pick-icon {
    color: var(--warning);
}

/* 配额耗尽常驻说明：弱底 + 无描边，与 .panel-disclosure 同层级（不占投影层级） */
.wx-quota-note {
    margin: 0;
    padding: 6px 10px;
    border-radius: 8px;
    background: rgba(var(--warning-rgb), 0.08);
    color: var(--text-secondary);
    font-size: 12px;
    line-height: 1.5;
}

.wx-pick-icon {
    flex-shrink: 0;
}

.wx-pick-hint.active .wx-pick-icon {
    color: var(--brand-primary);
}

.wx-pick-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ===== 首屏骨架（V3.7.25）=====
   四块尺寸对齐真实区块（hero / 降雨条 / 图表表面 / 预报列表），
   骨架让位时高度不跳。 */
.weather-skeleton {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
}

.weather-skeleton .sk {
    border-radius: 16px;
}

.sk-hero {
    height: 152px;
}

.sk-rain {
    height: 88px;
}

.sk-charts {
    height: calc(clamp(210px, 30dvh, 300px) * 2 + 28px);
}

.sk-forecast {
    height: 248px;
}

/* ===== 图表表面 ===== */
.wx-charts {
    display: grid;
    grid-template-columns: 1fr;
    gap: 12px;
    padding: 12px;
    min-width: 0;
    position: relative;
    container-type: inline-size;
    container-name: weather-charts;
}

.wx-plot {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    min-height: clamp(210px, 30dvh, 300px);
}

.wx-plot-title {
    flex-shrink: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.wx-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.trend-plot .wx-dot {
    background: var(--success);
}

.wind-plot .wx-dot {
    background: var(--info);
}

.wx-canvas {
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    min-height: 190px;
    position: relative;
    overflow: hidden;
}

/* 宽面板：两张图左右分栏，中缝用结构性分隔线（视觉层次规范第四节例外） */
@container weather-panel (min-width: 860px) {
    .wx-charts {
        grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
        gap: 0;
    }

    .wx-plot + .wx-plot {
        padding-left: 12px;
        border-left: 1px solid rgba(var(--shadow-rgb), 0.08);
    }

    .sk-charts {
        height: clamp(210px, 30dvh, 300px);
    }
}

/* 窄面板：纵向堆叠时用上分隔线区隔两张图 */
@container weather-panel (max-width: 859px) {
    .wx-plot + .wx-plot {
        padding-top: 12px;
        border-top: 1px solid rgba(var(--shadow-rgb), 0.08);
    }
}

@container weather-panel (max-width: 600px) {
    .wx-charts {
        padding: 10px;
    }

    .wx-plot {
        min-height: clamp(190px, 46cqw, 260px);
    }

    .wx-canvas {
        min-height: 170px;
    }
}

@container weather-panel (max-width: 400px) {
    .panel-header-title {
        font-size: 16px;
    }

    .panel-header-subtitle {
        font-size: 11px;
    }

    .wx-query-go {
        min-width: 56px;
    }
}

/* 媒体查询 - 作为兜底（视口级响应） */
@media (max-width: 768px) {
    .weather-panel {
        padding: 10px;
        gap: 10px;
    }
}

/* 触屏基线：可点击目标 ≥40px（判据用触屏能力，不用宽度断点） */
@media (pointer: coarse) {
    .wx-input {
        height: 40px;
        font-size: 14px;
    }

    .wx-query-go {
        min-height: 40px;
    }

    .wx-pick-hint {
        height: 40px;
        font-size: 13px;
    }
}
</style>
