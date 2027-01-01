<template>
    <div
        class="chat-body-wrap"
        :class="{ 'is-hero': heroMode }"
    >
        <div
            ref="chatBody"
            class="chat-body"
            @scroll.passive="onScroll"
        >
            <div
                ref="chatInner"
                class="chat-body-inner"
            >
                <template
                    v-for="(msg, index) in messages"
                    :key="index"
                >
                    <template v-if="!heroMode">
                        <!-- 日期分隔线（跨天时显示） -->
                        <div
                            v-if="needDayDivider(index)"
                            class="day-divider"
                        >
                            <span>{{ dayLabel(msg.time) }}</span>
                        </div>

                        <!-- ── 助手回合头栏：仅在连续助手/工具回合的首条渲染一次 ── -->
                        <div
                            v-if="turnMeta[index]?.isTurnStart"
                            class="assistant-header msg-enter"
                        >
                            <div
                                class="avatar bot-avatar"
                                :class="{ breathing: turnMeta[index].isTurnStreaming }"
                            >
                                <Bot :size="13" />
                            </div>
                            <span class="sender-name">{{ t('chat.aiAssistant') }}</span>
                            <span
                                v-if="turnMeta[index].headerModel && index !== 0"
                                class="model-chip"
                                :title="turnMeta[index].headerModel"
                            >{{ shortModelName(turnMeta[index].headerModel) }}</span>
                            <span
                                v-if="turnMeta[index].headerTime"
                                class="sender-time"
                            >{{ formatTime(turnMeta[index].headerTime) }}</span>
                        </div>

                        <!-- ── 工具调用步骤胶囊（同回合内紧凑串联） ── -->
                        <div
                            v-if="msg.isToolStatus && msg.toolCalls"
                            class="msg-row step-row"
                            :class="{ 'turn-end': turnMeta[index]?.isTurnEnd }"
                        >
                            <details
                                class="step-pill tool-pill"
                                :class="{ 'has-error': hasToolError(msg), 'is-running': isToolRunning(msg) }"
                                :open="(isToolRunning(msg) || hasToolError(msg)) || undefined"
                            >
                                <summary class="step-summary">
                                    <Loader2
                                        v-if="isToolRunning(msg)"
                                        :size="13"
                                        class="tool-icon spin"
                                    />
                                    <CircleX
                                        v-else-if="hasToolError(msg)"
                                        :size="13"
                                        class="tool-icon err"
                                    />
                                    <CircleCheck
                                        v-else
                                        :size="13"
                                        class="tool-icon ok"
                                    />
                                    <span class="step-summary-text">{{ toolSummaryLabel(msg) }}</span>
                                    <span
                                        v-if="msg.durationMs"
                                        class="step-duration"
                                    >{{ formatDuration(msg.durationMs) }}</span>
                                    <ChevronDown
                                        :size="13"
                                        class="step-chevron"
                                    />
                                </summary>

                                <div class="tool-step-list">
                                    <div
                                        v-for="(tc, tcIdx) in msg.toolCalls"
                                        :key="tcIdx"
                                        class="tool-status-item"
                                    >
                                        <Loader2
                                            v-if="tc.status === 'executing'"
                                            :size="12"
                                            class="tool-icon spin"
                                        />
                                        <CircleCheck
                                            v-else-if="tc.status === 'success'"
                                            :size="12"
                                            class="tool-icon ok"
                                        />
                                        <CircleX
                                            v-else
                                            :size="12"
                                            class="tool-icon err"
                                        />
                                        <div class="tool-step-body">
                                            <div class="tool-step-head">
                                                <span class="tool-status-label">{{ tc.label }}</span>
                                                <span
                                                    v-if="tc.durationMs"
                                                    class="tool-step-ms"
                                                >{{ formatDuration(tc.durationMs) }}</span>
                                            </div>
                                            <span
                                                v-if="tc.argsSummary"
                                                class="tool-args-preview"
                                            >{{ tc.argsSummary }}</span>
                                            <span
                                                v-if="tc.message"
                                                class="tool-status-message"
                                            >{{ tc.message }}</span>
                                        </div>
                                    </div>
                                </div>
                            </details>
                        </div>

                        <!-- ── 助手消息（步骤思考胶囊 + 可选正文卡片 + 仅回合末尾底栏） ── -->
                        <div
                            v-else-if="msg.role === 'assistant'"
                            class="msg-row assistant-row"
                            :class="{
                                'turn-end': turnMeta[index]?.isTurnEnd,
                                'is-step-only': !shouldShowBubble(msg, turnMeta[index]) && !(msg.streamingState && !msg.content && !msg.reasoning),
                            }"
                        >
                            <!-- 思考过程胶囊：仅实时思考阶段自动展开，完成后自动收起 -->
                            <details
                                v-if="msg.reasoning || hasThinkContent(msg.content)"
                                class="step-pill think-pill"
                                :class="{ 'thinking-now': msg.streamingState === 'thinking' || (msg.reasoning && !msg.content && !!msg.streamingState) }"
                                :open="shouldThinkOpen(msg)"
                            >
                                <summary class="step-summary">
                                    <Brain
                                        :size="13"
                                        class="think-icon"
                                    />
                                    <span class="step-summary-text">{{ thinkHeaderLabel(msg) }}</span>
                                    <ChevronDown
                                        :size="13"
                                        class="step-chevron"
                                    />
                                </summary>
                                <!-- v-html 出口统一经 DOMPurify 白名单消毒（fail-closed） -->
                                <!-- eslint-disable vue/no-v-html -->
                                <div
                                    :ref="(el) => bindThinkBody(index, el)"
                                    class="think-content markdown-body"
                                    v-html="msg.reasoning ? renderAnswer(msg.reasoning, !!msg.streamingState) : renderThink(msg.content, !!msg.streamingState)"
                                ></div>
                                <!-- eslint-enable vue/no-v-html -->
                            </details>

                            <!-- 连接中空态 -->
                            <div
                                v-if="msg.streamingState && !msg.content && !msg.reasoning"
                                class="bubble assistant-bubble connecting-bubble"
                            >
                                <span class="typing-dot"></span>
                                <span class="typing-dot"></span>
                                <span class="typing-dot"></span>
                                <span class="connecting-text">{{ t('chat.connecting') }}</span>
                            </div>

                            <!-- 正文卡片（空中间轮不再渲染空气泡） -->
                            <!-- eslint-disable vue/no-v-html -->
                            <div
                                v-else-if="shouldShowBubble(msg, turnMeta[index])"
                                class="bubble assistant-bubble markdown-body"
                                :class="{
                                    'error-bubble': msg.isError,
                                    'is-streaming': msg.streamingState === 'answering',
                                }"
                                v-html="renderAnswer(msg.content, !!msg.streamingState)"
                            ></div>
                            <!-- eslint-enable vue/no-v-html -->

                            <!-- 错误气泡快捷操作 -->
                            <div
                                v-if="msg.isError"
                                class="error-actions"
                            >
                                <button
                                    class="err-action-btn primary"
                                    type="button"
                                    :disabled="isLoading"
                                    @click="emit('retry', index)"
                                >
                                    <RotateCcw :size="13" />
                                    <span>{{ t('chat.retry') }}</span>
                                </button>
                                <button
                                    v-if="msg.errorMode === 'default-ai'"
                                    class="err-action-btn"
                                    type="button"
                                    :disabled="isLoading"
                                    @click="emit('switch-and-retry', index)"
                                >
                                    <Sparkles :size="13" />
                                    <span>{{ t('chat.switchToQuotaRetry') }}</span>
                                </button>
                                <button
                                    class="err-action-btn"
                                    type="button"
                                    @click="emit('open-config')"
                                >
                                    <Settings :size="13" />
                                    <span>{{ t('chat.openConfig') }}</span>
                                </button>
                            </div>

                            <!-- 整回合汇总操作栏：仅在回合最后一条且流结束时渲染一次 -->
                            <div
                                v-if="turnMeta[index]?.isTurnEnd && !turnMeta[index].isTurnStreaming"
                                class="action-row assistant-actions"
                            >
                                <div class="action-btns">
                                    <button
                                        v-if="turnMeta[index].turnCopyIndex >= 0"
                                        class="action-btn"
                                        type="button"
                                        :title="copiedIndex === turnMeta[index].turnCopyIndex ? t('chat.copied') : t('chat.copyReply')"
                                        @click="copyTurnAnswer(turnMeta[index])"
                                    >
                                        <Check
                                            v-if="copiedIndex === turnMeta[index].turnCopyIndex"
                                            :size="15"
                                            class="ok"
                                        />
                                        <Copy
                                            v-else
                                            :size="15"
                                        />
                                    </button>
                                    <button
                                        v-if="canRegenerateTurn(index, turnMeta[index])"
                                        class="action-btn"
                                        type="button"
                                        :title="t('chat.regenerate')"
                                        @click="emit('regenerate')"
                                    >
                                        <RefreshCw :size="15" />
                                    </button>
                                </div>
                                <div
                                    v-if="index !== 0 && (turnMeta[index].turnElapsedMs > 0 || turnMeta[index].turnTtftMs > 0 || turnMeta[index].turnTotalTokens > 0 || turnMeta[index].turnTokensPerSec > 0 || turnMeta[index].turnHasFallback)"
                                    class="meta-pills"
                                >
                                    <span
                                        v-if="turnMeta[index].turnTtftMs > 0"
                                        class="meta-pill"
                                        :title="t('chat.ttftTitle')"
                                    >{{ t('chat.ttftLabel', { t: formatDuration(turnMeta[index].turnTtftMs) }) }}</span>
                                    <span
                                        v-if="turnMeta[index].turnElapsedMs > 0"
                                        class="meta-pill"
                                    >{{ formatDuration(turnMeta[index].turnElapsedMs) }}</span>
                                    <span
                                        v-if="formatTokensPerSec(turnMeta[index].turnTokensPerSec)"
                                        class="meta-pill"
                                    >{{ formatTokensPerSec(turnMeta[index].turnTokensPerSec) }}</span>
                                    <span
                                        v-if="formatTotalTokens(turnMeta[index].turnTotalTokens)"
                                        class="meta-pill"
                                    >{{ formatTotalTokens(turnMeta[index].turnTotalTokens) }}</span>
                                    <span
                                        v-if="turnMeta[index].turnHasFallback"
                                        class="meta-pill fallback"
                                    >{{ t('chat.streamFallbackHint') }}</span>
                                </div>
                            </div>
                        </div>

                        <!-- ── 用户消息：右对齐渐变气泡 + 行内编辑重发 ── -->
                        <div
                            v-else
                            class="msg-row user-row msg-enter"
                        >
                            <div
                                v-if="editingIndex === index"
                                class="user-edit-card"
                            >
                                <textarea
                                    ref="editTextareaRef"
                                    v-model="editingText"
                                    class="user-edit-textarea"
                                    rows="3"
                                    maxlength="8000"
                                    @keydown="onEditKeydown($event, index)"
                                ></textarea>
                                <div class="user-edit-actions">
                                    <button
                                        class="edit-btn ghost"
                                        type="button"
                                        @click="cancelEdit"
                                    >
                                        {{ t('chat.cancel') }}
                                    </button>
                                    <button
                                        class="edit-btn primary"
                                        type="button"
                                        :disabled="!editingText.trim()"
                                        @click="commitEdit(index)"
                                    >
                                        {{ t('chat.saveAndResend') }}
                                    </button>
                                </div>
                            </div>

                            <div
                                v-else
                                class="msg-col user-col"
                            >
                                <div class="bubble user-bubble">{{ msg.content }}</div>
                                <div class="action-row user-actions">
                                    <button
                                        v-if="!msg.isQuickCommand && !isLoading"
                                        class="action-btn"
                                        type="button"
                                        :title="t('chat.editMessage')"
                                        @click="startEdit(msg, index)"
                                    >
                                        <Pencil :size="14" />
                                    </button>
                                    <button
                                        class="action-btn"
                                        type="button"
                                        :title="copiedIndex === index ? t('chat.copied') : t('chat.copyMessage')"
                                        @click="copyMessage(msg, index)"
                                    >
                                        <Check
                                            v-if="copiedIndex === index"
                                            :size="14"
                                            class="ok"
                                        />
                                        <Copy
                                            v-else
                                            :size="14"
                                        />
                                    </button>
                                    <span
                                        v-if="msg.time"
                                        class="sender-time"
                                    >{{ formatTime(msg.time) }}</span>
                                </div>
                            </div>
                        </div>
                    </template>
                </template>

                <!-- 仅在末尾尚无助手回合时显示兜底加载指示 -->
                <div
                    v-if="showFallbackTyping"
                    class="msg-row assistant-row turn-end msg-enter"
                >
                    <div class="assistant-header">
                        <div class="avatar bot-avatar breathing">
                            <Bot :size="13" />
                        </div>
                        <span class="sender-name">{{ t('chat.aiAssistant') }}</span>
                    </div>
                    <div class="bubble assistant-bubble typing-bubble">
                        <span class="typing-dot"></span>
                        <span class="typing-dot"></span>
                        <span class="typing-dot"></span>
                    </div>
                </div>

                <!-- 空状态 Hero：居中胶囊快捷指令 -->
                <div
                    v-if="heroMode"
                    class="empty-hero"
                >
                    <div class="hero-avatar">
                        <Bot :size="26" />
                    </div>
                    <div class="hero-title">{{ t('chat.aiHeroTitle') }}</div>
                    <div class="hero-subtitle">{{ heroSubtitle }}</div>
                    <div class="hero-hint">
                        <Sparkles :size="12" />
                        {{ t('chat.tryTheseCommands') }}
                    </div>
                    <div class="hero-chips">
                        <button
                            v-for="card in starterCards"
                            :key="card.key"
                            type="button"
                            class="suggestion-chip"
                            :title="card.hint"
                            @click="emit('suggest', card.prompt)"
                        >
                            <component
                                :is="card.icon"
                                :size="13"
                                class="chip-icon"
                                aria-hidden="true"
                            />
                            <span class="chip-label">{{ card.prompt }}</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- 顶部滚动阴影 -->
        <div
            v-show="scrolledFromTop"
            class="scroll-shadow-top"
            aria-hidden="true"
        />

        <!-- 回到底部悬浮按钮 -->
        <Transition name="fab">
            <button
                v-if="showScrollFab"
                class="scroll-fab"
                type="button"
                :class="{ 'is-streaming': isLoading }"
                :title="t('chat.backToBottom')"
                @click="scrollToLatest(true)"
            >
                <ChevronDown :size="16" />
                <span
                    v-if="unseenCount"
                    class="fab-badge"
                >{{ unseenCount > 9 ? '9+' : unseenCount }}</span>
                <span
                    v-else-if="isLoading"
                    class="fab-live-dot"
                    aria-hidden="true"
                />
            </button>
        </Transition>
    </div>
</template>

<script lang="ts" src="./ChatMessageList.ts"></script>

<style scoped>
.chat-body-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-primary);
}

/* 移除全局 scroll-behavior: smooth，杜绝流式粘底与动画竞态 */
.chat-body {
    flex: 1;
    padding: 14px 16px 24px;
    overflow-y: auto;
    background: transparent;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
}

.chat-body-inner {
    display: flex;
    flex-direction: column;
    min-height: 100%;
}

.chat-body-wrap.is-hero .chat-body {
    padding-bottom: 16px;
}

.chat-body::-webkit-scrollbar {
    width: 6px;
}
.chat-body::-webkit-scrollbar-thumb {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    border-radius: 4px;
}
.chat-body::-webkit-scrollbar-thumb:hover {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.24);
}
.chat-body::-webkit-scrollbar-track {
    background-color: transparent;
}

.scroll-shadow-top {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 14px;
    pointer-events: none;
    background: linear-gradient(
        to bottom,
        rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        rgba(var(--shadow-rgb, 20, 45, 25), 0)
    );
    z-index: var(--z-local-content);
}

/* ========== 日期分隔线 ========== */
.day-divider {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 8px 0 12px;
    user-select: none;
}

.day-divider::before,
.day-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.day-divider span {
    font-size: 10.5px;
    color: var(--text-secondary);
    background: var(--bg-primary);
    border-radius: 999px;
    padding: 2px 10px;
    box-shadow: 0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

/* ========== 回合与消息骨架 ========== */
.msg-row {
    display: flex;
    flex-direction: column;
    margin-bottom: 6px;
}

.msg-row.turn-end {
    margin-bottom: 16px;
}

.assistant-row {
    align-items: stretch;
    gap: 6px;
}

.step-row {
    align-items: stretch;
}

.user-row {
    align-items: flex-end;
    margin-top: 4px;
    margin-bottom: 14px;
}

.msg-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.user-col {
    max-width: 86%;
    align-items: flex-end;
}

.msg-enter {
    animation: msgIn 0.18s ease-out;
}

@keyframes msgIn {
    from {
        opacity: 0;
        transform: translateY(4px);
    }
    to {
        opacity: 1;
        transform: translateY(0);
    }
}

/* ========== 助手统一头栏（每回合仅一次） ========== */
.assistant-header {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0;
    margin-bottom: 5px;
    min-width: 0;
}

.avatar {
    width: 20px;
    height: 20px;
    border-radius: 6px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
}

.bot-avatar {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    box-shadow: 0 2px 6px rgba(var(--brand-primary-rgb), 0.24);
}

.bot-avatar.breathing {
    animation: breathe 1.6s ease-in-out infinite;
}

@keyframes breathe {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.08); }
}

.sender-name {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
}

.model-chip {
    font-size: 10px;
    font-weight: 500;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.08);
    border-radius: 999px;
    padding: 1px 7px;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.sender-time {
    font-size: 10.5px;
    color: var(--text-secondary);
    opacity: 0.8;
    user-select: none;
    margin-left: auto;
    font-variant-numeric: tabular-nums;
}

/* ========== 统一轻量化过程步骤胶囊（思考 + 工具） ========== */
.step-pill {
    border-radius: 12px;
    background: var(--bg-secondary);
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    font-size: 12px;
    overflow: hidden;
    transition: background-color 0.15s ease, border-color 0.15s ease;
}

.step-pill:hover {
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
}

.tool-pill {
    background: rgba(var(--brand-primary-rgb), 0.045);
    border-color: rgba(var(--brand-primary-rgb), 0.18);
}

.tool-pill:hover {
    background: rgba(var(--brand-primary-rgb), 0.075);
}

.tool-pill.is-running {
    background: rgba(var(--info-rgb), 0.06);
    border-color: rgba(var(--info-rgb), 0.24);
}

.tool-pill.has-error {
    background: rgba(var(--danger-rgb), 0.06);
    border-color: rgba(var(--danger-rgb), 0.24);
}

.think-pill.thinking-now .step-summary {
    color: var(--brand-primary-dark);
}

.think-pill.thinking-now .think-icon {
    animation: breathe 1.6s ease-in-out infinite;
}

.step-summary {
    list-style: none;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 10px;
    cursor: pointer;
    user-select: none;
    color: var(--text-secondary);
    font-weight: 500;
    line-height: 1.4;
    transition: color 0.15s ease;
}

.step-summary::-webkit-details-marker {
    display: none;
}

.step-summary:hover {
    color: var(--text-primary);
}

.step-summary-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tool-pill .step-summary-text {
    color: var(--text-primary);
}

.step-duration {
    font-size: 10.5px;
    color: var(--text-secondary);
    opacity: 0.85;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
}

.step-chevron {
    color: var(--text-secondary);
    opacity: 0.7;
    flex-shrink: 0;
    transition: transform 0.18s ease;
}

.step-pill[open] .step-chevron {
    transform: rotate(180deg);
}

.think-icon {
    flex-shrink: 0;
    color: var(--brand-accent-muted);
}

.think-content {
    margin: 0 10px 9px;
    padding: 8px 12px;
    background: var(--bg-primary);
    box-shadow: inset 2px 0 0 rgba(var(--brand-primary-rgb), 0.35);
    border-radius: 0 8px 8px 0;
    max-height: 260px;
    overflow-y: auto;
    line-height: 1.6;
    font-size: 0.95em;
    color: var(--text-secondary);
}

.tool-step-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0 8px 8px;
    padding: 7px 10px;
    background: var(--bg-primary);
    border-radius: 8px;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
}

.tool-status-item {
    display: flex;
    align-items: flex-start;
    gap: 7px;
}

.tool-step-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.tool-step-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
}

.tool-icon {
    flex-shrink: 0;
}

.tool-status-item .tool-icon {
    margin-top: 2px;
}

.tool-icon.spin {
    color: var(--info);
    animation: spin 0.9s linear infinite;
}

.tool-icon.ok {
    color: var(--brand-primary);
}

.tool-icon.err {
    color: var(--danger);
}

@keyframes spin {
    to { transform: rotate(360deg); }
}

.tool-status-label {
    color: var(--text-primary);
    font-weight: 500;
}

.tool-step-ms {
    font-size: 10px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
}

.tool-args-preview {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--text-secondary);
    background: var(--bg-secondary);
    border-radius: 4px;
    padding: 1px 5px;
    width: fit-content;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tool-status-message {
    color: var(--text-secondary);
    font-size: 11px;
    word-break: break-word;
}

/* ========== 气泡与正文流（去卡片化现代排版） ========== */
.bubble {
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    box-sizing: border-box;
}

.assistant-bubble {
    background: transparent;
    color: var(--text-primary);
    border-radius: 0;
    padding: 2px 0;
    box-shadow: none;
    width: 100%;
    min-width: 0;
}

.assistant-bubble.is-streaming::after {
    content: '';
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 2px;
    vertical-align: text-bottom;
    background: var(--brand-primary);
    animation: cursorBlink 0.9s steps(2, start) infinite;
}

@keyframes cursorBlink {
    to { opacity: 0; }
}

.assistant-bubble.error-bubble {
    background: var(--state-danger-bg);
    border-radius: 12px;
    padding: 11px 14px;
    box-shadow:
        inset 3px 0 0 var(--danger),
        0 1px 3px rgba(var(--danger-rgb), 0.1);
}

.connecting-bubble {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    width: fit-content;
    padding: 9px 14px;
    border-radius: 12px;
    background: var(--bg-secondary);
}

.connecting-text {
    font-size: 12px;
    color: var(--text-secondary);
    margin-left: 4px;
}

.user-bubble {
    background: linear-gradient(135deg, var(--brand-primary) 0%, var(--brand-primary-dark) 100%);
    color: var(--text-on-brand);
    border-radius: 18px 18px 5px 18px;
    padding: 10px 14px;
    font-size: 14px;
    line-height: 1.55;
    box-shadow: 0 3px 10px -2px rgba(var(--brand-primary-rgb), 0.3);
    white-space: pre-wrap;
    max-width: 100%;
}

/* ========== 错误快捷操作 ========== */
.error-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding-left: 0;
}

.err-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: none;
    border-radius: 999px;
    padding: 4px 11px;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    background: var(--bg-primary);
    color: var(--text-secondary);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    transition: background-color 0.15s, color 0.15s;
}

.err-action-btn:hover:not(:disabled) {
    color: var(--text-primary);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
}

.err-action-btn.primary {
    color: var(--danger-dark);
    background: rgba(var(--danger-rgb), 0.1);
    box-shadow: none;
}

.err-action-btn.primary:hover:not(:disabled) {
    background: rgba(var(--danger-rgb), 0.16);
}

.err-action-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

/* ========== 用户行内编辑卡 ========== */
.user-edit-card {
    width: 92%;
    background: var(--bg-primary);
    border-radius: 12px;
    padding: 8px 10px;
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.38),
        var(--shadow-float);
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.user-edit-textarea {
    width: 100%;
    border: none;
    outline: none;
    resize: vertical;
    min-height: 54px;
    background: transparent;
    font-family: inherit;
    font-size: 13px;
    line-height: 1.5;
    color: var(--text-primary);
}

.user-edit-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
}

.edit-btn {
    border: none;
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s, color 0.15s;
}

.edit-btn.ghost {
    background: transparent;
    color: var(--text-secondary);
}

.edit-btn.ghost:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.edit-btn.primary {
    background: var(--brand-primary);
    color: var(--text-on-brand);
}

.edit-btn.primary:hover:not(:disabled) {
    background: var(--brand-primary-dark);
}

.edit-btn.primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

/* ========== 回合汇总操作条 ========== */
.action-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    padding: 0;
}

.assistant-actions {
    justify-content: space-between;
    flex-wrap: wrap;
    row-gap: 4px;
}

.action-btns {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    opacity: 0.65;
    transition: opacity 0.15s ease;
}

.assistant-row:hover .action-btns,
.user-row:hover .user-actions {
    opacity: 1;
}

.user-actions {
    justify-content: flex-end;
    gap: 4px;
    opacity: 0;
    transition: opacity 0.15s ease;
}

.user-actions .sender-time {
    margin-left: 4px;
}

.action-btn {
    border: none;
    background: transparent;
    width: 26px;
    height: 26px;
    border-radius: 6px;
    color: var(--text-secondary);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background-color 0.15s, color 0.15s;
}

.action-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.action-btn .ok {
    color: var(--brand-primary);
}

.meta-pills {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
}

.meta-pill {
    font-size: 10px;
    color: var(--text-secondary);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    border-radius: 999px;
    padding: 1px 7px;
    font-variant-numeric: tabular-nums;
}

.meta-pill.fallback {
    color: var(--warning-dark);
    background: var(--warning-bg);
}

/* ========== 生成中指示 ========== */
.typing-bubble {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    width: fit-content;
    padding: 11px 14px;
}

.typing-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
    opacity: 0.35;
    animation: typingBounce 1.2s infinite ease-in-out;
}

.typing-dot:nth-child(2) {
    animation-delay: 0.15s;
}

.typing-dot:nth-child(3) {
    animation-delay: 0.3s;
}

@keyframes typingBounce {
    0%, 60%, 100% {
        transform: translateY(0);
        opacity: 0.35;
    }
    30% {
        transform: translateY(-4px);
        opacity: 1;
    }
}

/* ========== 空状态 Hero（居中胶囊快捷指令） ========== */
.empty-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 12px 10px 18px;
    animation: msgIn 0.28s ease-out;
}

.hero-avatar {
    width: 52px;
    height: 52px;
    border-radius: 16px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 8px 22px rgba(var(--brand-primary-rgb), 0.32);
    margin-bottom: 12px;
}

.hero-title {
    font-size: 16px;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 5px;
}

.hero-subtitle {
    font-size: 12.5px;
    line-height: 1.55;
    color: var(--text-secondary);
    max-width: 300px;
    margin-bottom: 16px;
}

.hero-hint {
    font-size: 11px;
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 10px;
}

.hero-chips {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    width: 100%;
    max-width: 360px;
}

.suggestion-chip {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 7px;
    min-width: 0;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    border-radius: 12px;
    padding: 10px 12px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    transition:
        background-color 0.16s ease,
        border-color 0.16s ease,
        color 0.16s ease,
        transform 0.16s ease;
}

.suggestion-chip:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
    border-color: rgba(var(--brand-primary-rgb), 0.34);
    color: var(--brand-primary-dark);
    transform: translateY(-1px);
}

.suggestion-chip:active {
    transform: translateY(0) scale(0.98);
}

.suggestion-chip:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.chip-icon {
    flex-shrink: 0;
    color: var(--brand-primary);
    opacity: 0.85;
}

.chip-label {
    white-space: normal;
}

/* ========== 回到底部悬浮按钮 ========== */
.scroll-fab {
    position: absolute;
    right: 12px;
    bottom: 12px;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: var(--bg-primary);
    color: var(--text-secondary);
    cursor: pointer;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 6px 16px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
    transition: transform 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-local-raised);
}

.scroll-fab:hover {
    color: var(--brand-primary-dark);
    transform: translateY(-1px);
}

.fab-badge {
    position: absolute;
    top: -4px;
    right: -4px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--danger);
    color: var(--text-on-brand);
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
    box-shadow: 0 2px 6px rgba(var(--danger-rgb), 0.4);
}

.fab-live-dot {
    position: absolute;
    top: 0;
    right: 0;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--brand-primary);
    box-shadow: 0 0 0 2px var(--bg-primary);
    animation: breathe 1.2s ease-in-out infinite;
}

.fab-enter-active,
.fab-leave-active {
    transition: opacity 0.15s, transform 0.15s;
}

.fab-enter-from,
.fab-leave-to {
    opacity: 0;
    transform: translateY(6px);
}

@media (max-width: 700px) {
    .chat-body {
        padding: 10px 12px 20px;
    }

    .user-col {
        max-width: 88%;
    }
}

@media (pointer: coarse) {
    .action-btns,
    .user-actions {
        opacity: 1;
    }

    .step-summary {
        min-height: 40px;
    }

    .action-btn {
        width: 40px;
        height: 40px;
    }

    .suggestion-chip {
        min-height: 44px;
        padding: 10px 12px;
    }

    .scroll-fab {
        width: 40px;
        height: 40px;
    }

    .err-action-btn,
    .edit-btn {
        min-height: 40px;
        padding: 0 14px;
    }
}
</style>

<style>
/* Markdown 渲染样式（非 scoped，以 .markdown-body 限定） */
.markdown-body {
    white-space: normal !important;
    font-size: 14px;
    line-height: 1.72;
    color: var(--text-primary);
    overflow-wrap: anywhere;
}

.markdown-body > :first-child {
    margin-top: 0;
}

.markdown-body :where(h1, h2, h3, h4, h5, h6) {
    margin-top: 14px;
    margin-bottom: 6px;
    color: var(--text-primary);
    font-weight: 600;
    line-height: 1.4;
}
.markdown-body h1 { font-size: 1.28em; border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08); padding-bottom: 4px; }
.markdown-body h2 { font-size: 1.16em; border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.08); padding-bottom: 3px; }
.markdown-body h3 { font-size: 1.06em; }
.markdown-body h4 { font-size: 1em; }

.markdown-body p {
    margin: 0 0 10px 0;
    color: var(--text-primary);
    line-height: 1.72;
}
.markdown-body p:last-child {
    margin-bottom: 0;
}

.markdown-body a {
    color: var(--brand-primary-dark);
    text-decoration: none;
    font-weight: 500;
    border-bottom: 1px dashed var(--brand-primary);
    transition: color 0.15s;
}
.markdown-body a:hover {
    color: var(--brand-primary);
}

.markdown-body ul,
.markdown-body ol {
    margin: 6px 0 10px 0;
    padding-left: 1.4em;
}
.markdown-body li {
    margin-bottom: 4px;
    line-height: 1.65;
}
.markdown-body li:last-child {
    margin-bottom: 0;
}

.markdown-body code:not(pre code) {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--danger-dark);
    padding: 1px 5px;
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.9em;
    font-weight: 500;
    word-break: break-word;
}

/* highlight.js github-dark-dimmed 主题 token 颜色覆盖 */
.markdown-body pre .hljs-comment,
.markdown-body pre .hljs-quote { color: var(--hljs-comment); font-style: italic; }
.markdown-body pre .hljs-keyword,
.markdown-body pre .hljs-selector-tag { color: var(--hljs-keyword); }
.markdown-body pre .hljs-string,
.markdown-body pre .hljs-addition { color: var(--hljs-string); }
.markdown-body pre .hljs-number,
.markdown-body pre .hljs-literal { color: var(--hljs-string); }
.markdown-body pre .hljs-built_in,
.markdown-body pre .hljs-type { color: var(--hljs-type); }
.markdown-body pre .hljs-function,
.markdown-body pre .hljs-title { color: var(--hljs-title); }
.markdown-body pre .hljs-attr,
.markdown-body pre .hljs-attribute { color: var(--hljs-string); }
.markdown-body pre .hljs-variable,
.markdown-body pre .hljs-template-variable { color: var(--hljs-type); }
.markdown-body pre .hljs-regexp,
.markdown-body pre .hljs-link { color: var(--hljs-link); }
.markdown-body pre .hljs-symbol,
.markdown-body pre .hljs-bullet { color: var(--hljs-type); }
.markdown-body pre .hljs-meta { color: var(--hljs-string); }
.markdown-body pre .hljs-deletion { color: var(--hljs-keyword); }
.markdown-body pre .hljs-selector-class { color: var(--hljs-string); }
.markdown-body pre .hljs-selector-id { color: var(--hljs-title); }
.markdown-body pre .hljs-tag,
.markdown-body pre .hljs-name { color: var(--hljs-tag); }
.markdown-body pre .hljs-params { color: var(--hljs-text); }

.markdown-body ul.contains-task-list {
    list-style: none;
    padding-left: 0.4em;
}
.markdown-body li.task-list-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
}
.markdown-body li.task-list-item input[type="checkbox"] {
    margin-top: 4px;
    accent-color: var(--brand-primary);
    width: 15px;
    height: 15px;
    flex-shrink: 0;
}

.markdown-body hr {
    border: none;
    height: 1px;
    background: linear-gradient(to right, transparent, rgba(var(--shadow-rgb, 20, 45, 25), 0.14), transparent);
    margin: 14px 0;
}

.markdown-body blockquote {
    border-left: 3px solid var(--brand-primary);
    margin: 10px 0;
    padding: 7px 12px;
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--text-secondary);
    border-radius: 0 6px 6px 0;
}
.markdown-body blockquote p {
    color: var(--text-secondary);
    margin: 0;
}

.markdown-body table {
    display: block;
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    border-collapse: collapse;
    border-radius: 8px;
    margin: 10px 0;
    font-size: 0.92em;
}

.markdown-body th,
.markdown-body td {
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    padding: 7px 10px;
    text-align: left;
    line-height: 1.5;
    vertical-align: top;
    white-space: normal;
    word-break: break-word;
}

.markdown-body thead th {
    background-color: var(--bg-secondary);
    color: var(--text-primary);
    font-weight: 600;
    white-space: nowrap;
}

.markdown-body tbody tr:hover {
    background-color: rgba(var(--brand-primary-rgb), 0.04);
}

.markdown-body img {
    max-width: 100%;
    border-radius: 8px;
    margin: 8px 0;
    box-shadow: var(--shadow-float);
}

.markdown-body .katex-display {
    overflow-x: auto;
    overflow-y: hidden;
    max-width: 100%;
    padding: 6px 2px;
    margin: 8px 0;
    -webkit-overflow-scrolling: touch;
}

.markdown-body .code-block-wrapper {
    position: relative;
    margin: 12px 0;
    border-radius: 10px;
    border: 1px solid var(--hljs-border);
    background: var(--hljs-bg);
    overflow: hidden;
}

.markdown-body .code-block-wrapper::before {
    content: '';
    display: block;
    height: 32px;
    background: rgba(255, 255, 255, 0.04);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.markdown-body .code-block-wrapper pre {
    background: var(--hljs-bg);
    color: var(--hljs-text);
    padding: 12px 14px;
    border-radius: 0;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.86em;
    line-height: 1.62;
    margin: 0;
}

.markdown-body .code-block-wrapper pre code.hljs {
    background: transparent;
    padding: 0;
    border-radius: 0;
    font-size: inherit;
}

.markdown-body .code-block-wrapper .code-lang-badge {
    position: absolute;
    top: 0;
    left: 12px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    background: transparent;
    color: var(--hljs-copy);
    padding: 0;
    font-size: 0.74em;
    font-weight: 500;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    text-transform: lowercase;
    user-select: none;
    line-height: 1;
    z-index: var(--z-local-content);
}

.markdown-body .code-block-wrapper[data-lang] pre {
    padding-top: 12px;
}

.markdown-body .code-block-wrapper .code-copy-btn {
    position: absolute;
    top: 4px;
    right: 6px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.08);
    color: var(--hljs-copy);
    border: 1px solid rgba(255, 255, 255, 0.14);
    padding: 0 10px;
    border-radius: 6px;
    font-family: inherit;
    font-size: 0.74em;
    font-weight: 500;
    line-height: 1;
    cursor: pointer;
    transition: background-color 0.16s, opacity 0.16s, color 0.16s;
    opacity: 0.82;
    z-index: var(--z-local-raised);
    white-space: nowrap;
    user-select: none;
}

.markdown-body .code-block-wrapper:hover .code-copy-btn,
.markdown-body .code-block-wrapper .code-copy-btn:focus-visible {
    opacity: 1;
}

.markdown-body .code-block-wrapper .code-copy-btn:hover {
    background: rgba(255, 255, 255, 0.18);
}

.markdown-body .code-block-wrapper .code-copy-btn.copied {
    background: var(--brand-primary-dark);
    border-color: var(--brand-primary-dark);
    color: var(--text-on-brand);
    opacity: 1;
}

@media (max-width: 700px) {
    .markdown-body {
        font-size: 15px;
        line-height: 1.72;
    }

    .action-btns,
    .user-actions {
        opacity: 1;
    }

    .markdown-body .code-block-wrapper .code-copy-btn {
        opacity: 1;
        min-height: 32px;
        min-width: 32px;
        top: 0;
        right: 0;
        border-radius: 0 9px 0 6px;
        padding: 0 12px;
    }
}

@media (pointer: coarse) {
    .markdown-body .code-block-wrapper::before {
        height: 38px;
    }

    .markdown-body .code-block-wrapper .code-lang-badge {
        height: 38px;
    }

    .markdown-body .code-block-wrapper .code-copy-btn {
        opacity: 1;
        min-height: 36px;
        top: 1px;
        right: 2px;
        padding: 0 12px;
    }
}
</style>
