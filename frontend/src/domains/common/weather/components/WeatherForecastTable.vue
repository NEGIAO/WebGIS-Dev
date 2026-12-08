<!--
  WeatherForecastTable.vue
  预报行列表 + 折叠调试区（接口元信息 / 实况全字段 / 原始 JSON）
  - 纯展示组件，通过 props 接收数据
  - 封装 resolveWeatherIcon / formatWeekLabel 调用
  - V3.7.28：原 10 列横向滚动表格改为「日期 + 昼/夜两半」的响应式行列表，
    窄侧栏不再横向滚动；元信息与全字段收进折叠区，主信息只留预报
-->
<template>
    <div class="details-layout">
        <!-- 预报详情：主信息表面 -->
        <section class="panel-surface wx-forecast">
            <header class="forecast-head">
                <div class="panel-surface-title">
                    <span class="wx-dot"></span>
                    {{ t('weather.forecastTitle') }}
                </div>
                <div class="forecast-meta">
                    {{ forecastWeather?.province || '' }}{{ forecastWeather?.city || '--' }} ·
                    {{ forecastWeather?.reportTime || '--' }}
                </div>
            </header>

            <div
                v-if="casts.length"
                class="cast-list"
            >
                <article
                    v-for="(cast, idx) in casts"
                    :key="`${cast.date}_${idx}`"
                    class="cast-row"
                >
                    <div class="cast-date">
                        <span class="cast-day">{{ cast.date || '--' }}</span>
                        <span class="cast-week">{{ formatWeekLabel(cast.week) }}</span>
                    </div>

                    <div class="cast-half day">
                        <span class="half-tag">{{ t('weather.day') }}</span>
                        <span class="half-weather">
                            <component
                                :is="resolveWeatherIcon(cast.dayWeather)"
                                :size="14"
                                aria-hidden="true"
                            />
                            {{ cast.dayWeather || '--' }}
                        </span>
                        <span class="half-temp">{{ cast.dayTemp ?? '--' }}°C</span>
                        <span class="half-wind">{{ cast.dayWind || '--' }} {{ cast.dayPowerText || '' }}</span>
                    </div>

                    <div class="cast-half night">
                        <span class="half-tag">{{ t('weather.night') }}</span>
                        <span class="half-weather">
                            <component
                                :is="resolveWeatherIcon(cast.nightWeather)"
                                :size="14"
                                aria-hidden="true"
                            />
                            {{ cast.nightWeather || '--' }}
                        </span>
                        <span class="half-temp">{{ cast.nightTemp ?? '--' }}°C</span>
                        <span class="half-wind">{{ cast.nightWind || '--' }} {{ cast.nightPowerText || '' }}</span>
                    </div>
                </article>
            </div>

            <div
                v-else
                class="forecast-empty"
            >
                {{ t('weather.noForecast') }}
            </div>
        </section>

        <!-- 折叠区：接口元信息 + 实况全字段（调试向，默认收起） -->
        <details class="panel-disclosure">
            <summary>{{ t('weather.metaTitle') }} · {{ t('weather.liveFieldsTitle') }}</summary>

            <div class="debug-block">
                <h4>{{ t('weather.metaTitle') }}</h4>
                <div class="meta-grid two-columns">
                    <div class="meta-item">
                        <span class="meta-key">base.status</span>
                        <span class="meta-val">{{ baseApiMeta.status }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">all.status</span>
                        <span class="meta-val">{{ forecastApiMeta.status }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">base.count</span>
                        <span class="meta-val">{{ baseApiMeta.count }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">all.count</span>
                        <span class="meta-val">{{ forecastApiMeta.count }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">base.info</span>
                        <span class="meta-val">{{ baseApiMeta.info }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">all.info</span>
                        <span class="meta-val">{{ forecastApiMeta.info }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">base.infocode</span>
                        <span class="meta-val">{{ baseApiMeta.infocode }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">all.infocode</span>
                        <span class="meta-val">{{ forecastApiMeta.infocode }}</span>
                    </div>
                </div>
            </div>

            <div class="debug-block">
                <h4>{{ t('weather.liveFieldsTitle') }}</h4>
                <div class="meta-grid">
                    <div class="meta-item">
                        <span class="meta-key">province</span>
                        <span class="meta-val">{{ liveWeather?.province || '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">city</span>
                        <span class="meta-val">{{ liveWeather?.city || '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">adcode</span>
                        <span class="meta-val">{{ liveWeather?.adcode || '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">weather</span>
                        <span class="meta-val weather-cell"
                            ><component :is="resolveWeatherIcon(liveWeather?.weather)" :size="14" aria-hidden="true" />
                            {{ liveWeather?.weather || '--' }}</span
                        >
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">temperature</span>
                        <span class="meta-val">{{ liveWeather?.temperature ?? '--' }} °C</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">winddirection</span>
                        <span class="meta-val">{{ liveWeather?.windDirection || '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">windpower</span>
                        <span class="meta-val">{{ liveWeather?.windPowerText || '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">humidity</span>
                        <span class="meta-val">{{ liveWeather?.humidity ?? '--' }}</span>
                    </div>
                    <div class="meta-item">
                        <span class="meta-key">reporttime</span>
                        <span class="meta-val">{{ liveWeather?.reportTime || '--' }}</span>
                    </div>
                </div>
            </div>
        </details>

        <!-- 折叠区：原始 JSON -->
        <details class="panel-disclosure">
            <summary>{{ t('weather.rawJson') }}</summary>
            <div class="raw-block">
                <h4>base raw</h4>
                <pre>{{ baseRawJson }}</pre>
            </div>
            <div class="raw-block">
                <h4>all raw</h4>
                <pre>{{ forecastRawJson }}</pre>
            </div>
        </details>
    </div>
</template>

<script lang="ts" src="./WeatherForecastTable.ts"></script>

<style scoped>
/* 详情布局：主表面 + 两个折叠区 */
.details-layout {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
}

/* ===== 预报表面 ===== */
.wx-forecast {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    min-width: 0;
}

.forecast-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
}

.forecast-meta {
    font-size: 11px;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
}

.wx-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.cast-list {
    display: flex;
    flex-direction: column;
    min-width: 0;
    container-type: inline-size;
    container-name: wx-forecast;
}

/* 行：日期 + 昼/夜两半；窄容器纵向堆叠 */
.cast-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 0;
    min-width: 0;
}

/* 行间分隔属结构性线条（视觉层次规范第四节例外） */
.cast-row + .cast-row {
    border-top: 1px solid rgba(var(--shadow-rgb), 0.07);
}

.cast-date {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
}

.cast-day {
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
}

.cast-week {
    font-size: 11px;
    color: var(--text-secondary);
}

.cast-half {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.05);
    min-width: 0;
}

.cast-half.night {
    background: rgba(var(--shadow-rgb), 0.045);
}

.half-tag {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-secondary);
}

.half-weather {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.half-temp {
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    font-variant-numeric: tabular-nums;
}

.half-wind {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--text-secondary);
    white-space: nowrap;
}

.forecast-empty {
    padding: 18px 0;
    text-align: center;
    font-size: 12px;
    color: var(--text-secondary);
}

/* 宽容器：日期左列 + 昼/夜并排（阈值按实测：侧栏 580px 时列表宽约 513px，
   三列会挤压天气文本，故取 560px） */
@container wx-forecast (min-width: 560px) {
    .cast-row {
        display: grid;
        grid-template-columns: 92px minmax(0, 1fr) minmax(0, 1fr);
        align-items: center;
        gap: 10px;
    }

    .cast-date {
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
    }
}

/* ===== 折叠调试区 ===== */
.debug-block + .debug-block {
    margin-top: 10px;
}

.debug-block h4 {
    margin: 0 0 6px;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.meta-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
}

.meta-grid.two-columns {
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.meta-item {
    background: rgba(var(--shadow-rgb), 0.045);
    border-radius: 8px;
    padding: 5px 8px;
    min-width: 0;
}

.meta-key {
    display: block;
    font-size: 10px;
    letter-spacing: 0.02em;
    color: var(--text-secondary);
}

.meta-val {
    display: block;
    margin-top: 1px;
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 600;
    word-break: break-word;
    font-variant-numeric: tabular-nums;
}

/* 天气图标 + 文案同排（图标为 Lucide 组件，随 currentColor 变色与主题联动） */
.weather-cell {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

/* ===== 原始 JSON ===== */
.raw-block + .raw-block {
    margin-top: 10px;
}

.raw-block h4 {
    margin: 0 0 6px;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.raw-block pre {
    margin: 0;
    max-height: 220px;
    overflow: auto;
    background: rgba(var(--shadow-rgb), 0.92);
    color: var(--bg-brand-light);
    border-radius: 9px;
    padding: 9px;
    font-size: 11px;
    line-height: 1.45;
}

/* 窄面板：元信息网格降档 */
@media (max-width: 600px) {
    .meta-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
