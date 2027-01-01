<template>
    <div :class="['service-status', { 'is-exhausted': config.quotaExhausted }]">
        <!-- 单行现代化模式与模型工具条 -->
        <div class="status-bar">
            <div
                ref="modeWrapRef"
                class="mode-switch-wrap"
            >
                <button
                    :class="['mode-trigger', modeTone, { 'is-open': modeMenuOpen }]"
                    type="button"
                    aria-haspopup="menu"
                    :aria-expanded="modeMenuOpen ? 'true' : 'false'"
                    :title="`${readyFullText} · ${modelTitle} · ${t('chat.clickToSwitchMode')}`"
                    @click="toggleModeMenu()"
                >
                    <span
                        :class="['status-dot', config.serviceReady ? 'is-ready' : 'is-unready']"
                        :aria-label="config.serviceReady ? t('chat.readyShort') : t('chat.notReadyShort')"
                    />
                    <component
                        :is="modeIcon"
                        :size="13"
                        class="mode-trigger-icon"
                        aria-hidden="true"
                    />
                    <span class="mode-trigger-label">{{ modeLabel }}</span>
                    <span
                        class="mode-trigger-sep"
                        aria-hidden="true"
                    >·</span>
                    <span class="mode-trigger-model">{{ shortModelText }}</span>
                    <ChevronDown
                        :size="13"
                        :class="['mode-trigger-chevron', { open: modeMenuOpen }]"
                        aria-hidden="true"
                    />
                </button>

                <div
                    v-if="modeMenuOpen"
                    class="mode-menu"
                    role="menu"
                >
                    <button
                        v-for="opt in modeOptions"
                        :key="opt.key"
                        type="button"
                        role="menuitemradio"
                        :aria-checked="opt.active ? 'true' : 'false'"
                        :class="['mode-menu-item', opt.tone, { 'is-active': opt.active }]"
                        @click="selectMode(opt.key)"
                    >
                        <span class="mode-menu-icon-wrap">
                            <component
                                :is="opt.icon"
                                :size="14"
                                class="mode-menu-icon"
                                aria-hidden="true"
                            />
                        </span>
                        <span class="mode-menu-body">
                            <span class="mode-menu-title">{{ opt.label }}</span>
                            <span class="mode-menu-desc">{{ opt.desc }}</span>
                        </span>
                        <Check
                            v-if="opt.active"
                            :size="14"
                            class="mode-menu-check"
                            aria-hidden="true"
                        />
                    </button>

                    <div class="mode-menu-footer">
                        <div class="mode-menu-meta">
                            <span
                                class="mode-menu-meta-model"
                                :title="modelTitle"
                            >{{ modelText }}</span>
                            <span class="mode-menu-meta-quota">{{ quotaLabel }}</span>
                        </div>
                        <button
                            type="button"
                            class="mode-menu-cfg-btn"
                            @click="openConfigFromMenu"
                        >
                            <Settings
                                :size="13"
                                aria-hidden="true"
                            />
                            <span>{{ t('chat.openConfigShort') }}</span>
                        </button>
                    </div>
                </div>
            </div>

            <div class="status-bar-right">
                <span
                    v-if="isProxyMode || config.quotaExhausted"
                    :class="['quota-chip', { 'is-exhausted': config.quotaExhausted }]"
                    :title="t('chat.todayQuota')"
                >
                    <Gauge
                        :size="11"
                        class="quota-chip-icon"
                        aria-hidden="true"
                    />
                    <span class="quota-chip-text">{{ quotaLabel }}</span>
                </span>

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
        </div>

        <!-- 可折叠详情条：额度耗尽时强制可见，防止警告被收起 -->
        <div
            v-show="detailExpanded || config.quotaExhausted"
            :class="['status-detail', { 'is-exhausted': config.quotaExhausted }]"
        >
            <div
                v-show="detailExpanded"
                class="detail-meta-row"
            >
                <span
                    class="detail-chip"
                    :title="modelTitle"
                >
                    <Cpu
                        :size="11"
                        aria-hidden="true"
                    />
                    <span class="detail-chip-text">{{ modelText }}</span>
                    <span
                        v-if="sourceLabel"
                        :class="['src-tag', modeTone]"
                    >{{ sourceLabel }}</span>
                </span>
                <span
                    v-if="isProxyMode"
                    class="detail-chip cost-chip"
                    :title="t('chat.lastCostLabel')"
                >
                    <Coins
                        :size="11"
                        aria-hidden="true"
                    />
                    <span>{{ costText }}</span>
                </span>
                <span
                    v-if="!isProxyMode && !config.quotaExhausted"
                    class="detail-chip"
                    :title="t('chat.todayQuota')"
                >
                    <Gauge
                        :size="11"
                        aria-hidden="true"
                    />
                    <span>{{ quotaLabel }}</span>
                </span>
            </div>
            <p :class="['status-note', { 'is-exhausted': config.quotaExhausted }]">
                {{ config.statusHint }}
            </p>
        </div>
    </div>
</template>

<script lang="ts" src="./ChatServiceStatus.ts"></script>

<style scoped>
.service-status {
    position: relative;
    /* 须低于 .chat-header (--z-local-header=4)，避免压住顶部更多菜单；仍高于消息区滚动阴影/按钮 (1~2) */
    z-index: var(--z-local-sticky);
    flex: 0 0 auto;
    overflow: visible;
    padding: 6px 12px;
    background: var(--bg-primary);
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.mode-switch-wrap {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
    flex: 1 1 auto;
}

/* ========== 统一模式 + 模型触发器 ========== */
.mode-trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    height: 30px;
    padding: 0 9px 0 8px;
    border-radius: 9px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

.mode-trigger:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    border-color: rgba(var(--brand-primary-rgb), 0.34);
}

.mode-trigger.is-open {
    background: var(--bg-primary);
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.mode-trigger:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--brand-primary);
}

.status-dot.is-ready {
    background: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.2);
}

.status-dot.is-unready {
    background: var(--danger);
    box-shadow: 0 0 0 2px rgba(var(--danger-rgb), 0.2);
}

.mode-trigger-icon {
    flex-shrink: 0;
}

.mode-trigger.tone-default-ai .mode-trigger-icon {
    color: var(--brand-primary-dark);
}

.mode-trigger.tone-direct .mode-trigger-icon {
    color: var(--info-dark);
}

.mode-trigger.tone-proxy .mode-trigger-icon {
    color: var(--text-brand-dark);
}

.mode-trigger-label {
    font-weight: 600;
    white-space: nowrap;
    flex-shrink: 0;
    color: var(--text-primary);
}

.mode-trigger-sep {
    color: var(--text-secondary);
    opacity: 0.55;
    flex-shrink: 0;
}

.mode-trigger-model {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-secondary);
    font-size: 11.5px;
    font-weight: 500;
}

.mode-trigger-chevron {
    flex-shrink: 0;
    color: var(--text-secondary);
    opacity: 0.72;
    transition: transform 0.16s ease;
}

.mode-trigger-chevron.open {
    transform: rotate(180deg);
}

/* ========== 右侧额度胶囊 + 详情切换 ========== */
.status-bar-right {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
}

.quota-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    max-width: 116px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

.quota-chip-icon {
    flex-shrink: 0;
    opacity: 0.7;
}

.quota-chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
}

.quota-chip.is-exhausted {
    color: var(--danger-dark);
    border-color: var(--danger-light);
    background: var(--state-danger-bg);
}

.detail-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    font-family: inherit;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.detail-toggle:hover,
.detail-toggle.is-expanded {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.detail-toggle:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

/* ========== 折叠详情条 ========== */
.status-detail {
    margin-top: 6px;
    padding: 7px 9px;
    border-radius: 9px;
    background: var(--bg-secondary);
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.status-detail.is-exhausted {
    background: var(--state-danger-bg);
    border-color: var(--danger-light);
}

.detail-meta-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
}

.detail-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.detail-chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cost-chip {
    font-weight: 600;
    color: var(--text-primary);
}

.src-tag {
    flex-shrink: 0;
    font-size: 9.5px;
    font-weight: 600;
    line-height: 1.45;
    padding: 0 5px;
    border-radius: 4px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.src-tag.tone-default-ai {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.src-tag.tone-direct {
    color: var(--info-dark);
    background: rgba(var(--info-rgb), 0.12);
}

.src-tag.tone-proxy {
    color: var(--text-brand-dark);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
}

.status-note {
    margin: 0;
    font-size: 11px;
    line-height: 1.48;
    color: var(--text-secondary);
}

.status-note.is-exhausted {
    color: var(--danger-dark);
    font-weight: 600;
}

/* ========== 三模式切换弹层 ========== */
.mode-menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: var(--z-local-menu);
    width: 276px;
    max-width: calc(100vw - 24px);
    padding: 6px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    border-radius: 14px;
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.mode-menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border: 1px solid transparent;
    border-radius: 10px;
    background: transparent;
    color: var(--text-primary);
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.14s ease, border-color 0.14s ease;
}

.mode-menu-item:hover {
    background: var(--bg-secondary);
}

.mode-menu-item.is-active {
    background: var(--bg-brand-light);
    border-color: rgba(var(--brand-primary-rgb), 0.28);
}

.mode-menu-icon-wrap {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-secondary);
    color: var(--text-secondary);
}

.mode-menu-item.tone-default-ai .mode-menu-icon-wrap {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.mode-menu-item.tone-direct .mode-menu-icon-wrap {
    background: rgba(var(--info-rgb), 0.12);
    color: var(--info-dark);
}

.mode-menu-item.tone-proxy .mode-menu-icon-wrap {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-brand-dark);
}

.mode-menu-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.mode-menu-title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text-primary);
}

.mode-menu-desc {
    font-size: 11px;
    line-height: 1.35;
    color: var(--text-secondary);
}

.mode-menu-check {
    flex-shrink: 0;
    color: var(--brand-primary-dark);
}

.mode-menu-footer {
    margin-top: 4px;
    padding: 8px 6px 3px 10px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.mode-menu-meta {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.mode-menu-meta-model {
    font-size: 11px;
    font-weight: 500;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mode-menu-meta-quota {
    font-size: 10.5px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.mode-menu-cfg-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    height: 28px;
    padding: 0 9px;
    border-radius: 7px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.mode-menu-cfg-btn:hover {
    color: var(--brand-primary-dark);
    border-color: rgba(var(--brand-primary-rgb), 0.35);
    background: var(--bg-brand-light);
}

/* ========== 移动端与触控适配 ========== */
@media (max-width: 700px) {
    .service-status {
        padding: 6px 10px;
    }

    .mode-switch-wrap {
        position: static;
    }

    .mode-menu {
        left: 10px;
        right: 10px;
        width: auto;
        max-width: none;
    }

    .quota-chip {
        max-width: 96px;
    }
}

@media (pointer: coarse) {
    .mode-trigger {
        min-height: 40px;
    }

    .mode-menu-item {
        min-height: 48px;
    }

    .mode-menu-cfg-btn {
        min-height: 40px;
        padding: 0 12px;
    }

    .detail-toggle {
        min-width: 40px;
        min-height: 40px;
    }
}
</style>
