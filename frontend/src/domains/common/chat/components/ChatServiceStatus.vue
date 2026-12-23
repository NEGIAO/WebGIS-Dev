<template>
    <div :class="['service-status', { 'is-exhausted': config.quotaExhausted }]">
        <!-- 状态条（V3.7.8 简洁模式）：第一行恒放 就绪/模式 + 尾部详情切换按钮；
             模型、消耗/额度、说明文案归入详情区，默认收起，点击切换按钮展开。
             移动端信息栏不再默认渲染全部信息。 -->
        <div class="status-strip">
            <div class="status-row">
                <!-- 就绪指示：色点 + 短标签；完整文案（含未就绪原因）挂在 title 上 -->
                <span
                    :class="['status-pill', 'ready-pill', config.serviceReady ? 'is-ready' : 'is-unready']"
                    :title="readyFullText"
                >
                    <span
                        class="dot"
                        aria-hidden="true"
                    />
                    <span class="pill-text">{{ config.serviceReady ? t('chat.readyShort') : t('chat.notReadyShort') }}</span>
                </span>

                <!-- 路由模式：点击切换（toggleRoutingMode 行为不变），尾部交换图标提示可切换 -->
                <button
                    :class="['status-pill', 'mode-pill', modeTone]"
                    :title="t('chat.clickToSwitchMode')"
                    @click="config.toggleRoutingMode()"
                >
                    <component
                        :is="modeIcon"
                        :size="11"
                        class="pill-icon mode-icon"
                        aria-hidden="true"
                    />
                    <span class="pill-text">{{ modeLabel }}</span>
                    <ArrowLeftRight
                        :size="10"
                        class="pill-icon swap-icon"
                    />
                </button>

                <!-- 当前模型 + 来源标记（详情区：简洁模式下隐藏） -->
                <span
                    v-show="detailExpanded"
                    class="status-pill model-pill"
                    :title="modelTitle"
                >
                    <Cpu
                        :size="11"
                        class="pill-icon"
                    />
                    <span class="pill-text">{{ modelText }}</span>
                    <span
                        v-if="sourceLabel"
                        :class="['src-tag', modeTone]"
                    >{{ sourceLabel }}</span>
                </span>

                <!-- 详情切换（V3.7.8）：简洁/详情两态，偏好持久化 -->
                <button
                    :class="['detail-toggle', { 'is-expanded': detailExpanded }]"
                    type="button"
                    :aria-expanded="detailExpanded ? 'true' : 'false'"
                    :aria-label="detailToggleLabel"
                    :title="detailToggleLabel"
                    @click="toggleDetail()"
                >
                    <ChevronUp
                        v-if="detailExpanded"
                        :size="14"
                    />
                    <ChevronDown
                        v-else
                        :size="14"
                    />
                </button>
            </div>

            <!-- 消耗 / 额度：详情区 -->
            <div
                v-show="detailExpanded"
                class="status-row"
            >
                <!-- 本次消耗：仅后端代理计费模式出现 -->
                <span
                    v-if="isProxyMode"
                    class="status-pill cost-pill"
                    :title="t('chat.lastCostLabel')"
                >
                    <Coins
                        :size="11"
                        class="pill-icon"
                    />
                    <span class="pill-text">{{ costText }}</span>
                </span>

                <!-- 额度：默认 AI=免费 / 个人 Key=无限制 / 代理=今日已用/上限 -->
                <span
                    :class="['status-pill', 'quota-pill', modeTone, { 'is-exhausted': config.quotaExhausted }]"
                    :title="t('chat.todayQuota')"
                >
                    <Gauge
                        :size="11"
                        class="pill-icon"
                    />
                    <span class="pill-text">{{ quotaLabel }}</span>
                </span>
            </div>
        </div>

        <!-- 说明文案（详情区）：额度耗尽时无论折叠与否强制显示——警告不可被折叠吞掉 -->
        <p
            v-show="detailExpanded || config.quotaExhausted"
            :class="['status-note', { 'is-exhausted': config.quotaExhausted }]"
        >
            {{ config.statusHint }}
        </p>
    </div>
</template>

<script lang="ts" src="./ChatServiceStatus.ts"></script>

<style scoped>
.service-status {
    /* 底部边界交给 .scroll-top-section 的渐隐分区线（V3.7.8 零散修补：避免双线叠影） */
    background: var(--bg-primary);
    padding: 8px 12px 7px;
    flex: 0 0 auto;
}

/* ========== 状态条：固定两行分组 ========== */
/* 第一行恒放 就绪/模式/模型，第二行恒放 消耗/额度——分组由 DOM 结构决定，
   而不是靠 flex-wrap 的偶然换行位置（否则 360px 与 300px 会切出不同分组）。
   行内仍允许 wrap：360px 下三个 pill 恰好一行（3+2）；300px 装不下时模型 pill
   整颗下移，而不是把每个 pill 都压成「已就…」「deepsee…」。 */
.status-strip {
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.status-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    min-width: 0;
}

.status-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    /* 不收缩：宁可整颗换行，也不要把短标签挤成省略号 */
    flex: 0 0 auto;
    min-width: 0;
    max-width: 100%;
    padding: 2px 8px;
    border: 1px solid var(--border-light);
    border-radius: 999px;
    background: var(--bg-secondary);
    font-size: 11.5px;
    line-height: 1.65;
    color: var(--text-secondary);
    white-space: nowrap;
    box-sizing: border-box;
}

.pill-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pill-icon {
    flex: 0 0 auto;
    opacity: 0.62;
}

/* ========== 就绪色点 ========== */
.dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: 0 0 auto;
    background: currentColor;
}

.ready-pill.is-ready {
    color: var(--brand-primary-dark);
    border-color: var(--brand-primary-light);
    background: var(--bg-brand-light);
}

.ready-pill.is-ready .dot {
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.18);
}

.ready-pill.is-unready {
    color: var(--danger-dark);
    border-color: var(--danger-light);
    background: var(--state-danger-bg);
}

.ready-pill.is-unready .dot {
    box-shadow: 0 0 0 2px rgba(198, 40, 40, 0.16);
}

/* ========== 色调（仅文字色） ========== */
.tone-default-ai {
    color: var(--brand-primary-dark);
}

.tone-direct {
    color: var(--info-dark);
}

.tone-proxy {
    color: var(--text-brand-dark);
}

/* ========== 路由模式 pill（可点击） ========== */
.mode-pill {
    cursor: pointer;
    font-weight: 600;
    font-family: inherit;
    transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
}

.mode-pill.tone-default-ai {
    border-color: var(--brand-primary-light);
    background: var(--bg-brand-light);
}

.mode-pill.tone-direct {
    border-color: var(--state-info-border);
    background: var(--state-info-bg);
}

.mode-pill.tone-proxy {
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

.mode-pill:hover {
    box-shadow: 0 1px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.mode-pill:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.swap-icon {
    opacity: 0.42;
    transition: opacity 0.15s;
}

.mode-pill:hover .swap-icon {
    opacity: 0.85;
}

/* ========== 模型 pill ========== */
.model-pill .pill-text {
    max-width: 132px;
}

.src-tag {
    flex: 0 0 auto;
    font-size: 9.5px;
    font-weight: 500;
    line-height: 1.55;
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.src-tag.tone-default-ai {
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.src-tag.tone-direct {
    background: rgba(var(--info-rgb), 0.12);
}

.src-tag.tone-proxy {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
}

/* ========== 消耗 / 额度 pill ========== */
.cost-pill .pill-text {
    font-weight: 700;
}

.quota-pill .pill-text {
    font-weight: 600;
}

/* 额度 pill 只保留文字色，容器回到中性底，避免与模式 pill 撞色 */
.quota-pill.tone-default-ai,
.quota-pill.tone-direct,
.quota-pill.tone-proxy {
    border-color: var(--border-light);
    background: var(--bg-secondary);
}

.quota-pill.is-exhausted,
.quota-pill.is-exhausted .pill-text {
    color: var(--danger-dark);
    font-weight: 700;
    border-color: var(--danger-light);
    background: var(--state-danger-bg);
}

/* ========== 说明文案 ========== */
.status-note {
    margin: 5px 0 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

/* 额度耗尽：解除折叠，完整显示警告 */
.status-note.is-exhausted {
    display: block;
    color: var(--danger-dark);
    font-weight: 600;
}

/* ========== 详情切换按钮（V3.7.8） ========== */
.detail-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    margin-left: auto;
    padding: 0;
    border: 1px solid var(--border-light);
    border-radius: 999px;
    background: var(--bg-secondary);
    color: var(--text-secondary);
    cursor: pointer;
    font-family: inherit;
    opacity: 0.75;
    transition: opacity 0.15s, border-color 0.15s, background 0.15s;
}

.detail-toggle:hover {
    opacity: 1;
    border-color: var(--brand-primary-light);
    background: var(--bg-brand-light);
}

.detail-toggle:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.detail-toggle svg {
    display: block;
}

/* 触屏基线（判据 pointer: coarse，不用宽度断点）：可点击目标 ≥40px，
   负 margin 抵消避免撑高状态行；图标 glyph 同步放大；按钮恒常显（非悬停浮现） */
@media (pointer: coarse) {
    .detail-toggle {
        width: 40px;
        height: 40px;
        margin-top: -9px;
        margin-bottom: -9px;
        border: none;
        background: transparent;
    }

    .detail-toggle svg {
        width: 20px;
        height: 20px;
    }

    /* 模式徽章新增图标：触屏 glyph 同步放大，按钮沿用既有点击区 */
    .mode-icon {
        width: 14px;
        height: 14px;
    }
}

/* 移动端：放宽 pill 触控高度 */
@media (max-width: 700px) {
    .status-pill {
        padding: 3px 9px;
        font-size: 12px;
    }

    .mode-pill {
        min-height: 26px;
    }
}
</style>
