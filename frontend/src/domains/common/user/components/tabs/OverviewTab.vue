<template>
    <div class="uc-view overview-view">
        <!-- 首载骨架屏（仅首次打开时显示，轮询刷新不闪烁）：与真实版式同构，避免布局跳动 -->
        <div
            v-if="initialLoading"
            class="uc-cols"
        >
            <div class="uc-col">
                <div class="uc-kpi">
                    <div
                        v-for="i in 3"
                        :key="`sk-stat-${i}`"
                        class="uc-kpi-cell"
                    >
                        <span class="sk ov-sk-icon"></span>
                        <span class="sk ov-sk-num"></span>
                        <span class="sk ov-sk-name"></span>
                    </div>
                </div>
                <div class="uc-card">
                    <span class="sk sk-line ov-sk-line ov-sk-w-40"></span>
                    <span class="sk ov-sk-bar"></span>
                </div>
                <div class="uc-card">
                    <span
                        v-for="i in 4"
                        :key="`sk-row-${i}`"
                        class="sk sk-line ov-sk-line"
                        :class="i % 2 ? 'ov-sk-w-90' : 'ov-sk-w-70'"
                    ></span>
                </div>
            </div>
            <div class="uc-col">
                <div class="uc-card">
                    <span class="sk sk-line ov-sk-line ov-sk-w-40"></span>
                    <div class="uc-kpi uc-kpi--2x2 uc-kpi--inset">
                        <div
                            v-for="i in 4"
                            :key="`sk-rt-${i}`"
                            class="uc-kpi-cell"
                        >
                            <span class="sk ov-sk-num"></span>
                            <span class="sk ov-sk-name"></span>
                        </div>
                    </div>
                    <span class="sk sk-line ov-sk-line ov-sk-w-70"></span>
                    <span class="sk ov-sk-block"></span>
                </div>
            </div>
        </div>

        <div
            v-else
            class="uc-cols"
        >
            <div class="uc-col">
                <!-- 个人统计：单表面指标条 -->
                <div class="uc-kpi">
                    <div class="uc-kpi-cell">
                        <i
                            class="fas fa-sign-in-alt uc-kpi-icon"
                            aria-hidden="true"
                        ></i>
                        <span class="uc-kpi-num">{{ formatNumber(selfStats.login_count) }}</span>
                        <span class="uc-kpi-label">{{ t('overview.loginCount') }}</span>
                    </div>
                    <div class="uc-kpi-cell">
                        <i
                            class="fas fa-chart-line uc-kpi-icon"
                            aria-hidden="true"
                        ></i>
                        <span class="uc-kpi-num">{{ formatNumber(selfStats.total_visit_count) }}</span>
                        <span class="uc-kpi-label">{{ t('overview.visitCount') }}</span>
                    </div>
                    <div class="uc-kpi-cell">
                        <i
                            class="fas fa-bolt uc-kpi-icon"
                            aria-hidden="true"
                        ></i>
                        <span class="uc-kpi-num">{{ formatNumber(selfStats.total_api_calls) }}</span>
                        <span class="uc-kpi-label">{{ t('overview.apiCalls') }}</span>
                    </div>
                </div>

                <!-- API 配额进度 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            <i
                                class="fas fa-gauge-high"
                                aria-hidden="true"
                            ></i>
                            {{ t('overview.quotaToday') }}
                        </h4>
                        <span
                            class="uc-badge"
                            :class="quotaWarning ? 'uc-badge--warn' : 'uc-badge--brand'"
                        >{{ quotaText }}</span>
                    </div>
                    <div
                        class="uc-progress"
                        :class="{
                            'is-warn': quotaWarning,
                            'is-unlimited': quotaPercent === null,
                        }"
                    >
                        <div
                            class="uc-progress__fill"
                            :style="{ width: quotaPercent === null ? '100%' : quotaPercent + '%' }"
                        ></div>
                    </div>
                </section>

                <!-- 个人信息 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            <i
                                class="fas fa-user-clock"
                                aria-hidden="true"
                            ></i>
                            {{ t('overview.myAccount') }}
                        </h4>
                        <span
                            v-if="daysSinceRegister"
                            class="uc-badge uc-badge--brand"
                        >{{ t('overview.accompaniedDays', { days: daysSinceRegister }) }}</span>
                    </div>
                    <div class="uc-rows">
                        <div class="uc-row uc-row--info">
                            <span class="uc-row-label">{{ t('overview.registeredAt') }}</span>
                            <span class="uc-row-value">{{ formatDateTime(selfStats.registered_at) }}</span>
                        </div>
                        <div class="uc-row uc-row--info">
                            <span class="uc-row-label">{{ t('overview.lastLogin') }}</span>
                            <span class="uc-row-value">{{ formatDateTime(selfStats.last_login_at) }}</span>
                        </div>
                        <div class="uc-row uc-row--info">
                            <span class="uc-row-label">{{ t('overview.currentSession') }}</span>
                            <span class="uc-row-value">{{ sessionDurationText }}</span>
                        </div>
                        <div class="uc-row uc-row--info">
                            <span class="uc-row-label">{{ t('overview.currentStatus') }}</span>
                            <span class="uc-row-value online-value">
                                <span class="online-dot"></span>
                                {{ t('overview.online') }}
                            </span>
                        </div>
                    </div>
                </section>

                <!-- 全站实时 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            <i
                                class="fas fa-globe"
                                aria-hidden="true"
                            ></i>
                            {{ t('overview.realtime') }}
                        </h4>
                    </div>
                    <div class="uc-kpi uc-kpi--2x2 uc-kpi--inset">
                        <div class="uc-kpi-cell">
                            <span class="uc-kpi-num">{{ formatNumber(displayOnlineUsers) }}</span>
                            <span class="uc-kpi-label">{{ t('overview.onlineUsers') }}</span>
                            <span
                                v-if="onlineBreakdown"
                                class="uc-kpi-sub"
                                >{{ onlineBreakdown }}</span
                            >
                        </div>
                        <div class="uc-kpi-cell">
                            <span class="uc-kpi-num">{{
                                formatNumber(realtimeStats.total_registered_users)
                            }}</span>
                            <span class="uc-kpi-label">{{ t('overview.registeredUsers') }}</span>
                        </div>
                        <div class="uc-kpi-cell">
                            <span class="uc-kpi-num">{{
                                formatNumber(realtimeStats.total_visit_count)
                            }}</span>
                            <span class="uc-kpi-label">{{ t('overview.totalVisits') }}</span>
                        </div>
                        <div class="uc-kpi-cell">
                            <span class="uc-kpi-num">{{
                                formatNumber(realtimeStats.total_api_calls)
                            }}</span>
                            <span class="uc-kpi-label">{{ t('overview.totalApiCalls') }}</span>
                        </div>
                    </div>
                    <p
                        v-if="visitorLine"
                        class="visitor-line"
                    >
                        <span class="uc-badge uc-badge--plain">{{ t('overview.thirdPartyLabel') }}</span>
                        <span>{{ t('overview.todayVisitors') }} <b>{{ visitorLine.todayUsers }}</b></span>
                        <span>{{ t('overview.todayPv') }} <b>{{ visitorLine.todayPv }}</b></span>
                        <span>{{ t('overview.totalPv') }} <b>{{ visitorLine.totalPv }}</b></span>
                        <span
                            v-if="visitorUpdatedAt"
                            class="visitor-line__stamp"
                            >{{ t('overview.dataUpdatedAt', { time: visitorUpdatedAt }) }}</span
                        >
                        <a
                            class="visitor-line__report"
                            :href="statsReportUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            {{ t('overview.statsReport') }}
                            <i
                                class="fas fa-arrow-up-right-from-square"
                                aria-hidden="true"
                            ></i>
                        </a>
                    </p>
                    <div class="uc-row uc-row--info contact-row">
                        <span class="uc-row-label">{{ t('overview.adminContact') }}</span>
                        <button
                            v-if="adminContact"
                            type="button"
                            class="uc-btn uc-btn--text contact-copy-btn"
                            :title="contactCopied ? t('overview.copied') : t('overview.clickToCopy')"
                            @click="copyAdminContact"
                        >
                            <span class="break-text">{{ adminContact }}</span>
                            <i
                                class="fas"
                                :class="contactCopied ? 'fa-check' : 'fa-copy'"
                                aria-hidden="true"
                            ></i>
                        </button>
                        <span
                            v-else
                            class="uc-row-value"
                        >{{ t('overview.notConfigured') }}</span>
                    </div>
                </section>
            </div>

            <div class="uc-col">
                <!-- 留言板 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            <i
                                class="fas fa-comments"
                                aria-hidden="true"
                            ></i>
                            {{ t('overview.messages') }}
                        </h4>
                    </div>
                    <textarea
                        v-model="newMessageText"
                        class="uc-textarea"
                        :maxlength="messageMaxLen"
                        :placeholder="t('overview.messagePlaceholder')"
                    ></textarea>
                    <div class="compose-meta">
                        <span
                            class="char-count"
                            :class="{ nearly: newMessageText.length >= messageMaxLen - 20 }"
                        >{{ newMessageText.length }}/{{ messageMaxLen }}</span>
                    </div>
                    <button
                        class="uc-btn uc-btn--primary uc-btn--block"
                        type="button"
                        :disabled="isPostingMessage || !newMessageText.trim()"
                        @click="handleSubmit"
                    >
                        <i
                            class="fas"
                            :class="isPostingMessage ? 'fa-spinner fa-spin' : 'fa-paper-plane'"
                            aria-hidden="true"
                        ></i>
                        {{ isPostingMessage ? t('overview.posting') : t('overview.postMessage') }}
                    </button>

                    <div class="message-list">
                        <div
                            v-if="recentMessages.length === 0"
                            class="message-empty"
                        >
                            {{ t('overview.emptyMessages') }}
                        </div>
                        <div
                            v-for="item in recentMessages"
                            :key="item.id"
                            class="message-item"
                        >
                            <div class="message-item-meta">
                                <span
                                    class="author-avatar"
                                    :style="{ background: authorColor(item.username) }"
                                >{{ authorInitial(item.username) }}</span>
                                <span class="message-author">{{
                                    item.username || t('overview.anonymous')
                                }}</span>
                                <span
                                    class="message-time"
                                    :title="formatDateTime(item.created_at)"
                                >{{ formatRelativeTime(item.created_at) }}</span>
                            </div>
                            <div class="message-item-content">{{ item.content }}</div>
                        </div>
                    </div>
                </section>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./OverviewTab.ts"></script>

<style scoped>
/*
  概览页：个人统计 + 配额 + 账户信息 + 全站实时 + 留言板
  表面 / 指标条 / 信息行 / 按钮 / 表单全部消费 assets/user-center-theme.css 的 uc-* 原语，
  本文件只保留本页面特有的骨架尺寸、访客统计行与留言列表排版。
  放大态（容器 ≥860px）自动分两栏：左「数据与状态」，右「留言板」。
*/

/* ── 骨架屏尺寸（形状与真实内容一致，避免首载布局跳动） ── */
.ov-sk-icon {
    width: 30px;
    height: 30px;
    border-radius: 9px;
}

.ov-sk-num {
    width: 56px;
    height: 22px;
    border-radius: 6px;
}

.ov-sk-name {
    width: 72px;
    height: 11px;
    border-radius: 5px;
}

.ov-sk-line {
    height: 13px;
    border-radius: 6px;
}

.ov-sk-w-40 {
    width: 40%;
}

.ov-sk-w-70 {
    width: 70%;
}

.ov-sk-w-90 {
    width: 90%;
}

.ov-sk-bar {
    width: 100%;
    height: 8px;
    border-radius: 999px;
}

.ov-sk-block {
    width: 100%;
    height: 64px;
    border-radius: var(--uc-radius-sm);
}

/* ── 在线状态 ── */
.online-value {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    color: var(--text-brand-dark);
}

.online-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--success);
    box-shadow: 0 0 0 3px rgba(var(--success-rgb), 0.18);
}

/* ── 第三方访客统计行 ── */
.visitor-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--fs-sm, 12px);
    line-height: 1.5;
}

.visitor-line b {
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
}

.visitor-line__stamp {
    color: var(--text-secondary);
    font-size: var(--fs-xs, 11px);
}

.visitor-line__report {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--brand-primary-dark);
    font-weight: 600;
    text-decoration: none;
}

.visitor-line__report:hover {
    text-decoration: underline;
}

/* ── 管理员联系方式 ── */
.contact-row {
    grid-template-columns: minmax(0, auto) minmax(0, 1fr);
}

.contact-copy-btn {
    max-width: 100%;
    min-height: 28px;
    padding: 2px 6px;
    font-weight: 600;
}

.break-text {
    min-width: 0;
    overflow-wrap: anywhere;
    text-align: right;
}

/* ── 留言板 ── */
.compose-meta {
    display: flex;
    justify-content: flex-end;
    margin-top: -4px;
}

.char-count {
    color: var(--text-secondary);
    font-size: var(--fs-xs, 11px);
    font-variant-numeric: tabular-nums;
}

.char-count.nearly {
    color: var(--danger-dark);
    font-weight: 700;
}

.message-list {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

/* 空态：虚线框 + 居中文案（与原版一致） */
.message-empty {
    margin-top: 10px;
    padding: 12px;
    border: 1px dashed var(--border-light);
    border-radius: 10px;
    color: var(--text-muted);
    font-size: var(--fs-sm, 12px);
    text-align: center;
}

.message-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 0;
    border-top: 1px solid var(--uc-hairline);
}

.message-item-meta {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
}

.author-avatar {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
}

.message-author {
    min-width: 0;
    overflow: hidden;
    color: var(--text-primary);
    font-size: var(--fs-sm, 12px);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.message-time {
    margin-left: auto;
    color: var(--text-secondary);
    font-size: var(--fs-xs, 11px);
    white-space: nowrap;
}

.message-item-content {
    color: var(--text-primary);
    font-size: var(--fs-md, 13px);
    line-height: 1.5;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
}

/* ── 触屏档：复制按钮命中区 ── */
@media (pointer: coarse) {
    .contact-copy-btn {
        min-height: 40px;
    }
}
</style>
