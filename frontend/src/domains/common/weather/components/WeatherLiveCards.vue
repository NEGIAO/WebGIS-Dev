<!--
  WeatherLiveCards.vue
  实况 hero 表面 + 降雨聚焦条
  - 纯展示组件，通过 props 接收数据
  - 不包含任何 API 调用或业务逻辑
  - V3.7.28：原「主卡 + 4 张迷你卡」5 张描边白卡合并为 1 个表面，
    层次改由分层投影 + 明度差建立（dev-conventions「视觉层次规范」）
-->
<template>
    <div class="live-cards-wrapper">
        <!-- 实况 hero：天气图标 + 城市/天气/上报时间 + 主温度，下接 4 项指标条 -->
        <section class="panel-surface wx-hero">
            <div class="hero-top">
                <div class="hero-icon">
                    <component
                        :is="weatherIcon"
                        :size="26"
                        aria-hidden="true"
                    />
                </div>
                <div class="hero-meta">
                    <div class="hero-city">{{ liveCityLabelResolved }}</div>
                    <div class="hero-weather">{{ liveWeatherTextResolved }}</div>
                    <div class="hero-time">{{ liveReportTimeText }}</div>
                </div>
                <div class="hero-temp">{{ liveTemperatureText }}</div>
            </div>

            <div class="hero-metrics">
                <div class="metric">
                    <span class="metric-label">{{ t('weather.humidity') }}</span>
                    <span class="metric-value">{{ liveHumidityText }}</span>
                </div>
                <div class="metric">
                    <span class="metric-label">{{ t('weather.windDir') }}</span>
                    <span class="metric-value">{{ liveWindDirectionText }}</span>
                </div>
                <div class="metric">
                    <span class="metric-label">{{ t('weather.windPower') }}</span>
                    <span class="metric-value">{{ liveWindPowerText }}</span>
                </div>
                <div class="metric">
                    <span class="metric-label">{{ t('weather.currentAdcode') }}</span>
                    <span class="metric-value">{{ currentAdcode }}</span>
                </div>
            </div>
        </section>

        <!-- 降雨聚焦条：扁平着色条（不占投影层级），按状态换调 -->
        <section
            class="wx-rain"
            :class="{ 'has-rain': rainFocusResolved.hasRain, unknown: rainFocusResolved.level === 'unknown' }"
        >
            <div class="rain-head">
                <span class="rain-icon">
                    <component
                        :is="rainFocusResolved.icon"
                        :size="18"
                        aria-hidden="true"
                    />
                </span>
                <div class="rain-text">
                    <div class="rain-title">{{ rainFocusResolved.title }}</div>
                    <div class="rain-subtitle">{{ rainFocusResolved.subtitle }}</div>
                </div>
                <span class="rain-badge">{{ rainFocusResolved.badge }}</span>
            </div>

            <div class="rain-hits">
                <span
                    v-if="!rainFocusResolved.hits.length"
                    class="rain-hit empty"
                    >{{ t('weather.rainNoKeyword') }}</span
                >
                <span
                    v-for="(hit, idx) in rainFocusResolved.hits"
                    :key="`${hit.date}_${hit.period}_${idx}`"
                    class="rain-hit"
                >
                    {{ hit.date }} {{ hit.period }}
                    <component
                        :is="hit.icon"
                        :size="12"
                        aria-hidden="true"
                    />{{ hit.weather }}
                </span>
            </div>
        </section>
    </div>
</template>

<script lang="ts" src="./WeatherLiveCards.ts"></script>

<style scoped>
/* 容器：自身不设视觉，启用容器查询让子块按面板宽度换排 */
.live-cards-wrapper {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    container-type: inline-size;
    container-name: live-cards;
}

/* ===== 实况 hero ===== */
.wx-hero {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    min-width: 0;
}

.hero-top {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
}

.hero-icon {
    width: 48px;
    height: 48px;
    border-radius: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary);
    flex-shrink: 0;
    background: linear-gradient(
        135deg,
        rgba(var(--brand-primary-rgb), 0.16),
        rgba(var(--brand-primary-rgb), 0.05)
    );
}

.hero-meta {
    min-width: 0;
    flex: 1;
}

.hero-city {
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.hero-weather {
    margin-top: 2px;
    font-size: 12px;
    color: var(--text-secondary);
}

.hero-time {
    margin-top: 2px;
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.hero-temp {
    flex-shrink: 0;
    font-size: 30px;
    font-weight: 700;
    line-height: 1.1;
    color: var(--brand-primary-dark);
    font-variant-numeric: tabular-nums;
}

/* 指标条：4 项等分，靠浅底色块区分，不加描边 */
.hero-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    min-width: 0;
}

.metric {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.055);
    min-width: 0;
}

.metric-label {
    font-size: 11px;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.metric-value {
    font-size: 14px;
    font-weight: 700;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
    word-break: break-word;
}

/* ===== 降雨聚焦条 ===== */
.wx-rain {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 16px;
    background: rgba(var(--brand-primary-rgb), 0.06);
    min-width: 0;
}

.wx-rain.has-rain {
    background: rgba(var(--info-rgb), 0.09);
}

.wx-rain.unknown {
    background: rgba(var(--shadow-rgb), 0.05);
}

.rain-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
}

.rain-icon {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--brand-primary-dark);
    background: rgba(255, 255, 255, 0.7);
}

.wx-rain.has-rain .rain-icon {
    color: var(--info);
}

.wx-rain.unknown .rain-icon {
    color: var(--text-secondary);
}

.rain-text {
    flex: 1;
    min-width: 0;
}

.rain-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--text-primary);
}

.rain-subtitle {
    margin-top: 2px;
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-secondary);
}

.rain-badge {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.78);
    color: var(--brand-primary-dark);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
}

.wx-rain.has-rain .rain-badge {
    color: var(--info);
}

.wx-rain.unknown .rain-badge {
    color: var(--text-secondary);
}

.rain-hits {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

.rain-hit {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.78);
    color: var(--text-primary);
    font-size: 11px;
    white-space: nowrap;
}

.rain-hit svg {
    flex: 0 0 auto;
}

.rain-hit.empty {
    background: transparent;
    color: var(--text-secondary);
}

/* 窄面板：指标条 2×2，徽标换行到标题下 */
@container live-cards (max-width: 600px) {
    .hero-metrics {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .hero-temp {
        font-size: 26px;
    }

    .rain-head {
        flex-wrap: wrap;
    }

    .rain-badge {
        order: 3;
    }
}

@container live-cards (max-width: 400px) {
    .hero-icon {
        width: 42px;
        height: 42px;
    }

    .hero-city {
        font-size: 14px;
    }

    .hero-temp {
        font-size: 24px;
    }
}
</style>
